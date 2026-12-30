"""Entity Notes integration for Home Assistant."""
import asyncio
from copy import deepcopy
import logging
import voluptuous as vol
import time
from homeassistant.core import HomeAssistant, SupportsResponse
from homeassistant.const import Platform
from homeassistant.exceptions import HomeAssistantError, ServiceValidationError, Unauthorized, UnknownUser
from homeassistant.config_entries import ConfigEntry
from homeassistant.helpers.typing import ConfigType
from homeassistant.components.http import HomeAssistantView, KEY_HASS, KEY_HASS_USER
from homeassistant.helpers.storage import Store
from homeassistant.components.frontend import DATA_EXTRA_MODULE_URL, add_extra_js_url, remove_extra_js_url
from aiohttp import web
import json
from pathlib import Path

from .storage_utils import atomic_write_json, read_backup, validate_notes
from .validation import (
    MAX_NOTE_REQUEST_BYTES, validate_collection_update, validate_target, validate_note_payload,
)

from .const import (
    DOMAIN,
    EVENT_STORAGE_UPDATED,
    STORAGE_VERSION,
    STORAGE_KEY,
    CONF_SHARE_DASHBOARD_NOTES,
    CONF_DASHBOARD_ENTITIES,
    CONF_ENABLE_TEMPLATES,
    DEFAULT_SHARE_DASHBOARD_NOTES,
    DEFAULT_DASHBOARD_ENTITIES,
    DEFAULT_ENABLE_TEMPLATES,
    CONF_DEBUG_LOGGING,
    CONF_MAX_NOTE_LENGTH,
    CONF_HIDE_BUTTONS_WHEN_EMPTY,
    CONF_HIDE_BUTTONS_UNTIL_FOCUS,
    CONF_HIDE_CHAR_COUNT_UNTIL_FOCUS,
    CONF_DELETE_NOTES_WITH_ENTITY,
    CONF_DELETE_NOTES_WITH_DEVICE,
    NOTE_STORE_KEYS,
    CONF_ENABLE_DEVICE_TYPE_NOTES,
    DEFAULT_ENABLE_DEVICE_TYPE_NOTES,
    CONF_ENABLE_DEVICE_NOTES,
    CONF_INHERIT_DEVICE_NOTES,
    CONF_SHOW_NOTE_ON_DEVICE_PAGE,
    CONF_SHOW_MARKDOWN_TOOLBAR,
    CONF_HIDE_MARKDOWN_TOOLBAR,
    CONF_HIDE_MARKDOWN_PLACEHOLDER,
    CONF_CONFIRM_DELETE,
    CONF_HIDE_PREVIEW_BUTTON,
    CONF_HIDE_MARKDOWN_HINTS,
    CONF_EMPTY_NOTE_PLACEHOLDER,
    CONF_HIDE_LAST_MODIFIED,
    CONF_EXCLUDED_ENTITIES,
    CONF_EXCLUDED_ENTITY_PATTERNS,
    DEFAULT_DEBUG_LOGGING,
    DEFAULT_MAX_NOTE_LENGTH,
    DEFAULT_HIDE_BUTTONS_WHEN_EMPTY,
    DEFAULT_HIDE_BUTTONS_UNTIL_FOCUS,
    DEFAULT_HIDE_CHAR_COUNT_UNTIL_FOCUS,
    DEFAULT_DELETE_NOTES_WITH_ENTITY,
    DEFAULT_DELETE_NOTES_WITH_DEVICE,
    DEFAULT_ENABLE_DEVICE_NOTES,
    DEFAULT_INHERIT_DEVICE_NOTES,
    DEFAULT_SHOW_NOTE_ON_DEVICE_PAGE,
    DEFAULT_CONFIRM_DELETE,
    DEFAULT_SHOW_MARKDOWN_TOOLBAR,
    DEFAULT_HIDE_MARKDOWN_TOOLBAR,
    DEFAULT_HIDE_MARKDOWN_PLACEHOLDER,
    DEFAULT_HIDE_PREVIEW_BUTTON,
    DEFAULT_HIDE_MARKDOWN_HINTS,
    DEFAULT_EMPTY_NOTE_PLACEHOLDER,
    DEFAULT_HIDE_LAST_MODIFIED,
    DEFAULT_EXCLUDED_ENTITIES,
    DEFAULT_EXCLUDED_ENTITY_PATTERNS,
    FRONTEND_JS_PATH,
    EVENT_NOTES_UPDATED,
    EVENT_DEVICE_NOTES_UPDATED,
    SERVICE_SET_NOTE,
    SERVICE_GET_NOTE,
    SERVICE_DELETE_NOTE,
    SERVICE_LIST_NOTES,
    SERVICE_BACKUP_NOTES,
    SERVICE_RESTORE_NOTES,
    SERVICE_SET_DEVICE_NOTE,
    SERVICE_GET_DEVICE_NOTE,
    SERVICE_DELETE_DEVICE_NOTE,
    SERVICE_LIST_DEVICE_NOTES,
)

_LOGGER = logging.getLogger(__name__)
_HTTP_VIEWS = f"{DOMAIN}_registered_views"
_JS_URL = "/api/entity_notes/entity-notes.js"
_DEBUG_PREVIOUS_LEVEL = None


def _configure_debug_logging(enabled):
    """Restore the previous logger level when this integration stops debugging."""
    global _DEBUG_PREVIOUS_LEVEL
    if enabled:
        if _DEBUG_PREVIOUS_LEVEL is None:
            _DEBUG_PREVIOUS_LEVEL = _LOGGER.level
        _LOGGER.setLevel(logging.DEBUG)
    elif _DEBUG_PREVIOUS_LEVEL is not None:
        # Respect a newer external logger configuration if it changed the level.
        if _LOGGER.level == logging.DEBUG:
            _LOGGER.setLevel(_DEBUG_PREVIOUS_LEVEL)
        _DEBUG_PREVIOUS_LEVEL = None


CONFIG_SCHEMA = vol.Schema({DOMAIN: vol.Schema({})}, extra=vol.ALLOW_EXTRA)

