"""Validation and atomic JSON writes, independent of Home Assistant."""
import json
import math
import os
from pathlib import Path
import tempfile

_STORE_KEYS = ("entity_notes", "device_notes", "device_type_notes")
# Allow for JSON escapes (up to six bytes per input byte) and record metadata.
MAX_BACKUP_BYTES = 32 * 1024 * 1024


def validate_notes(data, *, manual_backup=False):
    """Validate legacy string notes and timestamped notes before publishing."""
    if not isinstance(data, dict):
        raise ValueError("Notes must be an object")
    if manual_backup and set(data).difference(_STORE_KEYS):
        raise ValueError("Unknown note collection in backup")
    for key in _STORE_KEYS:
        notes = data.get(key, {})
        if not isinstance(notes, dict):
            raise ValueError(f"{key} must be an object")
        for item_id, note in notes.items():
            if not isinstance(item_id, str) or not item_id:
                raise ValueError("Note IDs must be non-empty strings")
            if isinstance(note, str):
                continue
            if not isinstance(note, dict) or not isinstance(note.get("text"), str):
                raise ValueError(f"Invalid note in {key}")
            if manual_backup and note.keys() - {"text", "updated_at"}:
                raise ValueError(f"Unexpected note field in {key}")
            timestamp = note.get("updated_at")
            if timestamp is not None and (
                isinstance(timestamp, bool) or not isinstance(timestamp, (int, float))
                or (manual_backup and timestamp > 253402300799)  # Last second of 9999 UTC.
                or not math.isfinite(timestamp) or timestamp < 0
            ):
                raise ValueError(f"Invalid timestamp in {key}")


def _unique_object(pairs):
    """Reject ambiguous JSON instead of silently discarding earlier notes."""
    result = {}
    for key, value in pairs:
        if key in result:
            raise ValueError("Duplicate key in notes backup")
        result[key] = value
    return result


def read_backup(path):
    """Bound the read before parsing and support original flat entity backups."""
    with open(path, "rb") as handle:
        contents = handle.read(MAX_BACKUP_BYTES + 1)
    if len(contents) > MAX_BACKUP_BYTES:
        raise ValueError(f"Notes backup exceeds {MAX_BACKUP_BYTES} bytes")
    data = json.loads(contents.decode("utf-8-sig"), object_pairs_hook=_unique_object)
    if not isinstance(data, dict):
        raise ValueError("Backup must be an object")
    if not any(key in data for key in _STORE_KEYS):
        data = {"entity_notes": data}
    validate_notes(data, manual_backup=True)
    return data


def atomic_write_json(path, data):
    """Write and validate a same-directory temporary file before replacement."""
    path = Path(path)
    temporary = None
    try:
        with tempfile.NamedTemporaryFile(mode="w", encoding="utf-8", dir=path.parent,
                                         prefix=f".{path.name}.", delete=False) as handle:
            temporary = Path(handle.name)
            json.dump(data, handle, indent=2, allow_nan=False)
            handle.flush()
            os.fsync(handle.fileno())
        with temporary.open(encoding="utf-8") as handle:
            json.load(handle)
        os.replace(temporary, path)
    finally:
        if temporary is not None:
            temporary.unlink(missing_ok=True)
