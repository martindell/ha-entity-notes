# Entity Notes for Home Assistant

[![HACS Default](https://img.shields.io/badge/HACS-Default-41BDF5.svg)](https://github.com/hacs/integration)
[![Latest release](https://img.shields.io/github/v/release/martindell/ha-entity-notes?display_name=tag&sort=semver)](https://github.com/martindell/ha-entity-notes/releases)
[![Issues](https://img.shields.io/github/issues/martindell/ha-entity-notes)](https://github.com/martindell/ha-entity-notes/issues)
[![License: MIT](https://img.shields.io/badge/License-MIT-yellow.svg)](https://opensource.org/licenses/MIT)

[![Open in HACS Repository on my.home-assistant.io](https://my.home-assistant.io/badges/hacs_repository.svg)](https://my.home-assistant.io/redirect/hacs_repository/?owner=martindell&repository=ha-entity-notes&category=integration)

Entity Notes adds a notes panel to Home Assistant entity and device dialogs, so you can keep maintenance details, battery replacement dates, wiring notes, and setup reminders next to the things they describe.

## Upgrading to 4.0.0

**Back up Home Assistant before upgrading.**
Version 3.8 users keep their notes and the same storage format (version 3).
Restart Home Assistant after installing the update and refresh each browser
or app. Check these changes before relying on existing dashboards or automations.

- **Access.** Sign in as an administrator to use the editor, note APIs or
  integration actions. Home Assistant can still run internal actions without
  a user ID. Review any scripts that give others access to those actions.
- **Dashboards.** New installs and upgrades show only the note count by
  default. Restore individual cards using **Settings → Devices & services →
  Entity Notes → Configure → Advanced → Share notes for selected entities**.
  [Review who can read the sensor](#notes-in-dashboard-cards) before sharing.
- **Templates.** Jinja is off by default, including after an upgrade. Review
  saved and restored notes before enabling **Render Jinja templates in notes**
  under **Advanced**. Markdown still works.
- **Automations.** Replace response-event listeners and reads of
  `trigger.event.data.note` with [direct action responses](#read-notes-from-services).
  Update events now carry only identifiers.

**Never store secrets in notes.** Home Assistant can retain action inputs in
`call_service` events, logs, traces and backups. The upgrade does not erase
earlier events or copies of notes. These remain subject to your retention policy.

<p align="center">
  <img src="docs/images/entity-notes-live-preview.png" alt="Entity Notes editor with live preview" width="760">
</p>

## Features

- Add notes to Home Assistant entities and devices
- Format notes with Markdown using the built-in toolbar
- Preview Markdown before saving and optionally render Jinja2 templates
- [Display saved notes in dashboard Markdown cards](#notes-in-dashboard-cards)
- Track when each note was last updated
- Keep notes across restarts using Home Assistant storage
- Include notes in regular Home Assistant backups
- Manage notes programmatically with Home Assistant services and REST endpoints
- Translated UI - contribute your language via a pull request

## Screenshots

### Note Editor

<p align="center">
  <img src="docs/images/entity-notes-editor.png" alt="Entity Notes editor" width="760">
</p>

### Live Preview

<p align="center">
  <img src="docs/images/entity-notes-live-preview.png" alt="Entity Notes editor with live preview" width="760">
</p>

## Installation

### HACS

1. In Home Assistant, open **HACS**.
2. Go to **Integrations**.
3. Search for **Entity Notes**.
4. Install the integration.
5. Restart Home Assistant.

### Manual

1. Download `entity_notes.zip` from the [latest release](https://github.com/martindell/ha-entity-notes/releases/latest).
2. Extract the contents into `/config/custom_components/entity_notes/`. Check that `manifest.json` is directly inside that folder.
3. Keep any copies of the previous version outside `custom_components` to avoid duplicate integrations.
4. Restart Home Assistant and refresh your browser or app.

## Setup

1. Go to **Settings -> Devices & services**.
2. Select **Add Integration**.
3. Search for **Entity Notes**.
4. Add the integration and choose your preferred options.

To change settings later, use the existing integration’s options. Adding Entity Notes
again will leave the existing integration and dashboard sensor unchanged.

If a frontend option does not appear to change immediately, reload the integration and hard-refresh your browser or clear the Home Assistant app cache.

## Usage

Sign in with a Home Assistant administrator account.

1. Open an entity's **More info** dialog.
2. Scroll to the **Notes** section.
3. Add or edit your note.
4. Select **Save**.
5. Select **Delete** to remove the note.

Save and Delete remain disabled until the existing note has loaded. If loading
fails, select **Retry** before editing.

Device notes work in the same way from device dialogs.

### Show device notes on entities

Open **Settings → Devices & services → Entity Notes → Configure → Advanced** and
turn on **Show device notes on entities**. It is off by default, including after
an upgrade. Hard-refresh Home Assistant after changing the setting.

An entity’s **More info** shows one note, in this order:

1. The entity’s own note, if it has one.
2. A note saved to its linked device, if **Enable device notes** is on.
3. A shared note for its device’s manufacturer and model, if **Enable device-type notes** is on.

For example, save battery instructions once as a device-type note, and both the
temperature and humidity entities can display them. An entity without a linked
device cannot inherit a note, and excluded entities still do not show a note card.

An inherited note is read-only in More info. **View device** opens the source
device, and **Add entity note** creates an override for this entity alone.
Deleting the override reveals the inherited note again. Nothing is copied or
deleted on the device, and the setting does not change dashboard or automation
sharing.

### Device-type notes

<p align="center">
  <img src="docs/images/entity-notes-device-type.png" alt="Device-type notes card sharing battery advice across 16 matching devices" width="760">
</p>

*One shared note, available on every device with the same manufacturer and model.*

Choose **Enable device-type notes** under **Settings → Devices & services → Entity Notes
→ Configure → Advanced** to share instructions across devices with the same
manufacturer and model. This option is off by default. After changing options,
hard-refresh the browser.

When enabled, device settings offer separate **Device notes** and **Device-type
notes** sections, each with an **Edit** button. The existing **Show notes on the
device page** option also displays these sections directly on the device page.
Individual **Device notes** appear only when a note exists; use the device's
pencil icon to add one. **Device-type notes** remain visible when empty so you
can create a shared note directly on the page.

For example, keep “Installed in the kitchen” in Device notes and “Hold the button
for five seconds to pair” in Device-type notes. Editing the shared note from any
matching device updates the one shared text; newly added matching devices pick it
up automatically. The shared editor identifies the manufacturer/model and number
of matching devices, and warns that changes apply to all devices of that type.

Matching ignores letter case and leading/trailing spaces, but does not guess
aliases, similar model names, or equivalent devices reported differently by
integrations. Both manufacturer and model must be present; otherwise the editor
explains why sharing is unavailable. Hardware and firmware versions do not split
a type, so describe any version-specific instructions in the note itself. If HA
changes a device's manufacturer/model, it will use the note for its new type;
the previous type's note is retained.

The two enable switches work independently. Disabling device-type notes hides the
feature without deleting its saved notes. Removing an individual device never
deletes its type's shared note, even when the last device is removed. Delete a
shared note explicitly from a matching device's editor.

Shared notes are included in backups. Upgrades from storage version 2 migrate
notes to version 3 automatically. A release that uses version 2 cannot read the
newer format. To return to that release, restore a pre-upgrade backup.


## Markdown And Templates

Notes support common Markdown:

````markdown
# Heading
## Subheading
- Bullet item
1. Numbered item
**bold**
*italic*
~~strikethrough~~
`inline code`
```code block```
> blockquote
[link text](https://example.com)
---
````

By default, the editor and preview display Jinja expressions literally. To
let Home Assistant evaluate them, enable **Render Jinja templates in notes**
under **Advanced**. Templates can read Home Assistant state. Review the source
of existing notes first, and turn rendering off before restoring unfamiliar
notes so you can review those too. The example below shows a date and the
current entity state.

```jinja
Battery replaced on {{ now().strftime('%Y-%m-%d') }}
Current value: {{ states(entity_id) }}
```

If a template fails, looks too slow in Home Assistant's preliminary check or
produces more than 8,192 characters, the integration returns the source text.
The preliminary check cannot guarantee a time limit. Only enable templates
when you trust all note sources.

Available template variables depend on the note's target.

| Variable | Description |
| --- | --- |
| `entity_id` | The current entity ID |
| `device_id` | The current device ID |
| `user` | The authenticated Home Assistant user's name |

## Notes In Dashboard Cards

The state of `sensor.entity_notes` counts all saved entity, device and device-type
notes, with each shared note counted once. By default, the three note mappings
are empty. Under **Configure → Advanced**, choose what the sensor publishes.

| Setting | Text exposed to anyone who can read the sensor |
| --- | --- |
| Both sharing options left at their defaults | None |
| **Share notes for selected entities** | Only notes for the selected entity IDs |
| **Share all notes through the dashboard sensor** | All entity, device and device-type notes, including hidden ones. This overrides the selection. |

**Sharing applies to the sensor as a whole.** A card that shows one note does
not restrict access to the other values on the sensor. Hiding the editor also
leaves sharing unchanged. To stop sharing all text, turn off the share-all
switch **and** clear the selected IDs.

Selections use exact IDs. After renaming `sensor.old_battery` to
`sensor.new_battery`, remove the old ID, select the new one if needed and
update your card. An old selection can publish a different note if the ID is
reused. Review the list after removing entities or restoring a backup.

The published mappings contain raw text.

| Attribute | Contents |
| --- | --- |
| `entity_notes` | Entity ID → note text |
| `device_notes` | Device ID → note text |
| `device_type_notes` | JSON-encoded `[manufacturer, model]` pair → shared text. Matching ignores case and surrounding spaces. |

The mappings update after saves, deletions, entity renames and restores.
Entity Notes excludes these three sensor attributes from Recorder history.
That exclusion does not cover action inputs, traces or backups.

### Add A Note To Your Dashboard

1. Save a note on an entity using its **More info → Notes** editor. For example,
   save `Last charged on 8 November` on a battery sensor.
2. In **Configure → Advanced**, add just that battery sensor to **Share notes
   for selected entities**. Leave **Share all notes through the dashboard
   sensor** off and save.
3. Open **Developer Tools → States** and search for `sensor.entity_notes`.
   Check that your entity ID and note appear in its `entity_notes` attribute.
4. Edit your dashboard, select **Add card**, then choose **Manual**.
5. Paste the YAML below, replacing every occurrence of `sensor.example_battery`
   with your battery entity ID, then save the card.
6. Edit and save the original note again. The card updates automatically without
   a browser refresh. Deleting the note clears its text from the card.

This example shows the battery name and percentage above its saved note:

```yaml
type: markdown
content: |
  ## {{ state_attr('sensor.example_battery', 'friendly_name') or 'Battery' }} — {{ states('sensor.example_battery') }}%

  {{ (state_attr('sensor.entity_notes', 'entity_notes') or {}).get('sensor.example_battery', '') }}
```

### Show A Device Note

Device notes require **Share all notes through the dashboard sensor**. If the
dashboard only needs one maintenance reminder, consider storing it on a single
selected entity instead.

To add a device note, go to **Settings → Devices & services → Devices**, open
that device, select the pencil button to edit it, and find **Notes** in the
dialog. Save your note there.

Add another Manual card with the example below. Replace `sensor.example_battery`
with an entity belonging to that device; `device_id()` looks up its device ID for
you. This reads the device's note, which is separate from the entity's own note:

```yaml
type: markdown
content: |
  {{ (state_attr('sensor.entity_notes', 'device_notes') or {}).get(device_id('sensor.example_battery'), '') }}
```

### List Shared Entity Notes

For a notes overview, paste this into a Manual card. No entity IDs need changing:

```yaml
type: markdown
title: Entity notes
content: |
  {% set notes = state_attr('sensor.entity_notes', 'entity_notes') or {} %}
  {% for entity, note in notes.items() %}
  **{{ entity }}**

  {{ note }}

  ---
  {% else %}
  No entity notes to display.
  {% endfor %}
```

### List All Device Notes

This version lists device IDs and their saved notes when **Share all notes
through the dashboard sensor** is enabled.

```yaml
type: markdown
title: Device notes
content: |
  {% set notes = state_attr('sensor.entity_notes', 'device_notes') or {} %}
  {% for device, note in notes.items() %}
  **{{ device }}**

  {{ note }}

  ---
  {% else %}
  No device notes to display.
  {% endfor %}
```

Both overview cards update when notes are edited or deleted. Markdown formatting,
such as lists and links, is displayed by the card. These cards are for viewing;
continue to edit notes through the entity or device dialog.

### Templates And Troubleshooting

A single-note lookup expression can also be used in a custom card's secondary
text field **if
that card supports Home Assistant Jinja templates**.

Missing notes display as empty text. If Home Assistant gives the notes sensor a
different entity ID (or you rename it), replace `sensor.entity_notes` in the
examples with its actual ID from **Developer Tools → States**.

If the sensor is missing after an upgrade, restart Home Assistant and confirm
that Entity Notes is loaded. If a card is blank, check the sharing settings and
compare the lookup ID with the sensor's attributes. An entity note and its
device note are separate.

The attributes contain raw saved text, including Markdown. Jinja written in the
card YAML works normally, but Jinja inside a retrieved note is not evaluated a
second time. For example, a stored note containing `{{ states('sensor.foo') }}`
displays that expression literally, even if Jinja is enabled in the note dialogs.

## Configuration

Options are grouped into three sections in the integration settings.

### Display

| Option | Default | Description |
| --- | --- | --- |
| Hide Markdown toolbar | `false` | Remove formatting controls from the note editor |
| Hide markdown placeholder text | `false` | Hide the long Markdown formatting hint shown in the empty note field |
| Hide the Preview button | `false` | Remove the live preview toggle from the editor |
| Use compact empty note field until clicked | `false` | Show a simple placeholder first, then reveal formatting controls and Markdown hints when editing starts |
| Custom empty note placeholder | blank | Override the simple empty-note placeholder; leave blank to use the translated default |
| Hide last modified date | `false` | Hide the timestamp shown below each note |
| Hide notes in More Info for these entities | none | Hide the editor on selected entities. Stored notes and dashboard sharing stay unchanged. |
| Additional entity ID patterns | blank | Comma-separated wildcard patterns for more exclusions, such as `camera.*` or `*.*_ble`. `*` matches any characters and `?` matches one. Patterns match whole entity IDs, not friendly display names. Notes remain saved. |

### Behaviour

| Option | Default | Description |
| --- | --- | --- |
| Hide buttons when no note exists | `true` | Hide Save/Delete until there is note content |
| Hide buttons until focus | `false` | Show Save/Delete only while editing |
| Confirm before delete | `true` | Ask before deleting a note |
| Delete notes with entity | `true` | Remove a note only when its entity is deleted from the entity registry; disabling or unloading preserves it |
| Delete notes with device | `true` | Remove a device note when its device is deleted from the device registry, even when its editor is disabled |

### Advanced

| Option | Default | Description |
| --- | --- | --- |
| Enable device notes | `true` | Enable the individual device editor and its REST endpoints |
| [Show device notes on entities](#show-device-notes-on-entities) | `false` | If the entity has no note, show its individual device note, then its shared device-type note, in More Info. The source note type must be enabled and the inherited note is read-only. |
| Enable device-type notes | `false` | Share notes across devices with the same manufacturer and model |
| Share notes for selected entities | none | Publish raw notes for exact entity IDs to readers of `sensor.entity_notes`. Review selections after renaming or reusing IDs. |
| Share all notes through the dashboard sensor | `false` | Publish all saved note text to sensor readers, overriding the selection. |
| Render Jinja templates in notes | `false` | Evaluate trusted templates in note dialogs, previews and API rendering. Review existing and restored notes before enabling. |
| Show notes on the device page | `true` | Display enabled device/device-type notes above the device information card. Empty individual device notes stay hidden (create notes via the pencil icon); enabled device-type notes remain visible when empty. |
| Debug logging | `false` | Enable detailed logs for troubleshooting |
| Maximum note length | `200` | Character limit for each note, from 50 to 10,000. All notes share a 4 MiB limit. |

## Services

Every Entity Notes action called with a Home Assistant user ID requires an
administrator. Internal calls without a user ID still work. Check which users
can trigger automations or scripts that read, write, back up or restore notes.

| Service | Purpose |
| --- | --- |
| `entity_notes.set_note` | Set or replace an entity note |
| `entity_notes.get_note` | Return one entity note to the caller |
| `entity_notes.delete_note` | Delete an entity note |
| `entity_notes.list_notes` | Return all entity notes to the caller |
| `entity_notes.set_device_note` | Set or replace a device note |
| `entity_notes.get_device_note` | Return one device note to the caller |
| `entity_notes.delete_device_note` | Delete a device note |
| `entity_notes.list_device_notes` | Return all device notes to the caller |
| `entity_notes.backup_notes` | Write a manual notes backup file |
| `entity_notes.restore_notes` | Restore from the manual notes backup file |

### Set An Entity Note

```yaml
service: entity_notes.set_note
data:
  entity_id: light.living_room
  note: "Bulb replaced on 2026-04-30"
```

### Read Notes From Services

The four read actions require a direct response. In a script or automation,
capture it with `response_variable`. Remove old steps that wait for a response
event. For example, use this sequence to read the note for a light and make its
text available to later steps.

```yaml
sequence:
  - action: entity_notes.get_note
    data:
      entity_id: light.living_room
    response_variable: result
  - variables:
      maintenance_note: "{{ result.note }}"
```

| Action | Response fields |
| --- | --- |
| `entity_notes.get_note` | `entity_id`, `note` |
| `entity_notes.get_device_note` | `device_id`, `note` |
| `entity_notes.list_notes` | `notes` mapping entity IDs to saved records |
| `entity_notes.list_device_notes` | `notes` mapping device IDs to saved records |

List entries can be legacy strings or records with `text` and `updated_at`.
For example, after storing a list response in `result`, read a note as follows.

```jinja
{% set entry = result.notes.get('light.living_room', '') %}
{{ entry.text if entry is mapping else entry }}
```

For Home Assistant's services REST API, append `?return_response` to a read
action. For example, send an authenticated `POST` to
`/api/services/entity_notes/get_note?return_response` with the JSON body
`{"entity_id":"light.living_room"}`. Read `service_response.note` from the result.
Direct note endpoints below use their own response format.

Entity Notes no longer fires get/list response events. The `entity_notes_updated`,
`device_notes_updated` and `device_type_notes_updated` events include only the
affected identifier. Automations that previously read `trigger.event.data.note`
should use a read action with the event's entity or device ID. Shared device-type
notes use the dedicated API below.

## REST API

The note, configuration and preview endpoints require Home Assistant
administrator access. The integration uses the authenticated user's name for
templates. A client-supplied `user_name` string or `user` query parameter cannot override that identity.

| Method | Endpoint | Purpose |
| --- | --- | --- |
| `GET` | `/api/entity_notes/config` | Read editor settings and translations |
| `GET` | `/api/entity_notes/{entity_id}` | Retrieve an entity note |
| `POST` | `/api/entity_notes/{entity_id}` | Save an entity note |
| `DELETE` | `/api/entity_notes/{entity_id}` | Delete an entity note |
| `GET` | `/api/device_notes/{device_id}` | Retrieve a device note |
| `POST` | `/api/device_notes/{device_id}` | Save a device note |
| `DELETE` | `/api/device_notes/{device_id}` | Delete a device note |
| `GET` | `/api/device_type_notes/{device_id}` | Read the shared note and `type_key` for a matching device |
| `POST`, `DELETE` | `/api/device_type_notes/{device_id}?type_key={encoded_key}` | Save or delete the shared note |
| `POST` | `/api/entity_notes/render` | Preview a note with the configured template setting |

For device endpoints, enable the corresponding **Enable device notes** or
**Enable device-type notes** option. For shared notes, use the URL-encoded
`type_key` from the current device's GET response. If the device type has
changed, reload the note and check the new manufacturer and model before retrying.

Overlong notes are rejected with HTTP 400 and existing notes are preserved.
Successful saves return the stored `note`, `rendered_note` and `updated_at`.
When template rendering is enabled, a slow template detected by Home Assistant’s
half-second preflight or a rendered result over 8,192 characters falls back to
the stored source. The preflight is a performance check and cannot guarantee a
hard runtime limit. Enable rendering only for templates you trust.

`POST` requests require a JSON object with an explicit string `note`. Missing,
null or non-string notes are rejected with HTTP 400 without changing saved notes.
An explicitly empty string still clears the note. Services also validate required
IDs and note types.

`POST` requests expect JSON:

```json
{
  "note": "Your note text"
}
```

## Storage And Backups

Notes are stored locally in Home Assistant at:

```text
.storage/entity_notes.notes
```

Home Assistant manages the file. Avoid editing it directly. On the next
successful save the integration requests owner-only file permissions. Existing
copies keep their original permissions until rewritten.

Normal Home Assistant backups include the notes. Protect those backups and
the separate plain JSON file used by the manual actions below.

| Service | Backup file |
| --- | --- |
| `entity_notes.backup_notes` | `<config_directory>/entity_notes_backup.json` |
| `entity_notes.restore_notes` | `<config_directory>/entity_notes_backup.json` |

Backup and restore failures raise Home Assistant action errors, so scripts and
Developer Tools can distinguish failure from success. Restore merges valid backup
notes into the current collection, replacing matching IDs and keeping notes
absent from the backup. Review restored text before enabling templates or
sharing. If sharing is already enabled, restored notes can appear immediately.

### Limits and renames

- New entity and device IDs can be up to 255 characters long. The separate
  JSON key for a device type can be up to 4,096 characters.
- The collection can hold up to 10,000 notes and 4 MiB of keys and text
  combined, measured in UTF-8.
- Manual imports accept files up to 32 MiB and notes up to 2,000 characters.
  New edits still use the configured **Maximum note length**.
- When an entity is renamed, its note moves to the new ID unless that ID
  already has a note. In a conflict both records are kept and a warning is logged.
  Use `entity_notes.get_note` for each ID before merging or deleting either.

If older data exceeds these limits, take a full Home Assistant backup before
reducing the collection. The manual backup action rejects data that cannot
be imported and preserves any previous backup file.

For a full rollback, restore the Home Assistant backup taken before testing.
The manual notes file only merges notes. It cannot restore the previous version,
settings or automations.

## Development Testing

For testing unreleased changes on a Home Assistant system, see [Dev Testing In Home Assistant](docs/dev-testing.md).

## Troubleshooting

### Notes Do Not Appear

- Check that you are signed in as an administrator. For a blank dashboard card,
  check the selected IDs under **Configure → Advanced**.
- Restart Home Assistant after installing the integration.
- Confirm Entity Notes is loaded in **Settings -> Devices & services**.
- Hard-refresh the browser or clear the Home Assistant app cache.
- Enable debug logging and check **Settings -> System -> Logs**.

### Notes Do Not Save

- Check Home Assistant logs for `custom_components.entity_notes`.
- Confirm there is free disk space on the Home Assistant host.
- Confirm the authenticated API calls return `200` in browser developer tools.

### Configuration Changes Do Not Apply

- Reload the integration.
- Hard-refresh the browser or clear the Home Assistant app cache.
- Restart Home Assistant if the frontend is still serving an old script.

## Contributing

Before submitting a pull request, review the [security checklist](docs/security.md) and [testing guide](docs/dev-testing.md). Use synthetic data in public reports and remove credentials and identifying details from logs and screenshots.

Thanks to [@Bjoern3D](https://github.com/Bjoern3D) for the Markdown toolbar, undo/redo controls, Jinja2 template support, live preview, timestamps, confirm-before-delete option, mobile UI improvements, and related UX fixes.

### Adding A Translation

Frontend note-editor strings live in `custom_components/entity_notes/frontend_translations/`. Home Assistant config and options strings live in `custom_components/entity_notes/translations/`. The correct language is picked automatically at runtime based on each user's Home Assistant language setting, falling back to English for any missing keys.

To add a new language:

1. Copy `custom_components/entity_notes/frontend_translations/en.json` to a new file using the appropriate [BCP 47 language code](https://developers.home-assistant.io/docs/internationalization/core/#supported-languages) (e.g. `fr.json` for French, `de.json` for German).
2. Translate every key in that frontend translation file. Any key you omit will automatically fall back to English.
3. If you also want to translate the integration settings screens, copy `custom_components/entity_notes/translations/en.json` to the same language code and translate the `config` and `options` sections.

```json
{
  "save": "ENREGISTRER",
  "delete": "SUPPRIMER"
}
```
4. Open a pull request.

## Support

- Search existing [issues](https://github.com/martindell/ha-entity-notes/issues)
- Open a new issue with Home Assistant version, integration version, browser/app details, and relevant logs

## License

This project is licensed under the MIT License. See [LICENSE](LICENSE) for details.
