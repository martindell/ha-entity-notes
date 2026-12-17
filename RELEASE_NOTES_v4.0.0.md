## Before upgrading

**Back up Home Assistant first.** Entity Notes 4.0 keeps the storage format used by 3.8. Your notes stay in place, but who can read them and how automations retrieve them have changed.

- **Access** — The editor, private API and user-initiated actions now require a Home Assistant administrator. Internal automations without a user ID can still run. Review who can trigger scripts that access notes.
- **Dashboards** — `sensor.entity_notes` shows the count by default. If a card goes blank, go to **Settings → Devices & services → Entity Notes → Configure → Advanced → Share notes for selected entities**. Anyone who can read the sensor can read the selected text. The share-all option also exposes device and device-type notes.
- **Templates** — Jinja rendering is off by default. Markdown still works. Review saved and imported notes before enabling **Render Jinja templates in notes** under **Advanced**.
- **Automations** — Update events contain identifiers only. The four get and list actions return data directly. Replace response-event listeners with `response_variable`. For example, to read an entity note in a script, use the following sequence and refer to `result.note` in later steps.

```yaml
sequence:
  - action: entity_notes.get_note
    data:
      entity_id: light.living_room
    response_variable: result
```

See the [automation examples and REST instructions](https://github.com/martindell/ha-entity-notes/blob/v4.0.0/README.md#read-notes-from-services) and [dashboard sharing guide](https://github.com/martindell/ha-entity-notes/blob/v4.0.0/README.md#notes-in-dashboard-cards).

## Other changes

- Editor settings load after administrator authentication. Entity Notes omits note text from its own change events and debug messages.
- Conflicting entity renames preserve both notes. Manual backups and restores validate the data before replacing records. See [storage limits and rollback guidance](https://github.com/martindell/ha-entity-notes/blob/v4.0.0/README.md#storage-and-backups).
- Fixed device-page rendering, timestamp formatting and handling of incomplete Markdown links.

**Keep secrets out of notes.** Home Assistant can retain action inputs, traces and backups. Upgrading does not erase earlier copies.

## Install

Update **Entity Notes** in HACS, or extract the attached `entity_notes.zip` directly into `/config/custom_components/entity_notes/`. Keep old copies outside `custom_components`. Restart Home Assistant and refresh your browser or app.
