# Azure Web PubSub Chat Client SDK

A client SDK for building chat applications with Azure Web PubSub.

## Installation

```bash
npm install @azure/web-pubsub-chat-client
```

## Quick Start

For complete applications, see the [browser chat app](./examples/chatapp) and the [serverless Azure Functions chat app](./examples/serverless-chatapp). For a minimal console example, see [examples/quickstart](./examples/quickstart).

```javascript
import { ChatClient } from '@azure/web-pubsub-chat-client';

// Get client access URL from your server
const url = await fetch('/negotiate?userId=alice').then(r => r.json()).then(d => d.url);

// Start directly with a client access URL...
const client = await ChatClient.start(url);

// ...or with a credential (a callback that returns a client access URL):
// const client = await ChatClient.start({ getClientAccessUrl: async () => url });

console.log(`Started as: ${client.userId}`);

// Listen for events
client.on('message', (event) => {
  const msg = event.message;
  console.log(`${msg.createdBy}: ${msg.content.text}`);
});

client.on('room-joined', (event) => {
  console.log(`Joined room: ${event.room.title}`);
});

// Create a room and send messages
const room = await client.createRoom('My Room', ['bob']);
await client.sendToRoom(room.roomId, 'Hello!');

// Get message history (auto-paginating async iterator)
for await (const msg of client.listRoomMessages(room.roomId)) {
  console.log(`${msg.createdBy}: ${msg.content.text}`);
}

// Manage room members
await client.addUserToRoom(room.roomId, 'charlie');
await client.removeUserFromRoom(room.roomId, 'charlie');

// Cleanup
await client.stop();
```

## API

### ChatClient

#### Constructor

```typescript
new ChatClient(credential: WebPubSubClientCredential)
```

`ChatClient` is constructed from a `WebPubSubClientCredential`. It builds and owns the underlying transport: `start()` connects and authenticates, `stop()` disconnects. The instance is constructed but not started — call `start()`, or use the static `ChatClient.start(...)` factory below (which also accepts a plain client-access URL) to construct-and-start in one step.

#### Static Methods

| Method | Description |
|--------|-------------|
| `ChatClient.start(clientAccessUrl, options?)` | Construct from a client-access URL and start (`options?: StartOptions`) |
| `ChatClient.start(credential, options?)` | Construct from a `WebPubSubClientCredential` and start (`options?: StartOptions`) |

#### Properties

| Property | Type | Description |
|----------|------|-------------|
| `userId` | `string` | Current user's ID (throws if not started). Read-only — set internally on `start()`. |
| `rooms` | `RoomInfo[]` | Current joined-room cache; read again after room events to obtain updated entries. |

#### Methods

| Method | Description |
|--------|-------------|
| `start(options?)` | Connect and authenticate. Idempotent; concurrent calls share one in-flight promise. After `stop()` the client can be started again. Accepts `{ abortSignal }`. |
| `stop()` | Disconnect and reset client state. Returns `Promise<void>`. |
| `getCurrentUserProperties(options?)` | Fetch the current user's complete properties object. Returns `{}` when none are set. |
| `setCurrentUserProperties(properties, options?)` | Replace the current user's complete properties object. Requires `user.update_own_info`; pass `{}` to clear all properties. |
| `getUserProperties(userId, options?)` | Fetch another user's properties. No special user permission is required. |
| `getCurrentUserStatus(options?)` | Fetch the current user's status object, or `null` when unset. |
| `setCurrentUserStatus(status, options?)` | Replace the current user's complete status. Requires `user.update_own_info`; `null` is sent as `{}` (empty status, not cleared/unset). |
| `getUserStatus(userId, options?)` | Fetch another user's status object, or `null` when unset. No special user permission is required. |
| `subscribeUserStatus(userId, options?)` | Subscribe this connection to an existing user's status updates. |
| `unsubscribeUserStatus(userId, options?)` | Idempotently remove this connection's status subscription for a user. |
| `createRoom(title?, members?, options?)` | Create a room with optional title and initial members (default `[]`); the current user is always included. Options: `{ roomId?, properties?, abortSignal? }`. |
| `getRoomDetail(roomId, options?)` | Get the detailed view of a room (`RoomDetail`). Options: `{ withMembers?, abortSignal? }` — pass `withMembers: true` to populate the `members` list (omitted otherwise). |
| `refreshRoom(roomId, options?)` | Reload a canonical `RoomSnapshot` with required etag and defaultConversationId; refresh an unchanged existing cache entry. Options: `{ withMembers?, abortSignal? }`. Does not retry writes. |
| `updateRoomProperties(request, options?)` | Conditionally update a room. Request: `{ roomId, etag, title?, properties? }`; options: `{ abortSignal? }`. Returns `UpdateRoomPropertiesResult` (`{ etag }`). Does not refresh the local cache or synthesize events. |
| `getRoomMembers(roomId, options?)` | Fetch the current `RoomMember[]`, including each member's `userId` and `role`. Options: `{ abortSignal? }`. |
| `createConversation(roomId, options?)` | Create a conversation in a room; returns `CreateConversationResult` (`{ conversation, roomEtag }`). Options: `{ title?, abortSignal? }`. Requires membership and `room.create_conversation`. |
| `listConversations(parentRoom, options?)` | Fetch `ConversationInfo[]` for one active room. Options: `{ requireTitle?, requireProperties?, requireApproximateMessageTimestamp?, abortSignal? }`. Includes default and archived conversations, excludes deleted ones; no ordering or pagination guarantee. |
| `addUserToRoom(roomId, userId, options?)` | Add user to room (admin operation) |
| `removeUserFromRoom(roomId, userId, options?)` | Remove user from room (admin operation) |
| `leaveRoom(roomId, options?)` | Leave as the current user through `chat.leaveRoom`. Options: `{ abortSignal? }`. |
| `sendToRoom(roomId, message, options?)` | Send text message to room, returns a `SendMessageResult` (`{ messageId, etag }`). Options: `{ mentions?, replyTo?, abortSignal? }`. |
| `sendMessage(conversation, content, options?)` | Send text, base64 binary or ordered content items to a default or explicit conversation. Returns `{ messageId, etag }`. Options: `{ mentions?, replyTo?, metadata?, abortSignal? }`. |
| `dereference(request, options?)` | Load a persisted message item's referenced text, base64 binary or download URI. Request: `{ conversation, messageId, type, reference }`; options: `{ abortSignal? }`. |
| `editMessage(request, options?)` | Edit an authored message using its exact current etag. Request: `{ conversation, messageId, etag, content, mentions?, replyTo?, metadata? }`; options: `{ abortSignal? }`. Returns `EditMessageResult` (`{ etag }`). |
| `appendMessageItem(request, options?)` | Append one item. Request: `{ conversation, messageId, etag, type, isAttachment, content, metadata? }`. Returns `AppendMessageItemResult` (`{ itemIndex, etag }`). Options: `{ abortSignal? }`. |
| `updateMessageItem(request, options?)` | Replace one complete item. Request: `{ conversation, messageId, etag, itemIndex, item }`. Returns `UpdateMessageItemResult` (`{ etag }`). Options: `{ abortSignal? }`. |
| `deleteMessageItem(request, options?)` | Remove one item. Request: `{ conversation, messageId, etag, itemIndex }`. Returns `DeleteMessageItemResult` (`{ etag }`). Options: `{ abortSignal? }`. |
| `listRoomMessages(roomId, options?)` | Paged async iterator over room message history (auto-paginates). Use `for await` to stream every message, or `.byPage({ maxPageSize })` to load up to `maxPageSize` messages at a time. `options = { startId?, endId?, maxPageSize?, abortSignal? }` |
| `listConversationMessages(conversation, options?)` | Query default or explicit conversation history with the same paging, decoding and options as `listRoomMessages()`. Does not require a local room-cache entry; the service authorizes access. |

