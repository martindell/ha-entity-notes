# Dev Testing In Home Assistant

## Testing the 4.0.0 upgrade

Use a disposable Home Assistant installation for **4.0.0**. If testing an
upgrade, first create a full Home Assistant backup and keep a copy outside the
instance. Review the [upgrade notes](../README.md#upgrading-to-400).

1. Start with a few sample entity, device and device-type notes in 3.8.0.
   Include one dashboard card and one script that reads a note.
2. Replace the previous `/config/custom_components/entity_notes` directory with
   the contents of the release asset `entity_notes.zip`. Check the
   version in `manifest.json`. Leave `.storage` unchanged.
3. Restart Home Assistant and hard-refresh the browser. Check the saved notes
   as an administrator, then run the access and sharing checks below.
4. If you need to revert, restore the full pre-test backup, restart and refresh
   the browser. The manual notes restore action merges data only. It cannot undo
   the installation or restore settings and automations. Returning to 3.8.0 also
   re-enables its wider note sharing and automatic template rendering.

The GitHub workflow below applies to branches already available on your remote.
For a published release, use its versioned archive.

## First-Time Setup

Open the Home Assistant Terminal add-on and run:

```sh
cd /config
git clone https://github.com/martindell/ha-entity-notes.git ha-entity-notes-dev
chmod +x /config/ha-entity-notes-dev/scripts/ha-deploy-dev.sh
```

Deploy `main`:

```sh
/config/ha-entity-notes-dev/scripts/ha-deploy-dev.sh main
```

Restart Home Assistant after replacing integration code, then hard-refresh the browser.

## Normal Test Cycle

On your development machine, push the branch you want to test:

```sh
git push origin your-branch-name
```

In the Home Assistant Terminal add-on, deploy that branch:

```sh
/config/ha-entity-notes-dev/scripts/ha-deploy-dev.sh your-branch-name
```

Then restart Home Assistant and hard-refresh the browser.

## Test Current Branch Again

If the Home Assistant clone is already on the branch you want, run the script without a branch name:

```sh
/config/ha-entity-notes-dev/scripts/ha-deploy-dev.sh
```

The script fetches from GitHub, fast-forwards the current branch, and replaces `/config/custom_components/entity_notes` with the version from the dev checkout.

## Optional Paths

The script defaults to:

```sh
REPO_DIR=/config/ha-entity-notes-dev
TARGET_PARENT=/config/custom_components
```

Override them only if your Home Assistant paths differ:

```sh
REPO_DIR=/config/my-dev-copy TARGET_PARENT=/config/custom_components ./scripts/ha-deploy-dev.sh main
```

## Automated Regression Checks

From the repository root, run:

```sh
python -m pip install voluptuous==0.15.2
python -m unittest discover -s tests -v
node tests/test_editor.cjs
```

These lightweight tests exercise production storage functions and editor methods
with small Home Assistant/DOM fakes. They do not replace testing in Home Assistant.
Before release, check entity disable/re-enable, rename and delete; options changes;
repeated unsaved edits; over-limit toolbar insertions; and backup/restore on a test instance.

## Home Assistant Compatibility Tests

CI also installs actual Home Assistant packages in separate environments:

| Home Assistant | Python | Purpose |
| --- | --- | --- |
| 2024.12.0 | 3.12 | Advertised minimum with the older two-argument storage write hook |
| 2025.12.0 | 3.13 | Newer one-argument storage write hook |
| 2026.12.2 | 3.14 | December 2026 Home Assistant compatibility |

Use an isolated environment for each row. For the first two versions install
with `-c tests/ha/constraints.txt`, substituting the version in the table.

```sh
python -m pip install -c tests/ha/constraints.txt homeassistant==2024.12.0
python -m unittest discover -s tests/ha -v
```

Home Assistant 2026.12.2 uses a newer `pycares`. Omit the historical constraint
in the Python 3.14 environment.

```sh
python -m pip install homeassistant==2026.12.2
python -m unittest discover -s tests/ha -v
```

The tests use real Home Assistant storage, service registration and Recorder
with temporary data. They cover input validation, direct responses, update
events, backup limits and failed writes. Run the browser checks below as well.

## Access, templates and action responses

1. Use separate administrator and non-administrator sessions. Check that only
   the administrator can use the editor, note endpoints, preview and settings.
   Verify that a non-administrator cannot run read, write, backup or restore
   actions. Use sample data for all tests.
2. Run the [direct response example](../README.md#read-notes-from-services)
   from an administrator script and check `result.note`. Also check an internal
   automation without a user ID. Confirm the get/list actions no longer raise
   response events. Edit and delete a note and check that the integration's
   update events contain only the identifier. Home Assistant can still record
   action inputs, including note text, separately.
3. Save a test note containing `{{ 1 + 1 }}`. On both a new install and an
   upgrade, check that the editor's preview and saved view show it literally.
   Review all test notes, enable **Render Jinja templates in notes** under
   **Advanced**, refresh, then check that the preview and saved view show `2`.
   Turn rendering off before importing unfamiliar data.

## Dashboard Notes Sensor

1. Check `sensor.entity_notes` in **Developer Tools → States** immediately
   after a new installation and an upgrade. Expect the total count of entity,
   device and device-type notes and three empty note mappings.
2. In **Advanced → Share notes for selected entities**, select one entity.
   Check the [example dashboard card](../README.md#add-a-note-to-your-dashboard)
   and verify that only its raw note text appears on the sensor. Editing the
   note should update the card even when the count stays the same. Jinja in a
   published note must remain literal regardless of the editor setting.
3. Rename the test entity. Check that the note follows it in the editor and
   the card goes blank. The old ID remains selected until removed. Remove it,
   select the new ID and update the card. In a separate test with an existing
   destination note, confirm both records survive and a warning is logged.
4. In a test instance with disposable notes only, turn on **Share all notes
   through the dashboard sensor**. Check all three mappings, including hidden
   notes. Confirm that a non-administrator who can read the sensor can also
   see the text. Delete the sample device note and check that its card clears.
5. Disable sharing all notes. Confirm the previous selection takes effect
   again. Clear the selection and reload the integration. Check that the sensor
   keeps the same ID and only the count is visible. Restore the sample notes
   and verify that the mappings remain empty.

Automated HA tests cover platform setup/unload/reload, legacy strings and current
note records, mutations, failed writes, raw Jinja text and recorder exclusions.

## Entity exclusions

In Entity Notes → Configure → Display, select an entity under **Hide notes in
More Info for these entities** and save. After reloading the integration and
refreshing the browser, its More Info dialog should have no note editor. Another
entity should still show the editor. Switch between the two without reloading
the page to check that an old editor does not remain in the reused dialog.
Add `camera.*, *.*_ble` to **Additional entity ID patterns**. After saving
and refreshing, check a matching camera and an entity ending in `_ble` both
hide the editor, while an unrelated entity still shows it. Clear the patterns
and remove the exact exclusion, then refresh: the editor and any previously
saved note should return. Device notes should remain visible throughout.

## Save And Setup Regression Checks

Automated tests also delay a storage write across a reload, reject queued/new
writes during teardown, preserve a renamed notes sensor on duplicate setup, and
check device cleanup with the editor disabled. Frontend tests cover slow/failed
initial loads, retry, disabled write actions and standard/legacy strikethrough.

For a live frontend check, throttle the network while opening a note dialog:
Save/Delete should stay disabled until the note arrives. Block the note GET
request to check the Retry button, then unblock it and retry. Confirm the original
note appears and can be edited. Check `~~strikethrough~~` and the toolbar too.


## Device-type notes

Version 4.0.0 keeps the version 3 storage format used by 3.8.0. For an upgrade
from version 2 storage, test automatic migration with a disposable copy of the
old data. Retain the full backup for rollback.

1. Confirm existing entity/device notes remain after upgrading and restarting.
2. Enable **Device-type notes** in Advanced options and hard-refresh. Open a
   device with a known manufacturer/model: both note sections have Edit buttons.
3. Save pairing instructions in Device-type notes. Open a second device with the
   same manufacturer/model and check the same text; edit it and revisit the first.
4. Save different individual notes on the two devices; confirm these stay separate.
5. Check a different model/brand does not inherit the shared text. A device missing
   manufacturer/model should explain why sharing is unavailable and disable edits.
6. Turn off **Show notes on the device page**: both sections disappear from the
   page but remain editable in device settings. Disable **Enable device notes**
   alone: device-type notes remain available.
7. Disable and re-enable device-type notes, refreshing after each change. Confirm
   the shared text is retained. Test shared deletion only with a disposable note:
   it should disappear from both devices and leave their individual notes intact.

Automated coverage includes matching newly added devices, keeping shared notes
when devices are removed, missing metadata, stale edits after metadata changes,
v2 migration, backup/restore and failed writes. Browser regressions cover the two
sections, independent toggles, shared update notifications and preservation of
unsaved drafts.

## Merging and publishing a release

All changes to `main` go through a pull request, including changes by repository administrators and release version bumps. Keep the branch up to date with `main`. A second reviewer is optional. Three GitHub Actions checks are required.

- **Regression gate (pull_request)** depends on the lightweight tests and the entire Home Assistant compatibility matrix. Inspect the individual jobs if it fails.
- **HACS validation (pull_request)** checks the HACS integration.
- **Hassfest validation (pull_request)** checks Home Assistant integration metadata.

These names are part of the repository ruleset. Coordinate any rename with the rule, or GitHub will wait for a check that no longer runs. Include new regression jobs in the gate and check their results.

For a release, update `custom_components/entity_notes/manifest.json` in the pull request. Use a version newer than the existing stable tags, for example `4.0.1`. Include `RELEASE_NOTES_v4.0.1.md` for that version when supplying release notes. State any changes to permissions, storage, dashboards or actions.

After the PR passes and is merged, open **Actions → Create Release → Run workflow** on **main**. Enter the same version without the leading `v`. The workflow reruns the regression tests, validates the version, packages the tested commit and pushes only its tag. It leaves the branch unchanged.

Verify the published notes, tag and attached `entity_notes.zip`. If publishing stops after the tag is created, check that tag and its commit before recovering the release. Never move or delete an existing release tag to retry the workflow.