NOTE_TARGETS = {
    "device_type": {
        "store_key": "device_type_notes",
        "id_field": "device_id",
        "event": "device_type_notes_updated",
    },
    "entity": {
        "store_key": "entity_notes",
        "id_field": "entity_id",
        "event": EVENT_NOTES_UPDATED,
    },
    "device": {
        "store_key": "device_notes",
        "id_field": "device_id",
        "event": EVENT_DEVICE_NOTES_UPDATED,
    },
}


class EntityNotesStore(Store):
    """Surface write failures which the HA Store normally only logs.

    All callers serialize saves through write_lock. Keep the underlying Store's
    atomic I/O, cache invalidation and shutdown behaviour.
    """

    async def _async_migrate_func(self, old_major_version, old_minor_version, old_data):
        """Preserve v2 notes and prevent older releases overwriting shared notes."""
        if old_major_version != 2:
            raise ValueError(f"Unsupported notes storage version: {old_major_version}")
        validate_notes(old_data)
        return {key: old_data.get(key, {}) for key in NOTE_STORE_KEYS}

    async def async_save(self, data):
        self._note_write_error = None
        await super().async_save(data)
        if self._note_write_error is not None:
            raise self._note_write_error

    async def _async_write_data(self, *args, **kwargs):
        # HA 2024.12 passes (path, data); newer versions pass only (data).
        try:
            await super()._async_write_data(*args, **kwargs)
        except Exception as error:
            self._note_write_error = error
            raise


async def async_setup(hass: HomeAssistant, config: ConfigType) -> bool:
    """Set up the Entity Notes integration from configuration.yaml."""
    # This is for backward compatibility with configuration.yaml
    # The main setup now happens in async_setup_entry
    return True