Empty history completes without yielding messages. `byPage()` yields empty
pages as returned by the service. Query failures reject iteration rather than
being returned as empty history.

Every asynchronous method accepts an optional final `options` argument
extending `OperationOptions` (`{ abortSignal?: AbortSignalLike }`) to
cancel in-flight invocations:

```ts
const ac = new AbortController();
setTimeout(() => ac.abort(), 5000);
await client.sendToRoom(roomId, "hi", { abortSignal: ac.signal });
```

Create a room with initial properties, or omit its title using `undefined`:

```typescript
const room = await client.createRoom(undefined, ["bob"], {
  properties: { category: "support", preferences: { language: "en" } },
});
const personalRoom = await client.createRoom();
```

Existing `createRoom("Title", members, options)` calls remain supported. Titles
may be empty strings and are limited to 256 UTF-16 code units. Initial properties
must be a JSON object; omission or `null` means no properties, while `{}` stores
an empty object. Nested values may be any JSON value. The complete serialized
properties JSON, including syntax and escaping, must fit in 64 KiB of UTF-16,
independently of the UTF-8 WebSocket encoding. The service validates these limits.
User IDs are deduplicated and the caller is included automatically. Pass
`options.roomId` to choose an ID or omit it for a service-generated one.

Create an additional conversation with an optional title of at most 256 characters:

```typescript
const { conversation, roomEtag } = await client.createConversation(roomId, { title: "Discussion" });
console.log(conversation.roomId, conversation.topicId, conversation.conversationId);
console.log(roomEtag); // Canonical room version after creating the conversation.
```

The service generates the IDs. Creation does not change the room's default
conversation: `sendToRoom()` and `listRoomMessages()` still use that default.
Use `sendMessage()` to send to that conversation and
`listConversationMessages()` to read its history:

```typescript
for await (const message of client.listConversationMessages(conversation)) {
  console.log(message.messageId, message.content);
}
const pages = client.listConversationMessages(
  { conversationId: conversation.conversationId },
  { startId: "0", maxPageSize: 50 },
).byPage({ maxPageSize: 20 });
```

Address a conversation with `{ conversationId }`, `{ roomId, topicId }`, or
`{ roomId }` for its default topic. Supplied IDs must agree; the service validates
them, membership and history permission. Explicit history queries do not add
rooms to the local joined-room cache. `listRoomMessages()` retains its existing
cache check and selects the cached default conversation. Neither method yields
messages for empty history; both propagate query failures and use the same
codec decoding. Agent history preserves stored items and loads externally stored
Text items for decoding; binary media remains available for explicit dereference.

