"""Constants for Entity Notes component."""

DOMAIN = "entity_notes"

STORAGE_VERSION = 3
STORAGE_KEY = "entity_notes.notes"
MAX_NOTE_LENGTH = 200

# Configuration keys
CONF_DEBUG_LOGGING = "debug_logging"
CONF_MAX_NOTE_LENGTH = "max_note_length"
CONF_AUTO_BACKUP = "auto_backup"
CONF_HIDE_BUTTONS_WHEN_EMPTY = "hide_buttons_when_empty"
CONF_HIDE_BUTTONS_UNTIL_FOCUS = "hide_buttons_until_focus"  # NEW
CONF_HIDE_CHAR_COUNT_UNTIL_FOCUS = "hide_char_count_until_focus"
CONF_DELETE_NOTES_WITH_ENTITY = "delete_notes_with_entity"
CONF_DELETE_NOTES_WITH_DEVICE = "delete_notes_with_device"
CONF_ENABLE_DEVICE_TYPE_NOTES = "enable_device_type_notes"
CONF_ENABLE_DEVICE_NOTES = "enable_device_notes"
CONF_INHERIT_DEVICE_NOTES = "inherit_device_notes"
CONF_SHOW_NOTE_ON_DEVICE_PAGE = "show_note_on_device_page"
CONF_SHARE_DASHBOARD_NOTES = "share_dashboard_notes"
CONF_DASHBOARD_ENTITIES = "dashboard_entities"
CONF_ENABLE_TEMPLATES = "enable_templates"
CONF_SHOW_MARKDOWN_TOOLBAR = "show_markdown_toolbar"
CONF_HIDE_MARKDOWN_TOOLBAR = "hide_markdown_toolbar"
CONF_HIDE_MARKDOWN_PLACEHOLDER = "hide_markdown_placeholder"
CONF_CONFIRM_DELETE = "confirm_delete"
CONF_HIDE_PREVIEW_BUTTON = "hide_preview_button"
CONF_HIDE_MARKDOWN_HINTS = "hide_markdown_hints"
CONF_EMPTY_NOTE_PLACEHOLDER = "empty_note_placeholder"
CONF_HIDE_LAST_MODIFIED = "hide_last_modified"
CONF_EXCLUDED_ENTITIES = "excluded_entities"
CONF_EXCLUDED_ENTITY_PATTERNS = "excluded_entity_patterns"

# Events
EVENT_NOTES_UPDATED = "entity_notes_updated"
EVENT_DEVICE_NOTES_UPDATED = "device_notes_updated"

# Services - Entity
SERVICE_SET_NOTE = "set_note"
SERVICE_GET_NOTE = "get_note"
SERVICE_DELETE_NOTE = "delete_note"
SERVICE_LIST_NOTES = "list_notes"
SERVICE_BACKUP_NOTES = "backup_notes"
SERVICE_RESTORE_NOTES = "restore_notes"

# Services - Device
SERVICE_SET_DEVICE_NOTE = "set_device_note"
SERVICE_GET_DEVICE_NOTE = "get_device_note"
SERVICE_DELETE_DEVICE_NOTE = "delete_device_note"
SERVICE_LIST_DEVICE_NOTES = "list_device_notes"

# Default configuration values
DEFAULT_DEBUG_LOGGING = False
DEFAULT_MAX_NOTE_LENGTH = 200
DEFAULT_AUTO_BACKUP = True
DEFAULT_HIDE_BUTTONS_WHEN_EMPTY = True
DEFAULT_HIDE_BUTTONS_UNTIL_FOCUS = False  # NEW - maintain backward compatibility
DEFAULT_HIDE_CHAR_COUNT_UNTIL_FOCUS = False
DEFAULT_DELETE_NOTES_WITH_ENTITY = True
DEFAULT_DELETE_NOTES_WITH_DEVICE = True
DEFAULT_ENABLE_DEVICE_TYPE_NOTES = False
DEFAULT_ENABLE_DEVICE_NOTES = True
DEFAULT_INHERIT_DEVICE_NOTES = False
DEFAULT_SHOW_NOTE_ON_DEVICE_PAGE = True
DEFAULT_SHARE_DASHBOARD_NOTES = False
DEFAULT_DASHBOARD_ENTITIES = []
DEFAULT_ENABLE_TEMPLATES = False
DEFAULT_SHOW_MARKDOWN_TOOLBAR = True
DEFAULT_HIDE_MARKDOWN_TOOLBAR = False
DEFAULT_HIDE_MARKDOWN_PLACEHOLDER = False
DEFAULT_CONFIRM_DELETE = True
DEFAULT_HIDE_PREVIEW_BUTTON = False
DEFAULT_HIDE_MARKDOWN_HINTS = False
DEFAULT_EMPTY_NOTE_PLACEHOLDER = ""
DEFAULT_HIDE_LAST_MODIFIED = False
DEFAULT_EXCLUDED_ENTITIES = []
DEFAULT_EXCLUDED_ENTITY_PATTERNS = ""

# File paths
FRONTEND_JS_PATH = "entity-notes.js"

# Fired without note contents after any successful storage mutation.
EVENT_STORAGE_UPDATED = f"{DOMAIN}_storage_updated"

NOTE_STORE_KEYS = ("entity_notes", "device_notes", "device_type_notes")
