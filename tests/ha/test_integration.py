"""Exercise the integration with real HA services, storage and HTTP responses."""
import asyncio
import json
import logging
from pathlib import Path
from types import SimpleNamespace
import tempfile
import unittest
from unittest.mock import AsyncMock, Mock, PropertyMock, patch

from homeassistant.components.http import KEY_HASS
from homeassistant.core import HomeAssistant
import voluptuous as vol
from homeassistant.exceptions import HomeAssistantError
from homeassistant.helpers.storage import Store
from homeassistant.util.file import WriteError

from custom_components.entity_notes import (
    EntityNotesStore, EntityNotesView, DeviceNotesView, EntityNotesRenderView,
    EntityNotesConfigView,
    async_register_services,
)
import custom_components.entity_notes as integration
from custom_components.entity_notes.config_flow import (
    build_options_schema, normalize_options, validate_options, EntityNotesOptionsFlow,
)

class IntegrationTests(unittest.IsolatedAsyncioTestCase):
    async def asyncSetUp(self):
        self.temp = tempfile.TemporaryDirectory()
        self.hass = HomeAssistant(self.temp.name)
        self.store = EntityNotesStore(self.hass, 2, 'entity_notes.notes')
        self.hass.data['entity_notes'] = {
            'store': self.store, 'write_lock': asyncio.Lock(),
            'entity_notes': {'sensor.test': 'original'}, 'device_notes': {'device1': 'original'},
            'config': {'max_note_length': 200, 'debug_logging': False},
        }
        await async_register_services(self.hass)

    async def asyncTearDown(self):
        await self.hass.async_stop()
        self.temp.cleanup()

    async def call(self, name, data=None):
        await self.hass.services.async_call('entity_notes', name, data or {}, blocking=True)

    def request(self, data):
        class Request(dict):
            app = {KEY_HASS: self.hass}
            def clone(self, *, client_max_size):
                return self

            async def json(self):
                return data
        return Request(hass_user=SimpleNamespace(is_admin=True, name="Admin"))

    async def test_config_schema_builds_on_supported_ha(self):
        schema = build_options_schema()
        values = schema({'display': {}, 'behaviour': {}, 'advanced': {}})
        self.assertEqual(values['advanced']['max_note_length'], 200)
        self.assertEqual(values['display']['excluded_entities'], [])
        self.assertNotIn('excluded_entity_patterns', values['display'])
        self.assertEqual(normalize_options(values)['excluded_entity_patterns'], '')

    async def test_max_note_length_option_accepts_10000_and_rejects_more(self):
        schema = build_options_schema()
        options = {"display": {}, "behaviour": {}, "advanced": {"max_note_length": 10_000}}
        self.assertEqual(normalize_options(schema(options))["max_note_length"], 10_000)
        self.assertEqual(validate_options(options), {})
        options["advanced"]["max_note_length"] = 10_001
        with self.assertRaises(vol.Invalid):
            schema(options)
        self.assertEqual(validate_options(options), {"max_note_length": "invalid_max_length"})

    async def test_excluded_entities_options_roundtrip_and_clear(self):
        selected = ['camera.front_door', 'climate.office']
        schema = build_options_schema()
        entered = schema({'display': {'excluded_entities': selected},
                          'behaviour': {}, 'advanced': {}})
        saved = normalize_options(entered)
        self.assertEqual(saved['excluded_entities'], selected)
        with patch.object(EntityNotesOptionsFlow, 'config_entry', new_callable=PropertyMock) as entry:
            entry.return_value = type('Entry', (), {'options': {}})()
            result = await EntityNotesOptionsFlow().async_step_init(entered)
        self.assertEqual(result['data']['excluded_entities'], selected)
        self.assertEqual(build_options_schema(saved)({
            'display': {}, 'behaviour': {}, 'advanced': {}
        })['display']['excluded_entities'], selected)
        cleared = build_options_schema(saved)({
            'display': {'excluded_entities': []}, 'behaviour': {}, 'advanced': {}
        })
        self.assertEqual(normalize_options(cleared, saved)['excluded_entities'], [])
        with self.assertRaises(vol.Invalid):
            schema({'display': {'excluded_entities': ['not_an_entity']},
                    'behaviour': {}, 'advanced': {}})

    async def test_frontend_receives_exclusions_without_changing_notes(self):
        self.hass.data['entity_notes']['config']['excluded_entities'] = ['camera.front_door']
        self.hass.data['entity_notes']['config']['excluded_entity_patterns'] = ' camera.*,  *.*_ble, '
        response = await EntityNotesConfigView().get(self.request({}))
        self.assertEqual(response.status, 200)
        settings = json.loads(response.body)
        self.assertEqual(settings["excludedEntities"], ["camera.front_door"])
        self.assertEqual(settings["excludedEntityPatterns"], ["camera.*", "*.*_ble"])
        self.assertIn("en", settings["translations"])
        self.assertNotIn("original", response.text)
        self.assertEqual(self.hass.data['entity_notes']['entity_notes']['sensor.test'], 'original')

    async def test_wildcard_pattern_options_can_be_changed_and_cleared(self):
        existing = {'excluded_entities': ['sensor.saved'],
                    'excluded_entity_patterns': 'camera.*, *.*_ble'}
        schema = build_options_schema(existing)
        display_fields = next(value.schema.schema for key, value in schema.schema.items()
                              if key.schema == 'display')
        pattern_field = next(key for key in display_fields
                             if key.schema == 'excluded_entity_patterns')
        self.assertIs(pattern_field.default, vol.UNDEFINED)
        self.assertEqual(pattern_field.description['suggested_value'],
                         'camera.*, *.*_ble')
        # Home Assistant's optional text input submits an emptied value as an
        # omitted key. A schema default must not restore the old pattern.
        cleared = schema({'display': {}, 'behaviour': {}, 'advanced': {}})
        self.assertNotIn('excluded_entity_patterns', cleared['display'])
        saved = normalize_options(cleared, existing)
        self.assertEqual(saved['excluded_entity_patterns'], '')
        self.assertEqual(saved['excluded_entities'], ['sensor.saved'])
        explicit_empty = schema({'display': {'excluded_entity_patterns': ''},
                                 'behaviour': {}, 'advanced': {}})
        self.assertEqual(normalize_options(explicit_empty, existing)['excluded_entity_patterns'], '')
        unchanged = schema({'display': {'excluded_entity_patterns': 'camera.*, *.*_ble'},
                            'behaviour': {}, 'advanced': {}})
        self.assertEqual(normalize_options(unchanged, existing)['excluded_entity_patterns'],
                         'camera.*, *.*_ble')
        replaced = schema({'display': {'excluded_entity_patterns': 'sensor.*'},
                           'behaviour': {}, 'advanced': {}})
        self.assertEqual(normalize_options(replaced, existing)['excluded_entity_patterns'],
                         'sensor.*')
        with self.assertRaises(vol.Invalid):
            schema({'display': {'excluded_entity_patterns': 'a' * 2001},
                    'behaviour': {}, 'advanced': {}})

    async def test_store_roundtrip(self):
        await self.store.async_save({'entity_notes': {'sensor.test': 'saved'}, 'device_notes': {}})
        disk = json.loads((Path(self.temp.name) / '.storage/entity_notes.notes').read_text())
        self.assertEqual(disk['data']['entity_notes']['sensor.test'], 'saved')

    async def test_real_store_surfaces_write_error(self):
        with patch.object(Store, '_async_write_data', new=AsyncMock(side_effect=WriteError('disk full'))):
            with self.assertRaises(WriteError):
                await self.store.async_save({'entity_notes': {}, 'device_notes': {}})

    async def test_service_schemas_reject_missing_or_invalid_fields(self):
        for suffix, field, item_id in [('_note', 'entity_id', 'sensor.test'), ('_device_note', 'device_id', 'device1')]:
            for payload in [{field: item_id}, {field: item_id, 'note': None}, {field: item_id, 'note': 0}, {'note': 'text'}, {field: [], 'note': 'text'}]:
                with self.subTest(payload=payload), self.assertRaises((vol.Invalid, HomeAssistantError)):
                    await self.call('set' + suffix, payload)
            for action in ('get', 'delete'):
                with self.assertRaises((vol.Invalid, HomeAssistantError)):
                    await self.call(action + suffix, {})
        self.assertEqual(self.hass.data['entity_notes']['entity_notes']['sensor.test'], 'original')
        self.assertEqual(self.hass.data['entity_notes']['device_notes']['device1'], 'original')

    async def test_rest_rejects_malformed_payload_without_mutation(self):
        for view, item_id in [(EntityNotesView(), 'sensor.test'), (DeviceNotesView(), 'device1')]:
            for payload in [{}, [], None, 'text', {'note': None}, {'note': False}, {'note': 123}, {'note': []}, {'note': 'changed', 'user_name': []}]:
                with self.subTest(payload=payload):
                    response = await view._post(self.request(payload), item_id)
                    self.assertEqual(response.status, 400)
        self.assertEqual(self.hass.data['entity_notes']['entity_notes']['sensor.test'], 'original')
        self.assertEqual(self.hass.data['entity_notes']['device_notes']['device1'], 'original')

    async def test_explicit_empty_note_still_clears(self):
        response = await EntityNotesView()._post(self.request({'note': ''}), 'sensor.test')
        self.assertEqual(response.status, 200)
        self.assertNotIn('sensor.test', self.hass.data['entity_notes']['entity_notes'])
        await self.call('set_device_note', {'device_id': 'device1', 'note': ''})
        self.assertNotIn('device1', self.hass.data['entity_notes']['device_notes'])

    async def test_preview_rejects_invalid_body(self):
        for payload in [None, [], {}, {'note': 4}, {'note': 'x'*201}, {'note': 'text', 'entity_id': []}]:
            response = await EntityNotesRenderView().post(self.request(payload))
            self.assertEqual(response.status, 400)

    async def test_missing_and_malformed_restore_raise(self):
        with self.assertRaises(HomeAssistantError):
            await self.call('restore_notes')
        path = Path(self.temp.name) / 'entity_notes_backup.json'
        path.write_text('{bad JSON')
        with self.assertRaises(HomeAssistantError):
            await self.call('restore_notes')
        path.write_text(json.dumps({'entity_notes': {'sensor.test': 'changed'}, 'device_notes': {'bad': 42}}))
        with self.assertRaises(HomeAssistantError):
            await self.call('restore_notes')
        self.assertEqual(self.hass.data['entity_notes']['entity_notes']['sensor.test'], 'original')

    async def test_backup_write_failure_raises(self):
        with patch('custom_components.entity_notes.atomic_write_json', side_effect=OSError('disk full')):
            with self.assertRaises(HomeAssistantError):
                await self.call('backup_notes')

    async def test_backup_restore_roundtrip(self):
        await self.call('backup_notes')
        await self.call('set_note', {'entity_id': 'sensor.test', 'note': 'changed'})
        await self.call('restore_notes')
        self.assertEqual(self.hass.data['entity_notes']['entity_notes']['sensor.test'], 'original')

    async def test_restore_disk_failure_preserves_live_notes(self):
        path = Path(self.temp.name) / 'entity_notes_backup.json'
        path.write_text(json.dumps({'sensor.test': 'restored'}))
        with patch.object(Store, '_async_write_data', new=AsyncMock(side_effect=WriteError('disk full'))):
            with self.assertRaises(HomeAssistantError):
                await self.call('restore_notes')
        self.assertEqual(self.hass.data['entity_notes']['entity_notes']['sensor.test'], 'original')

    async def test_rest_rejects_invalid_target(self):
        for method in ('_get', '_post', '_delete'):
            for item_id in ('invalid', '', 'sensor.test/other'):
                response = await getattr(EntityNotesView(), method)(self.request({'note': 'changed'}), item_id)
                self.assertEqual(response.status, 400)
        self.assertEqual(self.hass.data['entity_notes']['entity_notes']['sensor.test'], 'original')

    async def test_device_preferences_survive_options_save(self):
        existing = {'enable_device_notes': False, 'delete_notes_with_device': False,
                    'show_note_on_device_page': False, 'inherit_device_notes': True}
        form_data = build_options_schema(existing)({'display': {'hide_last_modified': True},
                                                   'behaviour': {}, 'advanced': {}})
        with patch.object(EntityNotesOptionsFlow, 'config_entry', new_callable=PropertyMock) as entry:
            entry.return_value = type('Entry', (), {'options': existing})()
            result = await EntityNotesOptionsFlow().async_step_init(form_data)
        self.assertFalse(result['data']['enable_device_notes'])
        self.assertFalse(result['data']['delete_notes_with_device'])
        self.assertFalse(result['data']['show_note_on_device_page'])
        self.assertTrue(result['data']['inherit_device_notes'])
        self.assertTrue(result['data']['hide_last_modified'])

    async def test_device_preferences_defaults_and_explicit_changes(self):
        existing = {'enable_device_notes': False, 'delete_notes_with_device': False,
                    'show_note_on_device_page': False}
        preserved = normalize_options({'display': {}, 'behaviour': {}, 'advanced': {}}, existing)
        self.assertFalse(preserved['enable_device_notes'])
        self.assertFalse(preserved['delete_notes_with_device'])
        self.assertFalse(preserved['show_note_on_device_page'])
        changed = normalize_options({'advanced': {'enable_device_notes': True,
                                                  'show_note_on_device_page': True},
                                     'behaviour': {'delete_notes_with_device': True}}, existing)
        self.assertTrue(changed['enable_device_notes'])
        self.assertTrue(changed['delete_notes_with_device'])
        self.assertTrue(changed['show_note_on_device_page'])
        fresh = normalize_options({})
        self.assertTrue(fresh['enable_device_notes'])
        self.assertTrue(fresh['delete_notes_with_device'])
        self.assertTrue(fresh['show_note_on_device_page'])
        self.assertFalse(fresh['inherit_device_notes'])

    async def test_debug_toggle_restores_previous_level(self):
        logger = logging.getLogger('entity_notes_test_debug')
        for initial in (logging.NOTSET, logging.WARNING, logging.DEBUG):
            logger.setLevel(initial)
            with patch.object(integration, '_LOGGER', logger), patch.object(integration, '_DEBUG_PREVIOUS_LEVEL', None):
                integration._configure_debug_logging(True)
                integration._configure_debug_logging(True)
                self.assertEqual(logger.level, logging.DEBUG)
                integration._configure_debug_logging(False)
                self.assertEqual(logger.level, initial)
                integration._configure_debug_logging(False)
                self.assertEqual(logger.level, initial)

    async def test_debug_toggle_respects_new_external_level(self):
        logger = logging.getLogger('entity_notes_test_external')
        logger.setLevel(logging.WARNING)
        with patch.object(integration, '_LOGGER', logger), patch.object(integration, '_DEBUG_PREVIOUS_LEVEL', None):
            integration._configure_debug_logging(True)
            logger.setLevel(logging.ERROR)
            integration._configure_debug_logging(False)
            self.assertEqual(logger.level, logging.ERROR)

    async def test_unload_restores_logger_level(self):
        logger = logging.getLogger('entity_notes_test_unload')
        logger.setLevel(logging.WARNING)
        with patch.object(integration, '_LOGGER', logger), patch.object(integration, '_DEBUG_PREVIOUS_LEVEL', None):
            integration._configure_debug_logging(True)
            with patch.object(self.hass, 'config_entries', Mock(async_unload_platforms=AsyncMock(return_value=True))):
                self.assertTrue(await integration.async_unload_entry(self.hass, None))
            self.assertEqual(logger.level, logging.WARNING)