`createConversation()` returns `{ conversation, roomEtag }`, not a bare
ChatConversation. Pass `result.conversation` to `sendMessage()` when using the
result without destructuring. `roomEtag` is the canonical room version after
creation and may become stale after subsequent changes; it is not a message
etag and must not be used to edit a message. Chat creation sends ConversationCreated
to every room connection except the calling connection, including other
connections belonging to the caller.

Listen for these service notifications with `conversation-created`:

```typescript
client.on("conversation-created", ({ conversation, title, state, roomEtag }) => {
  console.log(conversation, title, state, roomEtag);
});
```

The event exposes the stored title, initial state `"Normal"` and the room etag
after creation. For known rooms, the cached etag is updated before listeners
run; room title, properties, default conversation and membership are unchanged.
Unknown or departed rooms are not added to the joined-room cache. Notifications
are applied in receive order without comparing opaque etag strings.
The invoking chat connection uses the `createConversation()` result instead;
the SDK does not synthesize a local creation event. REST creation notifies all
room connections. This event does not maintain a local conversation list.

REST conversation replacements, updates, archiving and soft deletion emit
`conversation-updated` to all room connections:

```typescript
client.on("conversation-updated", ({ conversation, title, state, roomEtag }) => {
  console.log(conversation, title, state, roomEtag);
});
```

`state` is `"Normal"`, `"Archived"` or `"SoftDeleted"`. Known cached rooms have
their etag updated before listeners run; other room fields and membership are
preserved. A soft-deleted conversation does not remove its room. Unknown or
departed rooms are not added to the cache. As with creation events, versions
are applied in receive order without sorting opaque etags. Applications manage
their own conversation lists and can remove/mark entries based on state.
`off("conversation-updated", listener)` removes the application listener, not
the SDK's internal cache handling. The SDK does not expose REST topic mutation
methods as part of this event implementation.

To read members with their roles instead of only the IDs in room detail:

```typescript
const members = await client.getRoomMembers(roomId);
for (const member of members) {
  console.log(member.userId, member.role);
}
```

This fetches the current list from the service. Roles are strings and may
include custom role names; the result is not maintained as a local member cache.

`GetRoom` defaults `withMembers` to `false` when omitted. Consequently,
`getRoomDetail(roomId)` and `getRoomDetail(roomId, { withMembers: false })`
return no `members` field; this is not an empty member list. Pass
`{ withMembers: true }` to request member IDs, or use `getRoomMembers()` for
IDs and roles. `refreshRoom()` follows the same request default: its returned
snapshot omits unrequested members, although an existing member list in the
joined-room cache is retained when refreshing the same room instance. A cached
list therefore does not prove that the latest GetRoom response included members.

Use `await client.leaveRoom(roomId)` to leave voluntarily, rather than the
administrative `removeUserFromRoom()` operation. On success a cached room is
removed before the `"room-left"` listener runs; the event fires once even if
the service also sends a RoomLeft notification. If the room is not cached,
the request still goes to the service and a successful departure cancels its
Agent streams and recovery reads, but no local event is synthesized.
Invocation failure alone does not remove cached membership or emit an event.
Fallback cleanup after `leaveRoom()` or self-removal applies only to the
membership/session captured before the invocation, even when no room was cached.
If a RoomLeft followed by RoomJoined,
a new join, or a session restart occurs while the request is pending, the old
response does not evict the new membership, cancel its Agent streams, or emit a
second room-left. Room-property updates and refreshes alone do not count as a
new membership and do not suppress a valid fallback leave. Failed departures
and removal of another user do not cancel the caller's Agent work. Overlapping
departures share their current session scope without retaining uncached-room
tracking once the operations finish.

The current spec also sends RoomLeft during room deletion. That best-effort
notification can precede cleanup and be duplicated on retries. Refresh the
room list on reconnect and use both roomId and defaultConversationId to
distinguish a recreated room. Before removing cached membership or canceling
Agent streams, the SDK requires the notification's defaultConversationId to
match the cached room. Delayed notifications for an older incarnation and
duplicates for an already-removed room are ignored. Missing/empty default
conversation identities are logged and ignored rather than removing by roomId
alone. Explicit `leaveRoom()` and self-removal retain their existing behavior.
The public `room-left` event still contains roomId and title only.

Listen for canonical room updates with `room-updated`:

```typescript
client.on("room-updated", ({ room }) => {
  console.log(room.roomId, room.title, room.properties, room.etag);
});
```

The event contains the complete service snapshot, including
`defaultConversationId` and a required `etag`. Its properties replace the
previous object rather than merging; `null` clears them. Existing cached
rooms are updated before listeners run only when defaultConversationId matches,
retaining any previously fetched member IDs for that same room incarnation.
Notifications for an older incarnation do not overwrite the current cache,
but their events are still exposed. Unknown or departed rooms are not added
to the joined-room cache. The event is not a join signal.
The public `RoomInfo.etag` is optional because RoomJoined does not supply it;
room detail and RoomUpdated do. Stopped-state snapshots retain known etags.
Updates are applied in receive order without comparing opaque etag strings.
If a version is stale, fetch fresh room detail before retrying an update.

For chat property updates, RoomUpdated excludes only the updating connection;
other connections of the same user still receive it. REST room replacement
notifies all room connections. Historical test results for caller delivery
describe the earlier service contract, not this updated exclusion rule.

User properties are free-form JSON objects (`UserProperties`, a
`Record<string, unknown>`) and are read from the service, not a local cache.
Setting properties replaces the entire object rather than merging fields:

