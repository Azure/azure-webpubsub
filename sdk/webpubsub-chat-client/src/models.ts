/**
 * Public domain model types for the chat client.
 *
 * These are hand-curated, standalone shapes that make up the SDK's public
 * surface. They expose a curated *subset* of the wire schemas in
 * `generatedTypes.ts` — an internal, auto-generated file — declared
 * independently so the generated OpenAPI aggregates (`components`,
 * `Schemas`, `paths`, ...) never leak into the public API. Internal-only
 * fields are intentionally omitted from some models even though the wire
 * types still carry them.
 *
 * A compile-time guard in `modelGuards.ts` fails the build if any field
 * these models *do* expose drifts out of sync with the generated wire
 * types, so regenerating the schema (`npm run generate:types`) surfaces
 * shape changes here instead of silently diverging.
 */

/** Metadata associated with one message content item. */
export interface MessageContentItemMetadata {
  /** MIME type of the item. */
  contentType?: string | null;
  /** Suggested file name. */
  fileName?: string | null;
  /** Size of the content in bytes. */
  size?: number | null;
  custom?: Record<string, string> | null;
}

/** An opaque content storage location; copy it without parsing its URI. */
export interface ContentItemReference {
  /** Storage provider type. */
  storageType: string;
  /** Provider-owned opaque URI. */
  uri: string;
}

/** Inline item content or a reference to externally stored content. */
export interface MessageContentItemContentOrReference {
  /** Inline text. */
  text?: string | null;
  /** Inline binary data encoded as base64. */
  binary?: string | null;
  /** Storage reference; the containing item declares its Text or Binary type. */
  reference?: ContentItemReference | null;
}

/** One item in an item-backed message. */
export interface MessageContentItem {
  type?: string;
  content?: MessageContentItemContentOrReference;
  metadata?: MessageContentItemMetadata | null;
  isAttachment?: boolean;
}

/**
 * Message payload. Sends require exactly one of text, binary, or a non-empty
 * items array. Binary strings use base64 encoding, not raw bytes.
 */
export interface MessageContent {
  /** Plain text content. */
  text?: string | null;
  /** Binary content encoded as base64. */
  binary?: string | null;
  /** Ordered content items, including optional attachments. */
  items?: MessageContentItem[] | null;
}

/** A single chat message. */
export interface MessageInfo {
  /** Service-assigned message id, unique and monotonically increasing within a conversation. */
  messageId: string;
  /** User id of the sender. */
  createdBy?: string;
  /** Creation timestamp, as returned by the service. */
  createdAt?: string;
  /** Body type of the message (service-defined). */
  bodyType?: string;
  /** Concrete body type of the message, when provided. */
  messageBodyType?: string;
  /** Message payload. Text messages populate `text`; binary messages populate `binary`. */
  content: MessageContent;
  /** Message metadata, including the agent codec discriminator when present. */
  metadata?: Record<string, string> | null;
  /** Active group-stream identifier for this message. */
  streamId?: string | null;
  /** Latest persisted entity tag, including streaming checkpoints. */
  etag?: string | null;
  /** Id of the message this one replies to, when applicable. */
  replyTo?: string | null;
  /** Mentioned user ids. The list may be omitted or null; individual ids must be strings. */
  mentions?: string[] | null;
}

/**
 * Identifies a chat conversation. Service responses include all three fields.
 * Requests may use conversationId, roomId/topicId, or roomId for the default topic.
 */
export interface ChatConversation {
  /** The room containing this conversation. */
  roomId?: string | null;
  /** The topic within the room. */
  topicId?: string | null;
  /** Service-assigned identity in the form `c.<roomId>.<topicId>`. */
  conversationId?: string | null;
}

/** A conversation returned by a room-scoped listing. */
export interface ConversationInfo {
  /** Service-assigned conversation identity. */
  conversationId: string;
  /** The room containing this conversation. */
  parentRoom: string;
  /** The topic within the room, when supplied. */
  topicId?: string | null;
  /** Included when requireTitle is true. */
  title?: string | null;
  /** Included when requireProperties is true; currently always null. */
  properties?: null;
  /** Included when requested; approximate, possibly lagging, or null when unavailable. */
  approximateMessageTimestamp?: string | null;
}

/** Result of creating a conversation and the resulting canonical room version. */
export interface CreateConversationResult {
  /** The service-assigned room, topic and conversation IDs. */
  conversation: ChatConversation;
  /** Room version after creation; may become stale after a subsequent room change. */
  roomEtag: string;
}

/** A message edit with a required current etag and complete replacement content. */
export interface EditMessageRequest {
  /** The conversation containing the message. */
  conversation: ChatConversation;
  /** The message to edit. */
  messageId: string;
  /** Exact current message version; stale values and the wildcard are rejected. */
  etag: string;
  /** Complete replacement content, using the same rules as sendMessage. */
  content: MessageContent;
  /** Omit to preserve mentions, or use null/an empty array to clear them. */
  mentions?: string[] | null;
  /** Omit to preserve the reply target, or use null to clear it. */
  replyTo?: string | null;
  /** Omit to preserve metadata; null clears it, and an object replaces it. */
  metadata?: Record<string, string> | null;
}

/** Version produced by a successful message edit. */
export interface EditMessageResult {
  /** Updated message etag; may become stale after a subsequent update. */
  etag: string;
}

