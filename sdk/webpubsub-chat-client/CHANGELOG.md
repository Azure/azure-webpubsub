# Changelog

## [1.1.0-beta.1] - Unreleased

### Breaking Changes

- Make `MessageInfo.messageBodyType` optional and widen `RoomInfo.properties` to `Record<string, unknown>`.
- Add a required `etag` to `SendMessageResult`, returned by both `sendMessage()` and `sendToRoom()`.

### Features Added

- Add APIs to get and set user properties and status, subscribe to status changes, and receive `user-status-updated` events.
- Add room member listing, leaving and refreshing rooms, and conditional updates to room titles and properties. Room creation now accepts optional title, members, and properties.
- Add conversation creation and listing, conversation message history, and room and conversation update events.
- Add `sendMessage()` for text, binary, and item-based content, including attachments and references; add `dereference()` to load referenced content.
- Add conditional message and message-item editing, with `message-updated` notifications and message etags.
- Add agent stream checkpoints and automatic recovery when an in-progress stream's initial announcement was missed. Support agent attachment metadata and replay.

### Bugs Fixed

### Other Changes

## [1.0.0] - 2026-12-18

First stable release of `@azure/web-pubsub-chat-client`.

### Bugs Fixed

- Fix `listRoomMessages()` yielding an undefined item for empty history and dropping continuation queries after empty pages.

### Other Changes

- Upgrade `zod` to `4.6.6` to address the memory-exhaustion vulnerability GHSA-mrhx-c7xc-m3w5.
- Upgrade `@azure/web-pubsub-client` to `1.2.0`, which fixes invocations hanging on successful JSON `null` responses.
- Upgrade `@ag-ui/core` from `0.0.57` to `1.0.3` and adapt schema imports to `@ag-ui/core/schemas`.

## [1.0.0-beta.3] - 2026-10-30

### Breaking Changes

- Rename `refMessageId` to `replyTo` in message models and schemas.
- Remove `extMentions`, `extDeleteAfterRead`, and `extScheduled` from message creation schemas.

### Features Added

- Add optional, nullable `mentions` arrays to message models and creation schemas. Entries must be non-null strings.
- Support `mentions` and `replyTo` in `sendToRoom()` options, outgoing messages, and local sender message events.

## [1.0.0-beta.2] - 2026-06-30

### Breaking Changes

- Remove the `getUserProfile()` method from `ChatClient` and its associated `GetUserProfileOptions` type.

## [1.0.0-beta.1] - 2026-06-09

- Initial beta release of `@azure/web-pubsub-chat-client`, the client SDK for Azure Web PubSub Chat.
