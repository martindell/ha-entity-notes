"""Dashboard notes exercised through real HA platform setup and templates."""
import asyncio
import inspect
import json
from pathlib import Path
import tempfile
from types import MappingProxyType
import unittest
from unittest.mock import AsyncMock, Mock, patch

from homeassistant import loader
from homeassistant.components.frontend import DATA_EXTRA_MODULE_URL, UrlManager
from homeassistant.config_entries import ConfigEntry, ConfigEntries
from homeassistant.exceptions import HomeAssistantError
from homeassistant.core import HomeAssistant
from homeassistant.helpers import device_registry as dr, entity_registry as er, frame
from homeassistant.helpers.template import Template
from homeassistant.setup import async_setup_component
import voluptuous as vol  # HA 2026 installs its compatibility layer at import.

from custom_components.entity_notes import _set_note
from custom_components.entity_notes.config_flow import build_options_schema, normalize_options
from custom_components.entity_notes.const import EVENT_STORAGE_UPDATED, NOTE_STORE_KEYS


class DashboardTestCase(unittest.IsolatedAsyncioTestCase):
    initial_options = {}
    storage_version = 2
    initial_notes = {
        'entity_notes': {'sensor.battery': 'Legacy note'},
        'device_notes': {'device1': {'text': '**Charged**', 'updated_at': 1}},
    }

    async def asyncSetUp(self):
        self.temp = tempfile.TemporaryDirectory()
        root = Path(self.temp.name)
        (root / 'custom_components').symlink_to(Path(__file__).resolve().parents[2] / 'custom_components')
        (root / '.storage').mkdir()
        (root / '.storage/entity_notes.notes').write_text(json.dumps({
            'version': self.storage_version, 'minor_version': 1, 'key': 'entity_notes.notes',
            'data': self.initial_notes,
        }))
        self.hass = HomeAssistant(self.temp.name)
        self.addCleanup(self.temp.cleanup)
        self.addAsyncCleanup(self.hass.async_stop)
        self.hass.config.components.update(("http", "frontend"))
        self.hass.http = Mock()
        loader.async_setup(self.hass)
        self.hass.config_entries = ConfigEntries(self.hass, {})
        await self.hass.config_entries.async_initialize()
        if hasattr(frame, 'async_setup'):
            frame.async_setup(self.hass)
        if hasattr(dr, 'async_setup'):
            dr.async_setup(self.hass)
        await dr.async_load(self.hass)
        await er.async_load(self.hass)
        entry_options = {}
        if "subentries_data" in inspect.signature(ConfigEntry).parameters:
            entry_options["subentries_data"] = []
        self.entry = ConfigEntry(
            version=1, minor_version=1, domain='entity_notes', title='Entity Notes',
            data={}, options=dict(self.initial_options), source='user', unique_id='entity_notes',
            discovery_keys=MappingProxyType({}), **entry_options,
        )
        self.hass.config_entries._entries[self.entry.entry_id] = self.entry
        self.hass.data[DATA_EXTRA_MODULE_URL] = UrlManager(Mock(), [])
        self.assertTrue(await async_setup_component(self.hass, 'entity_notes', {}))
        await self.hass.async_block_till_done()

    async def call(self, service, data=None):
        await self.hass.services.async_call('entity_notes', service, data or {}, blocking=True)
        await self.hass.async_block_till_done()

    def state(self):
        state = self.hass.states.get('sensor.entity_notes')
        self.assertIsNotNone(state)
        return state