/** Appends one item using the exact current message version. */
export interface AppendMessageItemRequest {
  /** The conversation containing the message. */
  conversation: ChatConversation;
  /** The message to append to. */
  messageId: string;
  /** Exact current message version; stale values and the wildcard are rejected. */
  etag: string;
  /** Type of the inline or referenced content. */
  type: "Text" | "Binary";
  /** Whether inline content is externalized as an attachment. */
  isAttachment: boolean;
  /** Exactly one of text, binary or an existing reference. */
  content: MessageContentItemContentOrReference;
  /** Optional item metadata. */
  metadata?: MessageContentItemMetadata | null;
}

/** Position and message version produced by a successful append. */
export interface AppendMessageItemResult {
  /** Zero-based index of the appended item. */
  itemIndex: number;
  /** Updated message version; may become stale after a subsequent update. */
  etag: string;
}

/** Replaces one complete item using the exact current message version. */
export interface UpdateMessageItemRequest {
  /** The conversation containing the message. */
  conversation: ChatConversation;
  /** The message to update. */
  messageId: string;
  /** Zero-based item index; top-level text or binary is treated as item 0. */
  itemIndex: number;
  /** Complete replacement item. */
  item: MessageContentItem;
  /** Exact current message version; stale values and the wildcard are rejected. */
  etag: string;
}

/** Version produced by a successful item replacement. */
export interface UpdateMessageItemResult {
  /** Updated message version; may become stale after a subsequent update. */
  etag: string;
}

/** Removes one item using the exact current message version. */
export interface DeleteMessageItemRequest {
  /** The conversation containing the message. */
  conversation: ChatConversation;
  /** The message to update. */
  messageId: string;
  /** Zero-based index to remove; later items shift one position earlier. */
  itemIndex: number;
  /** Exact current message version; stale values and the wildcard are rejected. */
  etag: string;
}

/** Version produced by a successful item deletion. */
export interface DeleteMessageItemResult {
  /** Updated message version; may become stale after a subsequent update. */
  etag: string;
}

/** Identifies a persisted message item whose referenced content should be loaded. */
export interface DereferenceRequest {
  /** The conversation containing the message. */
  conversation: ChatConversation;
  /** The message containing the referenced item. */
  messageId: string;
  /** Content type copied from the containing item, not from its reference. */
  type: "Text" | "Binary";
  /** Storage location copied from the item's content.reference. */
  reference: ContentItemReference;
}

/** Content loaded from a message attachment, or a provider download location. */
export interface DereferenceResult {
  /** Decoded text content, when returned by the storage provider. */
  text?: string | null;
  /** Binary content encoded as base64, not raw bytes. */
  binary?: string | null;
  /** Download location, when returned instead of inline content. */
  downloadUri?: string | null;
}

/** A room member and the member's assigned role. */
export interface RoomMember {
  /** The member's user ID. */
  userId: string;
  /** Service-defined role name, including custom room roles. */
  role: string;
}

/** Metadata describing a room. */
export interface RoomInfo {
  /** Unique room id. */
  roomId: string;
  /** Canonical room version, when supplied by room detail or an update notification. */
  etag?: string;
  /** Display title of the room. */
  title: string;
  /** Free-form room properties, when set. */
  properties?: Record<string, unknown> | null;
}

/**
 * The detailed view of a room: a {@link RoomInfo} plus, optionally, its
 * member list. Returned by `createRoom()` and `getRoomDetail()`. Reserved
 * to grow with further room detail (e.g. conversations) over time.
 */
export interface RoomDetail extends RoomInfo {
  /**
   * User ids of the room's members. Populated when the members were
   * requested (e.g. `getRoomDetail(..., { withMembers: true })`) and
   * `undefined` otherwise.
   */
  members?: string[];
}

/** Conditional update of a room's canonical title and properties. */
export interface UpdateRoomPropertiesRequest {
  /** The room to update. */
  roomId: string;
  /** Exact current room version; stale values and the wildcard are rejected. */
  etag: string;
  /** Omit or pass null to preserve the title; an empty string clears it. */
  title?: string | null;
  /** Complete replacement object; omit to preserve, or pass null to clear. */
  properties?: Record<string, unknown> | null;
}

/** Room version produced by a successful conditional update, including a no-op. */
export interface UpdateRoomPropertiesResult {
  /** Resulting room version; may become stale after a subsequent room change. */
  etag: string;
}

/** Canonical room snapshot fetched explicitly for version recovery. */
export interface RoomSnapshot extends RoomDetail {
  /** Exact canonical room version at the time of the read; may subsequently become stale. */
  etag: string;
  /** The room's current default conversation. */
  defaultConversationId: string;
}

/** Free-form JSON properties associated with a chat user. */
export type UserProperties = Record<string, unknown>;

/** A user's complete JSON status object, or null when unset or cleared. */
export type UserStatus = Record<string, unknown> | null;

/** Profile of a chat user. */
export interface UserProfile {
  /** The user's id. */
  userId: string;
  /** Ids of rooms the user belongs to. */
  roomIds?: string[];
  /** User properties, omitted when none have been set. */
  properties?: UserProperties;
  /** User status, omitted when unset or cleared rather than serialized as null. */
  status?: NonNullable<UserStatus>;
}

/** Result of sending a message, returned by `sendToRoom()` or `sendMessage()`. */
export interface SendMessageResult {
  /** Service-assigned id of the sent message. */
  messageId: string;
  /** Initially persisted message version; may become stale after a later update. */
  etag: string;
}
