# Entity Notes v4.0.1

Entity, device and device-type notes can now be up to **10,000 characters** (#66). Existing settings are preserved and the default is still 200. To opt in, open **Entity Notes → Configure → Advanced** and change **Maximum note length**.

The editor counts Unicode characters the same way as the server, including emoji, and keeps over-limit drafts so you can shorten them without losing your edits. The shared 4 MiB collection limit, storage format, permissions and dashboard settings are unchanged. Backups containing longer notes can still be restored in v4.0.1 after lowering your configured maximum; older releases cannot import a backup with notes over 2,000 characters.

Release automation now requires passing checks and packages the tested commit from `main` (#65). The GitHub Actions used by the checks and release workflow were also updated (#64).

Update through HACS and restart Home Assistant. For a manual update, extract `entity_notes.zip` into `custom_components/entity_notes` and restart Home Assistant.