```typescript
await client.setCurrentUserProperties({
  nickname: "Alice",
  preferences: { theme: "dark" },
});
const mine = await client.getCurrentUserProperties();
const other = await client.getUserProperties("bob");
await client.setCurrentUserProperties({}); // Clear all properties.
```

All three methods accept an optional final options object with `abortSignal`.
Service failures are reported through `ChatError`; a property named `code`
is ordinary application data, not an error indicator.

The exported `UserProfile` type includes optional `properties` and `status`
objects from the login contract. Unset properties are omitted; unset or cleared
status is omitted rather than represented as `null` in that profile. This is
a type-level contract: ChatClient does not currently expose a cached login
profile. Use the user properties/status methods below to fetch current values.

User status (`UserStatus`) is a free-form JSON object or `null`. Reads go to
the service, and writes replace the complete object. For transport compatibility,
`setCurrentUserStatus(null)` sends `{}`: it replaces the status with an empty
object, **not** an unset/cleared status. Subsequent reads and status notifications
contain `{}`, not `null`. Nested null values in a supplied object are preserved.
Reads and incoming notifications still preserve service-returned `null`.

```typescript
import type { OnUserStatusUpdatedArgs } from "@azure/web-pubsub-chat-client";

const onStatus = (event: OnUserStatusUpdatedArgs) => {
  console.log(event.userId, event.status);
};
client.on("user-status-updated", onStatus);
await client.subscribeUserStatus("bob");
const status = await client.getUserStatus("bob");
await client.setCurrentUserStatus({ activity: "busy" });
await client.setCurrentUserStatus(null); // Sends {}; does not clear to null.
await client.unsubscribeUserStatus("bob");
client.off("user-status-updated", onStatus);
```

All five status methods accept optional `abortSignal` options. Registering a local listener
does not create a service subscription, and removing it does not unsubscribe.
Likewise, unsubscribing does not remove local listeners. Subscriptions belong
to the connection; subscribe again after stop/start. The connection performing
a status update is excluded from that update's notification, even if it is
subscribed to its own user. The SDK does not synthesize a local status event.

**Transport compatibility:** `@azure/web-pubsub-client@1.2.0` preserves top-level
JSON `null` responses, so reading an unset status works, but its invocation
serializer still omits top-level `null` request payloads. Normalizing null to
`{}` in the status setter avoids that request path and intentionally differs
from the service's true null-clear semantics. This SDK method currently cannot
clear status to service-side null.

Include mentions or a reply target in the same options object:

```ts
await client.sendToRoom(roomId, "Hello @bob!", {
  mentions: ["bob"],
  replyTo: "previous-message-id",
});
```

These properties are included in both the sent message and the sender's local
`message` event. Each property can be omitted or set to `null`; mention entries
must be strings. `sendToRoom()` does not expose custom metadata; use
`sendMessage()` when metadata or richer content is needed.

#### Full messages and attachments

`sendMessage()` accepts `ChatConversation`: use `{ roomId }` for the default
topic, `{ roomId, topicId }`, or `{ conversationId }`. When multiple IDs are
supplied they must agree. Exactly one of `text`, `binary`, or a non-empty `items`
array must be set in `MessageContent`. Binary strings are base64-encoded bytes.
The service validates content, metadata, mentions, references and reply targets.

```typescript
await client.sendMessage({ roomId }, { text: "Hello" }, {
  mentions: ["bob"],
  metadata: { category: "greeting" },
});
await client.sendMessage(conversation, {
  items: [
    { type: "Text", isAttachment: false, content: { text: "A small attachment" } },
    {
      type: "Binary",
      isAttachment: true,
      content: { binary: "AAEC/w==" },
      metadata: { contentType: "application/octet-stream", fileName: "sample.bin", size: 4 },
    },
  ],
});
```

Each item declares `type: "Text" | "Binary"` and `isAttachment`, with inline
`content.text` / `content.binary` or `content.reference`. To send an existing
reference, copy its `storageType` and opaque `uri` without parsing the URI.
The service externalizes inline attachment items: recipient notifications and
history contain `content.reference` instead of the attachment bytes. Item
metadata supports `contentType`, `fileName`, `size`, and a `custom` string map.
Use `dereference()` to load a persisted item's referenced content.

As with `sendToRoom()`, the sender observes one locally synthesized `message`
event after a successful send. For `sendMessage()` this event contains the
submitted content, not a persisted snapshot: inline attachments remain inline,
and server-generated `createdAt` is absent. Read history to obtain
stored references through `listRoomMessages()` or `listConversationMessages()`.
The latest service contract returns `{ id, etag }` for both SendTextMessage and
SendMessage. The etag identifies the initial persisted version and can be used
for editing, but may become stale. The SDK returns
`{ messageId, etag }`, while also copying the response etag into
`event.message.etag` in the sender's local echo for both `sendToRoom()` and
`sendMessage()`. The sending connection does not receive its own MessageCreated.
Service notifications and `sendMessage()` local echoes include an optional
`event.conversation` so messages from different topics can be distinguished.
The existing `sendToRoom()` local echo remains unchanged.