async def async_setup_entry(hass: HomeAssistant, entry: ConfigEntry) -> bool:
    """Set up Entity Notes from a config entry."""
    _LOGGER.info("Setting up Entity Notes integration")

    # Get configuration options
    options = entry.options or {}
    debug_logging = options.get(CONF_DEBUG_LOGGING, DEFAULT_DEBUG_LOGGING)
    max_note_length = options.get(CONF_MAX_NOTE_LENGTH, DEFAULT_MAX_NOTE_LENGTH)
    hide_buttons_when_empty = options.get(CONF_HIDE_BUTTONS_WHEN_EMPTY, DEFAULT_HIDE_BUTTONS_WHEN_EMPTY)
    hide_buttons_until_focus = options.get(CONF_HIDE_BUTTONS_UNTIL_FOCUS, DEFAULT_HIDE_BUTTONS_UNTIL_FOCUS)
    hide_char_count_until_focus = options.get(CONF_HIDE_CHAR_COUNT_UNTIL_FOCUS, DEFAULT_HIDE_CHAR_COUNT_UNTIL_FOCUS)
    delete_notes_with_entity = options.get(CONF_DELETE_NOTES_WITH_ENTITY, DEFAULT_DELETE_NOTES_WITH_ENTITY)
    delete_notes_with_device = options.get(CONF_DELETE_NOTES_WITH_DEVICE, DEFAULT_DELETE_NOTES_WITH_DEVICE)
    enable_device_type_notes = options.get(CONF_ENABLE_DEVICE_TYPE_NOTES, DEFAULT_ENABLE_DEVICE_TYPE_NOTES)
    enable_device_notes = options.get(CONF_ENABLE_DEVICE_NOTES, DEFAULT_ENABLE_DEVICE_NOTES)
    show_note_on_device_page = options.get(CONF_SHOW_NOTE_ON_DEVICE_PAGE, DEFAULT_SHOW_NOTE_ON_DEVICE_PAGE)
    hide_markdown_toolbar = options.get(
        CONF_HIDE_MARKDOWN_TOOLBAR,
        not options.get(CONF_SHOW_MARKDOWN_TOOLBAR, DEFAULT_SHOW_MARKDOWN_TOOLBAR),
    )
    show_markdown_toolbar = not hide_markdown_toolbar
    hide_markdown_placeholder = options.get(CONF_HIDE_MARKDOWN_PLACEHOLDER, DEFAULT_HIDE_MARKDOWN_PLACEHOLDER)
    confirm_delete = options.get(CONF_CONFIRM_DELETE, DEFAULT_CONFIRM_DELETE)
    hide_preview_button = options.get(CONF_HIDE_PREVIEW_BUTTON, DEFAULT_HIDE_PREVIEW_BUTTON)
    hide_markdown_hints = options.get(CONF_HIDE_MARKDOWN_HINTS, DEFAULT_HIDE_MARKDOWN_HINTS)
    empty_note_placeholder = options.get(CONF_EMPTY_NOTE_PLACEHOLDER, DEFAULT_EMPTY_NOTE_PLACEHOLDER)
    hide_last_modified = options.get(CONF_HIDE_LAST_MODIFIED, DEFAULT_HIDE_LAST_MODIFIED)
    excluded_entities = options.get(CONF_EXCLUDED_ENTITIES, DEFAULT_EXCLUDED_ENTITIES)
    excluded_entity_patterns = options.get(CONF_EXCLUDED_ENTITY_PATTERNS, DEFAULT_EXCLUDED_ENTITY_PATTERNS)

    _configure_debug_logging(debug_logging)
    if debug_logging:
        _LOGGER.debug("Debug logging enabled for Entity Notes")

    try:
        # Check for v1 storage and migrate BEFORE creating Store
        storage_path = Path(hass.config.path(".storage")) / STORAGE_KEY

        if storage_path.exists():
            try:
                # Read file asynchronously using executor
                def _read_storage():
                    with open(storage_path, 'r') as f:
                        return json.load(f)

                file_data = await hass.async_add_executor_job(_read_storage)
                file_version = file_data.get("version", 1)

                if file_version == 2:
                    # Retain the original file for recovery before HA migrates it.
                    backup_path = storage_path.with_name("entity_notes.notes.backup_v2")
                    def _backup_v2():
                        if not backup_path.exists():
                            atomic_write_json(backup_path, file_data)
                    await hass.async_add_executor_job(_backup_v2)

                if file_version == 1:
                    _LOGGER.warning("=" * 80)
                    _LOGGER.warning("MIGRATING Entity Notes from v1 to v3")
                    _LOGGER.warning("Found storage version 1, upgrading to version 3")

                    old_data = file_data.get("data", {})
                    _LOGGER.warning("Found %d entity notes to migrate", len(old_data))

                    # Create backup asynchronously
                    try:
                        backup_path = Path(hass.config.path(".storage")) / "entity_notes.notes.backup_v1"

                        def _write_backup():
                            atomic_write_json(backup_path, file_data)

                        await hass.async_add_executor_job(_write_backup)
                        _LOGGER.warning("Created backup at: %s", backup_path)
                    except Exception as backup_error:
                        _LOGGER.error("Failed to create backup: %s", backup_error)
                        return False

                    # Prepare migrated data in the current format
                    migrated_data = {
                        "version": STORAGE_VERSION,
                        "minor_version": 1,
                        "key": STORAGE_KEY,
                        "data": {
                            "entity_notes": old_data.copy(),
                            "device_notes": {},
                            "device_type_notes": {}
                        }
                    }

                    # Write migrated file asynchronously
                    def _write_migrated():
                        validate_notes(migrated_data["data"])
                        atomic_write_json(storage_path, migrated_data)

                    await hass.async_add_executor_job(_write_migrated)

                    _LOGGER.warning("Successfully migrated %d entity notes to v3", len(old_data))
                    _LOGGER.warning("=" * 80)

            except Exception as e:
                _LOGGER.error("Error during migration: %s", e)
                import traceback
                _LOGGER.error("Traceback: %s", traceback.format_exc())
                return False

        # Initialize storage (migrating v2 through the Store when needed)
        _LOGGER.debug("Initializing storage")
        store = EntityNotesStore(hass, STORAGE_VERSION, STORAGE_KEY, private=True)

        # Load existing notes
        try:
            stored_data = await store.async_load()

            if stored_data is not None:
                validate_notes(stored_data)

            # Extract entity and device notes from stored data
            entity_notes_data = stored_data.get("entity_notes", {}) if stored_data else {}
            device_notes_data = stored_data.get("device_notes", {}) if stored_data else {}

            _LOGGER.info("Loaded %d entity notes and %d device notes",
                         len(entity_notes_data), len(device_notes_data))
        except Exception as e:
            _LOGGER.error("=" * 80)
            _LOGGER.error("EXCEPTION WHILE LOADING NOTES STORAGE")
            _LOGGER.error("Error type: %s", type(e).__name__)
            _LOGGER.error("Error message: %s", str(e))
            import traceback
            _LOGGER.error("Full traceback:\n%s", traceback.format_exc())
            _LOGGER.error("=" * 80)
            _LOGGER.error(
                "Entity Notes setup aborted to avoid overwriting existing note storage. "
                "Check .storage/%s before reloading the integration.",
                STORAGE_KEY,
            )
            return False

        # Store the configuration and data in hass.data
        hass.data.setdefault(DOMAIN, {})
        hass.data[DOMAIN] = {
            "store": store,
            "write_lock": asyncio.Lock(),
            "entity_notes": entity_notes_data,
            "device_notes": device_notes_data,
            "device_type_notes": stored_data.get("device_type_notes", {}) if stored_data else {},
            "config": {
                CONF_DEBUG_LOGGING: debug_logging,
                CONF_MAX_NOTE_LENGTH: max_note_length,
                CONF_HIDE_BUTTONS_WHEN_EMPTY: hide_buttons_when_empty,
                CONF_HIDE_BUTTONS_UNTIL_FOCUS: hide_buttons_until_focus,
                CONF_HIDE_CHAR_COUNT_UNTIL_FOCUS: hide_char_count_until_focus,
                CONF_DELETE_NOTES_WITH_ENTITY: delete_notes_with_entity,
                CONF_DELETE_NOTES_WITH_DEVICE: delete_notes_with_device,
                CONF_ENABLE_DEVICE_NOTES: enable_device_notes,
                CONF_INHERIT_DEVICE_NOTES: options.get(CONF_INHERIT_DEVICE_NOTES, DEFAULT_INHERIT_DEVICE_NOTES),
                CONF_ENABLE_DEVICE_TYPE_NOTES: enable_device_type_notes,
                CONF_SHOW_NOTE_ON_DEVICE_PAGE: show_note_on_device_page,
                CONF_SHOW_MARKDOWN_TOOLBAR: show_markdown_toolbar,
                CONF_HIDE_MARKDOWN_TOOLBAR: hide_markdown_toolbar,
                CONF_HIDE_MARKDOWN_PLACEHOLDER: hide_markdown_placeholder,
                CONF_CONFIRM_DELETE: confirm_delete,
                CONF_HIDE_PREVIEW_BUTTON: hide_preview_button,
                CONF_HIDE_MARKDOWN_HINTS: hide_markdown_hints,
                CONF_EMPTY_NOTE_PLACEHOLDER: empty_note_placeholder,
                CONF_HIDE_LAST_MODIFIED: hide_last_modified,
                CONF_EXCLUDED_ENTITIES: excluded_entities,
                CONF_EXCLUDED_ENTITY_PATTERNS: excluded_entity_patterns,
                CONF_SHARE_DASHBOARD_NOTES: options.get(
                    CONF_SHARE_DASHBOARD_NOTES, DEFAULT_SHARE_DASHBOARD_NOTES
                ),
                CONF_DASHBOARD_ENTITIES: options.get(
                    CONF_DASHBOARD_ENTITIES, DEFAULT_DASHBOARD_ENTITIES
                ),
                CONF_ENABLE_TEMPLATES: options.get(CONF_ENABLE_TEMPLATES, DEFAULT_ENABLE_TEMPLATES),
            },
            "entry_id": entry.entry_id,
            "entity_listener_remove": None,  # Will store the entity event listener removal callable
            "device_listener_remove": None,  # Will store the device event listener removal callable
        }

        # HA keeps the router for the life of the server, across entry reloads.
        # Register static paths before the parameterised entity path.
        views = hass.data.setdefault(_HTTP_VIEWS, set())
        for view in (EntityNotesJSView, EntityNotesConfigView, EntityNotesRenderView,
                     EntityNotesView, DeviceNotesView, DeviceTypeNotesView):
            if view.name not in views:
                hass.http.register_view(view())
                views.add(view.name)
        if DATA_EXTRA_MODULE_URL in hass.data:
            add_extra_js_url(hass, _JS_URL)
            hass.data[DOMAIN]["frontend_registered"] = True

        # Register services
        await async_register_services(hass)

        # State removal also happens on disable/unload; only registry removal
        # is a permanent deletion. Registry renames preserve the note.
        from homeassistant.helpers import entity_registry as er, device_registry as dr

        async def entity_registry_listener(event):
            entity_id = event.data.get("entity_id")
            if event.data.get("action") == "remove" and delete_notes_with_entity:
                await _delete_note(hass, "entity", entity_id)
            elif event.data.get("action") == "update":
                old_id = event.data.get("changes", {}).get("entity_id")
                if old_id and entity_id and old_id != entity_id:
                    def rename(notes):
                        entities = notes["entity_notes"]
                        if old_id not in entities:
                            return
                        if entity_id in entities:
                            _LOGGER.warning(
                                "Note conflict after renaming %s to %s. Both notes were kept "
                                "under their original IDs. Use entity_notes.get_note to "
                                "review both before resolving the conflict",
                                old_id, entity_id,
                            )
                            return
                        entities[entity_id] = entities.pop(old_id)

                    try:
                        await _update_notes(hass, rename)
                    except ValueError as error:
                        _LOGGER.warning(
                            "Could not move note to %s. Original kept at %s. %s",
                            entity_id, old_id, error,
                        )

        hass.data[DOMAIN]["entity_listener_remove"] = hass.bus.async_listen(
            er.EVENT_ENTITY_REGISTRY_UPDATED, entity_registry_listener
        )

        if delete_notes_with_device:
            async def device_removed_listener(event):
                if event.data.get("action") == "remove":
                    await _delete_note(hass, "device", event.data.get("device_id"))

            hass.data[DOMAIN]["device_listener_remove"] = hass.bus.async_listen(
                dr.EVENT_DEVICE_REGISTRY_UPDATED, device_removed_listener
            )

        async def options_updated(hass, updated_entry):
            await hass.config_entries.async_reload(updated_entry.entry_id)

        entry.async_on_unload(entry.add_update_listener(options_updated))

        await hass.config_entries.async_forward_entry_setups(entry, [Platform.SENSOR])

        _LOGGER.info("Entity Notes integration setup completed successfully")
        return True

    except Exception as e:
        _LOGGER.error("Critical error in Entity Notes setup: %s", e)
        return False


