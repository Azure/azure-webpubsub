import {
  InvocationError,
  WebPubSubClient,
  WebPubSubClientCredential,
  WebPubSubDataType,
  type GroupStream,
} from "@azure/web-pubsub-client";
import { getPagedAsyncIterator, type PagedAsyncIterableIterator, type PageSettings } from "@azure/core-paging";
import { EventEmitter } from "events";
import {
  RoomInfo as WireRoomInfo,
  RoomInfoWithMembers as WireRoomInfoWithMembers,
  UserProfile as WireUserProfile,
  MessageRangeQuery,
  Notification,
  NewMessageNotificationBody,
  UpdateMessageNotificationBody,
  NewRoomNotificationBody,
  SendMessageResponse,
  ManageRoomMemberRequest,
  MemberJoinedNotificationBody,
  MemberLeftNotificationBody,
  RoomLeftNotificationBody,
  GetRoomMembersResponse,
  CreateRoomRequest,
} from "./generatedTypes.js";
import type { MessageInfo, RoomInfo, RoomDetail, SendMessageResult, UserProperties, UserStatus, ChatConversation, RoomMember, MessageContent, DereferenceRequest, DereferenceResult, EditMessageRequest, EditMessageResult, CreateConversationResult, RoomSnapshot } from "./models.js";
import type {
  ChatMessage,
  OnMemberJoinedArgs,
  OnMemberLeftArgs,
  OnMessageArgs,
  OnMessageUpdatedArgs,
  OnMessageDeletedArgs,
  OnMessageCheckpointArgs,
  OnUserStatusUpdatedArgs,
  OnRoomJoinedArgs,
  OnRoomUpdatedArgs,
  OnConversationCreatedArgs,
  OnConversationUpdatedArgs,
  OnRoomLeftArgs,
  OnStartedArgs,
  OnStoppedArgs,
} from "./events.js";
import type {
  ListRoomMessagesOptions,
  ListConversationMessagesOptions,
  OperationOptions,
  StartOptions,
  GetCurrentUserPropertiesOptions,
  SetCurrentUserPropertiesOptions,
  GetUserPropertiesOptions,
  GetCurrentUserStatusOptions,
  SetCurrentUserStatusOptions,
  GetUserStatusOptions,
  SubscribeUserStatusOptions,
  UnsubscribeUserStatusOptions,
  GetRoomDetailOptions,
  RefreshRoomOptions,
  GetRoomMembersOptions,
  LeaveRoomOptions,
  CreateRoomOptions,
  CreateConversationOptions,
  SendToRoomOptions,
  SendMessageOptions,
  DereferenceOptions,
  EditMessageOptions,
  AddUserToRoomOptions,
  RemoveUserFromRoomOptions,
} from "./options.js";
import type { AgentMessageReceiver } from "./agentMessageReceiver.js";
import type { AgentMessageCheckpoint } from "./agentMessageReceiver.js";
import { AgentStreamRecovery, discardGroupStream, sameConversation } from "./agentStreamRecovery.js";
import type { ConversationInfo } from "./models.js";
import type { ListConversationsOptions } from "./options.js";
import type {
  AppendMessageItemRequest, AppendMessageItemResult,
  UpdateMessageItemRequest, UpdateMessageItemResult,
  DeleteMessageItemRequest, DeleteMessageItemResult,
  UpdateRoomPropertiesRequest, UpdateRoomPropertiesResult,
} from "./models.js";
import type { UpdateRoomPropertiesOptions } from "./options.js";
import type { AppendMessageItemOptions, UpdateMessageItemOptions, DeleteMessageItemOptions } from "./options.js";
import { AgUiMessageCodec } from "./agUiCodec.js";
import type { MessageCodec } from "./messageCodec.js";
import { ReceiverFactory } from "./receiverFactory.js";

import { ERRORS, INVOCATION_NAME } from "./constant.js";
import { logger } from "./logger.js";
import { isWebPubSubClient } from "./utils.js";

/**
 * Error thrown by `ChatClient` operations. Inspect {@link ChatError.code}
 * for a stable, machine-readable error code and compare it against
 * {@link KnownChatErrorCode} members rather than matching on the message.
 */
class ChatError extends Error {
  /** Stable, machine-readable error code. Compare against {@link KnownChatErrorCode}. */
  public readonly code: string;
  constructor(message: string, code: string) {
    super(message);
    this.name = "ChatError";
    this.code = code;
  }
}

class PromiseCompletionSource {
  private readonly promise: Promise<void>;
  private resolvePromise!: () => void;

  public constructor() {
    this.promise = new Promise<void>((resolve) => {
      this.resolvePromise = resolve;
    });
  }

  public setResult(): void {
    this.resolvePromise();
  }

  public wait(): Promise<void> {
    return this.promise;
  }
}

/**
 * Client for building chat applications on Azure Web PubSub.
 *
 * A `ChatClient` wraps a `WebPubSubClient` and exposes a room-based chat
 * API: create and inspect rooms, manage members, send messages, page
 * through history, and subscribe to real-time chat events. It owns the
 * underlying connection's lifecycle — call `start()` to connect and
 * authenticate, and `stop()` to disconnect.
 *
 * Construct from a `WebPubSubClientCredential`, then call `start()` to
 * connect and authenticate.
 *
 * @example
 * ```ts
 * const client = new ChatClient(credential);
 * await client.start();
 * client.on("message", (e) => console.log(e.message.content.text));
 * const room = await client.createRoom("My Room", ["bob"]);
 * await client.sendToRoom(room.roomId, "Hello!");
 * ```
 */
class ChatClient {
  /** The underlying transport. Private — `ChatClient` builds and owns it. */
  private readonly _connection: WebPubSubClient;
  /** Creates message receivers and their message-scoped decoders. */
  private readonly _receiverFactory: ReceiverFactory;
  private readonly _codecs: MessageCodec[];
  private readonly _streamReceivers = new Map<string, { receiver: AgentMessageReceiver; conversation: ChatConversation }>();
  private readonly _agentStreamControllers = new Map<string, AbortController>();
  private readonly _agentRecoveries = new Map<string, AgentStreamRecovery>();

  private readonly _emitter = new EventEmitter();
  private readonly _rooms = new Map<string, WireRoomInfo>();
  // Membership tokens survive metadata refreshes but not joins or session resets.
  private readonly _roomMemberships = new Map<string, { pendingDepartures: number }>();
  private _conversationIds = new Set<string>();
  private _userId: string | undefined;
  private _isStarted = false;
  private _startPromise: Promise<void> | undefined;
  // Created after the underlying connection starts so stop() can wait for the single "stopped" event.
  private _connectionStoppedTCS: PromiseCompletionSource | undefined;
  private _isConnectionStopping = false;

  /**
   * Create a `ChatClient` from a `WebPubSubClientCredential`.
   *
   * `ChatClient` builds and owns the underlying transport: `start()`
   * connects and authenticates, `stop()` disconnects. The instance is
   * created but not started — call `start()` to connect.
   *
   * @param credential - A `WebPubSubClientCredential` that yields a
   *   client-access URL.
   * @param codecs - Additional decoder providers. A provider with the AG-UI
   *   codec kind replaces the default AG-UI provider.
   */
  constructor(
    credential: WebPubSubClientCredential,
    codecs?: readonly MessageCodec[],
  );
  // Implementation also accepts a pre-built connection (test seam); this is
  // not a public overload, so it does not appear in the public API surface.
  constructor(
    credentialOrConnection: WebPubSubClientCredential | WebPubSubClient,
    codecs: readonly MessageCodec[] = [],
  ) {
    this._codecs = [new AgUiMessageCodec()];
    for (const codec of codecs) {
      this.addCodec(codec);
    }
    this._receiverFactory = new ReceiverFactory(this._codecs);
    this._connection = isWebPubSubClient(credentialOrConnection)
      ? credentialOrConnection
      : new WebPubSubClient(credentialOrConnection);
    this._connection.on("group-message", (e) => {
      this._handleNotification(e.message.data as Notification);
    });
    this._connection.on("server-message", (e) => {
      this._handleNotification(e.message.data as Notification);
    });
    this._connection.onGroupStream((stream) => this._handleGroupStream(stream));
    this._connection.on("stopped", () => {
      this._connectionStoppedTCS?.setResult();
      this._connectionStoppedTCS = undefined;
      this._isConnectionStopping = false;
      this.resetState();
    });
  }

