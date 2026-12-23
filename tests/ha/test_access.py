"""Exercise the registered routes and actions with synthetic HA users."""
from copy import deepcopy
import json
from pathlib import Path
from unittest.mock import AsyncMock, Mock, patch

from aiohttp import web
from aiohttp.test_utils import TestClient, TestServer, make_mocked_request
from homeassistant.auth.models import User
from homeassistant.components.frontend import DATA_EXTRA_MODULE_URL
from homeassistant.components.http import KEY_HASS
from homeassistant.core import Context
from homeassistant.exceptions import Unauthorized, UnknownUser
from homeassistant.helpers.http import KEY_AUTHENTICATED

from custom_components.entity_notes import EntityNotesJSView
from custom_components.entity_notes.const import DOMAIN, NOTE_STORE_KEYS, STORAGE_KEY
from custom_components.entity_notes.validation import MAX_NOTE_REQUEST_BYTES, MAX_STORED_NOTE_LENGTH
from test_sensor import DashboardTestCase


class AccessTests(DashboardTestCase):
    initial_options = {"excluded_entities": ["camera.private_room"],
                       "empty_note_placeholder": "Private placeholder"}

    async def asyncSetUp(self):
        await super().asyncSetUp()
        self.admin = User("Administrator", Mock(), is_active=True, is_owner=True)
        self.member = User("Member", Mock(), is_active=True)
        users = {user.id: user for user in (self.admin, self.member)}
        self.hass.auth = Mock(async_get_user=AsyncMock(side_effect=users.get))
        self.app = web.Application()
        self.app[KEY_HASS] = self.hass
        for args in self.hass.http.register_view.call_args_list:
            view = args.args[0]
            view.register(self.hass, self.app, self.app.router)
        self.target = "/api/entity_notes/sensor.battery"

    async def request(self, method, path, user=None, payload=None):
        req = make_mocked_request(method, path, app=self.app)
        match = await self.app.router.resolve(req)
        match.add_app(self.app)
        req._match_info = match
        if user:
            req[KEY_AUTHENTICATED] = True
            req["hass_user"] = user
        req.json = AsyncMock(return_value=payload)
        req.clone = Mock(return_value=req)
        try:
            return await match.handler(req)
        except web.HTTPException as error:
            if error.status in (401, 403):
                req.clone.assert_not_called()
                req.json.assert_not_awaited()
            return error

    async def action(self, name, fields, user_id):
        return await self.hass.services.async_call(
            DOMAIN, name, fields, blocking=True, context=Context(user_id=user_id),
            return_response=name.startswith(("get_", "list_")),
        )

    def snapshot(self):
        data = self.hass.data[DOMAIN]
        return (deepcopy({key: data[key] for key in NOTE_STORE_KEYS}),
                (Path(self.temp.name) / ".storage" / STORAGE_KEY).read_bytes(),
                self.state().last_updated)

    async def test_all_private_routes_reject_anonymous_and_non_admin_users(self):
        before = self.snapshot()
        routes = [("GET", "/api/entity_notes/config"), ("POST", "/api/entity_notes/render")]
        for path in ("/api/entity_notes/{entity_id}", "/api/device_notes/{device_id}",
                     "/api/device_type_notes/{device_id}"):
            routes.extend((method, path) for method in ("GET", "POST", "DELETE"))
        # A new method or path must have an access test. Only the static JS is public.
        self.assertCountEqual(
            [(r.method, r.resource.canonical) for r in self.app.router.routes()],
            [*routes, ("GET", "/api/entity_notes/entity-notes.js")],
        )
        with patch("custom_components.entity_notes._render_note") as render:
            for method, pattern in routes:
                path = pattern.format(entity_id="sensor.battery", device_id="device1")
                for user, expected in ((None, 401), (self.member, 403)):
                    with self.subTest(method=method, path=path, expected=expected):
                        result = await self.request(method, path, user, {"note": ""})
                        self.assertEqual(result.status, expected)
            render.assert_not_called()
        self.assertEqual(self.snapshot(), before)

    async def test_actions_reject_non_admin_and_unknown_callers_before_io(self):
        actions = {"backup_notes": {}, "restore_notes": {}}
        for kind, suffix, target in (("entity", "_note", "sensor.battery"),
                                     ("device", "_device_note", "device1")):
            fields = {f"{kind}_id": target}
            actions["set" + suffix] = {**fields, "note": ""}
            actions["delete" + suffix] = fields
            actions["get" + suffix] = fields
            actions["list" + suffix + "s"] = {}
        # Fail if a registered action falls outside the denied-caller tests.
        self.assertSetEqual(
            set(self.hass.services.async_services_for_domain(DOMAIN)), set(actions)
        )
        backup = Path(self.temp.name) / "entity_notes_backup.json"
        backup.write_text('{"sensor.battery":"Before"}')
        before = self.snapshot()
        with patch("custom_components.entity_notes.read_backup") as read_backup:
            for name, fields in actions.items():
                for user_id, exc in ((self.member.id, Unauthorized), ("unknown", UnknownUser)):
                    with self.subTest(action=name, exception=exc), self.assertRaises(exc):
                        await self.action(name, fields, user_id)
            read_backup.assert_not_called()
        self.assertEqual(backup.read_text(), '{"sensor.battery":"Before"}')
        self.assertEqual(self.snapshot(), before)

    async def test_admin_actions_allow_direct_reads_backup_restore_and_clear(self):
        target = {"entity_id": "sensor.battery"}
        await self.action("set_note", {**target, "note": "Battery"}, self.admin.id)
        await self.action("backup_notes", {}, self.admin.id)
        await self.action("set_note", {**target, "note": ""}, self.admin.id)
        self.assertEqual((await self.action("get_note", target, self.admin.id))["note"], "")
        await self.action("restore_notes", {}, self.admin.id)
        self.assertEqual((await self.action("get_note", target, self.admin.id))["note"], "Battery")
        self.assertEqual(self.state().attributes["entity_notes"], {})

    async def test_script_is_static_and_only_admin_can_fetch_settings(self):
        script = await self.request("GET", EntityNotesJSView.url)
        self.assertIsInstance(script, web.FileResponse)
        self.assertEqual(script.status, 200)
        source = Path(script._path).read_text()
        for text in ("camera.private_room", "Private placeholder", "Legacy note"):
            self.assertNotIn(text, source)
        config = await self.request("GET", "/api/entity_notes/config", self.admin)
        self.assertEqual(config.status, 200)
        self.assertIn("no-store", config.headers["Cache-Control"])
        self.assertNotIn("Legacy note", config.text)
        settings = json.loads(config.body)
        self.assertEqual(settings["excludedEntities"], ["camera.private_room"])
        self.assertEqual(settings["emptyNotePlaceholder"], "Private placeholder")
        self.assertFalse(settings["enableTemplates"])

    async def test_long_note_save_and_preview_have_bounded_http_bodies(self):
        @web.middleware
        async def authenticate_test_admin(request, handler):
            request[KEY_AUTHENTICATED] = True
            request["hass_user"] = self.admin
            return await handler(request)

        self.app.middlewares.append(authenticate_test_admin)
        self.hass.data[DOMAIN]["config"]["max_note_length"] = MAX_STORED_NOTE_LENGTH
        note = "😀" * MAX_STORED_NOTE_LENGTH
        body = json.dumps({"note": note}).encode()
        async with TestClient(TestServer(self.app)) as client:
            for path in ("/api/device_notes/device1", "/api/entity_notes/render"):
                async with client.post(path, data=body) as result:
                    self.assertEqual(result.status, 200)
                    self.assertEqual((await result.json())["rendered_note"], note)
                before = self.snapshot()
                async with client.post(path, json={"note": note + "a"}) as result:
                    self.assertEqual(result.status, 400)
                async def oversized_chunks():
                    for _ in range(3):
                        yield b" " * (MAX_NOTE_REQUEST_BYTES // 2)
                async with client.post(path, data=oversized_chunks()) as result:
                    self.assertEqual(result.status, 413)
                self.assertEqual(self.snapshot(), before)
            async with client.get("/api/device_notes/device1") as result:
                self.assertEqual((await result.json())["note"], note)

    async def test_templates_default_off_and_use_only_the_authenticated_identity(self):
        preview = "/api/entity_notes/render"
        text = "{{ user }} at {{ entity_id }}"
        body = {"note": text, "user_name": "Someone else", "entity_id": "sensor.battery"}
        with patch("homeassistant.helpers.template.Template.async_render") as render:
            for path in (self.target, preview):
                response = await self.request("POST", path, self.admin, body)
                self.assertEqual(json.loads(response.body)["rendered_note"], text)
            render.assert_not_called()
        self.hass.data[DOMAIN]["config"]["enable_templates"] = True
        for method, path in (("GET", self.target + "?user=Spoof"), ("POST", preview),
                             ("POST", self.target)):
            with self.subTest(method=method, path=path):
                response = await self.request(method, path, self.admin, body)
                self.assertEqual(response.status, 200)
                self.assertIn("no-store", response.headers["Cache-Control"])
                self.assertEqual(json.loads(response.body)["rendered_note"],
                                 "Administrator at sensor.battery")
        with patch("homeassistant.helpers.template.Template.async_render_will_timeout",
                   new=AsyncMock(return_value=True)):
            response = await self.request("GET", self.target, self.admin)
            self.assertEqual(json.loads(response.body)["rendered_note"], text)
        self.assertEqual((await self.request("DELETE", self.target, self.admin)).status, 200)

    async def test_debug_messages_exclude_note_contents(self):
        with self.assertLogs("custom_components.entity_notes", level="DEBUG") as messages:
            self.hass.data[DOMAIN]["config"]["debug_logging"] = True
            await self.request("POST", self.target, self.admin, {"note": "private draft"})
            await self.request("GET", self.target, self.admin)
        self.assertNotIn("private draft", str(messages.output))

    async def test_undefined_template_does_not_log_note_source(self):
        self.hass.data[DOMAIN]["config"]["enable_templates"] = True
        with self.assertNoLogs("homeassistant.helpers.template", level="WARNING"):
            response = await self.request("POST", "/api/entity_notes/render", self.admin,
                                          {"note": "Private marker {{ missing_value }}"})
        self.assertEqual(json.loads(response.body)["rendered_note"], "Private marker")

    async def test_routes_survive_reload_and_fail_closed_after_unload(self):
        entries = self.hass.config_entries
        count = self.hass.http.register_view.call_count
        entries.async_update_entry(self.entry, options={"enable_device_notes": False})
        await self.hass.async_block_till_done()
        self.assertEqual(self.hass.http.register_view.call_count, count)
        for method in ("GET", "POST", "DELETE"):
            response = await self.request(method, "/api/device_notes/device1", self.admin)
            self.assertEqual(response.status, 403)
        self.assertTrue(await entries.async_unload(self.entry.entry_id))
        self.assertNotIn(EntityNotesJSView.url, self.hass.data[DATA_EXTRA_MODULE_URL].urls)
        for path in (EntityNotesJSView.url, self.target, "/api/entity_notes/config"):
            self.assertEqual((await self.request("GET", path, self.admin)).status, 503)