async def async_unload_entry(hass: HomeAssistant, entry: ConfigEntry) -> bool:
    """Drain accepted writes before unloading, rejecting new or queued writes."""
    data = hass.data.get(DOMAIN)
    if data is None:
        return await _async_unload_entry(hass, entry)
    data["unloading"] = True
    try:
        async with data["write_lock"]:
            return await _async_unload_entry(hass, entry)
    finally:
        # A refused/failed unload must leave the active integration writable.
        if hass.data.get(DOMAIN) is data:
            data["unloading"] = False


async def _async_unload_entry(hass: HomeAssistant, entry: ConfigEntry) -> bool:
    """Unload a config entry."""
    _LOGGER.info("Unloading Entity Notes integration")

    try:
        if not await hass.config_entries.async_unload_platforms(entry, [Platform.SENSOR]):
            return False
        _configure_debug_logging(False)

        # Remove event listeners if they exist
        if DOMAIN in hass.data:
            if hass.data[DOMAIN].get("entity_listener_remove"):
                hass.data[DOMAIN]["entity_listener_remove"]()
                _LOGGER.debug("Entity removal listener removed")

            if hass.data[DOMAIN].get("device_listener_remove"):
                hass.data[DOMAIN]["device_listener_remove"]()
                _LOGGER.debug("Device removal listener removed")

        # Remove services
        services_to_remove = [
            SERVICE_SET_NOTE,
            SERVICE_GET_NOTE,
            SERVICE_DELETE_NOTE,
            SERVICE_LIST_NOTES,
            SERVICE_BACKUP_NOTES,
            SERVICE_RESTORE_NOTES,
            SERVICE_SET_DEVICE_NOTE,
            SERVICE_GET_DEVICE_NOTE,
            SERVICE_DELETE_DEVICE_NOTE,
            SERVICE_LIST_DEVICE_NOTES,
        ]

        for service in services_to_remove:
            if hass.services.has_service(DOMAIN, service):
                hass.services.async_remove(DOMAIN, service)

        if hass.data.get(DOMAIN, {}).get("frontend_registered"):
            remove_extra_js_url(hass, _JS_URL)
        hass.data.pop(DOMAIN, None)

        _LOGGER.info("Entity Notes integration unloaded successfully")
        return True

    except Exception as e:
        _LOGGER.error("Error unloading Entity Notes: %s", e)
        return False


def _note_target(note_type):
    """Return metadata for entity or device notes."""
    return NOTE_TARGETS[note_type]


def _notes_data(hass: HomeAssistant, note_type):
    """Return the in-memory notes dictionary for a note type."""
    return hass.data[DOMAIN][_note_target(note_type)["store_key"]]


def _note_log_target(note_type, item_id):
    """Return a readable target for log messages."""
    if note_type == "device":
        return f"device {item_id}"
    return item_id


def _note_text_and_updated(raw_note):
    """Normalize old string notes and current dict notes."""
    if isinstance(raw_note, dict):
        return raw_note.get("text", ""), raw_note.get("updated_at")
    return raw_note, None


