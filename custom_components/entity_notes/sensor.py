"""Expose saved notes to dashboard templates."""
from homeassistant.components.sensor import SensorEntity
from homeassistant.core import callback

from . import _note_text_and_updated
from .const import (
    CONF_DASHBOARD_ENTITIES,
    CONF_SHARE_DASHBOARD_NOTES,
    DOMAIN,
    EVENT_STORAGE_UPDATED,
    NOTE_STORE_KEYS,
)


async def async_setup_entry(hass, entry, async_add_entities):
    """Add one sensor counting all notes."""
    async_add_entities([EntityNotesSensor(entry)])


class EntityNotesSensor(SensorEntity):
    """Count all notes and publish only explicitly shared text."""

    _attr_name = "Entity Notes"
    _attr_icon = "mdi:note-text"
    _attr_should_poll = False
    _unrecorded_attributes = frozenset(NOTE_STORE_KEYS)

    def __init__(self, entry):
        self._attr_unique_id = f"{entry.entry_id}_notes"

    @property
    def native_value(self):
        """Return the total regardless of the dashboard sharing settings."""
        data = self.hass.data[DOMAIN]
        return sum(len(data.get(key, {})) for key in NOTE_STORE_KEYS)

    @property
    def extra_state_attributes(self):
        """Anyone with sensor access can read every value returned here."""
        data = self.hass.data[DOMAIN]
        config = data["config"]
        if config.get(CONF_SHARE_DASHBOARD_NOTES) is not True:
            shared = {key: {} for key in NOTE_STORE_KEYS}
            notes = data["entity_notes"]
            for entity_id in config.get(CONF_DASHBOARD_ENTITIES, ()):
                if entity_id in notes:
                    shared["entity_notes"][entity_id] = _note_text_and_updated(notes[entity_id])[0]
            return shared

        return {
            key: {item_id: _note_text_and_updated(note)[0]
                  for item_id, note in data.get(key, {}).items()}
            for key in NOTE_STORE_KEYS
        }

    async def async_added_to_hass(self):
        """Refresh only after persisted notes change; unsubscribe on removal."""
        await super().async_added_to_hass()

        @callback
        def notes_updated(event):
            self.async_write_ha_state()

        self.async_on_remove(
            self.hass.bus.async_listen(EVENT_STORAGE_UPDATED, notes_updated)
        )
