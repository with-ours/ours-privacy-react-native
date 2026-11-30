# React Native 4.2.0 release notes

- `track()` and `identify()` now copy their properties when called, so changing the object afterwards no longer changes the event.
- On Android, `os_version` is now the OS release (for example `14`) instead of the API level (`34`), matching the native SDKs.
- `setFlushBatchSize` clamps to 1–50, so a batch never holds more than 50 events.
- A visitor ID longer than 400 characters is ignored with a warning instead of being sent.