async def _update_notes(hass: HomeAssistant, mutate):
    """Serialise writes and publish changes only after successful persistence."""
    data = hass.data.get(DOMAIN)
    if data is None or data.get("unloading"):
        raise HomeAssistantError("Entity Notes is reloading; please retry")
    async with data["write_lock"]:
        if data.get("unloading") or hass.data.get(DOMAIN) is not data:
            raise HomeAssistantError("Entity Notes is reloading; please retry")
        proposed = deepcopy({key: data.get(key, {}) for key in NOTE_STORE_KEYS})
        result = mutate(proposed)
        if proposed == {key: data.get(key, {}) for key in NOTE_STORE_KEYS}:
            return result
        validate_collection_update(data, proposed)
        await data["store"].async_save(proposed)
        data.update(proposed)
        hass.bus.async_fire(EVENT_STORAGE_UPDATED)
        return result


async def _render_note(hass, note, user, **variables):
    """Render only explicitly trusted templates in an administrator's session."""
    if hass.data[DOMAIN]["config"].get(CONF_ENABLE_TEMPLATES) is not True:
        return note
    if not any(marker in note for marker in ("{{", "{%", "{#")):
        return note

    from homeassistant.helpers.template import Template

    def log_template_issue(level, message):
        # HA normally includes the full source when a variable is undefined.
        _LOGGER.debug("Note template reported an issue (level %s)", level)

    variables["user"] = user.name or "User"
    try:
        template = Template(note, hass)
        # HA's preflight is a best-effort performance check, not a sandbox.
        if await template.async_render_will_timeout(0.5, variables, log_fn=log_template_issue):
            _LOGGER.warning("Skipped a slow Entity Notes template")
            return note
        result = str(template.async_render(variables, parse_result=False, log_fn=log_template_issue))
        if len(result) <= 8192:
            return result
        _LOGGER.warning("Skipped an oversized Entity Notes template result")
    except Exception as error:
        # Template exception messages can contain the complete template.
        _LOGGER.debug("Failed to render note (%s)", type(error).__name__)
    return note


def _log_note_change(hass: HomeAssistant, log_changes, message, *args) -> None:
    """Log service changes at info level and REST changes only in debug mode."""
    if log_changes:
        _LOGGER.info(message, *args)
    elif hass.data[DOMAIN]["config"][CONF_DEBUG_LOGGING]:
        _LOGGER.debug(message, *args)


async def _set_note(hass: HomeAssistant, note_type, item_id, note, log_changes=True):
    """Set or remove a note and return its saved state."""
    target = _note_target(note_type)
    max_length = hass.data[DOMAIN]["config"][CONF_MAX_NOTE_LENGTH]
    validate_target(note_type, item_id)
    if not isinstance(note, str):
        raise ValueError("note must be a string")

    if len(note) > max_length:
        raise ValueError(f"Note exceeds the maximum length of {max_length} characters")

    note_text = note.strip()
    updated_at = int(time.time()) if note_text else None

    def mutate(notes):
        if note_text:
            notes[target["store_key"]][item_id] = {
                "text": note_text, "updated_at": updated_at,
            }
        else:
            notes[target["store_key"]].pop(item_id, None)

    await _update_notes(hass, mutate)
    _log_note_change(hass, log_changes, "Updated note for %s", _note_log_target(note_type, item_id))
    hass.bus.async_fire(target["event"], {target["id_field"]: item_id})
    return note_text, updated_at


async def _delete_note(hass: HomeAssistant, note_type, item_id, log_changes=True):
    """Delete a note if it exists."""
    target = _note_target(note_type)
    validate_target(note_type, item_id)
    def mutate(notes):
        values = notes[target["store_key"]]
        if item_id not in values:
            return False
        del values[item_id]
        return True

    if not await _update_notes(hass, mutate):
        return False
    hass.bus.async_fire(target["event"], {target["id_field"]: item_id})
    _log_note_change(hass, log_changes, "Deleted note for %s", _note_log_target(note_type, item_id))
    return True