class UpgradeFrom380Tests(DashboardTestCase):
    storage_version = 3
    initial_options = {'enable_device_type_notes': True, 'max_note_length': 500}
    initial_notes = {
        **DashboardTestCase.initial_notes,
        'device_type_notes': {'["acme","switch"]': {'text': '{{ 1 + 1 }}', 'updated_at': 180}},
    }

    async def test_upgrade_keeps_v3_data_private_and_preserves_existing_options(self):
        path = Path(self.temp.name) / '.storage/entity_notes.notes'
        for _ in range(2):
            self.assertEqual(self.state().state, '3')
            data = self.hass.data['entity_notes']
            self.assertTrue(data['config']['enable_device_type_notes'])
            self.assertEqual(data['config']['max_note_length'], 500)
            self.assertFalse(data['config']['enable_templates'])
            for key in NOTE_STORE_KEYS:
                self.assertEqual(self.state().attributes[key], {})
                self.assertEqual(data[key], self.initial_notes[key])
            stored = json.loads(path.read_text())
            self.assertEqual(stored['version'], 3)
            self.assertEqual(stored['data'], self.initial_notes)
            self.assertTrue(await self.hass.config_entries.async_reload(self.entry.entry_id))
            await self.hass.async_block_till_done()
        await self.call('set_note', {'entity_id': 'sensor.new', 'note': 'New note'})
        self.assertEqual(self.state().state, '4')
        self.assertEqual(self.state().attributes['entity_notes'], {})
        self.assertEqual(path.stat().st_mode & 0o077, 0)


class PrivateDashboardTests(DashboardTestCase):
    def test_options_default_to_private_and_can_be_cleared(self):
        def options(advanced, current=None):
            values = build_options_schema(current)({
                'display': {}, 'behaviour': {}, 'advanced': advanced,
            })
            return normalize_options(values, current)

        defaults = options({})
        self.assertFalse(defaults['share_dashboard_notes'])
        self.assertFalse(defaults['enable_templates'])
        self.assertEqual(defaults['dashboard_entities'], [])
        existing = options({'dashboard_entities': ['sensor.battery']})
        self.assertEqual(existing['dashboard_entities'], ['sensor.battery'])
        self.assertEqual(options({'dashboard_entities': []}, existing)['dashboard_entities'], [])
        self.assertEqual(options({}, existing)['dashboard_entities'], [])
        with self.assertRaises(vol.Invalid):
            options({'dashboard_entities': ['sensor.*']})

    async def test_upgrade_and_reload_count_notes_without_publishing_text(self):
        # The legacy entry has no sharing options. Its notes must stay private
        # during migration, on subsequent writes and after a full reload.
        self.assertEqual(self.state().state, '2')
        for key in NOTE_STORE_KEYS:
            self.assertEqual(self.state().attributes[key], {})
        await _set_note(self.hass, 'device_type', '["acme","switch"]', 'Shared instructions')
        await self.hass.async_block_till_done()
        self.assertEqual(self.state().state, '3')
        self.assertTrue(await self.hass.config_entries.async_reload(self.entry.entry_id))
        await self.hass.async_block_till_done()
        self.assertEqual(self.state().state, '3')
        for key in NOTE_STORE_KEYS:
            self.assertEqual(self.state().attributes[key], {})
            self.assertEqual(len(self.hass.data['entity_notes'][key]), 1)

    async def test_sharing_scope_can_be_reduced_without_deleting_notes(self):
        registry = er.async_get(self.hass)
        identity = registry.async_get('sensor.entity_notes').unique_id
        await self.call('set_note', {'entity_id': 'sensor.private', 'note': 'Private'})
        await _set_note(self.hass, 'device_type', '["acme","switch"]', 'Shared instructions')

        async def apply_sharing(**options):
            self.hass.config_entries.async_update_entry(self.entry, options=options)
            await self.hass.async_block_till_done()
            self.assertEqual(self.state().state, '4')
            self.assertEqual(registry.async_get('sensor.entity_notes').unique_id, identity)

        await apply_sharing(share_dashboard_notes=True)
        for key in NOTE_STORE_KEYS:
            self.assertTrue(self.state().attributes[key])
        await apply_sharing(share_dashboard_notes=False, dashboard_entities=['sensor.battery'])
        self.assertEqual(self.state().attributes['entity_notes'], {'sensor.battery': 'Legacy note'})
        self.assertEqual(self.state().attributes['device_notes'], {})
        self.assertEqual(self.state().attributes['device_type_notes'], {})
        await self.call('set_note', {'entity_id': 'sensor.battery', 'note': '{{ 1 + 2 }}'})
        self.assertEqual(self.state().attributes['entity_notes'], {'sensor.battery': '{{ 1 + 2 }}'})
        await apply_sharing(dashboard_entities=[])
        for key in NOTE_STORE_KEYS:
            self.assertEqual(self.state().attributes[key], {})
        await apply_sharing(share_dashboard_notes=True)
        self.assertEqual(self.state().attributes['entity_notes']['sensor.private'], 'Private')