  /** Adds or replaces the decoder provider for its codec kind. */
  public addCodec(codec: MessageCodec): void {
    const index = this._codecs.findIndex((candidate) => candidate.codecKind === codec.codecKind);
    if (index === -1) {
      this._codecs.push(codec);
      return;
    }
    this._codecs[index] = codec;
  }

  /** Removes all decoder providers, including the default AG-UI codec. */
  public clearCodec(): void {
    this._codecs.length = 0;
    this.cancelAgentStreams();
  }

  private async _handleGroupStream(stream: GroupStream): Promise<void> {
    if (!this._isStarted && !this._startPromise) {
      void discardGroupStream(stream);
      return;
    }
    const key = streamCodecKey(stream.groupName, stream.streamId);
    this._agentStreamControllers.get(key)?.abort();
    const announced = this._streamReceivers.get(key);
    this._streamReceivers.delete(key);
    const controller = new AbortController();
    this._agentStreamControllers.set(key, controller);
    try {
      const recovery = new AgentStreamRecovery(stream, announced?.receiver, {
        signal: controller.signal,
        conversation: announced?.conversation,
        loadSnapshot: async (checkpoint, signal) => {
          if (!/^(0|[1-9][0-9]{0,19})$/.test(checkpoint.messageId)
            || BigInt(checkpoint.messageId) > 18446744073709551615n) {
            throw new ChatError("Agent checkpoint has an invalid message ID.", ERRORS.InvalidServerResponse);
          }
          const id = BigInt(checkpoint.messageId);
          const response = await this.invokeWithReturnType<{ messages: ChatMessage[] }>(
            INVOCATION_NAME.LIST_MESSAGES,
            {
              conversation: checkpoint.conversation,
              ...(id > 0n ? { start: (id - 1n).toString() } : {}),
              ...(id < 18446744073709551615n ? { end: (id + 1n).toString() } : {}),
              maxCount: 1,
            },
            "json",
            { abortSignal: signal },
          );
          const message = response?.messages?.find((item) => item.messageId === checkpoint.messageId);
          if (!message) throw new ChatError("Agent checkpoint message was not found in history.", ERRORS.InvalidServerResponse);
          return message;
        },
        loadText: async (checkpoint, reference, signal) => {
          const loaded = await this.dereferenceCore({
            conversation: checkpoint.conversation, messageId: checkpoint.messageId, type: "Text", reference,
          }, { abortSignal: signal });
          if (typeof loaded.text !== "string") {
            throw new ChatError("Dereference did not return text for an Agent recovery attachment.", ERRORS.InvalidServerResponse);
          }
          return loaded.text;
        },
        createReceiver: (message, checkpoint) =>
          this.createAgentReceiver(message, checkpoint.conversation, stream.streamId),
        emit: (message, checkpoint) => {
          this._emitter.emit("message", {
            roomId: stream.groupName, conversation: checkpoint.conversation, message,
          } satisfies OnMessageArgs);
        },
        checkpoint: (checkpoint) => this.emitAgentCheckpoint(stream.groupName, stream.streamId, checkpoint),
      });
      this._agentRecoveries.set(key, recovery);
      await recovery.run();
    } catch (error) {
      if (!controller.signal.aborted) {
        logger.warning(`Failed to consume agent group stream '${stream.streamId}': ${error}`);
      }
    } finally {
      if (this._agentStreamControllers.get(key) === controller) {
        this._agentRecoveries.delete(key);
        this._agentStreamControllers.delete(key);
        this._streamReceivers.delete(key);
      }
      controller.abort();
    }
  }

  private cancelAgentStreams(roomId?: string): void {
    for (const [key, controller] of this._agentStreamControllers) {
      if (roomId === undefined || key.startsWith(`${roomId}\u0000`)) {
        controller.abort();
        this._agentStreamControllers.delete(key);
        this._agentRecoveries.delete(key);
      }
    }
    for (const key of this._streamReceivers.keys()) {
      if (roomId === undefined || key.startsWith(`${roomId}\u0000`)) this._streamReceivers.delete(key);
    }
  }

  private emitAgentCheckpoint(roomId: string, streamId: string, checkpoint: AgentMessageCheckpoint): void {
    const event: OnMessageCheckpointArgs = {
      roomId, streamId, conversation: checkpoint.conversation,
      messageId: checkpoint.messageId, etag: checkpoint.etag,
      ...(checkpoint.itemIndex !== undefined ? { itemIndex: checkpoint.itemIndex } : {}),
    };
    this._emitter.emit("message-checkpoint", event);
  }

  private createAgentReceiver(
    message: ChatMessage, conversation: ChatConversation, streamId: string,
  ): AgentMessageReceiver | undefined {
    const roomId = conversation.roomId;
    if (!roomId) return undefined;
    const active = () => this._agentStreamControllers.has(streamCodecKey(roomId, streamId));
    return this._receiverFactory.createReceiver(
      message,
      (decoded) => {
        if (!active()) return;
        this._emitter.emit("message", { roomId, conversation, message: decoded } satisfies OnMessageArgs);
      },
      (checkpoint) => {
        if (!active()) return false;
        if (checkpoint.conversation.roomId !== roomId
          || (conversation.conversationId && checkpoint.conversation.conversationId !== conversation.conversationId)) {
          logger.warning("Ignoring a checkpoint with mismatched conversation identity.");
          return false;
        }
        this.emitAgentCheckpoint(roomId, streamId, checkpoint);
      },
    );
  }