The stored body is limited to 65536 bytes after attachment externalization.
Each externalized inline attachment is limited to 983025 bytes. Text sizes use
UTF-8; binary sizes use decoded bytes. Message and custom item metadata allow
at most 16 entries, keys at most 32 characters and values at most 64 characters.
Mentions allow at most 10 existing user IDs; `replyTo` must identify a message
in the same conversation. Service validation errors reject without a local echo.
Mention IDs must match the .NET pattern
`^(?!\.{1,2}\z)[^\s\p{Cc}\/\\#?:;]{1,64}\z`: no whitespace or control characters,
no `/`, `\`, `#`, `?`, `:`, `;`, and neither `.` nor `..` as a whole ID.
The service performs validation; the SDK does not duplicate this .NET regex.

#### Loading attachments

Pass the containing message's identity, the item's `"Text"` / `"Binary"` type
and its `content.reference` to `dereference()`. There is no `item` wrapper or
`itemIndex` parameter:

```typescript
const conversation = { roomId };
for await (const message of client.listRoomMessages(roomId)) {
  for (const item of message.content.items ?? []) {
    const reference = item.content?.reference;
    if (!reference || (item.type !== "Text" && item.type !== "Binary")) continue;
    const result = await client.dereference({
      conversation,
      messageId: message.messageId,
      type: item.type,
      reference,
    });
    console.log(result.text, result.binary, result.downloadUri);
  }
}
```

`DereferenceResult.binary` is base64, not a `Uint8Array`; decode it as needed
(for example `Buffer.from(result.binary, "base64")` in Node). Table attachments
return inline text or base64 binary. The SDK does not automatically fetch a
returned `downloadUri`.
Text, binary and download fields may be absent or `null`, so check which was returned.

The caller must currently be a room member with `room.history` permission.
The service checks that the type and reference belong to the same item in the
current persisted message; removed, replaced or unrelated references cannot be
used to read that message's attachments. Copy the reference unchanged, without
parsing its URI. For Agent streaming, wait for a subsequent checkpoint before
loading the persisted message and its references.

#### Agent images and attachment replay

Live Agent messages retain attachment flags, media metadata and original array
positions. A generated image is a `Binary` placeholder with empty `content`,
not inline image bytes or a dereference-ready URI. Its `metadata.contentType`,
`fileName` and `size` are retained when supplied. Text attachments remain Text;
metadata maps replace previous maps without losing accumulated content.

media metadata alone does not imply Binary. Binary inference applies only to
empty attachment placeholders without codec metadata. Once an item's type is
known, subsequent empty or metadata-only updates preserve it, so Text attachment
data still reaches both `content.text` and its codec.

An attachment-only update emits a `message` event even when it produces no
AG-UI event. In that case `decodedMessage.delta` is undefined, not a repeated
text delta. Unknown positions in a partially observed stream are empty item
placeholders rather than compressed indexes.

Before allocating live item placeholders, the SDK requires itemId to be a safe
integer in the range 0 through 65535. This is a conservative defensive bound
derived from the service's 65536-byte stored content body (each persisted item
requires at least one byte), not a new service item-count contract. Larger IDs
are logged and ignored before changing receiver or decoder state. History with
more than 65536 items is rejected before attachment loading or recovery seeding.

Wait for `message-checkpoint` before loading a live image:

```typescript
import type { OnMessageCheckpointArgs } from "@azure/web-pubsub-chat-client";

async function readCheckpointImage(checkpoint: OnMessageCheckpointArgs, itemIndex: number) {
  for await (const message of client.listConversationMessages(checkpoint.conversation)) {
    if (message.messageId !== checkpoint.messageId) continue;
    const item = message.content.items?.[itemIndex];
    if (item?.type !== "Binary" || !item.content?.reference) return;
    const result = await client.dereference({
      conversation: checkpoint.conversation,
      messageId: message.messageId,
      type: item.type,
      reference: item.content.reference,
    });
    return result.binary; // Base64 bytes, loaded only on demand.
  }
}
```

`message-checkpoint` carries roomId, streamId, conversation, messageId, etag
and optional itemIndex. It marks successful persistence of prior items, does
not replay a codec delta, and updates the receiver's etag for subsequent live
messages. A checkpoint may cover the whole message, so retain the live array
position when deciding which image to read. Snapshots can advance while being
queried; the returned history etag may be newer. The SDK does not download
images or automatically query history on every checkpoint of a healthy stream.

The latest service spec checks for checkpoints every 10 seconds while the
Agent runs, including before the first item. With no changed items it can repeat
the same checkpoint/etag without writing storage. Changed items are checkpointed
only after saving; a failed save does not replay an older checkpoint after
newer items. A repeated checkpoint is not a new content delta.

#### Agent mid-stream recovery

The SDK automatically recovers an observed Agent stream whose initial
MessageUpdated announcement was missed, including when a client starts while
generation is already in progress:

1. Ignore MessageItem updates until the first checkpoint, while still handling
   Close and endOfStream. The snapshot already contains the preceding items.
2. Fetch the message identified by conversation/messageId and buffer subsequent
   MessageItem updates on that same stream while the read is pending.
3. If the read etag matches the checkpoint, install that snapshot and replay the
   buffered updates in stream order. Never apply across a stream sequence gap;
   wait for a later checkpoint and recover again.
4. If etags differ, do not replay that buffer onto the read result. A final
   message (no streamId) can be used directly; otherwise restart from a later
   checkpoint and buffer only the updates after it.