class DashboardTests(DashboardTestCase):
    initial_options = {'share_dashboard_notes': True}

    async def test_device_type_sensor_and_migration_backup(self):
        backup = Path(self.temp.name) / '.storage/entity_notes.notes.backup_v2'
        self.assertEqual(json.loads(backup.read_text())['version'], 2)
        await _set_note(self.hass, 'device_type', '["acme","switch"]', 'Pairing instructions')
        await self.hass.async_block_till_done()
        self.assertEqual(self.state().state, '3')
        self.assertEqual(self.state().attributes['device_type_notes'], {'["acme","switch"]': 'Pairing instructions'})
        entry = self.hass.config_entries.async_entries('entity_notes')[0]
        self.assertTrue(await self.hass.config_entries.async_reload(entry.entry_id))
        await self.hass.async_block_till_done()
        self.assertEqual(self.state().attributes['device_type_notes'], {'["acme","switch"]': 'Pairing instructions'})
        self.assertEqual(json.loads(backup.read_text())['version'], 2)

    async def test_initial_attributes_and_literal_template_text(self):
        self.assertEqual(self.state().state, '2')
        self.assertEqual(self.state().attributes['entity_notes'], {'sensor.battery': 'Legacy note'})
        self.assertEqual(self.state().attributes['device_notes'], {'device1': '**Charged**'})
        note = "Battery {{ states('sensor.battery') }}%"
        await self.call('set_note', {'entity_id': 'sensor.battery', 'note': note})
        template = Template("{{ (state_attr('sensor.entity_notes', 'entity_notes') or {}).get('sensor.battery', '') }}", self.hass)
        self.assertEqual(template.async_render(parse_result=False), note)
        missing = Template("{{ (state_attr('sensor.entity_notes', 'entity_notes') or {}).get('sensor.missing', '') }}", self.hass)
        self.assertEqual(missing.async_render(parse_result=False), '')

    async def test_save_delete_clear_restore_and_failed_save(self):
        await self.call('backup_notes')
        old_state = self.state()
        await self.call('set_note', {'entity_id': 'sensor.battery', 'note': 'New text'})
        self.assertEqual(self.state().state, '2')
        self.assertEqual(self.state().attributes['entity_notes']['sensor.battery'], 'New text')
        self.assertEqual(old_state.attributes['entity_notes']['sensor.battery'], 'Legacy note')
        await self.call('delete_device_note', {'device_id': 'device1'})
        self.assertEqual(self.state().state, '1')
        self.assertEqual(self.state().attributes['device_notes'], {})
        await self.call('set_note', {'entity_id': 'sensor.battery', 'note': ''})
        self.assertEqual(self.state().state, '0')
        await self.call('restore_notes')
        self.assertEqual(self.state().state, '2')
        before = self.state()
        store = self.hass.data['entity_notes']['store']
        with patch.object(store, 'async_save', new=AsyncMock(side_effect=OSError('disk full'))):
            with self.assertRaises(OSError):
                await self.call('set_note', {'entity_id': 'sensor.battery', 'note': 'Not saved'})
        await self.hass.async_block_till_done()
        self.assertIs(self.state(), before)

    async def test_registry_rename_removal_and_reload(self):
        registry = er.async_get(self.hass)
        entity = registry.async_get_or_create('sensor', 'test', 'battery', suggested_object_id='battery')
        registry.async_update_entity(entity.entity_id, new_entity_id='sensor.renamed')
        await self.hass.async_block_till_done()
        self.assertEqual(self.state().attributes['entity_notes'], {'sensor.renamed': 'Legacy note'})
        registry.async_remove('sensor.renamed')
        await self.hass.async_block_till_done()
        self.assertEqual(self.state().attributes['entity_notes'], {})
        self.assertEqual(self.state().state, '1')
        self.assertTrue(await self.hass.config_entries.async_reload(self.entry.entry_id))
        await self.hass.async_block_till_done()
        self.assertEqual(self.state().attributes['device_notes']['device1'], '**Charged**')
        self.assertEqual(self.hass.bus.async_listeners().get(EVENT_STORAGE_UPDATED), 1)
        self.assertTrue(await self.hass.config_entries.async_unload(self.entry.entry_id))
        await self.hass.async_block_till_done()
        self.assertNotIn(EVENT_STORAGE_UPDATED, self.hass.bus.async_listeners())
        self.assertEqual(self.state().state, 'unavailable')

    async def test_rename_conflict_keeps_both_records_in_private_store_after_reload(self):
        registry = er.async_get(self.hass)
        entity = registry.async_get_or_create('sensor', 'test', 'battery', suggested_object_id='battery')
        await _set_note(self.hass, 'entity', entity.entity_id, 'Source note')
        await _set_note(self.hass, 'entity', 'sensor.renamed', 'Retained note')
        path = Path(self.temp.name) / '.storage/entity_notes.notes'
        self.assertEqual(path.stat().st_mode & 0o077, 0)
        before = json.loads(path.read_bytes())['data']['entity_notes']
        self.assertEqual(len(before), 2)
        with self.assertLogs('custom_components.entity_notes', level='WARNING') as logs:
            registry.async_update_entity(entity.entity_id, new_entity_id='sensor.renamed')
            await self.hass.async_block_till_done()
        self.assertIn('Note conflict', ' '.join(logs.output))
        self.assertTrue(await self.hass.config_entries.async_reload(self.entry.entry_id))
        await self.hass.async_block_till_done()
        self.assertEqual(self.hass.data['entity_notes']['entity_notes'], before)
        self.assertEqual(json.loads(path.read_bytes())['data']['entity_notes'], before)

    async def test_device_updates_and_registry_removal(self):
        device = dr.async_get(self.hass).async_get_or_create(
            config_entry_id=self.entry.entry_id, identifiers={('entity_notes', 'test-device')},
        )
        er.async_get(self.hass).async_get_or_create(
            'sensor', 'test', 'device-battery', suggested_object_id='device_battery',
            device_id=device.id,
        )
        await self.call('set_device_note', {'device_id': device.id, 'note': 'Charged today'})
        template = Template("{{ (state_attr('sensor.entity_notes', 'device_notes') or {}).get(device_id('sensor.device_battery'), '') }}", self.hass)
        self.assertEqual(template.async_render(parse_result=False), 'Charged today')
        self.assertEqual(self.state().state, '3')
        dr.async_get(self.hass).async_remove_device(device.id)
        await self.hass.async_block_till_done()
        self.assertNotIn(device.id, self.state().attributes['device_notes'])
        self.assertEqual(self.state().state, '2')

    async def test_failed_platform_unload_keeps_sensor_and_services(self):
        with patch.object(self.hass.config_entries, 'async_unload_platforms',
                          new=AsyncMock(return_value=False)):
            self.assertFalse(await self.hass.config_entries.async_unload(self.entry.entry_id))
        self.assertEqual(self.state().state, '2')
        await self.call('set_note', {'entity_id': 'sensor.battery', 'note': 'Still running'})
        self.assertEqual(self.state().attributes['entity_notes']['sensor.battery'], 'Still running')

    async def test_note_attributes_excluded_from_recording(self):
        info = self.hass.states.get('sensor.entity_notes').state_info
        self.assertTrue(set(NOTE_STORE_KEYS) <= info['unrecorded_attributes'])

    async def test_reload_drains_save_and_rejects_queued_and_new_writes(self):
        store = self.hass.data['entity_notes']['store']
        old_data = self.hass.data['entity_notes']
        started, release = asyncio.Event(), asyncio.Event()
        original_write = store._async_write_data

        async def delayed_write(*args, **kwargs):
            started.set()
            await release.wait()
            await original_write(*args, **kwargs)

        async def wait_for_unload():
            while not old_data.get('unloading'):
                await asyncio.sleep(0)

        with patch.object(store, '_async_write_data', delayed_write):
            saving = asyncio.create_task(_set_note(self.hass, 'entity', 'sensor.battery', 'Saved during reload'))
            await asyncio.wait_for(started.wait(), 2)
            queued = asyncio.create_task(_set_note(self.hass, 'entity', 'sensor.queued', 'Must retry'))
            await asyncio.sleep(0)
            reloading = asyncio.create_task(self.hass.config_entries.async_reload(self.entry.entry_id))
            try:
                await asyncio.wait_for(wait_for_unload(), 2)
                self.assertFalse(reloading.done())
                with self.assertRaises(HomeAssistantError):
                    await _set_note(self.hass, 'entity', 'sensor.new', 'Must retry')
            finally:
                release.set()
            await saving
            with self.assertRaises(HomeAssistantError):
                await queued
            self.assertTrue(await asyncio.wait_for(reloading, 2))
        await self.hass.async_block_till_done()
        self.assertEqual(self.state().attributes['entity_notes']['sensor.battery'], 'Saved during reload')
        await self.call('set_note', {'entity_id': 'sensor.other', 'note': 'Unrelated save'})
        disk = json.loads((Path(self.temp.name) / '.storage/entity_notes.notes').read_text())
        self.assertEqual(disk['data']['entity_notes']['sensor.battery']['text'], 'Saved during reload')
        self.assertNotIn('sensor.queued', disk['data']['entity_notes'])
        self.assertNotIn('sensor.new', disk['data']['entity_notes'])

    async def test_excluding_entity_keeps_saved_and_device_notes(self):
        original = self.state().attributes['entity_notes']['sensor.battery']
        device_note = self.state().attributes['device_notes']['device1']
        self.hass.config_entries.async_update_entry(self.entry, options={
            **self.entry.options,
            'excluded_entities': ['sensor.battery'],
            'excluded_entity_patterns': 'sensor.*, camera.*',
        })
        await self.hass.async_block_till_done()
        self.assertEqual(self.hass.data['entity_notes']['config']['excluded_entities'], ['sensor.battery'])
        self.assertEqual(self.hass.data['entity_notes']['config']['excluded_entity_patterns'], 'sensor.*, camera.*')
        self.assertEqual(self.state().attributes['entity_notes']['sensor.battery'], original)
        self.assertEqual(self.state().attributes['device_notes']['device1'], device_note)
        self.hass.config_entries.async_update_entry(self.entry, options={
            **self.entry.options,
            'excluded_entities': [], 'excluded_entity_patterns': '',
        })
        await self.hass.async_block_till_done()
        self.assertEqual(self.hass.data['entity_notes']['config']['excluded_entities'], [])
        self.assertEqual(self.hass.data['entity_notes']['config']['excluded_entity_patterns'], '')
        self.assertEqual(self.state().attributes['entity_notes']['sensor.battery'], original)

    async def test_duplicate_setup_preserves_sensor_identity(self):
        registry = er.async_get(self.hass)
        before = registry.async_get('sensor.entity_notes')
        registry.async_update_entity('sensor.entity_notes', new_entity_id='sensor.my_notes')
        await self.hass.async_block_till_done()
        for source, data in [('user', None), ('import', {})]:
            result = await self.hass.config_entries.flow.async_init(
                'entity_notes', context={'source': source}, data=data,
            )
            self.assertEqual(result['type'], 'abort')
            self.assertEqual(result['reason'], 'already_configured')
        self.assertIs(self.hass.config_entries.async_get_entry(self.entry.entry_id), self.entry)
        self.assertEqual(registry.async_get('sensor.my_notes').unique_id, before.unique_id)
        self.assertIsNotNone(self.hass.states.get('sensor.my_notes'))
        self.assertIsNone(registry.async_get('sensor.entity_notes'))

    async def test_device_cleanup_independent_of_editor_visibility(self):
        for delete_notes in (True, False):
            device = dr.async_get(self.hass).async_get_or_create(
                config_entry_id=self.entry.entry_id,
                identifiers={('entity_notes', f'hidden-editor-{delete_notes}')},
            )
            await self.call('set_device_note', {'device_id': device.id, 'note': 'Hidden editor note'})
            self.hass.config_entries.async_update_entry(self.entry, options={
                **self.entry.options,
                'enable_device_notes': False, 'delete_notes_with_device': delete_notes,
            })
            await self.hass.async_block_till_done()
            dr.async_get(self.hass).async_remove_device(device.id)
            await self.hass.async_block_till_done()
            self.assertEqual(device.id in self.state().attributes['device_notes'], not delete_notes)