  private async _handleNotification(data: Notification): Promise<void> {
    if (!this._isStarted && !this._startPromise) {
      return;
    }
    logger.info("Received notification:", data);
    try {
      const type = data.notificationType;
      switch (type) {
        case "UserStatusUpdated": {
          const event: OnUserStatusUpdatedArgs = {
            userId: data.body.userId,
            status: data.body.status,
          };
          this._emitter.emit("user-status-updated", event);
          break;
        }
        case "MessageCreated": {
          const body = data.body as NewMessageNotificationBody;
          if (!body.conversation.roomId) {
            logger.warning(
              `MessageCreated notification missing roomId; skipping emit. conversationId=${body.conversation.conversationId}`,
            );
            break;
          }
          const event: OnMessageArgs = {
            roomId: body.conversation.roomId,
            conversation: body.conversation,
            message: body.message as ChatMessage,
          };
          this._emitter.emit("message", event);
          break;
        }
        case "MessageUpdated": {
          const body = data.body as UpdateMessageNotificationBody;
          const roomId = body.conversation.roomId;
          const message = body.message as ChatMessage;
          if (!roomId) {
            logger.warning("MessageUpdated notification is missing roomId.");
            break;
          }
          if (!message.streamId) {
            for (const [key, announced] of this._streamReceivers) {
              if (announced.receiver.messageId === message.messageId
                && sameConversation(announced.conversation, body.conversation)) {
                this._streamReceivers.delete(key);
              }
            }
            for (const [key, recovery] of this._agentRecoveries) {
              if (recovery.deleteMessage(body.conversation, message.messageId)) {
                this._agentStreamControllers.get(key)?.abort();
              }
            }
          }
          const event: OnMessageUpdatedArgs = { roomId, conversation: body.conversation, message };
          this._emitter.emit("message-updated", event);
          if (!this.useReceiver(message) || !message.streamId) break;
          const streamId = message.streamId;

          const key = streamCodecKey(roomId, streamId);
          if (this._agentStreamControllers.has(key) || this._streamReceivers.has(key)) break;
          const receiver = this.createAgentReceiver(message, body.conversation, streamId);
          if (!receiver) {
            break;
          }
          this._streamReceivers.set(key, { receiver, conversation: body.conversation });
          break;
        }
        case "RoomJoined": {
          const roomInfo = data.body as NewRoomNotificationBody as WireRoomInfo;
          const previous = this._rooms.get(roomInfo.roomId);
          if (previous && previous.defaultConversationId !== roomInfo.defaultConversationId) {
            this.cancelAgentStreams(roomInfo.roomId);
          }
          // Add to _rooms first so listeners can use listRoomMessages
          this.cacheRoomMembership(roomInfo.roomId, roomInfo);
          const event: OnRoomJoinedArgs = { room: roomInfo };
          this._emitter.emit("room-joined", event);
          break;
        }
        case "RoomUpdated": {
          const room = { ...data.body };
          const cachedRoom = this._rooms.get(room.roomId);
          if (cachedRoom && cachedRoom.defaultConversationId === room.defaultConversationId) {
            this._rooms.set(room.roomId, { ...cachedRoom, ...room });
          }
          const event: OnRoomUpdatedArgs = { room };
          this._emitter.emit("room-updated", event);
          break;
        }
        case "ConversationCreated":
        case "ConversationUpdated": {
          const event: OnConversationCreatedArgs | OnConversationUpdatedArgs = { ...data.body };
          const roomId = event.conversation.roomId;
          const cachedRoom = roomId ? this._rooms.get(roomId) : undefined;
          if (cachedRoom) this._rooms.set(cachedRoom.roomId, { ...cachedRoom, etag: event.roomEtag });
          this._emitter.emit(type === "ConversationCreated" ? "conversation-created" : "conversation-updated", event);
          break;
        }
        case "RoomMemberJoined": {
          const body = data.body as MemberJoinedNotificationBody;
          const event: OnMemberJoinedArgs = { roomId: body.roomId, title: body.title, userId: body.userId };
          this._emitter.emit("member-joined", event);
          break;
        }
        // someone (not self) left a specific room
        case "RoomMemberLeft": {
          const body = data.body as MemberLeftNotificationBody;
          const event: OnMemberLeftArgs = { roomId: body.roomId, title: body.title, userId: body.userId };
          this._emitter.emit("member-left", event);
          break;
        }
        // self left a specific room
        case "RoomLeft": {
          const body = data.body as RoomLeftNotificationBody;
          if (typeof body.defaultConversationId !== "string" || !body.defaultConversationId) {
            logger.warning("Ignoring RoomLeft notification without a default conversation identity.");
            break;
          }
          if (this._rooms.get(body.roomId)?.defaultConversationId !== body.defaultConversationId) break;
          this.removeRoomFromCache(body.roomId, body.title);
          break;
        }
        case "MessageDeleted": {
          const { conversation, messageId } = data.body;
          if (!conversation || typeof conversation.roomId !== "string" || !conversation.roomId
            || typeof messageId !== "string" || !messageId) {
            logger.warning("Ignoring MessageDeleted notification with missing room or message identity.");
            break;
          }
          for (const [key, announced] of this._streamReceivers) {
            if (announced.receiver.messageId === messageId && sameConversation(announced.conversation, conversation)) {
              this._streamReceivers.delete(key);
            }
          }
          for (const [key, recovery] of this._agentRecoveries) {
            if (recovery.deleteMessage(conversation, messageId)) this._agentStreamControllers.get(key)?.abort();
          }
          const event: OnMessageDeletedArgs = { roomId: conversation.roomId, conversation, messageId };
          this._emitter.emit("message-deleted", event);
          break;
        }
        case "RoomClosed":
        case "AddContact":
          logger.warning(`Known notification type ${type} received but not implemented yet.`);
          break;
        default:
          logger.warning(`Unknown notification type received: ${type}`);
      }
    }
    catch (err) {
      logger.error(`Error processing notification, error = ${err}, data: `, data);
    }
  }

  /** Invoke server event and return typed data */
  private async invokeWithReturnType<T>(
    eventName: string,
    payload: any,
    dataType: WebPubSubDataType,
    options?: OperationOptions,
  ): Promise<T> {
    logger.verbose(`invoke event: '${eventName}', dataType: ${dataType}, payload:`, payload);
    try {
      const rawResponse = await this._connection.invokeEvent(eventName, payload, dataType, {
        abortSignal: options?.abortSignal,
      });
      logger.verbose(`invoke response for '${eventName}':`, rawResponse);
      return rawResponse.data as T;
    } catch (e) {
      if (e instanceof ChatError) throw e;
      if (e instanceof InvocationError && e.errorDetail?.name) {
        throw new ChatError(e.message, e.errorDetail.name);
      }
      throw e;
    }
  }

  /**
   * Create a `ChatClient` and `start()` it in one step.
   *
   * @param clientAccessUrl - A client-access URL.
   * @param options - Optional cancellation token for the start operation.
   *
   * @example
   * ```ts
   * const chat = await ChatClient.start(clientAccessUrl);
   * ```
   */
  public static async start(clientAccessUrl: string, options?: StartOptions): Promise<ChatClient>;
  /**
   * Create a `ChatClient` and `start()` it in one step.
   *
   * @param credential - A `WebPubSubClientCredential` that yields a
   *   client-access URL.
   * @param options - Optional cancellation token for the start operation.
   */
  public static async start(credential: WebPubSubClientCredential, options?: StartOptions): Promise<ChatClient>;
  public static async start(
    clientAccessUrlOrCredential: string | WebPubSubClientCredential,
    options?: StartOptions,
  ): Promise<ChatClient> {
    const credential: WebPubSubClientCredential =
      typeof clientAccessUrlOrCredential === "string"
        ? { getClientAccessUrl: async () => clientAccessUrlOrCredential }
        : clientAccessUrlOrCredential;
    const chatClient = new ChatClient(credential);
    await chatClient.start({ abortSignal: options?.abortSignal });
    return chatClient;
  }

  /**
   * Connect the underlying transport and authenticate with the chat
   * service.
   *
   * Idempotent: concurrent calls share a single in-flight promise, and
   * calls made on an already-started client resolve immediately. After
   * `stop()` the client can be started again; state from the previous
   * session is reset.
   *
   * @param options - Cancellation token for the start operation. Aborting
   *   leaves the client in its initial (not-started) state.
   */
  public async start(options?: StartOptions): Promise<void> {
    if (this._startPromise) return this._startPromise;
    if (this._isStarted) return;

    if (this._connectionStoppedTCS && this._isConnectionStopping) {
      await this._connectionStoppedTCS.wait();
      // Another caller waiting on the same stop may have already started the restart.
      if (this._startPromise) return this._startPromise;
      if (this._isStarted) return;
    }

    const startPromise = this.startCore(options);
    this._startPromise = startPromise;
    try {
      await startPromise;
    } finally {
      if (this._startPromise === startPromise) {
        this._startPromise = undefined;
      }
    }
  }

  private async startCore(options?: StartOptions): Promise<void> {
    this.resetState();
    try {
      await this._connection.start({ abortSignal: options?.abortSignal });
      this._connectionStoppedTCS = new PromiseCompletionSource();
      this._isConnectionStopping = false;

      const loginResponse = await this.invokeWithReturnType<WireUserProfile>(
        INVOCATION_NAME.LOGIN,
        "",
        "text",
        options,
      );
      logger.info("loginResponse", loginResponse);
      const conversationIds = new Set(loginResponse.conversationIds || []);
      const roomInfos = await Promise.all(
        (loginResponse.roomIds || []).map(async (roomId) => {
          const roomInfo = await this.fetchRoomDetail(roomId, {
            abortSignal: options?.abortSignal,
            withMembers: false,
          });
          return { roomId, roomInfo };
        }),
      );

      this._userId = loginResponse.userId;
      this._conversationIds = conversationIds;
      roomInfos.forEach(({ roomId, roomInfo }) => {
        this.cacheRoomMembership(roomId, roomInfo);
      });
      this._isStarted = true;
      const startedEvent: OnStartedArgs = { userId: loginResponse.userId };
      this._emitter.emit("started", startedEvent);
    } catch (err) {
      this.resetState();
      await this.stopConnection();
      throw err;
    }
  }

  private ensureStarted(): void {
    if (!this._isStarted) {
      throw new ChatError("Not started. Please call start() first.", ERRORS.NotStarted);
    }
  }