Recovery uses the checkpoint's exact message ID (without converting uint64 IDs
to JavaScript numbers) to query history. External Text attachments are loaded
for codec reconstruction; Binary references and their metadata are preserved
without downloading image bytes. Internal recovery reads, including Text
attachment loading, can run during room hydration in `start()`; the public
`dereference()` method still requires `start()` to have completed.
The recovered baseline is emitted through
`message` with `decodedMessage.delta` undefined, followed by new live updates
for the same message. Reconcile by conversation/message identity rather than
appending a new UI message for every emission. Recovery does not synthesize a
`message-updated` notification.

Stream-sequence duplicates are ignored; gaps invalidate the current baseline.
A later checkpoint can supersede an in-flight recovery read, and repeated
checkpoints do not duplicate content. During initial recovery the checkpoint
event is emitted once its baseline is installed. Healthy streams continue
exposing checkpoints without reloading history.

Each recovery read, including Text attachment loading, has a 30-second timeout.
The buffer is limited to 1024 frames and 4 MiB of UTF-16 serialized payload
accounting. A failed read, unsupported codec, timeout or buffer overflow is
logged; the SDK waits for a later checkpoint rather than applying uncertain
content. Leave, stop/restart and clearing codecs cancel pending recovery and
discard late results. Cancellation (including message deletion) immediately
stops decoding and releases recovery registration without waiting for generation
to finish. A discard-only reader continues consuming the same transport iterator,
reusing any outstanding read, until the transport ends or fails. It emits no
message/checkpoint events, performs no recovery reads and does not cancel the
Agent's upstream generation. This prevents unread frames from accumulating in
the transport after the recovery handler returns; terminal drain errors are
logged. Streams delivered while the chat client is not started are drained in
the same way.

When a handler for the same room/stream is replaced,
the old handler's cleanup cannot remove the active replacement's recovery.
Close/end before a checkpoint does not expose partial
text; a normal stream end can still finish an already-started snapshot read.
Close error codes and transport failures are logged, not exposed as a new
public lifecycle event.

This recovers streams actually observed by the connection, not a proactive
scan of all in-progress room messages. If the stream ends before a usable
checkpoint is received, explicitly query history. Reliable transport recovery
of an existing connection and this checkpoint-based new-connection recovery
are separate mechanisms.

Historical messages retain the exact stored content/items, references, item
order and media metadata. Codec decoding is a separate `decodedMessage`
projection. For externally stored Text items in codec-backed messages, history
queries call `dereference()` to obtain text for replay while keeping the
original `content.reference` in the returned message. Missing/unreadable
attachments reject the history query; a download-only response cannot be used
as decoded text. Binary items are not parsed as AG-UI text and are not
automatically downloaded. Custom codecs receive the item type, attachment
flag, media fields and original reference as well as loaded text when applicable.

#### Editing messages

Use `event.message.etag` from the sender's local `message` event, history, or a
`message-updated` notification. Local send echoes include the service response's
initial etag; sending also returns `{ messageId, etag }`. An etag may become
stale after a later update:

```typescript
client.on("message-updated", ({ conversation, message }) => {
  // Replace the stored message in your UI and retain its new etag.
  console.log(conversation, message.messageId, message.etag, message.content);
});
const edited = await client.editMessage({
  conversation: { roomId },
  messageId,
  etag: currentEtag,
  content: { text: "Updated text" },
  metadata: null,
});
console.log(edited.etag); // Version produced by this edit; usable for the next edit.
```

Content is required and replaces the whole body using `sendMessage()`'s
content and storage-size rules. For `mentions`, `replyTo`, and `metadata`,
omission preserves the existing field, `null` clears it, and supplied values
replace it. An empty mentions array clears mentions; an empty metadata object
replaces metadata with `{}`. Editing mentions does not trigger an Agent run.

The caller must be the author, a current room member, and have
`room.publish_message` permission. A stale etag or `*` is rejected with
`MessageETagMismatch`; reload before retrying instead of overwriting newer edits.
The latest service EditMessage response is `{ etag }`, identifying the version
produced by the edit; it is not a complete message snapshot. The service sends
MessageUpdated to all room connections, including the editor, with the same
etag. A later update may make it stale. The SDK returns `{ etag }` as an
`EditMessageResult`; use `message-updated` to obtain the complete message.
There is no local echo. Update events may
arrive before the invocation resolves.

Edits may reorder, repeat or remove references already present anywhere in
the original message. A reference not in that message is rejected with
`InvalidMessageReference`; use inline content for a new/replacement attachment.
The service compares storage types case-insensitively and URIs exactly.
Replaced attachment references are not automatically deleted from storage.
After an unsuccessful edit, reload the message to determine its persisted state.

`message-updated` also exposes complete service snapshots for Agent messages
and stream announcements, without codec reconstruction, so stored attachment
references are preserved. Agent live deltas still use the existing `message`
event. Attachment/history preservation and checkpoint handling are described
above, including automatic checkpoint-based mid-stream recovery.

Successful REST message PATCH also sends MessageUpdated to every room
connection, with the same committed etag as its REST response. Rejected writes
do not broadcast. The SDK's `message-updated` event exposes these notifications
through the same handler; this does not add a REST mutation method.

#### Message deletion notifications