async def async_register_services(hass: HomeAssistant) -> None:
    """Register the Entity Notes services."""

    async def handle_set_note_service(call, note_type):
        """Set a note for an entity or device."""
        target = _note_target(note_type)
        item_id = call.data.get(target["id_field"])
        try:
            validate_target(note_type, item_id)
            note = validate_note_payload(call.data)
            await _set_note(hass, note_type, item_id, note)
        except ValueError as error:
            raise ServiceValidationError(str(error)) from error

    async def handle_get_note_service(call, note_type):
        """Get a note for an entity or device."""
        target = _note_target(note_type)
        item_id = call.data.get(target["id_field"])
        try:
            validate_target(note_type, item_id)
        except ValueError as error:
            raise ServiceValidationError(str(error)) from error

        raw_note = _notes_data(hass, note_type).get(item_id, "")
        note, _updated_at = _note_text_and_updated(raw_note)
        return {target["id_field"]: item_id, "note": note}

    async def handle_delete_note_service(call, note_type):
        """Delete a note for an entity or device."""
        target = _note_target(note_type)
        item_id = call.data.get(target["id_field"])
        try:
            validate_target(note_type, item_id)
        except ValueError as error:
            raise ServiceValidationError(str(error)) from error

        await _delete_note(hass, note_type, item_id)

    async def handle_list_notes_service(call, note_type):
        """List all notes for a note type."""
        return {"notes": deepcopy(_notes_data(hass, note_type))}

    async def set_note_service(call):
        """Set a note for an entity."""
        await handle_set_note_service(call, "entity")

    async def get_note_service(call):
        """Get a note for an entity."""
        return await handle_get_note_service(call, "entity")

    async def delete_note_service(call):
        """Delete a note for an entity."""
        await handle_delete_note_service(call, "entity")

    async def list_notes_service(call):
        """List all entity notes."""
        return await handle_list_notes_service(call, "entity")

    async def backup_notes_service(call):
        """Backup all notes to a file."""
        snapshot = deepcopy({key: hass.data[DOMAIN].get(key, {}) for key in NOTE_STORE_KEYS})
        backup_path = hass.config.path("entity_notes_backup.json")

        try:
            def write_backup():
                # Preserve any prior backup if legacy data could not be reimported.
                validate_notes(snapshot, manual_backup=True)
                validate_collection_update({}, snapshot)
                atomic_write_json(backup_path, snapshot)

            await hass.async_add_executor_job(write_backup)
            _LOGGER.info("Notes backed up to %s", backup_path)
        except ValueError as error:
            raise HomeAssistantError(
                f"Cannot create a restorable notes backup. {error}. "
                "Use a full Home Assistant backup to preserve all existing data."
            ) from error
        except Exception as e:
            _LOGGER.error("Failed to backup notes: %s", e)
            raise HomeAssistantError(f"Failed to back up notes: {e}") from e

    async def restore_notes_service(call):
        """Restore notes from a backup file."""
        backup_path = hass.config.path("entity_notes_backup.json")

        try:
            def read_snapshot():
                snapshot = read_backup(backup_path)
                validate_collection_update({}, snapshot)
                return snapshot

            backup_data = await hass.async_add_executor_job(read_snapshot)

            def restore(notes):
                for key in NOTE_STORE_KEYS:
                    notes[key].update(backup_data.get(key, {}))

            await _update_notes(hass, restore)
            _LOGGER.info("Notes restored from %s", backup_path)
        except Exception as e:
            _LOGGER.error("Failed to restore notes: %s", e)
            raise HomeAssistantError(f"Failed to restore notes: {e}") from e

    async def set_device_note_service(call):
        """Set a note for a device."""
        await handle_set_note_service(call, "device")

    async def get_device_note_service(call):
        """Get a note for a device."""
        return await handle_get_note_service(call, "device")

    async def delete_device_note_service(call):
        """Delete a note for a device."""
        await handle_delete_note_service(call, "device")

    async def list_device_notes_service(call):
        """List all device notes."""
        return await handle_list_notes_service(call, "device")

    def register(name, handler, fields, *, response=False):
        # HA 2024.12's async_register_admin_service discards return values.
        # Use the same caller check for all actions across supported releases.
        async def admin_action(call):
            user_id = call.context.user_id
            if user_id is not None:
                user = await hass.auth.async_get_user(user_id)
                if user is None:
                    raise UnknownUser(context=call.context)
                if not user.is_admin:
                    raise Unauthorized(context=call.context)
            # Calls without a user ID originate in HA, for example automations.
            data = hass.data.get(DOMAIN)
            if data is None or data.get("unloading"):
                raise HomeAssistantError("Entity Notes is reloading; please retry")
            return await handler(call)

        hass.services.async_register(
            DOMAIN, name, admin_action, schema=vol.Schema(fields),
            supports_response=SupportsResponse.ONLY if response else SupportsResponse.NONE,
        )

    # Runtime schemas enforce required fields for UI, scripts and API callers.
    for note_type, handlers in (
        ("entity", (set_note_service, get_note_service, delete_note_service, list_notes_service)),
        ("device", (set_device_note_service, get_device_note_service, delete_device_note_service, list_device_notes_service)),
    ):
        target = _note_target(note_type)
        def target_validator(value, kind=note_type):
            validate_target(kind, value)
            return value
        target_schema = {vol.Required(target["id_field"]): target_validator}
        suffix = "_device_note" if note_type == "device" else "_note"
        for action, handler in zip(("set", "get", "delete"), handlers[:3]):
            fields = dict(target_schema)
            if action == "set":
                fields[vol.Required("note")] = str
            register(action + suffix, handler, fields, response=action == "get")
        list_service = SERVICE_LIST_DEVICE_NOTES if note_type == "device" else SERVICE_LIST_NOTES
        register(list_service, handlers[3], {}, response=True)
    register(SERVICE_BACKUP_NOTES, backup_notes_service, {})
    register(SERVICE_RESTORE_NOTES, restore_notes_service, {})


def _active_data(hass):
    """HA retains registered HTTP views after an entry is unloaded."""
    data = hass.data.get(DOMAIN)
    if data is None or data.get("unloading"):
        raise web.HTTPServiceUnavailable(reason="Entity Notes unavailable")
    return data


def _admin_request(request, note_type=None):
    """Authenticate before parsing, looking up targets, rendering or changing data."""
    user = request.get(KEY_HASS_USER)
    if user is None:
        raise web.HTTPUnauthorized()
    if not user.is_admin:
        raise web.HTTPForbidden()
    hass = request.app[KEY_HASS]
    config = _active_data(hass)["config"]
    if note_type == "device" and not config.get(CONF_ENABLE_DEVICE_NOTES, True):
        raise web.HTTPForbidden(reason="Device notes are disabled")
    return hass, user


def _private_json(body):
    """Keep private note and settings responses out of HTTP caches."""
    return web.json_response(body, headers={"Cache-Control": "private, no-store"})