  /**
   * Read the current user's properties from the service.
   *
   * @returns The complete properties object, or an empty object when none are set.
   */
  public async getCurrentUserProperties(options?: GetCurrentUserPropertiesOptions): Promise<UserProperties> {
    this.ensureStarted();
    return this.invokeWithReturnType<UserProperties>(
      INVOCATION_NAME.GET_CURRENT_USER_PROPERTIES, {}, "json", options,
    );
  }

  /**
   * Replace the current user's complete properties object.
   *
   * Requires the `user.update_own_info` permission. This is not a merge;
   * pass an empty object to clear all properties.
   *
   * @param properties - The replacement JSON object.
   * @param options - Optional cancellation token.
   */
  public async setCurrentUserProperties(
    properties: UserProperties,
    options?: SetCurrentUserPropertiesOptions,
  ): Promise<void> {
    this.ensureStarted();
    await this.invokeWithReturnType<void>(
      INVOCATION_NAME.SET_CURRENT_USER_PROPERTIES, properties === null ? {} : properties, "json", options,
    );
  }

  /**
   * Read another user's properties from the service.
   *
   * No special user permission is required.
   *
   * @param userId - The user whose properties to read.
   * @param options - Optional cancellation token.
   * @returns The complete properties object, or an empty object when none are set.
   */
  public async getUserProperties(userId: string, options?: GetUserPropertiesOptions): Promise<UserProperties> {
    this.ensureStarted();
    return this.invokeWithReturnType<UserProperties>(
      INVOCATION_NAME.GET_USER_PROPERTIES, { userId }, "json", options,
    );
  }

  /**
   * Read the current user's status from the service.
   *
   * @returns The complete status object, or null when no status is set.
   */
  public async getCurrentUserStatus(options?: GetCurrentUserStatusOptions): Promise<UserStatus> {
    this.ensureStarted();
    return this.invokeWithReturnType<UserStatus>(
      INVOCATION_NAME.GET_CURRENT_USER_STATUS, {}, "json", options,
    );
  }

  /**
   * Replace the current user's complete status object.
   *
   * Requires `user.update_own_info`. Null is sent as an empty object for
   * transport compatibility; it sets an empty status rather than clearing it.
   * Subsequent reads and notifications contain an empty object, not null.
   * The updating connection receives no status notification.
   *
   * @param status - The replacement JSON object; null is normalized to an empty object.
   * @param options - Optional cancellation token.
   */
  public async setCurrentUserStatus(status: UserStatus, options?: SetCurrentUserStatusOptions): Promise<void> {
    this.ensureStarted();
    await this.invokeWithReturnType<void>(
      INVOCATION_NAME.SET_CURRENT_USER_STATUS, status === null ? {} : status, "json", options,
    );
  }

  /**
   * Read another user's status from the service. No special user permission is required.
   *
   * @param userId - The user whose status to read.
   * @param options - Optional cancellation token.
   * @returns The complete status object, or null when no status is set.
   */
  public async getUserStatus(userId: string, options?: GetUserStatusOptions): Promise<UserStatus> {
    this.ensureStarted();
    return this.invokeWithReturnType<UserStatus>(
      INVOCATION_NAME.GET_USER_STATUS, { userId }, "json", options,
    );
  }

  /**
   * Subscribe this connection to a user's status updates.
   *
   * The user must exist. Listen for `"user-status-updated"` separately.
   * Subscriptions are connection-scoped; subscribe again after stop/start.
   *
   * @param userId - The user whose status to subscribe to.
   * @param options - Optional cancellation token.
   */
  public async subscribeUserStatus(userId: string, options?: SubscribeUserStatusOptions): Promise<void> {
    this.ensureStarted();
    await this.invokeWithReturnType<void>(
      INVOCATION_NAME.SUBSCRIBE_USER_STATUS, { userId }, "json", options,
    );
  }

  /**
   * Remove this connection's subscription to a user's status updates.
   *
   * This operation is idempotent and does not remove local event listeners.
   *
   * @param userId - The user whose status to unsubscribe from.
   * @param options - Optional cancellation token.
   */
  public async unsubscribeUserStatus(userId: string, options?: UnsubscribeUserStatusOptions): Promise<void> {
    this.ensureStarted();
    await this.invokeWithReturnType<void>(
      INVOCATION_NAME.UNSUBSCRIBE_USER_STATUS, { userId }, "json", options,
    );
  }

  private async sendToConversation(
    conversationId: string,
    message: string,
    options?: SendToRoomOptions,
  ): Promise<SendMessageResult> {
    this.ensureStarted();
    const properties = {
      ...(options?.mentions !== undefined ? { mentions: options.mentions } : {}),
      ...(options?.replyTo !== undefined ? { replyTo: options.replyTo } : {}),
    };
    const payload = {
      conversation: { conversationId: conversationId },
      content: message,
      ...properties,
    };
    const resp = await this.invokeWithReturnType<SendMessageResponse>(
      INVOCATION_NAME.SEND_TEXT_MESSAGE,
      payload,
      "json",
      options,
    );
    if (!resp || !resp.id) {
      throw new ChatError(
        `Failed to send message to conversation ${conversationId}, got invalid invoke response: ${JSON.stringify(resp)}`,
        ERRORS.InvalidServerResponse,
      );
    }
    const msgId = resp.id;
    const roomId = Array.from(this._rooms.values()).find((r) => r.defaultConversationId === conversationId)?.roomId;
    if (!roomId) {
      logger.warning(
        `Failed to find roomId for conversationId ${conversationId} when sending message; skipping local sender-echo emit.`,
      );
      return { messageId: msgId, etag: resp.etag };
    }
    // sender won't receive conversation message via notification mechanism, so emit event here
    const event: OnMessageArgs = {
      roomId,
      message: {
        messageId: msgId,
        etag: resp.etag,
        createdBy: this.userId,
        messageBodyType: "Inline",
        content: {
          text: message,
          binary: null,
        },
        ...properties,
      },
    };
    this._emitter.emit("message", event);
    return { messageId: msgId, etag: resp.etag };
  }

  /**
   * Send a text message to a room and return the service-assigned message id.
   *
   * The room must be one this client has created or joined. The sender also
   * observes the message through the `"message"` event.
   *
   * @param roomId - Target room.
   * @param message - Message text to send.
   * @param options - Optional `{ mentions, replyTo, abortSignal }`.
   * @returns A {@link SendMessageResult} with the service-assigned `messageId` and initial `etag`.
   */
  public async sendToRoom(roomId: string, message: string, options?: SendToRoomOptions): Promise<SendMessageResult> {
    this.ensureStarted();
    const conversationId = this._rooms.get(roomId)?.defaultConversationId;
    if (!conversationId) {
      throw new ChatError(`Failed to sendToRoom, not found roomId ${roomId}`, ERRORS.UnknownRoom);
    }
    return await this.sendToConversation(conversationId, message, options);
  }

  /**
   * Send text, base64 binary, or ordered items to a default or explicit conversation.
   *
   * The service validates content, permissions, mentions, references and reply
   * targets. Inline attachment items are externalized in persisted messages.
   * The sender's local message event reflects the submitted content, not the
   * persisted attachment references; use history to read the stored message.
   *
   * @param conversation - Conversation ID, room/topic IDs, or room ID for the default topic.
   * @param content - Exactly one of text, binary, or a non-empty items array.
   * @param options - Optional mentions, replyTo, metadata and cancellation token.
   * @returns The service-assigned message ID and initial etag.
   */
  public async sendMessage(
    conversation: ChatConversation,
    content: MessageContent,
    options?: SendMessageOptions,
  ): Promise<SendMessageResult> {
    this.ensureStarted();
    const properties = {
      ...(options?.mentions !== undefined ? { mentions: options.mentions } : {}),
      ...(options?.replyTo !== undefined ? { replyTo: options.replyTo } : {}),
      ...(options?.metadata !== undefined ? { metadata: options.metadata } : {}),
    };
    const senderId = this.userId;
    const sendingSession = this._connectionStoppedTCS;
    const response = await this.invokeWithReturnType<SendMessageResponse>(
      INVOCATION_NAME.SEND_MESSAGE, { conversation, content, ...properties }, "json", options,
    );
    if (!response || typeof response.id !== "string" || response.id.length === 0) {
      throw new ChatError("SendMessage returned an invalid message ID.", ERRORS.InvalidServerResponse);
    }
    if (!this._isStarted || this._connectionStoppedTCS !== sendingSession) {
      return { messageId: response.id, etag: response.etag };
    }
    const roomId = conversation.roomId
      || /^c\.([^.]+)\.[^.]+$/.exec(conversation.conversationId ?? "")?.[1];
    if (!roomId) {
      logger.warning("SendMessage succeeded without a resolvable room ID; skipping local sender echo.");
      return { messageId: response.id, etag: response.etag };
    }
    const event: OnMessageArgs = {
      roomId,
      conversation: { ...conversation, roomId },
      message: { messageId: response.id, etag: response.etag, createdBy: senderId, content, ...properties },
    };
    this._emitter.emit("message", event);
    return { messageId: response.id, etag: response.etag };
  }