A successful REST message delete notifies room connections. Subscribe with
`on("message-deleted", listener)`; `OnMessageDeletedArgs` contains
`{ roomId, conversation, messageId }`. Remove the message from your application
state using its conversation identity and message ID; ignore an already-absent
message. Repeated service notifications are forwarded, not deduplicated against
an SDK message cache. Unregister with `off("message-deleted", listener)`.

```typescript
client.on("message-deleted", ({ conversation, messageId }) => {
  // Remove messageId from this conversation's UI state, if present.
  console.log("Message deleted", conversation.conversationId, messageId);
});
```

The SDK stops matching announced or active Agent streams and pending recovery
reads before emitting the deletion event, so their late results cannot restore
that message. Other conversations' messages with the same ID are unaffected.
An active stream without an identity waits until its checkpoint to match a
previously observed deletion. Room membership/cache is unchanged.

Failed REST deletes do not notify. `deleteMessageItem()` removes only one item
and continues to emit `message-updated`, not `message-deleted`. This notification
support does not add a `chat.deleteMessage` invocation or REST mutation helper.

#### Editing individual message items

```typescript
const appended = await client.appendMessageItem({
  conversation, messageId, etag,
  type: "Text", isAttachment: false, content: { text: "Another item" },
});
const updated = await client.updateMessageItem({
  conversation, messageId, etag: appended.etag, itemIndex: appended.itemIndex,
  item: { type: "Text", isAttachment: false, content: { text: "Replacement" } },
});
const deleted = await client.deleteMessageItem({
  conversation, messageId, etag: updated.etag, itemIndex: appended.itemIndex,
});
```

These operations require the author to be a current room member with
`room.publish_message`. Each request needs the exact current message etag;
stale values, `*` and concurrent changes return `MessageETagMismatch`.
Returned etags can be used for subsequent changes but may become stale.
The service sends the complete message through `message-updated`, including to
the calling connection; the SDK does not synthesize a local echo. Notifications
may arrive before the operation resolves. These operations do not trigger an
Agent request.

Append preserves existing content and returns the zero-based appended index.
Top-level text/binary becomes item 0 before appending. Update replaces a complete
item, treating top-level text/binary as item 0. Delete shifts later items earlier
without deleting stored attachment data. Out-of-range indices and deleting the
last item return `InvalidRequest`. Other items and message-level fields remain
unchanged.

Append item fields are at the request's top level; update uses an `item` wrapper.
Inline content must match the item's type and contain exactly one of text, binary
or reference. References can only reuse those already in the original message;
new attachments must be inline. Metadata validation, attachment externalization
and storage limits follow editing. After an error, reload before retrying,
especially for append, to avoid duplicate items.

#### Conditional room updates and conversation listing

```typescript
const room = await client.refreshRoom(roomId);
const result = await client.updateRoomProperties({
  roomId, etag: room.etag, title: "New title",
  properties: { category: "discussion", optionalValue: null },
});
console.log(result.etag);
// The invoking connection receives no room-updated event; refresh explicitly.
const fresh = await client.refreshRoom(roomId);
```

`updateRoomProperties()` returns only the resulting version, not a complete room
snapshot. It does not update the local cache from the request or returned etag,
automatically read back state, or synthesize a `room-updated` event. Use
`refreshRoom()` to fetch canonical state and refresh an eligible cached entry.
Other connections, including those for the same user, receive actual updates
through `room-updated`. A returned etag can already be stale after a concurrent
change. Conflicts and uncertain outcomes require an explicit read and a
caller-controlled decision to retry; the SDK adds no automatic write retries.
Service versions that still notify the invoking connection are also supported:
the normal notification handler updates the cache and emits the event. The
method itself does not synthesize either; applications must not depend on
receiving their own write notification.

- `UpdateRoomProperties` requires membership and `room.update_properties`.
  An omitted or null title is unchanged. Omitted properties are unchanged,
  null clears them, and an object **replaces the whole properties object**,
  removing unspecified fields; `{}` stores an empty object. Null-valued fields
  are stored, not deleted. The replacement JSON must fit in 64 KiB of UTF-16.
  This is not a shallow merge. Only the canonical room title and properties
  change; members and default-conversation/topic metadata remain unchanged.
  The request must include the exact room `etag` from GetRoom or an earlier
  successful update. A stale value, `*`, or a concurrent change returns
  RoomETagMismatch without overwriting the room. Even a no-op checks the etag
  and returns the unchanged version. Success returns `{ etag }`; actual writes
  send RoomUpdated to all room connections except the caller, whereas
  no-ops and rejected updates do not.
- `ListConversations` (plural) is now Done. Its required `parentRoom` selects
  one active room of which the caller is a member. Missing/null/empty/invalid
  values are rejected. Results include default and archived conversations but
  not deleted ones. Flags independently request title, properties (currently
  null) and an approximate message timestamp (possibly null or lagging). There
  is no ordering or pagination guarantee. Use `listConversations(parentRoom,
  options?)`; it returns the service array without updating room or conversation
  caches. Room membership and parentRoom validation are enforced by the service,
  not by the local joined-room cache.

Room ETags are opaque versions, not sortable counters. Concurrent notifications
can arrive out of order and a later write can invalidate an ETag before delivery.
On RoomETagMismatch, fetch GetRoom again before retrying. Notifications follow
persistence: delivery failure does not prove the write failed, so reload state.

Use explicit recovery after a room-version conflict or an uncertain write:

