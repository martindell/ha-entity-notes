"""Check storage limits and all-or-nothing manual backups with real HA storage."""
import asyncio
import json
from pathlib import Path
import tempfile
import unittest
from unittest.mock import patch

from homeassistant.core import HomeAssistant
from homeassistant.exceptions import HomeAssistantError

from custom_components.entity_notes import (
    EntityNotesStore, _delete_note, _set_note, async_register_services,
    storage_utils, validation,
)
from custom_components.entity_notes.const import DOMAIN, STORAGE_KEY, STORAGE_VERSION


class StorageLimitTests(unittest.IsolatedAsyncioTestCase):
    async def asyncSetUp(self):
        temp = tempfile.TemporaryDirectory()
        self.addCleanup(temp.cleanup)
        self.hass = HomeAssistant(temp.name)
        self.addAsyncCleanup(self.hass.async_stop)
        self.backup = Path(temp.name) / "entity_notes_backup.json"
        self.path = Path(temp.name) / ".storage" / STORAGE_KEY
        self.data = self.hass.data[DOMAIN] = {
            "store": EntityNotesStore(self.hass, STORAGE_VERSION, STORAGE_KEY, private=True),
            "write_lock": asyncio.Lock(),
            "entity_notes": {}, "device_notes": {}, "device_type_notes": {},
            "config": {"max_note_length": 200, "debug_logging": False},
        }
        await async_register_services(self.hass)
        await _set_note(self.hass, "entity", "sensor.a", "A")

    async def call(self, service):
        await self.hass.services.async_call(DOMAIN, service, {}, blocking=True)

    async def test_new_key_limits_allow_cleanup_of_oversized_legacy_ids(self):
        too_long = "d" * (validation.MAX_ID_LENGTH + 1)
        before = self.path.read_bytes()
        for kind, key in (
            ("entity", f"sensor.{too_long}"), ("device", too_long),
            ("device_type", '["maker","' + "x" * validation.MAX_TYPE_KEY_LENGTH + '"]'),
        ):
            with self.subTest(kind=kind), self.assertRaises(ValueError):
                await _set_note(self.hass, kind, key, "B")
        self.assertEqual(self.path.read_bytes(), before)
        await self.call("backup_notes")
        saved_backup = self.backup.read_bytes()
        self.data["device_notes"][too_long] = "Legacy"
        with self.assertRaisesRegex(HomeAssistantError, "full Home Assistant backup"):
            await self.call("backup_notes")
        self.assertEqual(self.backup.read_bytes(), saved_backup)
        await _set_note(self.hass, "entity", "sensor.a", "Edited")
        self.assertEqual(self.data["device_notes"][too_long], "Legacy")
        self.assertTrue(await _delete_note(self.hass, "device", too_long))

    async def test_limits_include_all_kinds_and_count_utf8_bytes(self):
        # "sensor.a" takes eight bytes, "é" takes two.
        with patch.object(validation, "MAX_COLLECTION_BYTES", 10):
            await _set_note(self.hass, "entity", "sensor.a", "é")
            with self.assertRaises(ValueError):
                await _set_note(self.hass, "entity", "sensor.a", "éA")
        with patch.object(validation, "MAX_NOTE_COUNT", 1):
            with self.assertRaises(ValueError):
                await _set_note(self.hass, "device", "other", "B")
        await _set_note(self.hass, "device", "other", "B")
        with patch.object(validation, "MAX_COLLECTION_BYTES", 5):
            with self.assertRaises(ValueError):
                await _set_note(self.hass, "device", "other", "BB")
            await _set_note(self.hass, "entity", "sensor.a", "A")
            self.assertTrue(await _delete_note(self.hass, "device", "other"))

    async def test_malformed_import_and_oversized_merge_preserve_live_and_disk_data(self):
        before = self.path.read_bytes()
        for payload in (
            '{"sensor.a":"B","sensor.a":"C"}',
            '{"entity_notes":{"sensor.a":"B"},"extra":{}}',
            '{"entity_notes":{"sensor.a":{"text":"B","extra":"C"}}}',
            '{"entity_notes":{"sensor.a":{"text":"B","updated_at":true}}}',
            '{"entity_notes":{"sensor.a":"B"},"device_type_notes":{"invalid":"C"}}',
            '{"entity_notes":{"sensor.a":"B","bad-id":"C"}}',
            json.dumps({"sensor.a": "B" * (validation.MAX_STORED_NOTE_LENGTH + 1)}),
        ):
            self.backup.write_text(payload)
            with self.subTest(payload=payload[:80]), self.assertRaises(HomeAssistantError):
                await self.call("restore_notes")
        self.backup.write_text('{"device_notes":{"other":"B"}}')
        with patch.object(storage_utils, "MAX_BACKUP_BYTES", 10), self.assertRaises(HomeAssistantError):
            await self.call("restore_notes")
        with patch.object(validation, "MAX_NOTE_COUNT", 1), self.assertRaises(HomeAssistantError):
            await self.call("restore_notes")
        self.assertEqual(self.path.read_bytes(), before)
        self.assertEqual(self.data["entity_notes"]["sensor.a"]["text"], "A")
        self.assertFalse(self.data["device_notes"])

    async def test_flat_and_current_backups_survive_lower_editor_limit(self):
        original = {"sensor.a": "A" * 10_000}
        self.backup.write_text(json.dumps(original))
        await self.call("restore_notes")
        self.assertEqual(self.data["entity_notes"], original)
        await self.call("backup_notes")
        await _delete_note(self.hass, "entity", "sensor.a")
        await self.call("restore_notes")
        self.assertEqual(self.data["entity_notes"], original)