class NotesView(HomeAssistantView):
    """Shared API handling for entity and device notes."""

    requires_auth = True
    note_type = None

    def resolve_target(self, request, item_id):
        validate_target(self.note_type, item_id)
        return item_id, {}

    async def _get(self, request, item_id):
        """Get a note."""
        hass, user = _admin_request(request, self.note_type)
        try:
            storage_id, metadata = self.resolve_target(request, item_id)
        except ValueError as error:
            if self.note_type == "device_type":
                return _private_json({"supported": False, "reason": str(error)})
            return web.json_response({"error": str(error)}, status=400)
        raw_note = _notes_data(hass, self.note_type).get(storage_id, "")
        note_text, updated_at = _note_text_and_updated(raw_note)
        if self.note_type == "entity" and request.query.get("include_device_note") == "1":
            metadata = await self._device_fallback(hass, user, item_id, note_text)

        rendered_note = await _render_note(
            hass, note_text, user, **{_note_target(self.note_type)["id_field"]: item_id}
        )

        return _private_json({
            **metadata,
            "note": note_text,
            "rendered_note": rendered_note,
            "updated_at": updated_at,
        })

    async def _post(self, request, item_id):
        """Save a note."""
        hass, user = _admin_request(request, self.note_type)

        try:
            data = await request.clone(client_max_size=MAX_NOTE_REQUEST_BYTES).json()
            note_input = validate_note_payload(data)
            storage_id, metadata = self.resolve_target(request, item_id)
            note, updated_at = await _set_note(
                hass,
                self.note_type,
                storage_id,
                note_input,
                log_changes=False,
            )
            rendered_note = await _render_note(
                hass, note, user, **{_note_target(self.note_type)["id_field"]: item_id}
            )

            return _private_json({
                **metadata,
                "status": "success",
                "note": note,
                "updated_at": updated_at,
                "rendered_note": rendered_note,
            })

        except ValueError as e:
            return web.json_response({"error": str(e)}, status=400)
        except web.HTTPException:
            raise
        except Exception as e:
            _LOGGER.error("Error saving %s note (%s)", self.note_type, type(e).__name__)
            return web.json_response({"error": "Error saving note"}, status=500)

    async def _delete(self, request, item_id):
        """Delete a note."""
        hass, _ = _admin_request(request, self.note_type)

        try:
            storage_id, metadata = self.resolve_target(request, item_id)
            if await _delete_note(hass, self.note_type, storage_id, log_changes=False):
                return web.json_response({"status": "deleted"})
            return web.json_response({"status": "not_found"}, status=404)

        except ValueError as e:
            return web.json_response({"error": str(e)}, status=400)
        except web.HTTPException:
            raise
        except Exception as e:
            _LOGGER.error("Error deleting %s note (%s)", self.note_type, type(e).__name__)
            return web.json_response({"error": "Error deleting note"}, status=500)


class EntityNotesView(NotesView):
    """Handle Entity Notes API requests."""

    url = "/api/entity_notes/{entity_id}"
    name = "api:entity_notes"
    note_type = "entity"

    async def get(self, request, entity_id):
        """Get note for an entity."""
        return await self._get(request, entity_id)

    async def _device_fallback(self, hass, user, entity_id, direct_note):
        """Read a device fallback without changing the direct note or write target."""
        from homeassistant.helpers import device_registry as dr, entity_registry as er

        config = hass.data[DOMAIN]["config"]
        individual_enabled = config.get(CONF_ENABLE_DEVICE_NOTES, DEFAULT_ENABLE_DEVICE_NOTES)
        shared_enabled = config.get(CONF_ENABLE_DEVICE_TYPE_NOTES, DEFAULT_ENABLE_DEVICE_TYPE_NOTES)
        if not config.get(CONF_INHERIT_DEVICE_NOTES, DEFAULT_INHERIT_DEVICE_NOTES) or not (individual_enabled or shared_enabled):
            return {}
        entity = er.async_get(hass).async_get(entity_id)
        if not entity or not entity.device_id:
            return {}
        device = dr.async_get(hass).async_get(entity.device_id)
        if not device:
            return {}
        text = ""
        source = {}
        if individual_enabled:
            text, _ = _note_text_and_updated(_notes_data(hass, "device").get(device.id, ""))
        if not text.strip() and shared_enabled and (type_key := device_type_identity(device)) is not None:
            text, _ = _note_text_and_updated(_notes_data(hass, "device_type").get(type_key, ""))
            source = {"source": "device_type", "manufacturer": device.manufacturer.strip(), "model": device.model.strip()}
        if not text.strip():
            return {}
        if direct_note:
            return {"has_device_fallback": True}
        return {"inherited_device_note": {
            **source,
            "device_id": device.id,
            "device_name": device.name_by_user or device.name or "",
            "rendered_note": await _render_note(hass, text, user, device_id=device.id),
        }}

    async def post(self, request, entity_id):
        """Save note for an entity."""
        return await self._post(request, entity_id)

    async def delete(self, request, entity_id):
        """Delete note for an entity."""
        return await self._delete(request, entity_id)


class DeviceNotesView(NotesView):
    """Handle Device Notes API requests."""

    url = "/api/device_notes/{device_id}"
    name = "api:device_notes"
    note_type = "device"

    async def get(self, request, device_id):
        """Get note for a device."""
        return await self._get(request, device_id)

    async def post(self, request, device_id):
        """Save note for a device."""
        return await self._post(request, device_id)

    async def delete(self, request, device_id):
        """Delete note for a device."""
        return await self._delete(request, device_id)


def device_type_identity(device):
    """Return a stable, unambiguous key without guessing missing metadata."""
    manufacturer = getattr(device, "manufacturer", None)
    model = getattr(device, "model", None)
    if not isinstance(manufacturer, str) or not isinstance(model, str):
        return None
    manufacturer, model = manufacturer.strip(), model.strip()
    if not manufacturer or not model:
        return None
    return json.dumps([manufacturer.casefold(), model.casefold()], ensure_ascii=True, separators=(",", ":"))


class DeviceTypeNotesView(DeviceNotesView):
    """Resolve shared notes on the server from a real device's metadata."""

    url = "/api/device_type_notes/{device_id}"
    name = "api:device_type_notes"
    note_type = "device_type"

    def resolve_target(self, request, item_id):
        from homeassistant.helpers import device_registry as dr

        hass = request.app[KEY_HASS]
        if not hass.data[DOMAIN]["config"].get(CONF_ENABLE_DEVICE_TYPE_NOTES, False):
            raise web.HTTPForbidden(reason="Device-type notes are disabled")
        validate_target("device", item_id)
        registry = dr.async_get(hass)
        device = registry.async_get(item_id)
        if device is None:
            raise web.HTTPNotFound(reason="Device no longer exists")
        key = device_type_identity(device)
        if key is None:
            raise ValueError("Device-type notes require a manufacturer and model")
        expected = request.query.get("type_key")
        if request.method != "GET" and expected != key:
            raise web.HTTPConflict(reason="Device type changed; reopen the editor before saving")
        count = sum(device_type_identity(other) == key for other in registry.devices.values())
        return key, {"type_key": key, "manufacturer": device.manufacturer.strip(),
                     "model": device.model.strip(), "device_count": count}


