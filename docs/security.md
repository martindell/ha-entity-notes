# Security checklist for contributors

For each feature, trace one note from input to every place it can appear. Include users who can read a dashboard but cannot open the editor. A device-type note can affect several devices.

## Rules and regression tests

| Area | What to preserve | Where to test |
| --- | --- | --- |
| Access | Check the authenticated administrator before handling private HTTP requests. Check action user IDs server-side. Reject unknown users. Preserve the distinction between trusted internal Home Assistant calls and calls with a user ID. A denied operation must leave data, backups and sensor state unchanged. | [Access tests](../tests/ha/test_access.py) |
| Public assets | Serve only static, installation-independent JavaScript publicly. Fetch settings after authorisation. Keep private responses out of caches. | [Access tests](../tests/ha/test_access.py) |
| Sharing | Show only a count by default, including on upgrade. Publish only deliberately selected text. Treat every sensor reader as a recipient. Test revocation, ID reuse and restored data. | [Sensor tests](../tests/ha/test_sensor.py) |
| Data retention | Return text directly to the authorised caller. Send identifiers only on change events. Keep note text and drafts out of integration logs and URLs. Check Recorder with synthetic text and verify that the expected events actually reached the database. Home Assistant itself may retain service inputs, traces and backups. | [Recorder tests](../tests/ha/test_privacy.py) and [editor checks](../tests/test_editor.cjs) |
| Rendering | Keep Jinja off by default. Only render trusted sources after opt-in. Escape untrusted HTML, allow only supported link schemes and bound work on malformed input. Test saved notes and previews. | [Editor checks](../tests/test_editor.cjs) and [access tests](../tests/ha/test_access.py) |
| Storage | Validate inputs and size limits before applying changes. Persist before publishing. Preserve the previous data on a failed write, invalid restore or rename conflict. Test unload during a write and recovery after restart. | [Storage limits](../tests/ha/test_storage_limits.py) and [sensor tests](../tests/ha/test_sensor.py) |

The access suite compares registered HTTP methods, paths and Entity Notes actions with its test cases. A new entry fails the suite until its access policy is covered. Other interfaces, such as a future WebSocket command, need their own coverage. Keep public exceptions narrow and test exactly which fields they expose.

## Before merging and releasing

1. Add a positive test and a denied or invalid case for each changed boundary. For a bug fix, demonstrate the regression with synthetic data. Document any intentional change to access or retention.
2. Run the [local checks and Home Assistant matrix](dev-testing.md#automated-regression-checks). Inspect the regression, HACS and Hassfest results on the latest revision. Review changes to workflows, permissions and dependencies separately. Pin actions to reviewed commit SHAs. Keep PR jobs read-only and keep publication credentials out of test jobs.
3. For changes to sharing, permissions or storage, try the upgrade on a disposable instance with pre-existing notes and separate user roles. Document how to migrate and roll back. Check the release archive against the tested component.

For public bug reports, use invented note text and redact identifying data from logs and screenshots. Keep sensitive details out of public issues.