  /**
   * Load referenced content from an item in a persisted message.
   *
   * Requires current room membership and `room.history` permission. Copy the
   * item's type and content.reference without parsing or rewriting its URI.
   * The service checks that both match the same item in the current message.
   * For Agent streaming, wait for a checkpoint before loading the stored item.
   *
   * @param request - The conversation, message ID, item type and storage reference.
   * @param options - Optional cancellation token.
   * @returns Text, base64 binary, or a provider download URI.
   */
  public async dereference(
    request: DereferenceRequest,
    options?: DereferenceOptions,
  ): Promise<DereferenceResult> {
    this.ensureStarted();
    return this.dereferenceCore(request, options);
  }

  private async dereferenceCore(
    request: DereferenceRequest,
    options?: DereferenceOptions,
  ): Promise<DereferenceResult> {
    return this.invokeWithReturnType<DereferenceResult>(
      INVOCATION_NAME.DEREFERENCE,
      {
        conversation: request.conversation,
        messageId: request.messageId,
        type: request.type,
        reference: request.reference,
      },
      "json",
      options,
    );
  }

  /**
   * Edit a message authored by the current user using its exact current etag.
   *
   * Requires current room membership and `room.publish_message`. Content is
   * replaced completely; omitted mentions, replyTo and metadata are preserved.
   * The service sends `"message-updated"` to the room, including this connection.
   * No local echo is synthesized. The returned etag can be used for later edits,
   * but may become stale after a subsequent update.
   *
   * @param request - Message identity, etag, replacement content and optional field updates.
   * @param options - Optional cancellation token.
   * @returns The etag of the message version produced by this edit.
   */
  public async editMessage(request: EditMessageRequest, options?: EditMessageOptions): Promise<EditMessageResult> {
    this.ensureStarted();
    const response = await this.invokeWithReturnType<EditMessageResult>(
      INVOCATION_NAME.EDIT_MESSAGE,
      {
        conversation: request.conversation,
        messageId: request.messageId,
        etag: request.etag,
        content: request.content,
        ...(request.mentions !== undefined ? { mentions: request.mentions } : {}),
        ...(request.replyTo !== undefined ? { replyTo: request.replyTo } : {}),
        ...(request.metadata !== undefined ? { metadata: request.metadata } : {}),
      },
      "json",
      options,
    );
    if (!response || typeof response.etag !== "string" || response.etag.length === 0) {
      throw new ChatError("EditMessage returned an invalid etag.", ERRORS.InvalidServerResponse);
    }
    return { etag: response.etag };
  }

  /**
   * Append one item to an authored message using its exact current etag.
   *
   * Top-level text or binary becomes item 0 before appending. New attachments
   * must be inline; references may only reuse those in the original message.
   * The service sends the complete snapshot through `"message-updated"`,
   * including to this connection; no local echo is synthesized.
   * After an error, reload before retrying to avoid duplicate appends.
   *
   * @param request - Message identity, current etag and the item fields.
   * @param options - Optional cancellation token.
   * @returns The appended item's zero-based index and new message etag.
   */
  public async appendMessageItem(
    request: AppendMessageItemRequest,
    options?: AppendMessageItemOptions,
  ): Promise<AppendMessageItemResult> {
    this.ensureStarted();
    const response = await this.invokeWithReturnType<AppendMessageItemResult>(
      INVOCATION_NAME.APPEND_MESSAGE_ITEM,
      {
        conversation: request.conversation,
        messageId: request.messageId,
        etag: request.etag,
        type: request.type,
        isAttachment: request.isAttachment,
        content: request.content,
        ...(request.metadata !== undefined ? { metadata: request.metadata } : {}),
      },
      "json",
      options,
    );
    if (!response || !Number.isSafeInteger(response.itemIndex) || response.itemIndex < 0
      || typeof response.etag !== "string" || response.etag.length === 0) {
      throw new ChatError("AppendMessageItem returned an invalid item index or etag.", ERRORS.InvalidServerResponse);
    }
    return { itemIndex: response.itemIndex, etag: response.etag };
  }

  /**
   * Replace one complete item in an authored message using its current etag.
   *
   * Top-level text or binary is treated as item 0. Other items and message
   * fields are preserved. Reference reuse and attachment rules follow editing.
   * The service sends `"message-updated"`; no local echo is synthesized.
   *
   * @param request - Message identity, current etag, zero-based index and replacement item.
   * @param options - Optional cancellation token.
   * @returns The updated message etag.
   */
  public async updateMessageItem(
    request: UpdateMessageItemRequest,
    options?: UpdateMessageItemOptions,
  ): Promise<UpdateMessageItemResult> {
    this.ensureStarted();
    const response = await this.invokeWithReturnType<UpdateMessageItemResult>(
      INVOCATION_NAME.UPDATE_MESSAGE_ITEM,
      {
        conversation: request.conversation,
        messageId: request.messageId,
        etag: request.etag,
        itemIndex: request.itemIndex,
        item: request.item,
      },
      "json",
      options,
    );
    if (!response || typeof response.etag !== "string" || response.etag.length === 0) {
      throw new ChatError("UpdateMessageItem returned an invalid etag.", ERRORS.InvalidServerResponse);
    }
    return { etag: response.etag };
  }

  /**
   * Remove one item from an authored message using its exact current etag.
   *
   * Later items shift earlier; stored attachments are not deleted. An invalid
   * index or deleting the last item is rejected by the service.
   * The service sends `"message-updated"`; no local echo is synthesized.
   *
   * @param request - Message identity, current etag and zero-based index.
   * @param options - Optional cancellation token.
   * @returns The message etag after deletion.
   */
  public async deleteMessageItem(
    request: DeleteMessageItemRequest,
    options?: DeleteMessageItemOptions,
  ): Promise<DeleteMessageItemResult> {
    this.ensureStarted();
    const response = await this.invokeWithReturnType<DeleteMessageItemResult>(
      INVOCATION_NAME.DELETE_MESSAGE_ITEM,
      {
        conversation: request.conversation,
        messageId: request.messageId,
        etag: request.etag,
        itemIndex: request.itemIndex,
      },
      "json",
      options,
    );
    if (!response || typeof response.etag !== "string" || response.etag.length === 0) {
      throw new ChatError("DeleteMessageItem returned an invalid etag.", ERRORS.InvalidServerResponse);
    }
    return { etag: response.etag };
  }

  // Internal: fetch a room's full wire shape (including its conversation id)
  // to populate the local cache. Public reads use getRoomDetail() or refreshRoom().
  private async fetchRoomDetail(roomId: string, options?: GetRoomDetailOptions): Promise<WireRoomInfo> {
    return this.invokeWithReturnType<WireRoomInfo>(
      INVOCATION_NAME.GET_ROOM,
      { id: roomId, withMembers: options?.withMembers ?? false },
      "json",
      options,
    );
  }

  /**
   * Fetch the detailed view of a room.
   *
   * @param roomId - Room to query.
   * @param options - Optional `{ withMembers, abortSignal }`. Pass
   *   `withMembers: true` to populate the returned `members` list; it is
   *   left undefined otherwise.
   */
  public async getRoomDetail(roomId: string, options?: GetRoomDetailOptions): Promise<RoomDetail> {
    this.ensureStarted();
    return this.fetchRoomDetail(roomId, options);
  }

