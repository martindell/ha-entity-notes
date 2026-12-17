"""Direct note responses and persistence through Home Assistant's Recorder."""
import asyncio
from contextlib import closing
from pathlib import Path
import sqlite3
import tempfile
import unittest
from unittest.mock import Mock

from homeassistant import loader
from homeassistant.components import recorder
from homeassistant.config_entries import ConfigEntries
from homeassistant.core import HomeAssistant, callback
from homeassistant.helpers import device_registry as dr, entity_registry as er
from homeassistant.helpers.recorder import async_initialize_recorder

from custom_components.entity_notes import (
    EntityNotesStore, _delete_note, _set_note, async_register_services,
)
from custom_components.entity_notes.const import DOMAIN, STORAGE_KEY, STORAGE_VERSION

READ_ACTIONS = {
    "entity": ("get_note", "list_notes"),
    "device": ("get_device_note", "list_device_notes"),
}


class PrivacyTests(unittest.IsolatedAsyncioTestCase):
    async def asyncSetUp(self):
        temp = tempfile.TemporaryDirectory()
        self.addCleanup(temp.cleanup)
        self.hass = HomeAssistant(temp.name)
        self.addAsyncCleanup(self.hass.async_stop)
        self.hass.data[DOMAIN] = {
            "store": EntityNotesStore(self.hass, STORAGE_VERSION, STORAGE_KEY, private=True),
            "write_lock": asyncio.Lock(),
            "entity_notes": {}, "device_notes": {}, "device_type_notes": {},
            "config": {"max_note_length": 200, "debug_logging": False},
        }
        await async_register_services(self.hass)

    async def read(self, action, **fields):
        return await self.hass.services.async_call(
            DOMAIN, action, fields, blocking=True, return_response=True,
        )

    async def test_read_actions_reply_only_to_the_caller(self):
        responses = []

        @callback
        def capture(event):
            responses.append(event.event_type)

        for kind in ("entity", "device"):
            for action in ("get", "list"):
                self.hass.bus.async_listen(f"{kind}_notes_{action}_response", capture)

        for kind, target in (("entity", "sensor.battery"), ("device", "device1")):
            with self.subTest(kind=kind):
                get_note, list_notes = READ_ACTIONS[kind]
                fields = {f"{kind}_id": target}
                text = f"Private {kind} text"
                _, timestamp = await _set_note(self.hass, kind, target, text)
                self.assertEqual(
                    await self.read(get_note, **fields),
                    {**fields, "note": text},
                )
                self.assertEqual(
                    await self.read(list_notes),
                    {"notes": {target: {"text": text, "updated_at": timestamp}}},
                )
                await _delete_note(self.hass, kind, target)
                self.assertEqual(await self.read(get_note, **fields), {**fields, "note": ""})
                self.assertEqual(await self.read(list_notes), {"notes": {}})
        await self.hass.async_block_till_done()
        self.assertEqual(responses, [])

    async def test_note_contents_never_reach_recorder_via_integration_events(self):
        hass = self.hass
        hass.http = Mock()
        hass.config.skip_pip = True
        loader.async_setup(hass)
        hass.config_entries = ConfigEntries(hass, {})
        await hass.config_entries.async_initialize()
        if hasattr(dr, "async_setup"):
            dr.async_setup(hass)
        await dr.async_load(hass)
        await er.async_load(hass)
        async_initialize_recorder(hass)
        db = Path(hass.config.path("privacy.db"))
        config = recorder.CONFIG_SCHEMA({
            "recorder": {"db_url": f"sqlite:///{db}", "commit_interval": 0},
        })
        self.assertTrue(await recorder.async_setup(hass, config))
        await hass.async_start()
        instance = recorder.get_instance(hass)
        await hass.async_block_till_done()
        await instance.async_block_till_done()

        changes = []

        @callback
        def capture(event):
            changes.append((event.event_type, dict(event.data)))

        marker = "private-note-marker"
        expected = []
        for kind, field, target in (
            ("entity", "entity_id", "sensor.battery"),
            ("device", "device_id", "device1"),
            ("device_type", "device_id", '["acme","switch"]'),
        ):
            event = f"{kind}_notes_updated"
            hass.bus.async_listen(event, capture)
            # Use the editor's write path. HA's own call_service event can record
            # action inputs, so passing text to set_note would test a different path.
            await _set_note(hass, kind, target, f"{marker}-{kind}")
            if kind in READ_ACTIONS:
                get_note, list_notes = READ_ACTIONS[kind]
                await self.read(get_note, **{field: target})
                await self.read(list_notes)
            self.assertTrue(await _delete_note(hass, kind, target))
            expected.extend([(event, {field: target})] * 2)
        await hass.async_block_till_done()
        await instance.async_block_till_done()
        self.assertEqual(changes, expected)

        # Check that all six events actually reached SQLite, so an inactive
        # Recorder cannot make the absence-of-text assertion pass by accident.
        with closing(sqlite3.connect(db)) as connection:
            rows = connection.execute(
                "SELECT t.event_type FROM events e JOIN event_types t "
                "ON t.event_type_id = e.event_type_id WHERE t.event_type IN (?, ?, ?)",
                ("entity_notes_updated", "device_notes_updated", "device_type_notes_updated"),
            ).fetchall()
            self.assertCountEqual([row[0] for row in rows], [event for event, _ in expected])
            self.assertIsNone(connection.execute(
                "SELECT 1 FROM event_data WHERE instr(shared_data, ?) LIMIT 1", (marker,),
            ).fetchone())