class EntityNotesRenderView(HomeAssistantView):
    """Handle rendering Jinja2 templates for Live Preview."""

    url = "/api/entity_notes/render"
    name = "api:entity_notes_render"
    requires_auth = True

    async def post(self, request):
        """Render a template."""
        hass, user = _admin_request(request)
        try:
            data = await request.clone(client_max_size=MAX_NOTE_REQUEST_BYTES).json()
            note = validate_note_payload(data)
            if len(note) > hass.data[DOMAIN]["config"][CONF_MAX_NOTE_LENGTH]:
                raise ValueError("Preview exceeds the maximum note length")
            entity_id = data.get("entity_id")
            device_id = data.get("device_id")
            if "entity_id" in data:
                validate_target("entity", entity_id)
            if "device_id" in data:
                validate_target("device", device_id)

            variables = {key: data[key] for key in ("entity_id", "device_id") if key in data}
            return _private_json({"rendered_note": await _render_note(hass, note, user, **variables)})

        except ValueError as e:
            return web.json_response({"error": str(e)}, status=400)
        except web.HTTPException:
            raise
        except Exception as e:
            _LOGGER.error("Error rendering live preview (%s)", type(e).__name__)
            return web.json_response({"error": "Failed to render preview"}, status=500)


class EntityNotesJSView(HomeAssistantView):
    """Public bootstrap script. It must never contain instance-specific data."""

    url = _JS_URL
    name = "api:entity_notes_js"
    requires_auth = False

    async def get(self, request):
        _active_data(request.app[KEY_HASS])
        return web.FileResponse(
            Path(__file__).parent / FRONTEND_JS_PATH,
            headers={"Content-Type": "application/javascript", "Cache-Control": "no-cache"},
        )


class EntityNotesConfigView(HomeAssistantView):
    """Provide editor settings only after Home Assistant authenticates the admin."""

    url = "/api/entity_notes/config"
    name = "api:entity_notes_config"
    requires_auth = True

    def _load_frontend_translations(self):
        """Load frontend strings from files Hassfest does not validate."""
        translations_path = Path(__file__).parent / "frontend_translations"
        translations = {}

        for translation_file in translations_path.glob("*.json"):
            try:
                with open(translation_file, 'r') as f:
                    translation_data = json.load(f)
            except Exception as e:
                _LOGGER.warning(
                    "Could not load Entity Notes translation file %s: %s",
                    translation_file,
                    e,
                )
                continue

            if isinstance(translation_data, dict):
                translations[translation_file.stem] = translation_data

        return translations

    async def get(self, request):
        hass, _ = _admin_request(request)
        data = _active_data(hass)
        if "frontend_translations" not in data:
            data["frontend_translations"] = await hass.async_add_executor_job(
                self._load_frontend_translations
            )
        config = data["config"]
        return _private_json({
            "debug": config.get(CONF_DEBUG_LOGGING, DEFAULT_DEBUG_LOGGING),
            "maxNoteLength": config.get(CONF_MAX_NOTE_LENGTH, DEFAULT_MAX_NOTE_LENGTH),
            "hideButtonsWhenEmpty": config.get(CONF_HIDE_BUTTONS_WHEN_EMPTY, DEFAULT_HIDE_BUTTONS_WHEN_EMPTY),
            "hideButtonsUntilFocus": config.get(CONF_HIDE_BUTTONS_UNTIL_FOCUS, DEFAULT_HIDE_BUTTONS_UNTIL_FOCUS),
            "hideCharCountUntilFocus": config.get(CONF_HIDE_CHAR_COUNT_UNTIL_FOCUS, DEFAULT_HIDE_CHAR_COUNT_UNTIL_FOCUS),
            "enableDeviceTypeNotes": config.get(CONF_ENABLE_DEVICE_TYPE_NOTES, DEFAULT_ENABLE_DEVICE_TYPE_NOTES),
            "enableDeviceNotes": config.get(CONF_ENABLE_DEVICE_NOTES, DEFAULT_ENABLE_DEVICE_NOTES),
            "inheritDeviceNotes": config.get(CONF_INHERIT_DEVICE_NOTES, DEFAULT_INHERIT_DEVICE_NOTES),
            "enableTemplates": config.get(CONF_ENABLE_TEMPLATES, DEFAULT_ENABLE_TEMPLATES),
            "showNoteOnDevicePage": config.get(CONF_SHOW_NOTE_ON_DEVICE_PAGE, DEFAULT_SHOW_NOTE_ON_DEVICE_PAGE),
            "confirmDelete": config.get(CONF_CONFIRM_DELETE, DEFAULT_CONFIRM_DELETE),
            "showMarkdownToolbar": not config.get(CONF_HIDE_MARKDOWN_TOOLBAR, DEFAULT_HIDE_MARKDOWN_TOOLBAR),
            "hideMarkdownPlaceholder": config.get(CONF_HIDE_MARKDOWN_PLACEHOLDER, DEFAULT_HIDE_MARKDOWN_PLACEHOLDER),
            "hidePreviewButton": config.get(CONF_HIDE_PREVIEW_BUTTON, DEFAULT_HIDE_PREVIEW_BUTTON),
            "hideMarkdownHints": config.get(CONF_HIDE_MARKDOWN_HINTS, DEFAULT_HIDE_MARKDOWN_HINTS),
            "emptyNotePlaceholder": config.get(CONF_EMPTY_NOTE_PLACEHOLDER, DEFAULT_EMPTY_NOTE_PLACEHOLDER),
            "hideLastModified": config.get(CONF_HIDE_LAST_MODIFIED, DEFAULT_HIDE_LAST_MODIFIED),
            "excludedEntities": config.get(CONF_EXCLUDED_ENTITIES, DEFAULT_EXCLUDED_ENTITIES),
            "excludedEntityPatterns": [
                pattern.strip() for pattern in config.get(CONF_EXCLUDED_ENTITY_PATTERNS, "").split(",")
                if pattern.strip()
            ],
            "translations": data["frontend_translations"],
        })