  /**
   * Reload a canonical room snapshot and its etag without retrying any write.
   *
   * Use after RoomETagMismatch or an uncertain write outcome. Only an existing
   * cache entry unchanged since this read began is refreshed. Concurrent room
   * events, another refresh, leaving or restarting prevent cache replacement;
   * the returned snapshot still describes the service read and may be stale.
   * Unknown rooms are not added, and no room event is synthesized.
   *
   * @param roomId - The room whose canonical state to reload.
   * @param options - Optional member retrieval and cancellation token.
   * @returns The fetched room snapshot, including its etag and default conversation.
   */
  public async refreshRoom(roomId: string, options?: RefreshRoomOptions): Promise<RoomSnapshot> {
    this.ensureStarted();
    const cachedRoom = this._rooms.get(roomId);
    const snapshot = await this.fetchRoomDetail(roomId, options);
    if (!snapshot || snapshot.roomId !== roomId
      || typeof snapshot.etag !== "string" || snapshot.etag.length === 0
      || typeof snapshot.defaultConversationId !== "string" || snapshot.defaultConversationId.length === 0) {
      throw new ChatError("GetRoom returned an invalid room snapshot.", ERRORS.InvalidServerResponse);
    }
    if (cachedRoom && this._rooms.get(roomId) === cachedRoom) {
      if (cachedRoom.defaultConversationId !== snapshot.defaultConversationId) {
        this.cancelAgentStreams(roomId);
        this.cacheRoomMembership(roomId, snapshot);
      } else {
        this._rooms.set(roomId, {
          ...snapshot,
          ...(snapshot.members === undefined && cachedRoom.members !== undefined ? { members: cachedRoom.members } : {}),
        });
      }
    }
    return snapshot;
  }

  /**
   * Update a room's canonical title and properties using its exact current etag.
   *
   * Requires membership and `room.update_properties`. Properties replace the
   * whole object, not a shallow merge. Omission preserves a field; null clears
   * properties but preserves the title. Even a no-op validates the etag.
   *
   * The invoking connection receives no RoomUpdated notification. This method
   * does not change the cache, synthesize events, read back state or retry writes.
   * Use refreshRoom explicitly to refresh the cache or recover after a conflict.
   *
   * @param request - Room identity, current etag and optional replacement fields.
   * @param options - Optional cancellation token.
   * @returns The resulting room etag, which may subsequently become stale.
   */
  public async updateRoomProperties(
    request: UpdateRoomPropertiesRequest,
    options?: UpdateRoomPropertiesOptions,
  ): Promise<UpdateRoomPropertiesResult> {
    this.ensureStarted();
    const response = await this.invokeWithReturnType<UpdateRoomPropertiesResult>(
      INVOCATION_NAME.UPDATE_ROOM_PROPERTIES,
      {
        roomId: request.roomId,
        etag: request.etag,
        ...(request.title !== undefined ? { title: request.title } : {}),
        ...(request.properties !== undefined ? { properties: request.properties } : {}),
      },
      "json",
      options,
    );
    if (!response || typeof response.etag !== "string" || response.etag.length === 0) {
      throw new ChatError("UpdateRoomProperties returned an invalid etag.", ERRORS.InvalidServerResponse);
    }
    return { etag: response.etag };
  }

  /**
   * Fetch the room's current members and their roles from the service.
   *
   * Unlike room detail's member ID list, each entry includes its assigned role.
   *
   * @param roomId - The room whose members to query.
   * @param options - Optional cancellation token.
   * @returns The member list, including service-defined and custom role names.
   */
  public async getRoomMembers(roomId: string, options?: GetRoomMembersOptions): Promise<RoomMember[]> {
    this.ensureStarted();
    const response = await this.invokeWithReturnType<GetRoomMembersResponse>(
      INVOCATION_NAME.GET_ROOM_MEMBERS, { roomId }, "json", options,
    );
    return response.members;
  }

  /**
   * Create a room and its initial members. The current user is always
   * included in the resulting member list.
   *
   * @param title - Optional display title, at most 256 UTF-16 code units.
   * @param members - Other user ids to invite. The caller is added
   *   automatically; duplicates are de-duplicated.
   * @param options - Optional room ID, initial properties and cancellation token.
   *   Omitted or null properties create a room without properties.
   */
  public async createRoom(
    title?: string,
    members: string[] = [],
    options?: CreateRoomOptions,
  ): Promise<RoomDetail> {
    this.ensureStarted();
    const roomDetails: CreateRoomRequest = {
      ...(title !== undefined ? { title } : {}),
      members: [...new Set([...members, this.userId])], // deduplicate and add self
      ...(options?.roomId !== undefined ? { roomId: options.roomId } : {}),
      ...(options?.properties !== undefined ? { properties: options.properties } : {}),
    };
    const roomInfo = await this.invokeWithReturnType<WireRoomInfoWithMembers>(
      INVOCATION_NAME.CREATE_ROOM,
      roomDetails,
      "json",
      options,
    );
    this.cacheRoomMembership(roomInfo.roomId, roomInfo);
    const event: OnRoomJoinedArgs = { room: roomInfo };
    this._emitter.emit("room-joined", event);
    return roomInfo;
  }

  /**
   * Create a conversation in a room without changing its default conversation.
   *
   * Requires room membership and `room.create_conversation` permission.
   * The service generates the topic and conversation IDs.
   *
   * @param roomId - The room in which to create the conversation.
   * @param options - Optional title and cancellation token.
   * @returns The created conversation and the room etag after creation.
   */
  public async createConversation(
    roomId: string,
    options?: CreateConversationOptions,
  ): Promise<CreateConversationResult> {
    this.ensureStarted();
    const response = await this.invokeWithReturnType<CreateConversationResult>(
      INVOCATION_NAME.CREATE_CONVERSATION,
      { roomId, ...(options?.title !== undefined ? { title: options.title } : {}) },
      "json",
      options,
    );
    if (!response || !response.conversation
      || typeof response.conversation.roomId !== "string" || response.conversation.roomId.length === 0
      || typeof response.conversation.topicId !== "string" || response.conversation.topicId.length === 0
      || typeof response.conversation.conversationId !== "string" || response.conversation.conversationId.length === 0
      || typeof response.roomEtag !== "string" || response.roomEtag.length === 0) {
      throw new ChatError("CreateConversation returned an invalid conversation or room etag.", ERRORS.InvalidServerResponse);
    }
    return { conversation: response.conversation, roomEtag: response.roomEtag };
  }

  /**
   * List conversations in one active room where the caller is a member.
   *
   * Includes the default and archived conversations, but excludes deleted ones.
   * Results have no ordering or pagination guarantee and do not update local caches.
   *
   * @param parentRoom - Required room ID; validated and authorized by the service.
   * @param options - Optional field selection flags and cancellation token.
   * @returns Conversations with the requested optional fields.
   */
  public async listConversations(
    parentRoom: string,
    options?: ListConversationsOptions,
  ): Promise<ConversationInfo[]> {
    this.ensureStarted();
    return this.invokeWithReturnType<ConversationInfo[]>(
      INVOCATION_NAME.LIST_CONVERSATIONS,
      {
        parentRoom,
        ...(options?.requireTitle !== undefined ? { requireTitle: options.requireTitle } : {}),
        ...(options?.requireProperties !== undefined ? { requireProperties: options.requireProperties } : {}),
        ...(options?.requireApproximateMessageTimestamp !== undefined
          ? { requireApproximateMessageTimestamp: options.requireApproximateMessageTimestamp } : {}),
      },
      "json",
      options,
    );
  }

  /**
   * Leave a room as the current user using the dedicated leave operation.
   *
   * On success the original cached membership is removed if it is still current.
   * It emits `"room-left"` once, whether the service notification arrives before
   * or after the response. A subsequent join or session restart is not removed
   * by the old response; metadata refreshes do not change membership identity.
   * Without a cached room, success still cancels that session's Agent work,
   * but does not synthesize a room-left event.
   *
   * @param roomId - The room to leave.
   * @param options - Optional cancellation token.
   */
  public async leaveRoom(roomId: string, options?: LeaveRoomOptions): Promise<void> {
    this.ensureStarted();
    await this.departRoom(roomId, () => this.invokeWithReturnType<void>(
      INVOCATION_NAME.LEAVE_ROOM, { roomId }, "json", options,
    ));
  }

