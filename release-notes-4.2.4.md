# React Native 4.2.4 release notes

- `optOutTracking()` now replaces the visitor ID, so events after a later opt-in are not joined to the visitor who opted out. An app that is already opted out gets a new visitor ID on its first launch after the update.
- Opting out now always discards queued events, even when device storage fails.
- Debug logs no longer contain event names, properties, visitor IDs, tokens, or URLs.
