import type { MessageInfo, RoomInfo, UserStatus, ChatConversation } from "./models.js";
import type { DecodedMessage } from "./messageCodec.js";

/**
 * A chat message payload. Extends the wire `MessageInfo` so existing
 * accessors keep working and reserves room for client-only metadata in
 * future revisions of the SDK.
 */
export interface ChatMessage extends MessageInfo {
  /** Codec-specific decoded projection, when the message declares a supported codec. */
  decodedMessage?: DecodedMessage;
}

/**
 * Argument of the `"started"` event listener. Fired after `start()`
 * completes successfully — the underlying connection is open, chat-
 * domain login has resolved, and `client.userId` / `client.rooms` are
 * populated. Mirrors the `On<Event>Args` shape used by the underlying
 * `WebPubSubClient` (e.g. `OnConnectedArgs`).
 */
export interface OnStartedArgs {
  /** The chat-domain identity of this client. Equivalent to `client.userId`. */
  userId: string;
}

/** Snapshot of the chat client's public state at a point in time. */
export interface ChatClientSnapshot {
  /** The chat-domain identity of the client. */
  userId: string;
  /** Rooms known to the client. */
  rooms: RoomInfo[];
}

/**
 * Argument of the `"stopped"` event listener. Fired when the chat
 * client transitions from started to not-started — either because
 * `stop()` was called or the underlying connection terminated.
 */
export interface OnStoppedArgs {
  /** Snapshot of the client state before it stopped. */
  previousState: ChatClientSnapshot;
}

/**
 * Argument of the `"message"` event listener. Naming mirrors the
 * `On<Event>Args` convention used by the underlying `WebPubSubClient`
 * (e.g. `OnGroupDataMessageArgs`).
 */
export interface OnMessageArgs {
  /** Room the message belongs to. */
  roomId: string;
  /** Conversation identity, included on service notifications and sendMessage's local echo. */
  conversation?: ChatConversation;
  /** The message. */
  message: ChatMessage;
}

/**
 * Argument of `"message-updated"`, carrying the full service message snapshot.
 * The snapshot is not reconstructed by a codec and preserves attachment references.
 */
export interface OnMessageUpdatedArgs extends OnMessageArgs {
  /** The conversation containing the updated message. */
  conversation: ChatConversation;
}

/** Argument of `"message-deleted"` after the service deletes a complete message. */
export interface OnMessageDeletedArgs {
  /** Room that contained the message. */
  roomId: string;
  /** Conversation containing the deleted message; message IDs are conversation-scoped. */
  conversation: ChatConversation;
  /** ID of the deleted message. */
  messageId: string;
}

/** A successfully persisted message-stream checkpoint; not an item delta. */
export interface OnMessageCheckpointArgs {
  /** Room containing the persisted message. */
  roomId: string;
  /** The message stream's identity. */
  streamId: string;
  /** Conversation and message identity to use when reloading history. */
  conversation: ChatConversation;
  messageId: string;
  /** Opaque persisted message version. */
  etag: string;
  /** Item position when a checkpoint targets an item; otherwise omitted. */
  itemIndex?: number | null;
}

/** Argument of the `"user-status-updated"` event for a subscribed user. */
export interface OnUserStatusUpdatedArgs {
  /** Id of the user whose status changed. */
  userId: string;
  /** The user's complete current status, or null when cleared. */
  status: UserStatus;
}

/** Argument of the `"room-joined"` event listener. Fired when the current client joins a room. */
export interface OnRoomJoinedArgs {
  /** The room that was joined. */
  room: RoomInfo;
}

/** Argument of `"room-updated"`, carrying a complete canonical room snapshot. */
export interface OnRoomUpdatedArgs {
  /** Updated room; null properties mean none are set, not an omitted patch. */
  room: RoomInfo & {
    /** Canonical room version after the write; opaque and not sortable. */
    etag: string;
    /** Default conversation identity. */
    defaultConversationId: string;
    /** Complete replacement properties, or null when cleared. */
    properties: Record<string, unknown> | null;
  };
}

/** Argument of `"conversation-created"` after chat or REST creates a conversation. */
export interface OnConversationCreatedArgs {
  /** The newly created conversation. */
  conversation: ChatConversation;
  /** The stored conversation title. */
  title: string;
  /** Initial conversation state. */
  state: "Normal";
  /** Canonical room version after creation; opaque and not sortable. */
  roomEtag: string;
}

/** Argument of `"conversation-updated"` after a REST conversation change. */
export interface OnConversationUpdatedArgs {
  /** The changed conversation. */
  conversation: ChatConversation;
  /** The stored conversation title. */
  title: string;
  /** Current state, including archiving and soft deletion. */
  state: "Normal" | "Archived" | "SoftDeleted";
  /** Canonical room version after the change; opaque and not sortable. */
  roomEtag: string;
}

/** Argument of the `"room-left"` event listener. Fired when the current client leaves a room. */
export interface OnRoomLeftArgs {
  /** Id of the room that was left. */
  roomId: string;
  /** Title of the room that was left. */
  title: string;
}

/** Argument of the `"member-joined"` event listener. Fired when another user joins a room this client is in. */
export interface OnMemberJoinedArgs {
  /** Id of the room the member joined. */
  roomId: string;
  /** Title of the room the member joined. */
  title: string;
  /** Id of the user who joined. */
  userId: string;
}

/** Argument of the `"member-left"` event listener. Fired when another user leaves a room this client is in. */
export interface OnMemberLeftArgs {
  /** Id of the room the member left. */
  roomId: string;
  /** Title of the room the member left. */
  title: string;
  /** Id of the user who left. */
  userId: string;
}