  private async departRoom(roomId: string, operation: () => Promise<void>): Promise<void> {
    const membership = this._roomMemberships.get(roomId) ?? { pendingDepartures: 0 };
    this._roomMemberships.set(roomId, membership);
    membership.pendingDepartures++;
    try {
      await operation();
      if (this._roomMemberships.get(roomId) === membership) this.removeRoomFromCache(roomId);
    } finally {
      membership.pendingDepartures--;
      if (membership.pendingDepartures === 0 && !this._rooms.has(roomId)
        && this._roomMemberships.get(roomId) === membership) {
        this._roomMemberships.delete(roomId);
      }
    }
  }

  private cacheRoomMembership(roomId: string, roomInfo: WireRoomInfo): void {
    const previous = this._rooms.get(roomId);
    if (previous && previous.defaultConversationId !== roomInfo.defaultConversationId) {
      this.cancelAgentStreams(roomId);
    }
    this._rooms.set(roomId, roomInfo);
    this._roomMemberships.set(roomId, { pendingDepartures: 0 });
  }

  private removeRoomFromCache(roomId: string, title?: string): void {
    this.cancelAgentStreams(roomId);
    this._roomMemberships.delete(roomId);
    const roomInfo = this._rooms.get(roomId);
    if (!roomInfo) return;
    this._rooms.delete(roomId);
    const event: OnRoomLeftArgs = { roomId, title: title ?? roomInfo.title };
    this._emitter.emit("room-left", event);
  }

  private async manageRoomMember(
    request: ManageRoomMemberRequest,
    options?: OperationOptions,
  ): Promise<void> {
    await this.invokeWithReturnType<any>(INVOCATION_NAME.MANAGE_ROOM_MEMBER, request, "json", options);
  }

  private async ensureRoomCached(roomId: string, options?: OperationOptions): Promise<void> {
    if (this._rooms.has(roomId)) {
      return;
    }
    const roomInfo = await this.fetchRoomDetail(roomId, options);
    this.cacheRoomMembership(roomId, roomInfo);
  }

  /** Add a user to a room. This is an admin operation where one user adds another user to a room. */
  public async addUserToRoom(roomId: string, userId: string, options?: AddUserToRoomOptions): Promise<void> {
    this.ensureStarted();
    const payload: ManageRoomMemberRequest = { roomId: roomId, operation: "Add", userId: userId };
    const isSelf = userId === this.userId;
    // If self-add succeeds but no RoomJoined notification arrives, fetch room info
    // from the service so sendToRoom can use its conversation id.
    const shouldCacheRoomAfterSelfAdd = isSelf && !this._rooms.has(roomId);
    try {
      await this.manageRoomMember(payload, options);
    } catch (error) {
      if (!isSelf || !(error instanceof ChatError && error.code === ERRORS.UserAlreadyInRoom)) {
        throw error;
      }
    }
    if (shouldCacheRoomAfterSelfAdd) {
      await this.ensureRoomCached(roomId, options);
    }
  }

  /** Remove a user from a room. This is an admin operation where one user removes another user from a room. */
  public async removeUserFromRoom(roomId: string, userId: string, options?: RemoveUserFromRoomOptions): Promise<void> {
    this.ensureStarted();
    const isSelf = userId === this.userId;
    const payload: ManageRoomMemberRequest = { roomId: roomId, operation: "Delete", userId: userId };
    if (isSelf) await this.departRoom(roomId, () => this.manageRoomMember(payload, options));
    else await this.manageRoomMember(payload, options);
  }

  /**
   * List messages in a room as a paged async iterator.
   *
   * The iterator transparently fetches additional pages from the
   * service as you iterate. For Teams-style infinite scrolling, drive
   * the iterator one page at a time via `byPage(...)`:
   *
   * @example Stream every message (e.g. for export or full sync):
   * ```ts
   * for await (const msg of client.listRoomMessages(roomId)) {
   *   console.log(msg.content.text);
   * }
   * ```
   *
   * @example Load history one page at a time (Teams-style scroll-back):
   * ```ts
   * // Load up to 50 messages per page.
   * const pages = client.listRoomMessages(roomId).byPage({ maxPageSize: 50 });
   * const first = await pages.next();
   * displayMessages(first.value);
   * // later, when the user scrolls up:
   * const more = await pages.next();
   * displayMessages(more.value);
   * ```
   *
   * The room must be one this client has created or joined.
   */
  public listRoomMessages(
    roomId: string,
    options?: ListRoomMessagesOptions,
  ): PagedAsyncIterableIterator<ChatMessage> {
    this.ensureStarted();
    const conversationId = this._rooms.get(roomId)?.defaultConversationId;
    if (!conversationId) {
      throw new ChatError(`Failed to listRoomMessages, not found roomId ${roomId}`, ERRORS.UnknownRoom);
    }

    return this.listConversationMessages({ conversationId }, options);
  }

  /**
   * List messages in an explicitly addressed conversation with automatic paging.
   *
   * Accepts conversationId, roomId/topicId, or roomId for the default topic.
   * The service validates matching IDs, room membership and history permission;
   * the room need not be present in the local cache. Uses the same message
   * decoding and empty-result behavior as listRoomMessages.
   *
   * @param conversation - The conversation whose history to query.
   * @param options - Exclusive message ID bounds, page size and cancellation token.
   * @returns A paged iterator; byPage can override maxPageSize.
   */
  public listConversationMessages(
    conversation: ChatConversation,
    options?: ListConversationMessagesOptions,
  ): PagedAsyncIterableIterator<ChatMessage> {
    this.ensureStarted();
    const defaultPageSize = options?.maxPageSize ?? 100;
    const firstPageLink: MessageRangeQuery = {
      conversation: { ...conversation },
      start: options?.startId ?? null,
      end: options?.endId ?? null,
      maxCount: defaultPageSize,
    };

    const fetchPage = async (
      link: MessageRangeQuery,
      maxPageSize?: number,
    ): Promise<{ page: ChatMessage[]; nextPageLink?: MessageRangeQuery }> => {
      const query: MessageRangeQuery = {
        ...link,
        maxCount: maxPageSize ?? link.maxCount ?? defaultPageSize,
      };
      const result = await this.invokeWithReturnType<{ messages: MessageInfo[]; nextQuery: MessageRangeQuery | null }>(
        INVOCATION_NAME.LIST_MESSAGES,
        query,
        "json",
        { abortSignal: options?.abortSignal },
      );
      const page = await Promise.all(result.messages.map(async (wireMessage): Promise<ChatMessage> => {
        const message = wireMessage as ChatMessage;
        if (!this.useReceiver(message)) {
          return message;
        }
        const receiver = this._receiverFactory.createReceiver(message, () => {});
        if (!receiver) {
          return message;
        }
        return receiver.receiveHistoryWithAttachments(async (reference) => {
          const loaded = await this.dereference({
            conversation: query.conversation, messageId: message.messageId, type: "Text", reference,
          }, { abortSignal: options?.abortSignal });
          if (typeof loaded.text !== "string") {
            throw new ChatError("Dereference did not return text for an Agent history attachment.", ERRORS.InvalidServerResponse);
          }
          return loaded.text;
        });
      }));
      return { page, nextPageLink: result.nextQuery ?? undefined };
    };

    return getPagedAsyncIterator<ChatMessage, ChatMessage[], PageSettings, MessageRangeQuery>({
      firstPageLink,
      getPage: (link, maxPageSize) => fetchPage(link, maxPageSize),
    });
  }

  /** Cached rooms known to the client. */
  public get rooms(): RoomInfo[] {
    return Array.from(this._rooms.values());
  }

  /** Whether the current client has the room in its local joined-room cache. */
  public hasJoinedRoom(roomId: string): boolean {
    return this._rooms.has(roomId);
  }