```typescript
const room = await client.refreshRoom(roomId, { withMembers: true });
console.log(room.etag, room.defaultConversationId, room.properties, room.members);
// Review the fetched state before explicitly retrying your intended write.
```

`refreshRoom()` reads GetRoom and returns `RoomSnapshot` with a required etag.
Unlike `getRoomDetail()`, it also refreshes an existing joined-room cache entry
when that entry has not changed during the read. Canonical fields replace the
old snapshot, so omitted properties remove previously cached properties.
Unrequested member IDs are retained if already cached for the same
defaultConversationId; requested members replace them. If a changed default
conversation identifies a recreated room, old Agent streams are canceled and
a new membership generation is established without carrying over old member
IDs. No synthetic room or conversation event is emitted.

If a notification, another refresh, leave/rejoin or stop/start changes the
cache entry while the read is pending, the response does not overwrite that
entry. Unknown/departed rooms are never added. The method still returns the
fetched snapshot, which may already be stale; it does not promise a newer
version than a concurrently received notification. It never sorts etags,
automatically retries a write, merges a failed write's properties, or assumes
that a notification delivery error means persistence failed. Read failures
reject and do not evict cached membership. Use the fetched etag with
`updateRoomProperties()` only after reviewing the state.

The service now defines history `start` and `end` as **exclusive** bounds.
Omission, null and an empty string mean unbounded. Non-empty bounds must be
ASCII decimal IDs without sign, whitespace or leading zeros (except `0`), in
the range 0 through 18446744073709551615. InvalidRequest identifies an invalid
field. Both history methods forward these bounds as `startId`/`endId`.

The OpenAPI document models service payloads; the API table above identifies
the methods exposed by the current ChatClient.

#### Errors

Operations reject with a `ChatError` (extends `Error`) carrying a
service-defined `code`. Known codes are exposed as `KnownChatErrorCode`;
the service may return additional codes in newer versions, so always
handle the unknown-code case.

```ts
import { ChatError, KnownChatErrorCode } from "@azure/web-pubsub-chat-client";

try {
  await client.sendToRoom(roomId, "hi");
} catch (err) {
  if (err instanceof ChatError && err.code === KnownChatErrorCode.UnknownRoom) {
    // re-join or refresh local state
  } else {
    throw err;
  }
}
```

| Code | Meaning |
|------|---------|
| `KnownChatErrorCode.RoomAlreadyExists` | Tried to create a room whose `roomId` is already in use. |
| `KnownChatErrorCode.UserAlreadyInRoom` | Adding a user that is already a member. |
| `KnownChatErrorCode.NoPermissionInRoom` | Caller lacks permission to perform the operation. |
| `KnownChatErrorCode.NotStarted` | An API was called before `start()` resolved. |
| `KnownChatErrorCode.UnknownRoom` | The room is not in the client's local cache (joined or created). |
| `KnownChatErrorCode.InvalidServerResponse` | The service returned a malformed response. |

#### Event Listeners

Chat events use the same shape as the underlying `WebPubSubClient`:
one `on(event, listener)` overload per event, returning `void`, paired
with `off(event, listener)` for removal. Pass the same callback
reference to `off()` to unregister.

```ts
const onMsg = (event) => {
  console.log(event.message.content.text);
};
client.on('message', onMsg);
// later
client.off('message', onMsg);
```

| Event name | Listener argument | Description |
|------------|-------------------|-------------|
| `started` | `OnStartedArgs` | `start()` completed successfully — `userId` and `rooms` are populated. |
| `stopped` | `OnStoppedArgs` | The client transitioned to not-started (explicit `stop()` or transport-driven); `previousState` snapshots its `userId` and `rooms` before it stopped. |
| `message` | `OnMessageArgs` | New message received (or sent by this client). |
| `message-updated` | `OnMessageUpdatedArgs` | Complete service message snapshot after an update, including the editor's connection and Agent stream announcements. |
| `message-deleted` | `OnMessageDeletedArgs` | Deleted message identity (`roomId`, `conversation`, `messageId`); remove idempotently from application state. |
| `message-checkpoint` | `OnMessageCheckpointArgs` | Persisted Agent stream snapshot identity and etag; use history then dereference for live attachments. |
| `user-status-updated` | `OnUserStatusUpdatedArgs` | A subscribed user's complete status changed; `status` is `null` when cleared. |
| `room-joined` | `OnRoomJoinedArgs` | This client joined a room. |
| `room-updated` | `OnRoomUpdatedArgs` | Complete canonical room snapshot; matching cached room incarnations are updated before listeners run. |
| `conversation-created` | `OnConversationCreatedArgs` | Conversation identity, stored title, state Normal and roomEtag; chat excludes only the invoking connection. |
| `conversation-updated` | `OnConversationUpdatedArgs` | REST conversation change, including Normal/Archived/SoftDeleted state and roomEtag; known room versions update before listeners run. |
| `room-left` | `OnRoomLeftArgs` | This client left a room. |
| `member-joined` | `OnMemberJoinedArgs` | Another user joined a room this client is in. |
| `member-left` | `OnMemberLeftArgs` | Another user left a room this client is in. |

The underlying connection is managed internally and is not exposed. Use the
chat-level `started` / `stopped` events for lifecycle notifications;
lower-level connection events (`connected`, `disconnected`) are not
currently surfaced.

## Examples

See the [examples](./examples) directory for complete working examples.

## License

MIT
