"""Strict input validation shared by REST and service handlers."""
from collections.abc import Mapping
import json
import re

MAX_ID_LENGTH = 255
# Two JSON-encoded fields, including any Unicode escapes.
MAX_TYPE_KEY_LENGTH = 4096
MAX_NOTE_COUNT = 10_000
MAX_COLLECTION_BYTES = 4 * 1024 * 1024
MAX_STORED_NOTE_LENGTH = 10_000  # Maximum supported setting, even after a user lowers it.
# Allow twelve JSON bytes per code point (a fully escaped surrogate pair)
# plus room for request metadata.
MAX_NOTE_REQUEST_BYTES = 128 * 1024


def validate_target(note_type, item_id):
    """Reject missing, non-string and malformed identifiers without coercion."""
    if not isinstance(item_id, str) or not item_id.strip() or item_id != item_id.strip():
        raise ValueError(f"{note_type}_id must be a non-empty string")
    if note_type == "entity" and not re.fullmatch(r"[a-z0-9_]+\.[a-z0-9_]+", item_id):
        raise ValueError("entity_id must have the form domain.object_id")


def validate_note_payload(data):
    """Require an explicit string; an explicit empty string still clears a note."""
    if not isinstance(data, Mapping):
        raise ValueError("Request body must be an object")
    if "note" not in data or not isinstance(data["note"], str):
        raise ValueError("note is required and must be a string")
    if "user_name" in data and not isinstance(data["user_name"], str):
        raise ValueError("user_name must be a string")
    return data["note"]


def _validate_new_key(kind, item_id):
    """Bound new keys without preventing access to retained legacy notes."""
    limit = MAX_TYPE_KEY_LENGTH if kind == "device_type" else MAX_ID_LENGTH
    if len(item_id) > limit:
        raise ValueError(f"Note ID exceeds the maximum length of {limit} characters")
    validate_target(kind, item_id)
    if not item_id.isprintable():
        raise ValueError("Note IDs must be printable")
    if kind != "device_type":
        return
    try:
        pair = json.loads(item_id)
    except (ValueError, RecursionError) as error:
        raise ValueError("Invalid device-type note key") from error
    if (
        not isinstance(pair, list)
        or len(pair) != 2
        or not all(isinstance(part, str) and part.strip() for part in pair)
        or json.dumps([part.strip().casefold() for part in pair], separators=(",", ":")) != item_id
    ):
        raise ValueError("Invalid device-type note key")


def _payload_size(collection):
    """Count actual UTF-8 payload bytes, independent of indentation and escaping."""
    return sum(
        len(item_id.encode()) + len((note if isinstance(note, str) else note["text"]).encode())
        for notes in collection.values()
        for item_id, note in notes.items()
    )


def validate_collection_update(previous, proposed):
    """Bound growth after merging under the write lock. Always allow reductions."""
    current = {key: previous.get(key, {}) for key in proposed}
    count = sum(map(len, proposed.values()))
    if count > MAX_NOTE_COUNT and count > sum(map(len, current.values())):
        raise ValueError(f"Maximum collection size is {MAX_NOTE_COUNT} notes")
    for key, notes in proposed.items():
        old = current[key]
        for item_id, note in notes.items():
            if item_id not in old:
                _validate_new_key(key.removesuffix("_notes"), item_id)
            elif old[item_id] == note:
                continue
            text = note if isinstance(note, str) else note["text"]
            if len(text) > MAX_STORED_NOTE_LENGTH:
                raise ValueError(f"Stored note exceeds {MAX_STORED_NOTE_LENGTH} characters")
    size = _payload_size(proposed)
    if size > MAX_COLLECTION_BYTES and size > _payload_size(current):
        raise ValueError(f"Note IDs and text exceed {MAX_COLLECTION_BYTES} bytes")