  /**
   * The chat-domain identity of this client, established by `start()`.
   *
   * @throws `ChatError` with code `NotStarted` if the client is not started.
   */
  public get userId(): string {
    if (!this._userId) {
      throw new ChatError("User ID is not set. Please call start() first.", ERRORS.NotStarted);
    }
    return this._userId;
  }

  /**
   * Subscribe to a chat-client event.
   *
   * Mirrors the underlying `WebPubSubClient.on(event, listener)` shape:
   * one explicit overload per event, returns `void`, paired with
   * `off(event, listener)` for removal. Pass the same callback
   * reference to `off()` to unsubscribe.
   *
   * Chat-lifecycle events `started` and `stopped` are exposed here.
   * Lower-level transport-connection events (`connected`,
   * `disconnected`) are managed internally and are not exposed on the
   * public surface.
   *
   * @example
   * ```ts
   * const onMsg = (e: OnMessageArgs) => console.log(e.message.content.text);
   * client.on("message", onMsg);
   * // later
   * client.off("message", onMsg);
   * ```
   */
  public on(event: "started", listener: (e: OnStartedArgs) => void): void;
  /** Subscribe to the `stopped` event, fired when the client transitions from started to not-started. */
  public on(event: "stopped", listener: (e: OnStoppedArgs) => void): void;
  /** Subscribe to the `message` event, fired when a message arrives in a joined room. */
  public on(event: "message", listener: (e: OnMessageArgs) => void): void;
  /** Subscribe to complete service message updates, including edits and Agent stream announcements. */
  public on(event: "message-updated", listener: (e: OnMessageUpdatedArgs) => void): void;
  /** Subscribe to complete message deletion; remove by conversation and message ID, ignoring already-absent messages. */
  public on(event: "message-deleted", listener: (e: OnMessageDeletedArgs) => void): void;
  /** Subscribe to persisted Agent stream checkpoints; reload history before dereferencing live attachments. */
  public on(event: "message-checkpoint", listener: (e: OnMessageCheckpointArgs) => void): void;
  /** Subscribe to status notifications for users subscribed through `subscribeUserStatus()`. */
  public on(event: "user-status-updated", listener: (e: OnUserStatusUpdatedArgs) => void): void;
  /** Subscribe to the `room-joined` event, fired when this client joins a room. */
  public on(event: "room-joined", listener: (e: OnRoomJoinedArgs) => void): void;
  /** Subscribe to canonical room snapshots; cached rooms are updated before listeners run. */
  public on(event: "room-updated", listener: (e: OnRoomUpdatedArgs) => void): void;
  /** Subscribe to service conversation creation notifications; chat excludes the invoking connection. */
  public on(event: "conversation-created", listener: (e: OnConversationCreatedArgs) => void): void;
  /** Subscribe to REST conversation updates, archiving and soft-deletion notifications. */
  public on(event: "conversation-updated", listener: (e: OnConversationUpdatedArgs) => void): void;
  /** Subscribe to the `room-left` event, fired when this client leaves a room. */
  public on(event: "room-left", listener: (e: OnRoomLeftArgs) => void): void;
  /** Subscribe to the `member-joined` event, fired when another user joins a room this client is in. */
  public on(event: "member-joined", listener: (e: OnMemberJoinedArgs) => void): void;
  /** Subscribe to the `member-left` event, fired when another user leaves a room this client is in. */
  public on(event: "member-left", listener: (e: OnMemberLeftArgs) => void): void;
  public on(event: string, listener: (e: any) => void): void {
    this._emitter.on(event, listener);
  }

  /** Remove a `started` listener previously registered with `on()`. */
  public off(event: "started", listener: (e: OnStartedArgs) => void): void;
  /** Remove a `stopped` listener previously registered with `on()`. */
  public off(event: "stopped", listener: (e: OnStoppedArgs) => void): void;
  /** Remove a `message` listener previously registered with `on()`. */
  public off(event: "message", listener: (e: OnMessageArgs) => void): void;
  /** Remove a `message-updated` listener previously registered with `on()`. */
  public off(event: "message-updated", listener: (e: OnMessageUpdatedArgs) => void): void;
  /** Remove a `message-deleted` listener previously registered with `on()`. */
  public off(event: "message-deleted", listener: (e: OnMessageDeletedArgs) => void): void;
  /** Remove a `message-checkpoint` listener previously registered with `on()`. */
  public off(event: "message-checkpoint", listener: (e: OnMessageCheckpointArgs) => void): void;
  /** Remove a local status listener; this does not cancel the service subscription. */
  public off(event: "user-status-updated", listener: (e: OnUserStatusUpdatedArgs) => void): void;
  /** Remove a `room-joined` listener previously registered with `on()`. */
  public off(event: "room-joined", listener: (e: OnRoomJoinedArgs) => void): void;
  /** Remove a `room-updated` listener previously registered with `on()`. */
  public off(event: "room-updated", listener: (e: OnRoomUpdatedArgs) => void): void;
  /** Remove a `conversation-created` listener previously registered with `on()`. */
  public off(event: "conversation-created", listener: (e: OnConversationCreatedArgs) => void): void;
  /** Remove a `conversation-updated` listener previously registered with `on()`. */
  public off(event: "conversation-updated", listener: (e: OnConversationUpdatedArgs) => void): void;
  /** Remove a `room-left` listener previously registered with `on()`. */
  public off(event: "room-left", listener: (e: OnRoomLeftArgs) => void): void;
  /** Remove a `member-joined` listener previously registered with `on()`. */
  public off(event: "member-joined", listener: (e: OnMemberJoinedArgs) => void): void;
  /** Remove a `member-left` listener previously registered with `on()`. */
  public off(event: "member-left", listener: (e: OnMemberLeftArgs) => void): void;
  public off(event: string, listener: (e: any) => void): void {
    this._emitter.off(event, listener);
  }

  /**
   * Stop the underlying connection and reset client state. Idempotent.
   *
   * After resolution the client returns to its initial state and may
   * be started again via `start()`. Callers that want the same identity
   * should keep their authentication source (URL or credential)
   * constant.
   *
   * Stopping is not cancellable: it tears down the transport and clears
   * local state, mirroring the underlying `WebPubSubClient.stop()`, which
   * takes no options.
   */
  public async stop(): Promise<void> {
    const startPromise = this._startPromise;
    if (startPromise) {
      await startPromise.catch(() => undefined);
    }
    this._startPromise = undefined;

    this.resetState();
    await this.stopConnection();
  }

  /**
   * Reset chat-domain state. Emits `"stopped"` exactly once per
   * started → not-started transition: if `_isStarted` was already
   * false on entry (e.g. the pre-start guard inside `startCore()` or
   * the post-failure rollback), no event fires.
   */
  private resetState(): void {
    // Copy public room state so the stopped event retains an independent snapshot.
    const stoppedEvent: OnStoppedArgs | undefined = this._isStarted
      ? {
          previousState: {
            userId: this.userId,
            rooms: this.rooms.map(({ roomId, title, properties, etag }) => ({
              roomId,
              title,
              properties: properties ? { ...properties } : properties,
              ...(etag !== undefined ? { etag } : {}),
            })),
          },
        }
      : undefined;
    this._isStarted = false;
    this._userId = undefined;
    this._rooms.clear();
    this._roomMemberships.clear();
    this._conversationIds.clear();
    this.cancelAgentStreams();
    if (stoppedEvent) {
      this._emitter.emit("stopped", stoppedEvent);
    }
  }

  private useReceiver(message: ChatMessage): boolean {
    return Boolean(message.metadata?.codecKind);
  }

  private async stopConnection(): Promise<void> {
    const connectionStoppedTCS = this._connectionStoppedTCS;
    if (!connectionStoppedTCS) {
      return;
    }

    if (!this._isConnectionStopping) {
      this._isConnectionStopping = true;
      try {
        this._connection.stop();
      } catch (err) {
        this._isConnectionStopping = false;
        throw err;
      }
    }
    await connectionStoppedTCS.wait();
  }
}

export { ChatClient, ChatError };

function streamCodecKey(roomId: string, streamId: string): string {
  return `${roomId}\u0000${streamId}`;
}
