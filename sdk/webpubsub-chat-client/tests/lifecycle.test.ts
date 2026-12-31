import { test } from "node:test";
import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import { InvocationError, type WebPubSubClientCredential, type WebPubSubDataType, type GroupStream, type GroupStreamMessage } from "@azure/web-pubsub-client";
import { ChatClient, ChatError } from "../src/chatClient.js";
import type { ConversationInfo, ListConversationsOptions } from "../src/index.js";
import type { OnMessageDeletedArgs } from "../src/index.js";
import type { AgUiDecodedMessage } from "../src/index.js";
import type { UpdateRoomPropertiesRequest, UpdateRoomPropertiesOptions } from "../src/index.js";
import type {
  AppendMessageItemRequest, AppendMessageItemResult, AppendMessageItemOptions,
  UpdateMessageItemRequest, UpdateMessageItemResult, UpdateMessageItemOptions,
  DeleteMessageItemRequest, DeleteMessageItemResult, DeleteMessageItemOptions,
} from "../src/index.js";
import type { UserProperties, UserStatus, OnUserStatusUpdatedArgs, ChatConversation, CreateConversationOptions, CreateRoomOptions, RoomMember, MessageContent, SendMessageOptions, DereferenceRequest, DereferenceResult, EditMessageRequest, OnMessageUpdatedArgs } from "../src/index.js";
import { INVOCATION_NAME } from "../src/constant.js";
import type { ChatMessage, OnMessageArgs, OnStoppedArgs, OnRoomLeftArgs, OnRoomUpdatedArgs, OnConversationCreatedArgs, OnConversationUpdatedArgs, OnMessageCheckpointArgs } from "../src/events.js";
import type { MessageInfo, MessageRangeQuery, RoomInfo as WireRoomInfo, RoomInfoWithMembers, UserProfile, QueryMessageHistoryResponse } from "../src/generatedTypes.js";
import type { OperationOptions, SendToRoomOptions } from "../src/options.js";

/**
 * `_isStarted` is private; accessor used by tests to assert the post-login
 * state-machine flag without re-exposing it on the public surface.
 */
const isStarted = (client: ChatClient): boolean =>
  (client as unknown as { _isStarted: boolean })._isStarted;

class Deferred<T> {
  public promise: Promise<T>;
  public resolve!: (value: T | PromiseLike<T>) => void;
  public reject!: (reason?: unknown) => void;

  constructor() {
    this.promise = new Promise<T>((resolve, reject) => {
      this.resolve = resolve;
      this.reject = reject;
    });
  }
}

class FakeWebPubSubClient {
  public startCalls = 0;
  public stopCalls = 0;
  public loginResponse: UserProfile = { userId: "alice", roomIds: [], conversationIds: [] };
  public roomResponses = new Map<string, WireRoomInfo>();
  public getRoomCalls: Array<{ payload: unknown; options?: OperationOptions }> = [];
  public captureRoomBeforeDelay = false;
  public createRoomResponse: RoomInfoWithMembers = {
    roomId: "room1", etag: "created-room-etag", title: "Created room",
    defaultConversationId: "c.room1.topic1", members: ["alice", "bob"],
  };
  public createRoomError?: Error;
  public updateRoomPropertiesResponse: unknown = { etag: "updated-room-etag" };
  public updateRoomPropertiesError?: Error;
  public updateRoomPropertiesCalls: Array<{
    payload: unknown; dataType: WebPubSubDataType; options?: OperationOptions;
  }> = [];
  public updateRoomPropertiesDelay?: Deferred<void>;
  public createRoomCalls: Array<{ payload: unknown; dataType: WebPubSubDataType; options?: OperationOptions }> = [];
  public getRoomStarted?: Deferred<void>;
  public getRoomDelay?: Deferred<void>;
  public getRoomError?: Error;
  public historyResponses: QueryMessageHistoryResponse[] = [];
  public historyError?: Error;
  public historyStarted?: Deferred<void>;
  public historyDelay?: Deferred<void>;
  public historyCalls: Array<{ payload: unknown; dataType: WebPubSubDataType; options?: OperationOptions }> = [];
  public roomMembers: RoomMember[] = [];
  public getRoomMembersError?: Error;
  public leaveRoomError?: Error;
  public leaveRoomDelay?: Deferred<void>;
  public manageRoomMemberDelay?: Deferred<void>;
  public manageRoomMemberError?: Error;
  public manageRoomMemberCalls: Array<{ payload: unknown; options?: OperationOptions }> = [];
  public notifyBeforeLeaveResponse = false;
  public leaveRoomCalls: Array<{
    payload: unknown;
    dataType: WebPubSubDataType;
    options?: OperationOptions;
  }> = [];
  public getRoomMembersCalls: Array<{
    payload: unknown;
    dataType: WebPubSubDataType;
    options?: OperationOptions;
  }> = [];
  public stopDelay?: Deferred<void>;
  public sendCalls: Array<{ payload: unknown; dataType: WebPubSubDataType; options?: OperationOptions }> = [];
  public sendMessageResponse: unknown = { id: "full-message-id", etag: "full-message-etag" };
  public sendMessageError?: Error;
  public sendMessageCalls: Array<{ payload: unknown; dataType: WebPubSubDataType; options?: OperationOptions }> = [];
  public dereferenceResponse: DereferenceResult = {};
  public dereferenceError?: Error;
  public dereferenceCalls: Array<{ payload: unknown; dataType: WebPubSubDataType; options?: OperationOptions }> = [];
  public editMessageError?: Error;
  public editMessageResponse: unknown = { etag: "edited-message-etag" };
  public editMessageCalls: Array<{ payload: unknown; dataType: WebPubSubDataType; options?: OperationOptions }> = [];
  public messageItemResponse: unknown;
  public messageItemError?: Error;
  public messageItemCalls: Array<{
    eventName: string; payload: unknown; dataType: WebPubSubDataType; options?: OperationOptions;
  }> = [];
  public userPropertiesResponse: UserProperties = {};
  public userPropertiesError?: Error;
  public userPropertiesCalls: Array<{
    eventName: string;
    payload: unknown;
    dataType: WebPubSubDataType;
    options?: OperationOptions;
  }> = [];
  public userStatusResponse: UserStatus = null;
  public userStatusError?: Error;
  public createConversationResponse: unknown = {
    conversation: { roomId: "room1", topicId: "topic1", conversationId: "c.room1.topic1" },
    roomEtag: "room-after-creation",
  };
  public createConversationError?: Error;
  public conversations: ConversationInfo[] = [];
  public listConversationsError?: Error;
  public listConversationsCalls: Array<{
    payload: unknown;
    dataType: WebPubSubDataType;
    options?: OperationOptions;
  }> = [];
  public createConversationCalls: Array<{
    payload: unknown;
    dataType: WebPubSubDataType;
    options?: OperationOptions;
  }> = [];
  public userStatusCalls: Array<{
    eventName: string;
    payload: unknown;
    dataType: WebPubSubDataType;
    options?: OperationOptions;
  }> = [];

  private readonly emitter = new EventEmitter();
  private connectionStopped = true;
  private stopping = false;
  private groupStreamListener?: (stream: GroupStream) => Promise<void>;

  public async start(): Promise<void> {
    if (this.stopping) {
      throw new Error("Cannot start while stopping");
    }
    this.startCalls += 1;
    this.connectionStopped = false;
  }

  public stop(): void {
    this.stopCalls += 1;
    if (this.connectionStopped || this.stopping) {
      return;
    }

    this.stopping = true;
    if (this.stopDelay) {
      void this.stopDelay.promise.then(() => this.emitStopped());
    } else {
      queueMicrotask(() => this.emitStopped());
    }
  }

  public on(event: string, listener: (args: any) => void): void {
    this.emitter.on(event, listener);
  }

  public off(event: string, listener: (args: any) => void): void {
    this.emitter.off(event, listener);
  }

  public onGroupStream(listener: (stream: GroupStream) => Promise<void>): void {
    this.groupStreamListener = listener;
  }

  public async emitGroupStream(stream: GroupStream): Promise<void> {
    assert.ok(this.groupStreamListener);
    await this.groupStreamListener(stream);
  }

  public async invokeEvent(
    eventName: string,
    payload: any,
    dataType: WebPubSubDataType,
    options?: OperationOptions,
  ): Promise<{ data: unknown }> {
    void dataType;
    if (eventName === INVOCATION_NAME.LOGIN) {
      return { data: this.loginResponse };
    }

    if (eventName === INVOCATION_NAME.CREATE_ROOM) {
      this.createRoomCalls.push({ payload, dataType, options });
      if (this.createRoomError) throw this.createRoomError;
      return { data: this.createRoomResponse };
    }

    if (eventName === INVOCATION_NAME.UPDATE_ROOM_PROPERTIES) {
      this.updateRoomPropertiesCalls.push({ payload, dataType, options });
      if (this.updateRoomPropertiesDelay) await this.updateRoomPropertiesDelay.promise;
      if (this.updateRoomPropertiesError) throw this.updateRoomPropertiesError;
      return { data: this.updateRoomPropertiesResponse };
    }

    if (eventName === INVOCATION_NAME.LIST_MESSAGES) {
      this.historyCalls.push({ payload, dataType, options });
      this.historyStarted?.resolve();
      if (this.historyDelay) await this.historyDelay.promise;
      if (this.historyError) throw this.historyError;
      const response = this.historyResponses.shift();
      assert.ok(response, "Unexpected history query");
      return { data: response };
    }

    if (eventName === INVOCATION_NAME.EDIT_MESSAGE) {
      this.editMessageCalls.push({ payload, dataType, options });
      if (this.editMessageError) throw this.editMessageError;
      return { data: this.editMessageResponse };
    }

    if (eventName === INVOCATION_NAME.APPEND_MESSAGE_ITEM
      || eventName === INVOCATION_NAME.UPDATE_MESSAGE_ITEM
      || eventName === INVOCATION_NAME.DELETE_MESSAGE_ITEM) {
      this.messageItemCalls.push({ eventName, payload, dataType, options });
      if (this.messageItemError) throw this.messageItemError;
      return { data: this.messageItemResponse };
    }

    if (eventName === INVOCATION_NAME.DEREFERENCE) {
      this.dereferenceCalls.push({ payload, dataType, options });
      if (this.dereferenceError) throw this.dereferenceError;
      return { data: this.dereferenceResponse };
    }

    if (eventName === INVOCATION_NAME.SEND_MESSAGE) {
      this.sendMessageCalls.push({ payload, dataType, options });
      if (this.sendMessageError) throw this.sendMessageError;
      return { data: this.sendMessageResponse };
    }

    if (eventName === INVOCATION_NAME.LEAVE_ROOM) {
      this.leaveRoomCalls.push({ payload, dataType, options });
      if (this.leaveRoomError) throw this.leaveRoomError;
      if (this.notifyBeforeLeaveResponse) this.emitRoomLeft(payload.roomId);
      if (this.leaveRoomDelay) await this.leaveRoomDelay.promise;
      return { data: {} };
    }

    if (eventName === INVOCATION_NAME.MANAGE_ROOM_MEMBER) {
      this.manageRoomMemberCalls.push({ payload, options });
      if (this.manageRoomMemberError) throw this.manageRoomMemberError;
      if (this.manageRoomMemberDelay) await this.manageRoomMemberDelay.promise;
      return { data: {} };
    }

    if (eventName === INVOCATION_NAME.GET_ROOM_MEMBERS) {
      this.getRoomMembersCalls.push({ payload, dataType, options });
      if (this.getRoomMembersError) throw this.getRoomMembersError;
      return { data: { members: this.roomMembers } };
    }

    if (eventName === INVOCATION_NAME.CREATE_CONVERSATION) {
      this.createConversationCalls.push({ payload, dataType, options });
      if (this.createConversationError) throw this.createConversationError;
      return { data: this.createConversationResponse };
    }

    if (eventName === INVOCATION_NAME.LIST_CONVERSATIONS) {
      this.listConversationsCalls.push({ payload, dataType, options });
      if (this.listConversationsError) throw this.listConversationsError;
      return { data: this.conversations };
    }

    if (eventName === INVOCATION_NAME.GET_CURRENT_USER_PROPERTIES
      || eventName === INVOCATION_NAME.SET_CURRENT_USER_PROPERTIES
      || eventName === INVOCATION_NAME.GET_USER_PROPERTIES) {
      this.userPropertiesCalls.push({ eventName, payload, dataType, options });
      if (this.userPropertiesError) throw this.userPropertiesError;
      return {
        data: eventName === INVOCATION_NAME.SET_CURRENT_USER_PROPERTIES ? {} : this.userPropertiesResponse,
      };
    }

    if (eventName === INVOCATION_NAME.GET_CURRENT_USER_STATUS
      || eventName === INVOCATION_NAME.SET_CURRENT_USER_STATUS
      || eventName === INVOCATION_NAME.GET_USER_STATUS
      || eventName === INVOCATION_NAME.SUBSCRIBE_USER_STATUS
      || eventName === INVOCATION_NAME.UNSUBSCRIBE_USER_STATUS) {
      this.userStatusCalls.push({ eventName, payload, dataType, options });
      if (this.userStatusError) throw this.userStatusError;
      return {
        data: eventName === INVOCATION_NAME.GET_CURRENT_USER_STATUS || eventName === INVOCATION_NAME.GET_USER_STATUS
          ? this.userStatusResponse : {},
      };
    }

    if (eventName === INVOCATION_NAME.GET_ROOM) {
      this.getRoomCalls.push({ payload, options });
      const captured = this.roomResponses.get(payload.id);
      this.getRoomStarted?.resolve();
      if (this.getRoomDelay) {
        await this.getRoomDelay.promise;
      }
      if (this.getRoomError) {
        throw this.getRoomError;
      }

      const roomId = payload.id as string;
      const roomInfo = (this.captureRoomBeforeDelay ? captured : this.roomResponses.get(roomId)) ?? {
        roomId,
        title: roomId,
        defaultConversationId: `conversation-${roomId}`,
        members: [],
      };
      return { data: roomInfo };
    }

    if (eventName === INVOCATION_NAME.SEND_TEXT_MESSAGE) {
      this.sendCalls.push({ payload, dataType, options });
      return { data: { id: "sent-message-id", etag: "text-message-etag" } };
    }

    throw new Error(`Unexpected invocation: ${eventName}`);
  }

  public emitRoomJoined(roomId: string, defaultConversationId = `conversation-${roomId}`): void {
    this.emitter.emit("group-message", {
      message: {
        data: {
          notificationType: "RoomJoined",
          body: {
            roomId,
            title: roomId,
            defaultConversationId,
            notificationType: "RoomJoined",
          },
        },
      },
    });
  }

  public emitUserStatusUpdated(
    userId: string,
    status: UserStatus,
    route: "server-message" | "group-message" = "server-message",
  ): void {
    this.emitter.emit(route, {
      message: { data: { notificationType: "UserStatusUpdated", body: { userId, status } } },
    });
  }

  public emitRoomLeft(
    roomId: string, defaultConversationId = `conversation-${roomId}`,
    route: "server-message" | "group-message" = "server-message",
  ): void {
    this.emitter.emit(route, {
      message: { data: { notificationType: "RoomLeft", body: { roomId, title: roomId, defaultConversationId } } },
    });
  }

  public emitRoomUpdated(
    room: OnRoomUpdatedArgs["room"],
    route: "server-message" | "group-message" = "group-message",
  ): void {
    this.emitter.emit(route, { message: { data: { notificationType: "RoomUpdated", body: room } } });
  }

  public emitConversationCreated(
    body: OnConversationCreatedArgs,
    route: "server-message" | "group-message" = "group-message",
  ): void {
    this.emitter.emit(route, { message: { data: { notificationType: "ConversationCreated", body } } });
  }

  public emitConversationUpdated(
    body: OnConversationUpdatedArgs,
    route: "server-message" | "group-message" = "group-message",
  ): void {
    this.emitter.emit(route, { message: { data: { notificationType: "ConversationUpdated", body } } });
  }

  public emitMessageCreated(conversation: ChatConversation, content: MessageContent): void {
    this.emitter.emit("group-message", {
      message: { data: {
        notificationType: "MessageCreated",
        body: { conversation, message: { messageId: "remote-message", createdBy: "bob", content } },
      } },
    });
  }

  public emitMessageUpdated(
    conversation: ChatConversation,
    message: OnMessageUpdatedArgs["message"],
    route: "server-message" | "group-message" = "group-message",
  ): void {
    this.emitter.emit(route, {
      message: { data: { notificationType: "MessageUpdated", body: { conversation, message } } },
    });
  }

  public emitMessageDeleted(
    conversation: ChatConversation,
    messageId: string,
    route: "server-message" | "group-message" = "group-message",
  ): void {
    this.emitter.emit(route, {
      message: { data: { notificationType: "MessageDeleted", body: { conversation, messageId } } },
    });
  }

  private emitStopped(): void {
    this.stopping = false;
    this.connectionStopped = true;
    this.emitter.emit("stopped", {});
  }
}

function createClient(fakeClient: FakeWebPubSubClient): ChatClient {
  return new ChatClient(fakeClient as unknown as WebPubSubClientCredential);
}

test("listRoomMessages completes item iteration for empty history", async () => {
  const fakeClient = new FakeWebPubSubClient();
  fakeClient.loginResponse.roomIds = ["room1"];
  fakeClient.historyResponses = Array.from({ length: 3 }, () => ({ messages: [], nextQuery: null }));
  const client = createClient(fakeClient);
  await client.start();
  try {
    assert.deepEqual(await client.listRoomMessages("room1").next(), { value: undefined, done: true });

    const messages: ChatMessage[] = [];
    for await (const message of client.listRoomMessages("room1")) {
      messages.push(message);
    }
    assert.deepEqual(messages, []);

    const pages = client.listRoomMessages("room1").byPage();
    assert.deepEqual(await pages.next(), { value: [], done: false });
    assert.equal((await pages.next()).done, true);
  } finally {
    await client.stop();
  }
});

test("listRoomMessages follows a continuation after an empty page", async () => {
  const fakeClient = new FakeWebPubSubClient();
  fakeClient.loginResponse.roomIds = ["room1"];
  const nextQuery: MessageRangeQuery = {
    conversation: { conversationId: "conversation-room1" },
    start: null,
    end: "20",
    maxCount: 100,
  };
  const message: MessageInfo = {
    messageId: "19",
    createdBy: "bob",
    createdAt: "2026-11-23T00:00:00Z",
    content: { text: "Earlier message" },
  };
  fakeClient.historyResponses = [
    { messages: [], nextQuery },
    { messages: [message], nextQuery: null },
  ];
  const client = createClient(fakeClient);
  await client.start();
  try {
    const messages: ChatMessage[] = [];
    for await (const item of client.listRoomMessages("room1")) {
      messages.push(item);
    }
    assert.deepEqual(messages, [message]);
    assert.deepEqual(fakeClient.historyCalls[1]?.payload, nextQuery);
  } finally {
    await client.stop();
  }
});

const propertiesGetters = [
  {
    name: "getCurrentUserProperties",
    eventName: "chat.getCurrentUserProperties",
    payload: {},
    read: (client: ChatClient, options?: OperationOptions) => client.getCurrentUserProperties(options),
  },
  {
    name: "getUserProperties",
    eventName: "chat.getUserProperties",
    payload: { userId: "bob" },
    read: (client: ChatClient, options?: OperationOptions) => client.getUserProperties("bob", options),
  },
];

for (const { name, eventName, payload, read } of propertiesGetters) {
  test(`${name} reads arbitrary properties, including code, and empty properties`, async () => {
    const fakeClient = new FakeWebPubSubClient();
    const client = createClient(fakeClient);
    await client.start();
    const options = { abortSignal: new AbortController().signal };
    const properties: UserProperties = {
      code: "UserNotFound",
      message: "Application data, not an invocation error",
      preferences: { theme: "dark", values: [1, true, null] },
    };
    fakeClient.userPropertiesResponse = properties;

    assert.deepEqual(await read(client, options), properties);
    fakeClient.userPropertiesResponse = {};
    assert.deepEqual(await read(client), {});
    assert.deepEqual(fakeClient.userPropertiesCalls.map((call) => ({
      eventName: call.eventName, payload: call.payload, dataType: call.dataType,
    })), [
      { eventName, payload, dataType: "json" },
      { eventName, payload, dataType: "json" },
    ]);
    assert.equal(fakeClient.userPropertiesCalls[0]?.options?.abortSignal, options.abortSignal);
    await client.stop();
  });
}

test("setCurrentUserProperties preserves objects and guards null from untyped callers", async () => {
  const fakeClient = new FakeWebPubSubClient();
  const client = createClient(fakeClient);
  await client.start();
  const options = { abortSignal: new AbortController().signal };
  const properties: UserProperties = { code: "custom", preferences: { tags: ["chat"], enabled: false, value: null } };

  assert.equal(await client.setCurrentUserProperties(properties, options), undefined);
  assert.equal(await client.setCurrentUserProperties({}), undefined);
  assert.equal(await Reflect.apply(client.setCurrentUserProperties, client, [null, options]), undefined);
  assert.deepEqual(fakeClient.userPropertiesCalls.map((call) => ({
    eventName: call.eventName, payload: call.payload, dataType: call.dataType,
  })), [
    { eventName: "chat.setCurrentUserProperties", payload: properties, dataType: "json" },
    { eventName: "chat.setCurrentUserProperties", payload: {}, dataType: "json" },
    { eventName: "chat.setCurrentUserProperties", payload: {}, dataType: "json" },
  ]);
  assert.equal(fakeClient.userPropertiesCalls[0]?.options?.abortSignal, options.abortSignal);
  assert.equal(fakeClient.userPropertiesCalls[2]?.options?.abortSignal, options.abortSignal);
  await client.stop();
});

const propertiesOperations = [
  (client: ChatClient) => client.getCurrentUserProperties(),
  (client: ChatClient) => client.setCurrentUserProperties({ nickname: "Alice" }),
  (client: ChatClient) => Reflect.apply(client.setCurrentUserProperties, client, [null]),
  (client: ChatClient) => client.getUserProperties("bob"),
];

test("user properties operations require a started client", async () => {
  const fakeClient = new FakeWebPubSubClient();
  const client = createClient(fakeClient);

  for (const operation of propertiesOperations) {
    await assert.rejects(() => operation(client),
      (error: unknown) => error instanceof ChatError && error.code === "NotStarted");
  }
  assert.equal(fakeClient.userPropertiesCalls.length, 0);
});

test("user properties operations preserve service error codes and transport failures", async () => {
  const fakeClient = new FakeWebPubSubClient();
  const client = createClient(fakeClient);
  await client.start();
  fakeClient.userPropertiesError = new InvocationError("User does not exist", {
    invocationId: "user-properties-test",
    errorDetail: { name: "UserNotFound", message: "User does not exist" },
  });
  for (const operation of propertiesOperations) {
    await assert.rejects(() => operation(client),
      (error: unknown) => error instanceof ChatError && error.code === "UserNotFound");
  }

  const transportError = new Error("Connection failed");
  fakeClient.userPropertiesError = transportError;
  for (const operation of propertiesOperations) {
    await assert.rejects(() => operation(client), (error: unknown) => error === transportError);
  }
  await client.stop();
});

const statusGetters = [
  {
    name: "getCurrentUserStatus",
    eventName: "chat.getCurrentUserStatus",
    payload: {},
    read: (client: ChatClient, options?: OperationOptions) => client.getCurrentUserStatus(options),
  },
  {
    name: "getUserStatus",
    eventName: "chat.getUserStatus",
    payload: { userId: "bob" },
    read: (client: ChatClient, options?: OperationOptions) => client.getUserStatus("bob", options),
  },
];

for (const { name, eventName, payload, read } of statusGetters) {
  test(`${name} preserves null, empty objects, and arbitrary status fields`, async () => {
    const fakeClient = new FakeWebPubSubClient();
    const client = createClient(fakeClient);
    await client.start();
    const options = { abortSignal: new AbortController().signal };
    const statuses: UserStatus[] = [null, {}, { code: "busy", details: { values: [true, null, 1] } }];
    for (const status of statuses) {
      fakeClient.userStatusResponse = status;
      assert.deepEqual(await read(client, options), status);
    }
    assert.deepEqual(fakeClient.userStatusCalls.map((call) => ({
      eventName: call.eventName, payload: call.payload, dataType: call.dataType,
    })), statuses.map(() => ({ eventName, payload, dataType: "json" })));
    for (const call of fakeClient.userStatusCalls) assert.equal(call.options?.abortSignal, options.abortSignal);
    await client.stop();
  });
}

test("setCurrentUserStatus normalizes null to an empty object and preserves nested null without a local echo", async () => {
  const fakeClient = new FakeWebPubSubClient();
  const client = createClient(fakeClient);
  await client.start();
  const received: OnUserStatusUpdatedArgs[] = [];
  client.on("user-status-updated", (event) => received.push(event));
  const options = { abortSignal: new AbortController().signal };
  const statuses: UserStatus[] = [{ code: "busy", nested: { active: true, value: null } }, {}, null];
  for (const status of statuses) {
    assert.equal(await client.setCurrentUserStatus(status, options), undefined);
  }
  assert.deepEqual(fakeClient.userStatusCalls.map((call) => ({
    eventName: call.eventName, payload: call.payload, dataType: call.dataType,
  })), [
    { eventName: "chat.setCurrentUserStatus", payload: { code: "busy", nested: { active: true, value: null } }, dataType: "json" },
    { eventName: "chat.setCurrentUserStatus", payload: {}, dataType: "json" },
    { eventName: "chat.setCurrentUserStatus", payload: {}, dataType: "json" },
  ]);
  for (const call of fakeClient.userStatusCalls) assert.equal(call.options?.abortSignal, options.abortSignal);
  assert.deepEqual(received, []);
  await client.stop();
});

test("status subscriptions send user IDs and do not remove local listeners", async () => {
  const fakeClient = new FakeWebPubSubClient();
  const client = createClient(fakeClient);
  await client.start();
  const received: OnUserStatusUpdatedArgs[] = [];
  client.on("user-status-updated", (event) => received.push(event));
  const options = { abortSignal: new AbortController().signal };

  assert.equal(await client.subscribeUserStatus("bob", options), undefined);
  assert.equal(await client.unsubscribeUserStatus("bob", options), undefined);
  assert.equal(await client.unsubscribeUserStatus("bob"), undefined);
  assert.deepEqual(fakeClient.userStatusCalls.map((call) => ({
    eventName: call.eventName, payload: call.payload, dataType: call.dataType,
  })), [
    { eventName: "chat.subscribeUserStatus", payload: { userId: "bob" }, dataType: "json" },
    { eventName: "chat.unsubscribeUserStatus", payload: { userId: "bob" }, dataType: "json" },
    { eventName: "chat.unsubscribeUserStatus", payload: { userId: "bob" }, dataType: "json" },
  ]);
  assert.equal(fakeClient.userStatusCalls[0]?.options?.abortSignal, options.abortSignal);
  assert.equal(fakeClient.userStatusCalls[1]?.options?.abortSignal, options.abortSignal);
  fakeClient.emitUserStatusUpdated("charlie", { active: true });
  assert.deepEqual(received, [{ userId: "charlie", status: { active: true } }]);
  await client.stop();
});

test("status notifications preserve payloads and respect listener and client lifecycles", async () => {
  const fakeClient = new FakeWebPubSubClient();
  const client = createClient(fakeClient);
  const received: OnUserStatusUpdatedArgs[] = [];
  const listener = (event: OnUserStatusUpdatedArgs) => received.push(event);
  client.on("user-status-updated", listener);
  fakeClient.emitUserStatusUpdated("bob", { beforeStart: true });
  assert.deepEqual(received, []);

  await client.start();
  const status = { code: "ready", details: { active: true } };
  fakeClient.emitUserStatusUpdated("bob", status);
  fakeClient.emitUserStatusUpdated("bob", null, "group-message");
  assert.deepEqual(received, [{ userId: "bob", status }, { userId: "bob", status: null }]);
  client.off("user-status-updated", listener);
  fakeClient.emitUserStatusUpdated("bob", {});
  assert.equal(received.length, 2);

  client.on("user-status-updated", listener);
  await client.stop();
  fakeClient.emitUserStatusUpdated("bob", { afterStop: true });
  assert.equal(received.length, 2);
});

const statusOperations = [
  (client: ChatClient) => client.getCurrentUserStatus(),
  (client: ChatClient) => client.setCurrentUserStatus(null),
  (client: ChatClient) => client.getUserStatus("bob"),
  (client: ChatClient) => client.subscribeUserStatus("bob"),
  (client: ChatClient) => client.unsubscribeUserStatus("bob"),
];

test("user status operations require a started client", async () => {
  const fakeClient = new FakeWebPubSubClient();
  const client = createClient(fakeClient);
  for (const operation of statusOperations) {
    await assert.rejects(() => operation(client),
      (error: unknown) => error instanceof ChatError && error.code === "NotStarted");
  }
  assert.equal(fakeClient.userStatusCalls.length, 0);
});

test("user status operations preserve service error codes and transport failures", async () => {
  const fakeClient = new FakeWebPubSubClient();
  const client = createClient(fakeClient);
  await client.start();
  fakeClient.userStatusError = new InvocationError("User does not exist", {
    invocationId: "user-status-test",
    errorDetail: { name: "UserNotFound", message: "User does not exist" },
  });
  for (const operation of statusOperations) {
    await assert.rejects(() => operation(client),
      (error: unknown) => error instanceof ChatError && error.code === "UserNotFound");
  }
  const transportError = new Error("Connection failed");
  fakeClient.userStatusError = transportError;
  for (const operation of statusOperations) {
    await assert.rejects(() => operation(client), (error: unknown) => error === transportError);
  }
  await client.stop();
});

test("createRoom forwards omitted, null, empty and nested properties while preserving positional calls", async () => {
  const cases: Array<{ title?: string; options?: CreateRoomOptions; expected: Record<string, unknown> }> = [
    { title: "Legacy room", expected: { title: "Legacy room" } },
    { expected: {} },
    { title: "", options: { properties: null }, expected: { title: "", properties: null } },
    { options: { properties: {} }, expected: { properties: {} } },
    {
      options: {
        roomId: "chosen-room", properties: { code: "data", nested: { list: [1, true, null], empty: {} } },
        abortSignal: new AbortController().signal,
      },
      expected: { roomId: "chosen-room", properties: { code: "data", nested: { list: [1, true, null], empty: {} } } },
    },
    { options: { roomId: "" }, expected: { roomId: "" } },
  ];
  for (const { title, options, expected } of cases) {
    const fakeClient = new FakeWebPubSubClient();
    const client = createClient(fakeClient);
    await client.start();
    const joined: string[] = [];
    client.on("room-joined", ({ room }) => {
      assert.equal(client.hasJoinedRoom(room.roomId), true);
      joined.push(room.roomId);
    });
    try {
      assert.deepEqual(await client.createRoom(title, ["bob", "alice", "bob"], options), fakeClient.createRoomResponse);
      assert.deepEqual(fakeClient.createRoomCalls[0]?.payload, { ...expected, members: ["bob", "alice"] });
      assert.equal(fakeClient.createRoomCalls[0]?.dataType, "json");
      assert.equal(fakeClient.createRoomCalls[0]?.options?.abortSignal, options?.abortSignal);
      assert.deepEqual(client.rooms, [fakeClient.createRoomResponse]);
      assert.deepEqual(joined, ["room1"]);
    } finally {
      await client.stop();
    }
  }
});

test("createRoom permits no arguments and preserves service failures without adding a room", async () => {
  const fakeClient = new FakeWebPubSubClient();
  const client = createClient(fakeClient);
  await assert.rejects(() => client.createRoom(),
    (error: unknown) => error instanceof ChatError && error.code === "NotStarted");
  assert.equal(fakeClient.createRoomCalls.length, 0);
  await client.start();
  const joined: string[] = [];
  client.on("room-joined", ({ room }) => joined.push(room.roomId));
  try {
    for (const code of ["InvalidRequest", "RoomAlreadyExists"]) {
      fakeClient.createRoomError = new InvocationError("Cannot create room", {
        invocationId: "create-room-test", errorDetail: { name: code, message: "Cannot create room" },
      });
      await assert.rejects(() => client.createRoom(undefined, [], { properties: {} }),
        (error: unknown) => error instanceof ChatError && error.code === code);
    }
    assert.deepEqual(client.rooms, []);
    assert.deepEqual(joined, []);
    fakeClient.createRoomError = undefined;
    await client.createRoom();
    assert.deepEqual(fakeClient.createRoomCalls.at(-1)?.payload, { members: ["alice"] });
  } finally {
    await client.stop();
  }
});

test("createConversation forwards optional titles and cancellation without changing the default conversation", async () => {
  const fakeClient = new FakeWebPubSubClient();
  fakeClient.loginResponse = { userId: "alice", roomIds: ["room1"] };
  const client = createClient(fakeClient);
  await client.start();
  const signal = new AbortController().signal;
  const createdEvents: OnConversationCreatedArgs[] = [];
  client.on("conversation-created", (event) => createdEvents.push(event));
  const cases: Array<CreateConversationOptions | undefined> = [
    undefined, {}, { title: "Discussion", abortSignal: signal }, { title: "" }, { title: null },
  ];
  try {
    for (const options of cases) {
      assert.deepEqual(await client.createConversation("room1", options), fakeClient.createConversationResponse);
    }
    assert.deepEqual(fakeClient.createConversationCalls.map((call) => ({
      payload: call.payload, dataType: call.dataType,
    })), [
      { payload: { roomId: "room1" }, dataType: "json" },
      { payload: { roomId: "room1" }, dataType: "json" },
      { payload: { roomId: "room1", title: "Discussion" }, dataType: "json" },
      { payload: { roomId: "room1", title: "" }, dataType: "json" },
      { payload: { roomId: "room1", title: null }, dataType: "json" },
    ]);
    assert.equal(fakeClient.createConversationCalls[2]?.options?.abortSignal, signal);
    const result = await client.createConversation("room1");
    await client.sendMessage(result.conversation, { text: "Uses the returned conversation" });
    assert.deepEqual(fakeClient.sendMessageCalls[0]?.payload, {
      conversation: { roomId: "room1", topicId: "topic1", conversationId: "c.room1.topic1" },
      content: { text: "Uses the returned conversation" },
    });
    await client.sendToRoom("room1", "Still the default");
    assert.deepEqual(fakeClient.sendCalls[0]?.payload, {
      conversation: { conversationId: "conversation-room1" }, content: "Still the default",
    });
    assert.deepEqual(createdEvents, [], "Chat creation excludes the invoking connection; do not synthesize an event");
  } finally {
    await client.stop();
  }
});

test("createConversation requires start and lets the service authorize rooms absent from the local cache", async () => {
  const fakeClient = new FakeWebPubSubClient();
  const client = createClient(fakeClient);
  await assert.rejects(() => client.createConversation("room1"),
    (error: unknown) => error instanceof ChatError && error.code === "NotStarted");
  assert.equal(fakeClient.createConversationCalls.length, 0);
  await client.start();
  try {
    assert.deepEqual(await client.createConversation("room1"), fakeClient.createConversationResponse);
    for (const code of ["RoomNotFound", "NoPermissionInRoom"]) {
      fakeClient.createConversationError = new InvocationError("Cannot create conversation", {
        invocationId: "create-conversation-test", errorDetail: { name: code, message: "Cannot create conversation" },
      });
      await assert.rejects(() => client.createConversation("room1"),
        (error: unknown) => error instanceof ChatError && error.code === code);
    }
    const transportError = new Error("Connection failed");
    fakeClient.createConversationError = transportError;
    await assert.rejects(() => client.createConversation("room1"), (error: unknown) => error === transportError);
  } finally {
    await client.stop();
  }
});

test("createConversation rejects legacy or incomplete response shapes", async () => {
  const fakeClient = new FakeWebPubSubClient();
  const client = createClient(fakeClient);
  await client.start();
  const conversation = { roomId: "room1", topicId: "topic1", conversationId: "c.room1.topic1" };
  try {
    for (const response of [
      null, {}, conversation, { conversation }, { conversation, roomEtag: "" },
      { conversation, roomEtag: null }, { conversation, roomEtag: 123 },
      { conversation: null, roomEtag: "v1" },
      { conversation: { ...conversation, roomId: "" }, roomEtag: "v1" },
      { conversation: { ...conversation, topicId: null }, roomEtag: "v1" },
      { conversation: { ...conversation, conversationId: undefined }, roomEtag: "v1" },
    ]) {
      fakeClient.createConversationResponse = response;
      await assert.rejects(() => client.createConversation("room1"),
        (error: unknown) => error instanceof ChatError && error.code === "InvalidServerResponse");
    }
  } finally {
    await client.stop();
  }
});

test("listConversations preserves optional fields and forwards independent flags without updating caches", async () => {
  const fakeClient = new FakeWebPubSubClient();
  fakeClient.loginResponse = { userId: "alice", roomIds: ["room1"] };
  const client = createClient(fakeClient);
  await client.start();
  const signal = new AbortController().signal;
  const roomsBefore = structuredClone(client.rooms);
  const cases: Array<ListConversationsOptions | undefined> = [
    undefined, {}, { requireTitle: true }, { requireProperties: true },
    { requireApproximateMessageTimestamp: true },
    { requireTitle: false, requireProperties: false, requireApproximateMessageTimestamp: false },
    { requireTitle: true, requireProperties: true, requireApproximateMessageTimestamp: true, abortSignal: signal },
  ];
  try {
    fakeClient.conversations = [
      { conversationId: "c.room1.topic2", parentRoom: "room1", topicId: "topic2",
        title: "", properties: null, approximateMessageTimestamp: null },
      { conversationId: "c.room1.topic1", parentRoom: "room1" },
      { conversationId: "c.room1.topic3", parentRoom: "room1", title: null,
        approximateMessageTimestamp: "2026-12-08T00:00:00Z" },
    ];
    for (const options of cases) {
      assert.deepEqual(await client.listConversations("room1", options), fakeClient.conversations);
    }
    assert.deepEqual(fakeClient.listConversationsCalls.map(({ payload, dataType }) => ({ payload, dataType })),
      cases.map((options) => {
        const { abortSignal: _, ...flags } = options ?? {};
        return { payload: { parentRoom: "room1", ...flags }, dataType: "json" };
      }));
    assert.equal(fakeClient.listConversationsCalls.at(-1)?.options?.abortSignal, signal);
    fakeClient.conversations = [];
    assert.deepEqual(await client.listConversations("uncached-room"), []);
    assert.deepEqual(client.rooms, roomsBefore);
    assert.equal(client.hasJoinedRoom("uncached-room"), false);
  } finally {
    await client.stop();
  }
});

test("listConversations requires start and preserves room validation, authorization and transport errors", async () => {
  const fakeClient = new FakeWebPubSubClient();
  const client = createClient(fakeClient);
  await assert.rejects(() => client.listConversations("room1"),
    (error: unknown) => error instanceof ChatError && error.code === "NotStarted");
  assert.equal(fakeClient.listConversationsCalls.length, 0);
  await client.start();
  try {
    for (const [parentRoom, code] of [
      ["", "InvalidRequest"], ["missing-room", "RoomNotFound"], ["other-room", "NoPermissionInRoom"],
    ]) {
      fakeClient.listConversationsError = new InvocationError("Cannot list conversations", {
        invocationId: "list-conversations-test", errorDetail: { name: code, message: "Cannot list conversations" },
      });
      await assert.rejects(() => client.listConversations(parentRoom),
        (error: unknown) => error instanceof ChatError && error.code === code);
      assert.deepEqual(fakeClient.listConversationsCalls.at(-1)?.payload, { parentRoom });
    }
    const transportError = new Error("Connection failed");
    fakeClient.listConversationsError = transportError;
    await assert.rejects(() => client.listConversations("room1"), (error: unknown) => error === transportError);
  } finally {
    await client.stop();
  }
});

test("getRoomMembers fetches current IDs and roles, including custom roles and an empty list", async () => {
  const fakeClient = new FakeWebPubSubClient();
  const client = createClient(fakeClient);
  await client.start();
  const options = { abortSignal: new AbortController().signal };
  try {
    fakeClient.roomMembers = [
      { userId: "alice", role: "room.operator" },
      { userId: "bob", role: "room.member" },
      { userId: "charlie", role: "custom.moderator" },
    ];
    assert.deepEqual(await client.getRoomMembers("room1", options), fakeClient.roomMembers);
    fakeClient.roomMembers = [];
    assert.deepEqual(await client.getRoomMembers("room1"), []);
    assert.deepEqual(fakeClient.getRoomMembersCalls.map((call) => ({
      payload: call.payload, dataType: call.dataType,
    })), [
      { payload: { roomId: "room1" }, dataType: "json" },
      { payload: { roomId: "room1" }, dataType: "json" },
    ]);
    assert.equal(fakeClient.getRoomMembersCalls[0]?.options?.abortSignal, options.abortSignal);
    assert.equal(client.hasJoinedRoom("room1"), false, "Reading members must not change the joined-room cache");
  } finally {
    await client.stop();
  }
});

test("getRoomMembers requires start and preserves service and transport errors", async () => {
  const fakeClient = new FakeWebPubSubClient();
  const client = createClient(fakeClient);
  await assert.rejects(() => client.getRoomMembers("room1"),
    (error: unknown) => error instanceof ChatError && error.code === "NotStarted");
  assert.equal(fakeClient.getRoomMembersCalls.length, 0);
  await client.start();
  try {
    for (const code of ["RoomNotFound", "NoPermissionInRoom"]) {
      fakeClient.getRoomMembersError = new InvocationError("Cannot read members", {
        invocationId: "get-room-members-test", errorDetail: { name: code, message: "Cannot read members" },
      });
      await assert.rejects(() => client.getRoomMembers("room1"),
        (error: unknown) => error instanceof ChatError && error.code === code);
    }
    const transportError = new Error("Connection failed");
    fakeClient.getRoomMembersError = transportError;
    await assert.rejects(() => client.getRoomMembers("room1"), (error: unknown) => error === transportError);
  } finally {
    await client.stop();
  }
});

for (const timing of ["before", "after", "absent"] as const) {
  test(`leaveRoom removes cached membership and emits once with ${timing} notification`, async () => {
    const fakeClient = new FakeWebPubSubClient();
    fakeClient.loginResponse = { userId: "alice", roomIds: ["room1", "room2"] };
    fakeClient.notifyBeforeLeaveResponse = timing === "before";
    const client = createClient(fakeClient);
    await client.start();
    const events: OnRoomLeftArgs[] = [];
    client.on("room-left", (event) => {
      assert.equal(client.hasJoinedRoom(event.roomId), false, "Listeners must see updated membership");
      events.push(event);
    });
    const options = { abortSignal: new AbortController().signal };
    try {
      assert.equal(await client.leaveRoom("room1", options), undefined);
      if (timing === "after") fakeClient.emitRoomLeft("room1");
      assert.deepEqual(events, [{ roomId: "room1", title: "room1" }]);
      assert.deepEqual(client.rooms.map((room) => room.roomId), ["room2"]);
      assert.deepEqual(fakeClient.leaveRoomCalls[0]?.payload, { roomId: "room1" });
      assert.equal(fakeClient.leaveRoomCalls[0]?.dataType, "json");
      assert.equal(fakeClient.leaveRoomCalls[0]?.options?.abortSignal, options.abortSignal);
      await assert.rejects(() => client.sendToRoom("room1", "Must not send"),
        (error: unknown) => error instanceof ChatError && error.code === "UnknownRoom");
      assert.throws(() => client.listRoomMessages("room1"),
        (error: unknown) => error instanceof ChatError && error.code === "UnknownRoom");
    } finally {
      await client.stop();
    }
  });
}

for (const route of ["server-message", "group-message"] as const) {
  test(`RoomLeft ignores delayed duplicates for a recreated room over ${route}`, async () => {
    const fake = new FakeWebPubSubClient();
    const client = createClient(fake);
    const events: OnRoomLeftArgs[] = [];
    client.on("room-left", (event) => {
      assert.equal(client.hasJoinedRoom(event.roomId), false);
      events.push(event);
    });
    await client.start();
    try {
      fake.emitRoomJoined("room1", "c.room1.old");
      fake.emitRoomLeft("room1", "c.room1.old", route);
      assert.deepEqual(events, [{ roomId: "room1", title: "room1" }]);
      fake.emitRoomJoined("room1", "c.room1.new");
      const recreated = client.rooms[0];
      fake.emitRoomLeft("room1", "c.room1.old", route);
      fake.emitRoomLeft("room1", "c.room1.old", route);
      fake.emitRoomLeft("room1", "", route);
      assert.equal(client.rooms[0], recreated);
      assert.equal(events.length, 1);
      await client.sendToRoom("room1", "Uses recreated default");
      assert.deepEqual(fake.sendCalls.at(-1)?.payload, {
        conversation: { conversationId: "c.room1.new" }, content: "Uses recreated default",
      });
      fake.emitRoomLeft("room1", "c.room1.new", route);
      fake.emitRoomLeft("room1", "c.room1.new", route);
      assert.equal(events.length, 2);
      assert.equal(client.hasJoinedRoom("room1"), false);
    } finally {
      await client.stop();
    }
  });
}

for (const phase of ["live", "recovering"] as const) {
  test(`stale RoomLeft cannot cancel a recreated room's ${phase} Agent stream`, async () => {
    const fake = new FakeWebPubSubClient();
    const client = createClient(fake);
    const conversation = { roomId: "room1", topicId: "new", conversationId: "c.room1.new" };
    const metadata = { "ag-ui.eventType": "text_message", "x-ms-agent-streaming-status": "streaming" };
    const messages: OnMessageArgs[] = [];
    const left: OnRoomLeftArgs[] = [];
    client.on("message", (event) => messages.push(event));
    client.on("room-left", (event) => left.push(event));
    await client.start();
    fake.emitRoomJoined("room1", conversation.conversationId);
    fake.historyStarted = new Deferred<void>();
    fake.historyDelay = new Deferred<void>();
    fake.historyResponses = [{
      messages: [{
        messageId: "42", createdBy: "agent", createdAt: "2026-12-21T00:00:00Z",
        etag: "v1", streamId: "stream1", metadata: { codecKind: "ag-ui-codec-v1" },
        content: { items: [{ type: "Text", isAttachment: false, content: { text: "head" },
          metadata: { custom: metadata } }] },
      }], nextQuery: null,
    }];
    if (phase === "live") {
      fake.emitMessageUpdated(conversation, {
        messageId: "42", streamId: "stream1", etag: "v1",
        metadata: { codecKind: "ag-ui-codec-v1" }, content: { items: [] },
      });
    }
    let beforeMatchingLeave = 0;
    let continuedAfterStaleNotification = false;
    try {
      await fake.emitGroupStream({
        groupName: "room1", streamId: "stream1", abortSignal: new AbortController().signal,
        async *[Symbol.asyncIterator](): AsyncGenerator<GroupStreamMessage> {
          if (phase === "recovering") {
            yield {
              groupName: "room1", fromUserId: "agent", dataType: "json",
              stream: { streamId: "stream1", streamSequenceId: 5 },
              data: { operation: "MessageCheckPoint", body: { conversation, messageId: "42", etag: "v1" } },
            };
            await fake.historyStarted!.promise;
          } else {
            yield {
              groupName: "room1", fromUserId: "agent", dataType: "json",
              stream: { streamId: "stream1", streamSequenceId: 1 },
              data: { operation: "MessageItem", body: { itemId: 0, data: "head", metadata } },
            };
          }
          fake.emitRoomLeft("room1", "c.room1.old");
          fake.emitRoomLeft("room1", "c.room1.old");
          assert.equal(client.hasJoinedRoom("room1"), true);
          assert.equal(left.length, 0);
          if (phase === "recovering") {
            assert.equal(fake.historyCalls[0]?.options?.abortSignal?.aborted, false);
            fake.historyDelay!.resolve();
            await new Promise<void>((resolve) => setImmediate(resolve));
          }
          yield {
            groupName: "room1", fromUserId: "agent", dataType: "json",
            stream: { streamId: "stream1", streamSequenceId: phase === "live" ? 2 : 6 },
            data: { operation: "MessageItem", body: { itemId: 0, data: "tail", metadata } },
          };
          assert.equal(messages.at(-1)?.message.content.items?.[0].content?.text, "headtail");
          continuedAfterStaleNotification = true;
          beforeMatchingLeave = messages.length;
          fake.emitRoomLeft("room1", conversation.conversationId);
          yield {
            groupName: "room1", fromUserId: "agent", dataType: "json",
            stream: { streamId: "stream1", streamSequenceId: phase === "live" ? 3 : 7 },
            data: { operation: "MessageItem", body: { itemId: 0, data: "must not emit", metadata } },
          };
        },
      });
      assert.equal(continuedAfterStaleNotification, true, "The stream must reach live output after the stale notification");
      assert.equal(left.length, 1);
      assert.equal(client.hasJoinedRoom("room1"), false);
      assert.equal(messages.length, beforeMatchingLeave);
    } finally {
      fake.historyDelay.resolve();
      await client.stop();
    }
  });
}

for (const operation of ["failed-leave", "failed-self-removal", "remove-other", "overlapping-departures"] as const) {
  test(`${operation} preserves the correct uncached room departure scope`, async () => {
    const fake = new FakeWebPubSubClient();
    const client = createClient(fake);
    const conversation = { roomId: "room1", topicId: "topic1", conversationId: "c.room1.topic1" };
    const gate = new Deferred<void>();
    fake.historyStarted = new Deferred<void>();
    fake.historyDelay = gate;
    fake.historyResponses = [{
      messages: [{
        messageId: "42", createdBy: "agent", createdAt: "2026-12-22T00:00:00Z",
        etag: "v1", metadata: { codecKind: "ag-ui-codec-v1" },
        content: { items: [{ type: "Text", isAttachment: false, content: { text: "Recovered" },
          metadata: { custom: { "ag-ui.eventType": "text_message", "x-ms-agent-streaming-status": "completed" } } }] },
      }], nextQuery: null,
    }];
    const messages: OnMessageArgs[] = [];
    const left: OnRoomLeftArgs[] = [];
    client.on("message", (event) => messages.push(event));
    client.on("room-left", (event) => left.push(event));
    await client.start();
    const handling = fake.emitGroupStream({
      groupName: "room1", streamId: "stream1", abortSignal: new AbortController().signal,
      async *[Symbol.asyncIterator](): AsyncGenerator<GroupStreamMessage> {
        yield {
          groupName: "room1", fromUserId: "agent", dataType: "json",
          stream: { streamId: "stream1", streamSequenceId: 5 },
          data: { operation: "MessageCheckPoint", body: { conversation, messageId: "42", etag: "v1" } },
        };
        await gate.promise;
      },
    });
    const departureGate = new Deferred<void>();
    let leaving: Promise<void> | undefined;
    try {
      await fake.historyStarted.promise;
      const error = new Error("Departure rejected");
      if (operation === "overlapping-departures") {
        fake.leaveRoomDelay = departureGate;
        leaving = client.leaveRoom("room1");
      }
      if (operation === "failed-leave") {
        fake.leaveRoomError = error;
        await assert.rejects(() => client.leaveRoom("room1"), (actual: unknown) => actual === error);
      } else if (operation === "remove-other") {
        await client.removeUserFromRoom("room1", "bob");
      } else {
        fake.manageRoomMemberError = error;
        await assert.rejects(() => client.removeUserFromRoom("room1", "alice"), (actual: unknown) => actual === error);
      }
      assert.equal(fake.historyCalls[0]?.options?.abortSignal?.aborted, false,
        "Failed departures and removal of another user must not cancel local work");
      if (leaving) {
        departureGate.resolve();
        await leaving;
        assert.equal(fake.historyCalls[0]?.options?.abortSignal?.aborted, true,
          "A concurrent failed operation must not invalidate the successful departure's token");
      }
      gate.resolve();
      await handling;
      await new Promise<void>((resolve) => setImmediate(resolve));
      assert.equal(messages.length, leaving ? 0 : 1);
      assert.equal(left.length, 0);
    } finally {
      gate.resolve();
      departureGate.resolve();
      await leaving;
      await handling;
      await client.stop();
    }
  });
}

for (const operation of ["leaveRoom", "removeSelf"] as const) {
  for (const phase of ["announced", "live", "recovering"] as const) {
    test(`${operation} cancels an uncached room's ${phase} Agent work without a room-left event`, async () => {
      const fake = new FakeWebPubSubClient();
      const client = createClient(fake);
      const conversation = { roomId: "room1", topicId: "topic1", conversationId: "c.room1.topic1" };
      const metadata = { "ag-ui.eventType": "text_message", "x-ms-agent-streaming-status": "streaming" };
      const tail = new Deferred<void>();
      const departure = new Deferred<void>();
      fake.historyStarted = new Deferred<void>();
      fake.historyDelay = tail;
      if (operation === "leaveRoom") fake.leaveRoomDelay = departure;
      else fake.manageRoomMemberDelay = departure;
      fake.historyResponses = [{
        messages: [{
          messageId: "42", createdBy: "agent", createdAt: "2026-12-22T00:00:00Z",
          etag: "v1", streamId: "stream1", metadata: { codecKind: "ag-ui-codec-v1" },
          content: { items: [{ type: "Text", isAttachment: false, content: { text: "late history" },
            metadata: { custom: metadata } }] },
        }], nextQuery: null,
      }];
      const messages: OnMessageArgs[] = [];
      const checkpoints: OnMessageCheckpointArgs[] = [];
      const left: OnRoomLeftArgs[] = [];
      client.on("message", (event) => messages.push(event));
      client.on("message-checkpoint", (event) => checkpoints.push(event));
      client.on("room-left", (event) => left.push(event));
      await client.start();
      const leaving = operation === "leaveRoom" ? client.leaveRoom("room1")
        : client.removeUserFromRoom("room1", "alice");
      let handling: Promise<void> | undefined;
      const stream: GroupStream = {
        groupName: "room1", streamId: "stream1", abortSignal: new AbortController().signal,
        async *[Symbol.asyncIterator](): AsyncGenerator<GroupStreamMessage> {
          yield {
            groupName: "room1", fromUserId: "agent", dataType: "json",
            stream: { streamId: "stream1", streamSequenceId: phase === "recovering" ? 5 : 1 },
            data: phase === "recovering"
              ? { operation: "MessageCheckPoint", body: { conversation, messageId: "42", etag: "v1" } }
              : { operation: "MessageItem", body: { itemId: 0, data: "head", metadata } },
          };
          await tail.promise;
          yield {
            groupName: "room1", fromUserId: "agent", dataType: "json",
            stream: { streamId: "stream1", streamSequenceId: phase === "recovering" ? 6 : 2 },
            data: { operation: "MessageItem", body: { itemId: 0, data: "late tail", metadata } },
          };
        },
      };
      try {
        if (phase !== "recovering") {
          fake.emitMessageUpdated(conversation, {
            messageId: "42", streamId: "stream1", etag: "v1",
            metadata: { codecKind: "ag-ui-codec-v1" }, content: { items: [] },
          });
        }
        if (phase !== "announced") {
          handling = fake.emitGroupStream(stream);
          if (phase === "recovering") await fake.historyStarted.promise;
          else {
            await new Promise<void>((resolve) => setImmediate(resolve));
            assert.ok(messages.length > 0);
          }
        }
        assert.equal(client.hasJoinedRoom("room1"), false);
        const messageCount = messages.length;
        departure.resolve();
        await leaving;
        if (phase === "recovering") {
          assert.equal(fake.historyCalls[0]?.options?.abortSignal?.aborted, true);
        }
        tail.resolve();
        if (phase === "announced") handling = fake.emitGroupStream(stream);
        await handling;
        await new Promise<void>((resolve) => setImmediate(resolve));
        assert.equal(messages.length, messageCount, "Successful uncached departure must suppress late Agent messages");
        assert.equal(checkpoints.length, 0);
        assert.equal(left.length, 0, "No synthetic event for uncached membership");
      } finally {
        departure.resolve();
        tail.resolve();
        await leaving;
        await handling;
        await client.stop();
      }
    });
  }
}

for (const operation of ["leaveRoom", "removeSelf"] as const) {
  for (const race of ["rejoin", "restart", "uncached-join", "uncached-restart", "metadata-update"] as const) {
    test(`${operation} fallback cleanup respects membership generation across ${race}`, async () => {
      const fake = new FakeWebPubSubClient();
      fake.loginResponse = {
        userId: "alice", roomIds: race === "uncached-join" || race === "uncached-restart" ? [] : ["room1"],
      };
      const gate = new Deferred<void>();
      if (operation === "leaveRoom") fake.leaveRoomDelay = gate;
      else fake.manageRoomMemberDelay = gate;
      const client = createClient(fake);
      const left: OnRoomLeftArgs[] = [];
      const messages: OnMessageArgs[] = [];
      const streamTail = new Deferred<void>();
      let streamDone: Promise<void> | undefined;
      client.on("room-left", (event) => left.push(event));
      client.on("message", (event) => messages.push(event));
      await client.start();
      const pending = operation === "leaveRoom" ? client.leaveRoom("room1")
        : client.removeUserFromRoom("room1", "alice");
      try {
        if (race === "rejoin") {
          fake.emitRoomLeft("room1");
          fake.emitRoomJoined("room1");
        } else if (race === "restart" || race === "uncached-restart") {
          await client.stop();
          await client.start();
        } else if (race === "uncached-join") {
          fake.emitRoomJoined("room1");
        } else {
          fake.emitRoomUpdated({
            roomId: "room1", defaultConversationId: "conversation-room1", title: "New title",
            properties: { changed: true }, etag: "metadata-change",
          });
        }
        if (race !== "metadata-update") {
          const conversation = { roomId: "room1", topicId: "topic1", conversationId: "conversation-room1" };
          const metadata = { "ag-ui.eventType": "text_message", "x-ms-agent-streaming-status": "streaming" };
          fake.emitMessageUpdated(conversation, {
            messageId: "42", streamId: "new-membership-stream", etag: "v1",
            metadata: { codecKind: "ag-ui-codec-v1" }, content: { items: [] },
          });
          streamDone = fake.emitGroupStream({
            groupName: "room1", streamId: "new-membership-stream", abortSignal: new AbortController().signal,
            async *[Symbol.asyncIterator](): AsyncGenerator<GroupStreamMessage> {
              yield {
                groupName: "room1", fromUserId: "agent", dataType: "json",
                stream: { streamId: "new-membership-stream", streamSequenceId: 1 },
                data: { operation: "MessageItem", body: { itemId: 0, data: "head", metadata } },
              };
              await streamTail.promise;
              yield {
                groupName: "room1", fromUserId: "agent", dataType: "json",
                stream: { streamId: "new-membership-stream", streamSequenceId: 2 },
                data: { operation: "MessageItem", body: { itemId: 0, data: "tail", metadata } },
              };
            },
          });
          await new Promise<void>((resolve) => setImmediate(resolve));
          assert.equal(messages.at(-1)?.message.content.items?.[0].content?.text, "head");
        }
        const membershipBeforeResponse = client.rooms[0];
        gate.resolve();
        await pending;
        streamTail.resolve();
        await streamDone;
        if (race === "metadata-update") {
          assert.equal(client.hasJoinedRoom("room1"), false, "Metadata changes do not create a new membership");
          assert.deepEqual(left, [{ roomId: "room1", title: "New title" }]);
        } else {
          assert.equal(client.rooms[0], membershipBeforeResponse, "An old leave result cannot evict a new membership/session");
          assert.equal(left.length, race === "rejoin" ? 1 : 0);
          assert.equal(messages.at(-1)?.message.content.items?.[0].content?.text, "headtail",
            "The old response must not cancel the new membership's stream");
          if (race !== "uncached-restart") await client.sendToRoom("room1", "Still joined");
        }
      } finally {
        gate.resolve();
        streamTail.resolve();
        await pending;
        await streamDone;
        await client.stop();
      }
    });
  }
}

test("leaveRoom requires start and preserves membership on invocation failure", async () => {
  const fakeClient = new FakeWebPubSubClient();
  fakeClient.loginResponse = { userId: "alice", roomIds: ["room1"] };
  const client = createClient(fakeClient);
  await assert.rejects(() => client.leaveRoom("room1"),
    (error: unknown) => error instanceof ChatError && error.code === "NotStarted");
  assert.equal(fakeClient.leaveRoomCalls.length, 0);
  await client.start();
  const events: OnRoomLeftArgs[] = [];
  client.on("room-left", (event) => events.push(event));
  try {
    fakeClient.leaveRoomError = new InvocationError("Cannot leave room", {
      invocationId: "leave-room-test", errorDetail: { name: "RoomNotFound", message: "Cannot leave room" },
    });
    await assert.rejects(() => client.leaveRoom("room1"),
      (error: unknown) => error instanceof ChatError && error.code === "RoomNotFound");
    const transportError = new Error("Connection failed");
    fakeClient.leaveRoomError = transportError;
    await assert.rejects(() => client.leaveRoom("room1"), (error: unknown) => error === transportError);
    assert.ok(client.hasJoinedRoom("room1"));
    assert.deepEqual(events, []);
    fakeClient.leaveRoomError = undefined;
    await client.leaveRoom("not-cached");
    assert.ok(client.hasJoinedRoom("room1"));
    assert.deepEqual(events, [], "Do not invent an event for an unknown room title");
    assert.deepEqual(fakeClient.leaveRoomCalls.at(-1)?.payload, { roomId: "not-cached" });
  } finally {
    await client.stop();
  }
});

const fullMessageCases: Array<{
  name: string;
  conversation: ChatConversation;
  content: MessageContent;
  options?: SendMessageOptions;
}> = [
  { name: "text to a default room", conversation: { roomId: "room1" }, content: { text: "Hello" } },
  { name: "binary to a room/topic", conversation: { roomId: "room1", topicId: "topic1" }, content: { binary: "AAEC/w==" } },
  {
    name: "mixed items to a conversation ID",
    conversation: { conversationId: "c.room1.topic1" },
    content: { items: [
      { type: "Text", isAttachment: false, content: { text: "Caption" } },
      {
        type: "Binary", isAttachment: true, content: { binary: "AAEC/w==" },
        metadata: { contentType: "application/octet-stream", fileName: "file.bin", size: 4, custom: { key: "value" } },
      },
      { type: "Text", isAttachment: true, content: { text: "Externalized text" } },
      {
        type: "Binary", isAttachment: true,
        content: { reference: { storageType: "table", uri: "opaque-reference" } },
      },
    ] },
    options: { mentions: ["bob"], replyTo: "previous", metadata: { code: "application-data" }, abortSignal: new AbortController().signal },
  },
  {
    name: "null optional fields",
    conversation: { roomId: "room1", topicId: "topic1", conversationId: "c.room1.topic1" },
    content: { text: "Hello" },
    options: { mentions: null, replyTo: null, metadata: null },
  },
];

for (const { name, conversation, content, options } of fullMessageCases) {
  test(`sendMessage sends and echoes ${name}`, async () => {
    const fakeClient = new FakeWebPubSubClient();
    const client = createClient(fakeClient);
    await client.start();
    const events: OnMessageArgs[] = [];
    client.on("message", (event) => events.push(event));
    const properties = {
      ...(options?.mentions !== undefined ? { mentions: options.mentions } : {}),
      ...(options?.replyTo !== undefined ? { replyTo: options.replyTo } : {}),
      ...(options?.metadata !== undefined ? { metadata: options.metadata } : {}),
    };
    try {
      assert.deepEqual(await client.sendMessage(conversation, content, options), {
        messageId: "full-message-id", etag: "full-message-etag",
      });
      assert.equal(fakeClient.sendMessageCalls.length, 1);
      assert.deepEqual(fakeClient.sendMessageCalls[0]?.payload, { conversation, content, ...properties });
      assert.equal(fakeClient.sendMessageCalls[0]?.dataType, "json");
      assert.equal(fakeClient.sendMessageCalls[0]?.options?.abortSignal, options?.abortSignal);
      assert.deepEqual(events, [{
        roomId: "room1", conversation: { ...conversation, roomId: "room1" },
        message: { messageId: "full-message-id", etag: "full-message-etag", createdBy: "alice", content, ...properties },
      }]);
      assert.equal(fakeClient.sendCalls.length, 0, "Full messages must not use SendTextMessage");
    } finally {
      await client.stop();
    }
  });
}

test("sendMessage requires start and does not echo rejected or invalid responses", async () => {
  const fakeClient = new FakeWebPubSubClient();
  const client = createClient(fakeClient);
  const conversation = { roomId: "room1" };
  const content = { text: "Hello" };
  await assert.rejects(() => client.sendMessage(conversation, content),
    (error: unknown) => error instanceof ChatError && error.code === "NotStarted");
  assert.equal(fakeClient.sendMessageCalls.length, 0);
  await client.start();
  const events: OnMessageArgs[] = [];
  client.on("message", (event) => events.push(event));
  try {
    for (const code of ["MessageNotFound", "InvalidRequest", "MessageContentTooLarge", "ContentItemTooLarge"]) {
      fakeClient.sendMessageError = new InvocationError("Send rejected", {
        invocationId: "send-message-test", errorDetail: { name: code, message: "Send rejected" },
      });
      await assert.rejects(() => client.sendMessage(conversation, content),
        (error: unknown) => error instanceof ChatError && error.code === code);
    }
    const transportError = new Error("Connection failed");
    fakeClient.sendMessageError = transportError;
    await assert.rejects(() => client.sendMessage(conversation, content), (error: unknown) => error === transportError);
    fakeClient.sendMessageError = undefined;
    for (const response of [null, {}, { id: "" }, { id: 123 }]) {
      fakeClient.sendMessageResponse = response;
      await assert.rejects(() => client.sendMessage(conversation, content),
        (error: unknown) => error instanceof ChatError && error.code === "InvalidServerResponse");
    }
    assert.deepEqual(events, []);
  } finally {
    await client.stop();
  }
});

test("message notifications preserve conversation identity and stored attachment references", async () => {
  const fakeClient = new FakeWebPubSubClient();
  const client = createClient(fakeClient);
  await client.start();
  const events: OnMessageArgs[] = [];
  client.on("message", (event) => events.push(event));
  const conversation = { roomId: "room1", topicId: "topic2", conversationId: "c.room1.topic2" };
  const content: MessageContent = { items: [{
    type: "Binary", isAttachment: true,
    content: { reference: { storageType: "table", uri: "opaque-reference" } },
    metadata: { contentType: "image/png", fileName: "image.png", size: 68, custom: { label: "picture" } },
  }] };
  try {
    fakeClient.emitMessageCreated(conversation, content);
    assert.deepEqual(events, [{
      roomId: "room1", conversation,
      message: { messageId: "remote-message", createdBy: "bob", content },
    }]);
  } finally {
    await client.stop();
  }
});

test("dereference forwards the flat request and preserves text, base64 and download responses", async () => {
  const fakeClient = new FakeWebPubSubClient();
  const client = createClient(fakeClient);
  await client.start();
  const options = { abortSignal: new AbortController().signal };
  const cases: Array<{ request: DereferenceRequest; response: DereferenceResult }> = [
    {
      request: { conversation: { roomId: "room1" }, messageId: "42", type: "Text",
        reference: { storageType: "TABLE", uri: "opaque/%2F/KeepCase?index=not-an-item-index" } },
      response: { text: "" },
    },
    {
      request: { conversation: { roomId: "room1", topicId: "topic2" }, messageId: "43", type: "Binary",
        reference: { storageType: "table", uri: "opaque-binary-location" } },
      response: { binary: "AAEC/w==", text: null },
    },
    {
      request: { conversation: { conversationId: "c.room1.topic2" }, messageId: "44", type: "Binary",
        reference: { storageType: "blob", uri: "opaque-blob-location" } },
      response: { downloadUri: "https://example.invalid/attachment", binary: null },
    },
  ];
  try {
    for (const { request, response } of cases) {
      fakeClient.dereferenceResponse = response;
      assert.deepEqual(await client.dereference(request, options), response);
    }
    assert.deepEqual(fakeClient.dereferenceCalls.map((call) => call.payload), cases.map((item) => item.request));
    for (const call of fakeClient.dereferenceCalls) {
      assert.equal(call.dataType, "json");
      assert.equal(call.options?.abortSignal, options.abortSignal);
    }
    assert.equal(client.hasJoinedRoom("room1"), false, "Dereference must defer authorization to the service");
  } finally {
    await client.stop();
  }
});

test("dereference requires start and preserves service and transport errors", async () => {
  const fakeClient = new FakeWebPubSubClient();
  const client = createClient(fakeClient);
  const request: DereferenceRequest = {
    conversation: { roomId: "room1" }, messageId: "42", type: "Text",
    reference: { storageType: "table", uri: "opaque" },
  };
  await assert.rejects(() => client.dereference(request),
    (error: unknown) => error instanceof ChatError && error.code === "NotStarted");
  assert.equal(fakeClient.dereferenceCalls.length, 0);
  await client.start();
  try {
    for (const code of ["MessageNotFound", "NoPermissionInRoom", "InvalidMessageReference"]) {
      fakeClient.dereferenceError = new InvocationError("Cannot load attachment", {
        invocationId: "dereference-test", errorDetail: { name: code, message: "Cannot load attachment" },
      });
      await assert.rejects(() => client.dereference(request),
        (error: unknown) => error instanceof ChatError && error.code === code);
    }
    const transportError = new Error("Connection failed");
    fakeClient.dereferenceError = transportError;
    await assert.rejects(() => client.dereference(request), (error: unknown) => error === transportError);
  } finally {
    await client.stop();
  }
});

test("editMessage preserves omitted, null and explicitly supplied fields without local echo", async () => {
  const fakeClient = new FakeWebPubSubClient();
  const client = createClient(fakeClient);
  await client.start();
  const messageEvents: OnMessageArgs[] = [];
  const updateEvents: OnMessageUpdatedArgs[] = [];
  client.on("message", (event) => messageEvents.push(event));
  client.on("message-updated", (event) => updateEvents.push(event));
  const options = { abortSignal: new AbortController().signal };
  const requests: EditMessageRequest[] = [
    { conversation: { roomId: "room1" }, messageId: "42", etag: "v1", content: { text: "Replacement" } },
    {
      conversation: { roomId: "room1", topicId: "topic2" }, messageId: "42", etag: "v2",
      content: { binary: "AAEC/w==" }, mentions: null, replyTo: null, metadata: null,
    },
    {
      conversation: { conversationId: "c.room1.topic2" }, messageId: "42", etag: "v3",
      content: { items: [{
        type: "Binary", isAttachment: true,
        content: { reference: { storageType: "TABLE", uri: "opaque-reference" } },
      }] }, mentions: [], replyTo: "41", metadata: {},
    },
  ];
  try {
    for (const request of requests) {
      assert.deepEqual(await client.editMessage(request, options), { etag: "edited-message-etag" });
    }
    assert.deepEqual(fakeClient.editMessageCalls.map((call) => call.payload), requests);
    for (const call of fakeClient.editMessageCalls) {
      assert.equal(call.dataType, "json");
      assert.equal(call.options?.abortSignal, options.abortSignal);
    }
    assert.deepEqual(messageEvents, []);
    assert.deepEqual(updateEvents, [], "Only service notifications may announce the new etag");
  } finally {
    await client.stop();
  }
});

test("editMessage requires start and preserves etag, validation and transport errors", async () => {
  const fakeClient = new FakeWebPubSubClient();
  const client = createClient(fakeClient);
  const request: EditMessageRequest = {
    conversation: { roomId: "room1" }, messageId: "42", etag: "v1", content: { text: "Replacement" },
  };
  await assert.rejects(() => client.editMessage(request),
    (error: unknown) => error instanceof ChatError && error.code === "NotStarted");
  assert.equal(fakeClient.editMessageCalls.length, 0);
  await client.start();
  try {
    for (const code of ["MessageETagMismatch", "InvalidMessageReference", "MessageNotFound", "NoPermissionInRoom", "InvalidRequest"]) {
      fakeClient.editMessageError = new InvocationError("Cannot edit message", {
        invocationId: "edit-message-test", errorDetail: { name: code, message: "Cannot edit message" },
      });
      await assert.rejects(() => client.editMessage(request),
        (error: unknown) => error instanceof ChatError && error.code === code);
    }
    const transportError = new Error("Connection failed");
    fakeClient.editMessageError = transportError;
    await assert.rejects(() => client.editMessage(request), (error: unknown) => error === transportError);
    fakeClient.editMessageError = undefined;
    for (const response of [null, {}, { etag: null }, { etag: "" }, { etag: 123 }]) {
      fakeClient.editMessageResponse = response;
      await assert.rejects(() => client.editMessage(request),
        (error: unknown) => error instanceof ChatError && error.code === "InvalidServerResponse");
    }
  } finally {
    await client.stop();
  }
});

const appendItemRequests: AppendMessageItemRequest[] = [
  { conversation: { roomId: "room1" }, messageId: "42", etag: "v1",
    type: "Text", isAttachment: false, content: { text: "Appended" } },
  { conversation: { roomId: "room1", topicId: "topic2" }, messageId: "42", etag: "v2",
    type: "Binary", isAttachment: true, content: { binary: "AAEC/w==" }, metadata: null },
  { conversation: { conversationId: "c.room1.topic2" }, messageId: "42", etag: "v3",
    type: "Binary", isAttachment: true, content: { reference: { storageType: "TABLE", uri: "opaque/%2F/KeepCase" } },
    metadata: { contentType: "image/png", fileName: "picture.png", size: 4, custom: { label: "test" } } },
];
const updateItemRequests: UpdateMessageItemRequest[] = [
  { conversation: { roomId: "room1" }, messageId: "42", etag: "v1", itemIndex: 0,
    item: { type: "Text", isAttachment: false, content: { text: "Replacement" } } },
  { conversation: { roomId: "room1", topicId: "topic2" }, messageId: "42", etag: "v2", itemIndex: 1,
    item: { type: "Binary", isAttachment: true, content: { binary: "AAEC/w==" }, metadata: null } },
  { conversation: { conversationId: "c.room1.topic2" }, messageId: "42", etag: "v3", itemIndex: 2,
    item: { type: "Text", isAttachment: true,
      content: { reference: { storageType: "table", uri: "existing/reference" } }, metadata: {} } },
];
const deleteItemRequests: DeleteMessageItemRequest[] = [
  { conversation: { roomId: "room1" }, messageId: "42", etag: "v1", itemIndex: 0 },
  { conversation: { roomId: "room1", topicId: "topic2" }, messageId: "42", etag: "v2", itemIndex: 1 },
  { conversation: { conversationId: "c.room1.topic2" }, messageId: "42", etag: "v3", itemIndex: 2 },
];

function messageItemOperation<R, T>(
  name: string, eventName: string, requests: R[], result: T,
  invoke: (client: ChatClient, request: R, options?: OperationOptions) => Promise<T>,
  invalidResponses: unknown[],
) {
  test(`${name} forwards the wire payload and cancellation without local echoes or cache changes`, async () => {
    const fakeClient = new FakeWebPubSubClient();
    fakeClient.messageItemResponse = result;
    const client = createClient(fakeClient);
    await client.start();
    const messages: OnMessageArgs[] = [];
    const updates: OnMessageUpdatedArgs[] = [];
    client.on("message", (event) => messages.push(event));
    client.on("message-updated", (event) => updates.push(event));
    const options: AppendMessageItemOptions & UpdateMessageItemOptions & DeleteMessageItemOptions = {
      abortSignal: new AbortController().signal,
    };
    try {
      for (const request of requests) {
        assert.deepEqual(await invoke(client, request, options), result);
      }
      assert.deepEqual(fakeClient.messageItemCalls.map(({ eventName, payload, dataType }) =>
        ({ eventName, payload, dataType })), requests.map((payload) => ({ eventName, payload, dataType: "json" })));
      for (const call of fakeClient.messageItemCalls) {
        assert.equal(call.options?.abortSignal, options.abortSignal);
      }
      assert.deepEqual(client.rooms, []);
      assert.deepEqual(messages, []);
      assert.deepEqual(updates, [], "Only the service announces the persisted snapshot");
      const conversation = { roomId: "room1", topicId: "topic2" };
      const message = {
        messageId: "42", etag: "v4",
        content: { items: [{ type: "Text", content: { text: "Persisted" }, isAttachment: false }] },
      };
      fakeClient.emitMessageUpdated(conversation, message);
      assert.deepEqual(updates, [{ roomId: "room1", conversation, message }]);
    } finally {
      await client.stop();
    }
  });

  test(`${name} requires start and preserves service, cancellation and transport failures`, async () => {
    const fakeClient = new FakeWebPubSubClient();
    const client = createClient(fakeClient);
    const request = requests[0];
    await assert.rejects(() => invoke(client, request),
      (error: unknown) => error instanceof ChatError && error.code === "NotStarted");
    assert.equal(fakeClient.messageItemCalls.length, 0);
    await client.start();
    try {
      for (const code of [
        "MessageETagMismatch", "InvalidMessageReference", "MessageNotFound", "NoPermissionInRoom",
        "InvalidRequest", "MessageContentTooLarge", "ContentItemTooLarge",
      ]) {
        fakeClient.messageItemError = new InvocationError("Cannot change item", {
          invocationId: "message-item-test", errorDetail: { name: code, message: "Cannot change item" },
        });
        await assert.rejects(() => invoke(client, request),
          (error: unknown) => error instanceof ChatError && error.code === code);
      }
      for (const failure of [
        new Error("Connection failed"),
        new InvocationError("Invocation cancelled by abortSignal.", { invocationId: "cancelled-item-test" }),
      ]) {
        fakeClient.messageItemError = failure;
        await assert.rejects(() => invoke(client, request), (error: unknown) => error === failure);
      }
    } finally {
      await client.stop();
    }
  });

  test(`${name} rejects malformed success responses`, async () => {
    const fakeClient = new FakeWebPubSubClient();
    const client = createClient(fakeClient);
    await client.start();
    try {
      for (const response of invalidResponses) {
        fakeClient.messageItemResponse = response;
        await assert.rejects(() => invoke(client, requests[0]),
          (error: unknown) => error instanceof ChatError && error.code === "InvalidServerResponse");
      }
    } finally {
      await client.stop();
    }
  });
}

messageItemOperation<AppendMessageItemRequest, AppendMessageItemResult>(
  "appendMessageItem", "chat.appendMessageItem", appendItemRequests, { itemIndex: 0, etag: "v4" },
  (client, request, options) => client.appendMessageItem(request, options),
  [
    null, {}, { itemIndex: 1 }, { itemIndex: 1, etag: "" }, { itemIndex: 1, etag: 123 },
    { etag: "v4" }, ...[-1, 0.5, "1", null, Infinity, NaN, Number.MAX_SAFE_INTEGER + 1]
      .map((itemIndex) => ({ itemIndex, etag: "v4" })),
  ],
);
messageItemOperation<UpdateMessageItemRequest, UpdateMessageItemResult>(
  "updateMessageItem", "chat.updateMessageItem", updateItemRequests, { etag: "v4" },
  (client, request, options) => client.updateMessageItem(request, options),
  [null, {}, { etag: null }, { etag: "" }, { etag: 123 }],
);
messageItemOperation<DeleteMessageItemRequest, DeleteMessageItemResult>(
  "deleteMessageItem", "chat.deleteMessageItem", deleteItemRequests, { etag: "v4" },
  (client, request, options) => client.deleteMessageItem(request, options),
  [null, {}, { etag: null }, { etag: "" }, { etag: 123 }],
);

test("message-updated exposes complete plain and completed Agent snapshots with listener lifecycle", async () => {
  const fakeClient = new FakeWebPubSubClient();
  const client = createClient(fakeClient);
  const updates: OnMessageUpdatedArgs[] = [];
  const newMessages: OnMessageArgs[] = [];
  const listener = (event: OnMessageUpdatedArgs) => updates.push(event);
  client.on("message-updated", listener);
  client.on("message", (event) => newMessages.push(event));
  const conversation = { roomId: "room1", topicId: "topic2", conversationId: "c.room1.topic2" };
  const message: OnMessageUpdatedArgs["message"] = {
    messageId: "42", createdBy: "alice", etag: "v2",
    content: { items: [{
      type: "Binary", isAttachment: true,
      content: { reference: { storageType: "table", uri: "opaque" } },
      metadata: { contentType: "image/png", size: 68 },
    }] },
    mentions: null, replyTo: null, metadata: null,
  };
  fakeClient.emitMessageUpdated(conversation, message);
  assert.deepEqual(updates, []);
  await client.start();
  try {
    fakeClient.emitMessageUpdated(conversation, message);
    const agent = { ...message, metadata: { codecKind: "ag-ui-codec-v1" }, etag: "v3" };
    fakeClient.emitMessageUpdated(conversation, agent, "server-message");
    assert.deepEqual(updates, [
      { roomId: "room1", conversation, message },
      { roomId: "room1", conversation, message: agent },
    ]);
    assert.deepEqual(newMessages, [], "An edit must not look like a new message or a synthetic Agent delta");
    client.off("message-updated", listener);
    fakeClient.emitMessageUpdated(conversation, message);
    assert.equal(updates.length, 2);
    client.on("message-updated", listener);
  } finally {
    await client.stop();
  }
  fakeClient.emitMessageUpdated(conversation, message);
  assert.equal(updates.length, 2);
});

test("message-deleted preserves conversation-scoped identity, repeated notifications and listener lifecycle", async () => {
  const fake = new FakeWebPubSubClient();
  const client = createClient(fake);
  const conversation = { roomId: "room1", topicId: "topic1", conversationId: "c.room1.topic1" };
  const other = { roomId: "room1", topicId: "topic2", conversationId: "c.room1.topic2" };
  const events: OnMessageDeletedArgs[] = [];
  const messages: OnMessageArgs[] = [];
  const updates: OnMessageUpdatedArgs[] = [];
  const listener = (event: OnMessageDeletedArgs) => events.push(event);
  client.on("message-deleted", listener);
  client.on("message", (event) => messages.push(event));
  client.on("message-updated", (event) => updates.push(event));
  fake.emitMessageDeleted(conversation, "42");
  assert.equal(events.length, 0);
  await client.start();
  try {
    fake.emitMessageDeleted(conversation, "42", "server-message");
    fake.emitMessageDeleted(conversation, "42", "group-message");
    fake.emitMessageDeleted(other, "42");
    assert.deepEqual(events, [
      { roomId: "room1", conversation, messageId: "42" },
      { roomId: "room1", conversation, messageId: "42" },
      { roomId: "room1", conversation: other, messageId: "42" },
    ]);
    assert.deepEqual(client.rooms, [], "Deletion must not restore unknown room membership");
    assert.deepEqual(messages, []);
    assert.deepEqual(updates, []);
    client.off("message-deleted", listener);
    fake.emitMessageDeleted(conversation, "42");
    assert.equal(events.length, 3);
    client.on("message-deleted", listener);
  } finally {
    await client.stop();
  }
  fake.emitMessageDeleted(conversation, "42");
  assert.equal(events.length, 3);
});

test("message-deleted rejects missing room and message identities", async () => {
  const fake = new FakeWebPubSubClient();
  const client = createClient(fake);
  const events: OnMessageDeletedArgs[] = [];
  client.on("message-deleted", (event) => events.push(event));
  await client.start();
  try {
    fake.emitMessageDeleted({}, "42");
    fake.emitMessageDeleted({ roomId: "" }, "42");
    fake.emitMessageDeleted({ roomId: "room1" }, "");
    assert.deepEqual(events, []);
  } finally {
    await client.stop();
  }
});

for (const deletion of ["same-message", "other-conversation", "other-message", "before-stream"] as const) {
  test(`message-deleted handles an announced Agent stream for ${deletion}`, async () => {
    const fake = new FakeWebPubSubClient();
    const client = createClient(fake);
    const conversation = { roomId: "room1", topicId: "topic1", conversationId: "c.room1.topic1" };
    const otherConversation = { roomId: "room1", topicId: "topic2", conversationId: "c.room1.topic2" };
    const messages: OnMessageArgs[] = [];
    const events: OnMessageDeletedArgs[] = [];
    let countAtDeletion = 0;
    client.on("message", (event) => messages.push(event));
    client.on("message-deleted", (event) => {
      countAtDeletion = messages.length;
      events.push(event);
    });
    await client.start();
    const metadata = { "ag-ui.eventType": "text_message", "x-ms-agent-streaming-status": "streaming" };
    try {
      fake.emitMessageUpdated(conversation, {
        messageId: "42", streamId: "stream1", etag: "v1",
        metadata: { codecKind: "ag-ui-codec-v1" }, content: { items: [] },
      });
      if (deletion === "before-stream") fake.emitMessageDeleted(conversation, "42");
      await fake.emitGroupStream({
        groupName: "room1", streamId: "stream1", abortSignal: new AbortController().signal,
        async *[Symbol.asyncIterator](): AsyncGenerator<GroupStreamMessage> {
          yield {
            groupName: "room1", fromUserId: "agent", dataType: "json",
            stream: { streamId: "stream1", streamSequenceId: 1 },
            data: { operation: "MessageItem", body: { itemId: 0, data: "head", metadata } },
          };
          if (deletion !== "before-stream") {
            fake.emitMessageDeleted(
              deletion === "other-conversation" ? otherConversation : conversation,
              deletion === "other-message" ? "43" : "42",
            );
          }
          yield {
            groupName: "room1", fromUserId: "agent", dataType: "json",
            stream: { streamId: "stream1", streamSequenceId: 2 },
            data: { operation: "MessageItem", body: { itemId: 0, data: "tail", metadata } },
          };
        },
      });
      assert.equal(events.length, 1);
      if (deletion === "same-message" || deletion === "before-stream") {
        assert.equal(messages.length, countAtDeletion, "Deleted message must not be re-emitted by its existing receiver");
      } else {
        assert.equal(messages.at(-1)?.message.content.items?.[0].content?.text, "headtail");
      }
    } finally {
      await client.stop();
    }
  });
}

test("message-updated announcements preserve the existing Agent stream message path", async () => {
  const fakeClient = new FakeWebPubSubClient();
  const client = createClient(fakeClient);
  await client.start();
  const updates: OnMessageUpdatedArgs[] = [];
  const messages: OnMessageArgs[] = [];
  const checkpoints: OnMessageCheckpointArgs[] = [];
  client.on("message-updated", (event) => updates.push(event));
  client.on("message", (event) => messages.push(event));
  const checkpointListener = (event: OnMessageCheckpointArgs) => checkpoints.push(event);
  client.on("message-checkpoint", checkpointListener);
  const conversation = { roomId: "room1", topicId: "topic2", conversationId: "c.room1.topic2" };
  const message = {
    messageId: "42", streamId: "stream1", etag: "v1",
    content: { items: [] }, metadata: { codecKind: "ag-ui-codec-v1" },
  };
  try {
    fakeClient.emitMessageUpdated(conversation, message);
    await fakeClient.emitGroupStream({
      groupName: "room1", streamId: "stream1", abortSignal: new AbortController().signal,
      async *[Symbol.asyncIterator](): AsyncGenerator<GroupStreamMessage> {
        yield {
          groupName: "room1", fromUserId: "agent", dataType: "json",
          stream: { streamId: "stream1", streamSequenceId: 1 },
          data: { operation: "MessageItem", body: {
            itemId: 0, data: "Hello",
            metadata: { "ag-ui.eventType": "text_message", "x-ms-agent-streaming-status": "completed" },
          } },
        };
        yield {
          groupName: "room1", fromUserId: "agent", dataType: "json",
          stream: { streamId: "stream1", streamSequenceId: 2 },
          data: { operation: "MessageItem", body: {
            itemId: 1, data: "", isAttachment: true, contentType: "image/png", fileName: "image.png", size: 68,
          } },
        };
        assert.equal(checkpoints.length, 0, "A live attachment is not a persistence signal");
        yield {
          groupName: "room1", fromUserId: "agent", dataType: "json",
          stream: { streamId: "stream1", streamSequenceId: 3 },
          data: { operation: "MessageCheckPoint", body: { conversation, messageId: "42", etag: "checkpoint-v2" } },
        };
        client.off("message-checkpoint", checkpointListener);
        yield {
          groupName: "room1", fromUserId: "agent", dataType: "json",
          stream: { streamId: "stream1", streamSequenceId: 4 },
          data: { operation: "MessageCheckPoint", body: { conversation, messageId: "42", etag: "checkpoint-v3" } },
        };
      },
    });
    assert.deepEqual(updates, [{ roomId: "room1", conversation, message }]);
    assert.ok(messages.length > 0);
    assert.equal(messages.at(-1)?.message.content.items?.[0].content?.text, "Hello");
    assert.deepEqual(messages.at(-1)?.conversation, conversation);
    assert.equal(messages.at(-1)?.message.content.items?.[1].type, "Binary");
    assert.equal(messages.at(-1)?.message.content.items?.[1].isAttachment, true);
    assert.deepEqual(checkpoints, [{
      roomId: "room1", streamId: "stream1", conversation, messageId: "42", etag: "checkpoint-v2",
    }]);
    assert.deepEqual(fakeClient.historyCalls, [], "Checkpoints do not automatically fetch images");
    assert.deepEqual(fakeClient.dereferenceCalls, []);
  } finally {
    await client.stop();
  }
});

test("an unannounced Agent stream recovers the checkpoint's exact uint64 message and resumes live text", async () => {
  const fake = new FakeWebPubSubClient();
  const client = createClient(fake);
  const conversation = { roomId: "room1", topicId: "topic2", conversationId: "c.room1.topic2" };
  const messageId = "9007199254740993";
  const metadata = { "ag-ui.eventType": "text_message", "x-ms-agent-streaming-status": "streaming" };
  fake.historyResponses = [{
    messages: [{
      messageId, createdBy: "agent", createdAt: "2026-12-10T00:00:00Z", etag: "checkpoint-version",
      streamId: "stream1", metadata: { codecKind: "ag-ui-codec-v1" },
      content: { items: [{ type: "Text", isAttachment: false, content: { text: "prefix" }, metadata: { custom: metadata } }] },
    }], nextQuery: null,
  }];
  const messages: OnMessageArgs[] = [];
  const checkpoints: OnMessageCheckpointArgs[] = [];
  client.on("message", (event) => messages.push(event));
  client.on("message-checkpoint", (event) => checkpoints.push(event));
  await client.start();
  try {
    await fake.emitGroupStream({
      groupName: "room1", streamId: "stream1", abortSignal: new AbortController().signal,
      async *[Symbol.asyncIterator](): AsyncGenerator<GroupStreamMessage> {
        yield {
          groupName: "room1", fromUserId: "agent", dataType: "json",
          stream: { streamId: "stream1", streamSequenceId: 8 },
          data: { operation: "MessageItem", body: { itemId: 0, data: "ignore me", metadata } },
        };
        yield {
          groupName: "room1", fromUserId: "agent", dataType: "json",
          stream: { streamId: "stream1", streamSequenceId: 9 },
          data: { operation: "MessageCheckPoint", body: { conversation, messageId, etag: "checkpoint-version" } },
        };
        yield {
          groupName: "room1", fromUserId: "agent", dataType: "json",
          stream: { streamId: "stream1", streamSequenceId: 10 },
          data: { operation: "MessageItem", body: { itemId: 0, data: "+tail", metadata } },
        };
      },
    });
    assert.deepEqual(fake.historyCalls[0]?.payload, {
      conversation, start: "9007199254740992", end: "9007199254740994", maxCount: 1,
    });
    assert.equal(messages[0]?.message.content.items?.[0].content?.text, "prefix");
    assert.equal(messages.at(-1)?.message.content.items?.[0].content?.text, "prefix+tail");
    assert.equal(messages.at(-1)?.message.etag, "checkpoint-version");
    assert.deepEqual(messages.at(-1)?.conversation, conversation);
    assert.deepEqual(checkpoints, [{
      roomId: "room1", streamId: "stream1", conversation, messageId, etag: "checkpoint-version",
    }]);
  } finally {
    await client.stop();
  }
});

test("Agent recovery loads a final Text attachment while start is still hydrating rooms", async () => {
  const fake = new FakeWebPubSubClient();
  fake.loginResponse = { userId: "alice", roomIds: ["room1"] };
  fake.getRoomStarted = new Deferred<void>();
  fake.getRoomDelay = new Deferred<void>();
  const client = createClient(fake);
  const conversation = { roomId: "room1", topicId: "topic1", conversationId: "c.room1.topic1" };
  const reference = { storageType: "table", uri: "final-text-attachment" };
  fake.historyResponses = [{
    messages: [{
      messageId: "42", createdBy: "agent", createdAt: "2026-12-21T00:00:00Z", etag: "final-version",
      metadata: { codecKind: "ag-ui-codec-v1" },
      content: { items: [{
        type: "Text", isAttachment: true, content: { reference },
        metadata: { custom: { "ag-ui.eventType": "text_message", "x-ms-agent-streaming-status": "completed" } },
      }] },
    }], nextQuery: null,
  }];
  fake.dereferenceResponse = { text: "Recovered before room hydration completed" };
  const messages: OnMessageArgs[] = [];
  const checkpoints: OnMessageCheckpointArgs[] = [];
  client.on("message", (event) => messages.push(event));
  client.on("message-checkpoint", (event) => checkpoints.push(event));
  const starting = client.start();
  try {
    await fake.getRoomStarted.promise;
    assert.equal(isStarted(client), false);
    await assert.rejects(() => client.dereference({
      conversation, messageId: "42", type: "Text", reference,
    }), (error: unknown) => error instanceof ChatError && error.code === "NotStarted");
    await fake.emitGroupStream({
      groupName: "room1", streamId: "stream1", abortSignal: new AbortController().signal,
      async *[Symbol.asyncIterator](): AsyncGenerator<GroupStreamMessage> {
        yield {
          groupName: "room1", fromUserId: "agent", dataType: "json",
          stream: { streamId: "stream1", streamSequenceId: 10 },
          data: { operation: "MessageCheckPoint", body: { conversation, messageId: "42", etag: "final-version" } },
        };
        yield {
          groupName: "room1", fromUserId: "agent", dataType: "json",
          stream: { streamId: "stream1", streamSequenceId: 11 },
          data: { operation: "Close", body: { code: "Success", message: "" } },
        };
      },
    });
    assert.equal(isStarted(client), false, "Recovery must not wait for room hydration");
    assert.deepEqual(fake.dereferenceCalls.map((call) => ({ payload: call.payload, dataType: call.dataType })), [{
      payload: { conversation, messageId: "42", type: "Text", reference }, dataType: "json",
    }]);
    assert.ok(fake.historyCalls[0]?.options?.abortSignal);
    assert.equal(fake.dereferenceCalls[0]?.options?.abortSignal, fake.historyCalls[0]?.options?.abortSignal);
    assert.equal(messages.length, 1, "The final checkpoint recovers exactly one snapshot");
    assert.equal(messages[0].message.etag, "final-version");
    assert.deepEqual(messages[0].message.content.items?.[0].content, { reference });
    const decoded = messages[0].message.decodedMessage as AgUiDecodedMessage | undefined;
    assert.ok(decoded);
    assert.equal(decoded.delta, undefined);
    assert.equal(decoded.accumulated.filter((event) => event.type === "TEXT_MESSAGE_CONTENT")
      .map((event) => event.delta).join(""), fake.dereferenceResponse.text);
    assert.deepEqual(checkpoints, [{
      roomId: "room1", streamId: "stream1", conversation, messageId: "42", etag: "final-version",
    }]);
  } finally {
    fake.getRoomDelay.resolve();
    await starting;
    await client.stop();
  }
});

for (const cancellation of ["clearCodec", "message-deleted", "not-started"] as const) {
  test(`${cancellation} leaves a discard reader draining the transport queue after handler cleanup`, async () => {
    const fake = new FakeWebPubSubClient();
    const client = createClient(fake);
    const conversation = { roomId: "room1", topicId: "topic1", conversationId: "c.room1.topic1" };
    const metadata = { "ag-ui.eventType": "text_message", "x-ms-agent-streaming-status": "streaming" };
    const queued: GroupStreamMessage[] = [];
    let reader: ((result: IteratorResult<GroupStreamMessage>) => void) | undefined;
    let ended = false;
    const push = (frame: GroupStreamMessage) => {
      if (reader) {
        const resolve = reader;
        reader = undefined;
        resolve({ done: false, value: frame });
      } else queued.push(frame);
    };
    const stream: GroupStream = {
      groupName: "room1", streamId: "stream1", abortSignal: new AbortController().signal,
      [Symbol.asyncIterator]() {
        return {
          next: () => {
            const frame = queued.shift();
            if (frame) return Promise.resolve({ done: false as const, value: frame });
            if (ended) return Promise.resolve({ done: true as const, value: undefined });
            assert.equal(reader, undefined, "Only one transport read may be pending");
            return new Promise<IteratorResult<GroupStreamMessage>>((resolve) => { reader = resolve; });
          },
        };
      },
    };
    const messages: OnMessageArgs[] = [];
    const checkpoints: OnMessageCheckpointArgs[] = [];
    client.on("message", (event) => messages.push(event));
    client.on("message-checkpoint", (event) => checkpoints.push(event));
    if (cancellation !== "not-started") {
      await client.start();
      fake.emitMessageUpdated(conversation, {
        messageId: "42", streamId: "stream1", etag: "v1",
        metadata: { codecKind: "ag-ui-codec-v1" }, content: { items: [] },
      });
    }
    const handling = fake.emitGroupStream(stream);
    try {
      if (cancellation !== "not-started") {
        push({
          groupName: "room1", fromUserId: "agent", dataType: "json",
          stream: { streamId: "stream1", streamSequenceId: 1 },
          data: { operation: "MessageItem", body: { itemId: 0, data: "head", metadata } },
        });
        await new Promise<void>((resolve) => setImmediate(resolve));
        assert.ok(messages.length > 0);
        if (cancellation === "clearCodec") client.clearCodec();
        else fake.emitMessageDeleted(conversation, "42");
      }
      await handling;
      assert.equal(ended, false, "Cancellation cleanup finishes while the server is still generating");
      const messageCount = messages.length;
      for (let batch = 0; batch < 3; batch++) {
        for (let index = 0; index < 100; index++) {
          push({
            groupName: "room1", fromUserId: "agent", dataType: "json",
            stream: { streamId: "stream1", streamSequenceId: 2 + batch * 100 + index },
            data: index === 0
              ? { operation: "MessageCheckPoint", body: { conversation, messageId: "42", etag: "later" } }
              : { operation: "MessageItem", body: { itemId: 0, data: "discard", metadata } },
          });
        }
        await new Promise<void>((resolve) => setImmediate(resolve));
        assert.equal(queued.length, 0, "Frames must not accumulate after the recovery handler returns");
      }
      assert.equal(messages.length, messageCount);
      assert.equal(checkpoints.length, 0);
      assert.equal(fake.historyCalls.length, 0);
    } finally {
      ended = true;
      reader?.({ done: true, value: undefined });
      reader = undefined;
      await handling;
      await client.stop();
    }
  });
}

test("an older stream handler cannot remove the replacement recovery before MessageDeleted cancels it", async () => {
  const fake = new FakeWebPubSubClient();
  const client = createClient(fake);
  const conversation = { roomId: "room1", topicId: "topic1", conversationId: "c.room1.topic1" };
  const oldStreamGate = new Deferred<void>();
  const historyGate = new Deferred<void>();
  fake.historyStarted = new Deferred<void>();
  fake.historyDelay = historyGate;
  fake.historyResponses = [{
    messages: [{
      messageId: "42", createdBy: "agent", createdAt: "2026-12-21T00:00:00Z", etag: "v1",
      metadata: { codecKind: "ag-ui-codec-v1" },
      content: { items: [{ type: "Text", isAttachment: false, content: { text: "Deleted message" },
        metadata: { custom: { "ag-ui.eventType": "text_message", "x-ms-agent-streaming-status": "completed" } } }] },
    }], nextQuery: null,
  }];
  const messages: OnMessageArgs[] = [];
  const checkpoints: OnMessageCheckpointArgs[] = [];
  client.on("message", (event) => messages.push(event));
  client.on("message-checkpoint", (event) => checkpoints.push(event));
  await client.start();
  const oldHandler = fake.emitGroupStream({
    groupName: "room1", streamId: "stream1", abortSignal: new AbortController().signal,
    async *[Symbol.asyncIterator](): AsyncGenerator<GroupStreamMessage> {
      await oldStreamGate.promise;
    },
  });
  const replacementHandler = fake.emitGroupStream({
    groupName: "room1", streamId: "stream1", abortSignal: new AbortController().signal,
    async *[Symbol.asyncIterator](): AsyncGenerator<GroupStreamMessage> {
      yield {
        groupName: "room1", fromUserId: "agent", dataType: "json",
        stream: { streamId: "stream1", streamSequenceId: 6 },
        data: { operation: "MessageCheckPoint", body: { conversation, messageId: "42", etag: "v1" } },
      };
      await historyGate.promise;
    },
  });
  try {
    await fake.historyStarted.promise;
    await oldHandler;
    const signal = fake.historyCalls[0]?.options?.abortSignal;
    assert.ok(signal);
    assert.equal(signal.aborted, false, "Replacement must remain active after the old handler exits");
    fake.emitMessageDeleted(conversation, "42");
    assert.equal(signal.aborted, true, "Deletion must still find and cancel the replacement recovery");
    historyGate.resolve();
    await replacementHandler;
    await new Promise<void>((resolve) => setImmediate(resolve));
    assert.deepEqual(messages, [], "Late history response must not re-emit the deleted message");
    assert.deepEqual(checkpoints, []);
  } finally {
    oldStreamGate.resolve();
    historyGate.resolve();
    await Promise.all([oldHandler, replacementHandler]);
    await client.stop();
  }
});

for (const lifecycle of ["leave-rejoin", "stop-restart", "clear-codecs", "message-deleted"] as const) {
  test(`Agent recovery discards a pending read across ${lifecycle}`, async () => {
    const fake = new FakeWebPubSubClient();
    fake.loginResponse = { userId: "alice", roomIds: ["room1"] };
    const client = createClient(fake);
    const conversation = { roomId: "room1", topicId: "topic", conversationId: "c.room1.topic" };
    fake.historyStarted = new Deferred<void>();
    fake.historyDelay = new Deferred<void>();
    fake.historyResponses = [{
      messages: [{
        messageId: "42", createdBy: "agent", createdAt: "2026-12-10T00:00:00Z",
        etag: "v1", streamId: "stream1", metadata: { codecKind: "ag-ui-codec-v1" },
        content: { items: [] },
      }], nextQuery: null,
    }];
    const messages: OnMessageArgs[] = [];
    const checkpoints: OnMessageCheckpointArgs[] = [];
    client.on("message", (event) => messages.push(event));
    client.on("message-checkpoint", (event) => checkpoints.push(event));
    await client.start();
    const streamDone = fake.emitGroupStream({
      groupName: "room1", streamId: "stream1", abortSignal: new AbortController().signal,
      async *[Symbol.asyncIterator](): AsyncGenerator<GroupStreamMessage> {
        yield {
          groupName: "room1", fromUserId: "agent", dataType: "json",
          stream: { streamId: "stream1", streamSequenceId: 6 },
          data: { operation: "MessageCheckPoint", body: { conversation, messageId: "42", etag: "v1" } },
        };
        await fake.historyDelay!.promise;
      },
    });
    try {
      await fake.historyStarted.promise;
      if (lifecycle === "leave-rejoin") {
        fake.emitRoomLeft("room1");
        fake.emitRoomJoined("room1");
      } else if (lifecycle === "stop-restart") {
        await client.stop();
        await client.start();
      } else if (lifecycle === "message-deleted") {
        fake.emitMessageDeleted(conversation, "42");
      } else client.clearCodec();
      assert.equal(fake.historyCalls[0]?.options?.abortSignal?.aborted, true);
      fake.historyDelay.resolve();
      await streamDone;
      await new Promise<void>((resolve) => setImmediate(resolve));
      assert.deepEqual(messages, []);
      assert.deepEqual(checkpoints, []);
    } finally {
      fake.historyDelay.resolve();
      await streamDone;
      await client.stop();
    }
  });
}

const sendCases: Array<{
  name: string;
  options?: SendToRoomOptions;
  properties: Pick<SendToRoomOptions, "mentions" | "replyTo">;
}> = [
  { name: "without options", properties: {} },
  { name: "with empty options", options: {}, properties: {} },
  {
    name: "with message properties and cancellation",
    options: {
      mentions: ["bob", "charlie"],
      replyTo: "previous-message-id",
      abortSignal: new AbortController().signal,
    },
    properties: {
      mentions: ["bob", "charlie"],
      replyTo: "previous-message-id",
    },
  },
  {
    name: "with null properties",
    options: { mentions: null, replyTo: null },
    properties: { mentions: null, replyTo: null },
  },
  {
    name: "with empty mentions",
    options: { mentions: [] },
    properties: { mentions: [] },
  },
  {
    name: "with unsupported metadata from an untyped caller",
    options: Object.assign({ mentions: ["bob"] }, { metadata: { category: "greeting" } }),
    properties: { mentions: ["bob"] },
  },
];

for (const { name, options, properties } of sendCases) {
  test(`sendToRoom sends and echoes message properties ${name}`, async () => {
    const fakeClient = new FakeWebPubSubClient();
    fakeClient.loginResponse = {
      userId: "alice",
      roomIds: ["room1"],
      conversationIds: ["conversation-room1"],
    };
    const client = createClient(fakeClient);
    await client.start();
    const events: OnMessageArgs[] = [];
    client.on("message", (event) => events.push(event));

    const result = await client.sendToRoom("room1", "Hello!", options);

    assert.deepEqual(result, { messageId: "sent-message-id", etag: "text-message-etag" });
    assert.equal(fakeClient.sendCalls.length, 1);
    assert.deepEqual(fakeClient.sendCalls[0]?.payload, {
      conversation: { conversationId: "conversation-room1" },
      content: "Hello!",
      ...properties,
    });
    assert.equal(fakeClient.sendCalls[0]?.dataType, "json");
    assert.equal(fakeClient.sendCalls[0]?.options?.abortSignal, options?.abortSignal);
    assert.deepEqual(events, [{
      roomId: "room1",
      message: {
        messageId: "sent-message-id",
        etag: "text-message-etag",
        createdBy: "alice",
        messageBodyType: "Inline",
        content: { text: "Hello!", binary: null },
        ...properties,
      },
    }]);
    await client.stop();
  });
}

test("explicit conversation history forwards every addressing form without requiring the room cache", async () => {
  const fakeClient = new FakeWebPubSubClient();
  const client = createClient(fakeClient);
  assert.throws(() => client.listConversationMessages({ roomId: "room1" }),
    (error: unknown) => error instanceof ChatError && error.code === "NotStarted");
  await client.start();
  const signal = new AbortController().signal;
  const addresses: ChatConversation[] = [
    { roomId: "room1" }, { roomId: "room1", topicId: "topic2" },
    { conversationId: "c.room1.topic2" },
    { roomId: "room1", topicId: "topic2", conversationId: "c.room1.topic2" },
  ];
  try {
    for (const conversation of addresses) {
      fakeClient.historyResponses.push({ messages: [], nextQuery: null });
      const iterator = client.listConversationMessages(conversation, {
        startId: "1", endId: "9", maxPageSize: 3, abortSignal: signal,
      });
      assert.deepEqual(await iterator.next(), { value: undefined, done: true });
      assert.deepEqual(fakeClient.historyCalls.at(-1)?.payload, {
        conversation, start: "1", end: "9", maxCount: 3,
      });
      assert.equal(fakeClient.historyCalls.at(-1)?.dataType, "json");
      assert.equal(fakeClient.historyCalls.at(-1)?.options?.abortSignal, signal);
    }
    fakeClient.historyResponses.push({ messages: [], nextQuery: null });
    const pages = [];
    for await (const page of client.listConversationMessages(addresses[0]).byPage()) pages.push(page);
    assert.deepEqual(pages, [[]]);
    assert.equal(client.hasJoinedRoom("room1"), false);
  } finally {
    await client.stop();
  }
});

test("explicit conversation history follows server continuation and decodes Agent messages", async () => {
  const fakeClient = new FakeWebPubSubClient();
  const client = createClient(fakeClient);
  await client.start();
  const conversation = { roomId: "room1", topicId: "topic2" };
  const nextQuery = { conversation: { conversationId: "c.room1.topic2" }, end: "42", maxCount: 5 };
  const agent = {
    messageId: "42", createdBy: "agent", createdAt: "2026-11-25T00:00:00Z",
    metadata: { codecKind: "ag-ui-codec-v1" },
    content: { items: [{
      type: "Text" as const, isAttachment: false, content: { text: "Hello" },
      metadata: { custom: { "ag-ui.eventType": "text_message", "x-ms-agent-streaming-status": "completed" } },
    }] },
  };
  const plain = { messageId: "41", createdBy: "bob", createdAt: agent.createdAt, content: { text: "Older" } };
  fakeClient.historyResponses = [{ messages: [agent], nextQuery }, { messages: [plain], nextQuery: null }];
  try {
    const pages = [];
    for await (const page of client.listConversationMessages(conversation, { maxPageSize: 5 }).byPage({ maxPageSize: 1 })) {
      pages.push(page);
    }
    assert.deepEqual(pages.map((page) => page.map((message) => message.messageId)), [["42"], ["41"]]);
    assert.equal(pages[0][0].decodedMessage?.codecKind, "ag-ui-codec-v1");
    assert.equal(pages[0][0].content.items?.[0].content?.text, "Hello");
    assert.deepEqual(fakeClient.historyCalls.map((call) => call.payload), [
      { conversation, start: null, end: null, maxCount: 1 }, { ...nextQuery, maxCount: 1 },
    ]);
  } finally {
    await client.stop();
  }
});

test("explicit conversation history propagates service errors and retains room-wrapper cache checks", async () => {
  const fakeClient = new FakeWebPubSubClient();
  const client = createClient(fakeClient);
  await client.start();
  try {
    assert.throws(() => client.listRoomMessages("unknown"),
      (error: unknown) => error instanceof ChatError && error.code === "UnknownRoom");
    assert.equal(fakeClient.historyCalls.length, 0);
    for (const code of ["NoPermissionInRoom", "InvalidRequest"]) {
      fakeClient.historyError = new InvocationError("Cannot query history", {
        invocationId: "history-test", errorDetail: { name: code, message: "Cannot query history" },
      });
      await assert.rejects(() => client.listConversationMessages({ roomId: "room1" }).next(),
        (error: unknown) => error instanceof ChatError && error.code === code);
    }
  } finally {
    await client.stop();
  }
});

test("Agent history loads external Text for decoding but retains binary and original references", async () => {
  const fake = new FakeWebPubSubClient();
  const client = createClient(fake);
  await client.start();
  const conversation = { conversationId: "c.room1.topic2" };
  const reference = { storageType: "table", uri: "external-text" };
  const message = {
    messageId: "42", createdBy: "agent", createdAt: "2026-11-25T00:00:00Z",
    metadata: { codecKind: "ag-ui-codec-v1" },
    content: { items: [
      { type: "Binary" as const, isAttachment: true, content: { reference: { storageType: "table", uri: "image-ref" } },
        metadata: { contentType: "image/png", size: 68 } },
      { type: "Text" as const, isAttachment: true, content: { reference },
        metadata: { custom: { "ag-ui.eventType": "text_message", "x-ms-agent-streaming-status": "completed" } } },
    ] },
  };
  const signal = new AbortController().signal;
  try {
    fake.historyResponses.push({ messages: [message], nextQuery: null });
    fake.dereferenceResponse = { text: "Loaded attachment" };
    const result = await client.listConversationMessages(conversation, { abortSignal: signal }).next();
    assert.equal(result.done, false);
    assert.deepEqual(result.value.content, message.content);
    assert.equal(result.value.decodedMessage?.codecKind, "ag-ui-codec-v1");
    assert.deepEqual(fake.dereferenceCalls[0]?.payload, { conversation, messageId: "42", type: "Text", reference });
    assert.equal(fake.dereferenceCalls[0]?.options?.abortSignal, signal);
    assert.equal(fake.dereferenceCalls.length, 1, "Do not download binary media to replay text");
    fake.historyResponses.push({ messages: [message], nextQuery: null });
    fake.dereferenceResponse = { downloadUri: "https://example.invalid/file" };
    await assert.rejects(() => client.listConversationMessages(conversation).next(),
      (error: unknown) => error instanceof ChatError && error.code === "InvalidServerResponse");
    fake.historyResponses.push({ messages: [message], nextQuery: null });
    const error = new Error("Storage unavailable");
    fake.dereferenceError = error;
    await assert.rejects(() => client.listConversationMessages(conversation).next(),
      (actual: unknown) => actual === error);
  } finally {
    await client.stop();
  }
});

test("history pagination preserves messages and stops at an empty final page", async () => {
  const fakeClient = new FakeWebPubSubClient();
  fakeClient.loginResponse = { userId: "alice", roomIds: ["room1"] };
  const message = {
    messageId: "42", createdBy: "bob", createdAt: "2026-11-23T00:00:00Z", content: { text: "Hello" },
  };
  const nextQuery = { conversation: { conversationId: "conversation-room1" }, end: "42" };
  fakeClient.historyResponses = [
    { messages: [message], nextQuery }, { messages: [], nextQuery: null },
    { messages: [message], nextQuery }, { messages: [], nextQuery: null },
  ];
  const client = createClient(fakeClient);
  await client.start();
  try {
    const messages = [];
    for await (const item of client.listRoomMessages("room1")) messages.push(item);
    assert.deepEqual(messages, [message]);
    const pages = [];
    for await (const page of client.listRoomMessages("room1").byPage({ maxPageSize: 1 })) pages.push(page);
    assert.deepEqual(pages, [[message], []]);
    assert.equal(fakeClient.historyResponses.length, 0);
  } finally {
    await client.stop();
  }
});

test("history query failures reject instead of becoming empty results", async () => {
  const fakeClient = new FakeWebPubSubClient();
  fakeClient.loginResponse = { userId: "alice", roomIds: ["room1"] };
  const error = new Error("History unavailable");
  fakeClient.historyError = error;
  const client = createClient(fakeClient);
  await client.start();
  try {
    await assert.rejects(() => client.listRoomMessages("room1").next(), (actual: unknown) => actual === error);
    await assert.rejects(() => client.listRoomMessages("room1").byPage().next(), (actual: unknown) => actual === error);
  } finally {
    await client.stop();
  }
});

test("room-updated replaces cached canonical fields before listeners without merging properties", async () => {
  const fakeClient = new FakeWebPubSubClient();
  fakeClient.loginResponse = { userId: "alice", roomIds: ["room1", "room2"] };
  fakeClient.roomResponses.set("room1", {
    roomId: "room1", title: "Original", defaultConversationId: "c.room1.current", etag: "z-version",
    properties: { removed: true, nested: { old: true } }, members: ["alice", "bob"],
  });
  const client = createClient(fakeClient);
  await client.start();
  const updates: OnRoomUpdatedArgs[] = [];
  const joined: string[] = [];
  client.on("room-joined", (e) => joined.push(e.room.roomId));
  client.on("room-updated", (event) => {
    const cached = client.rooms.find((room) => room.roomId === event.room.roomId);
    assert.equal(cached?.title, event.room.title);
    assert.equal(cached?.etag, event.room.etag);
    assert.deepEqual(cached?.properties, event.room.properties);
    updates.push(event);
  });
  const replacement: OnRoomUpdatedArgs["room"] = {
    roomId: "room1", title: "Replacement", defaultConversationId: "c.room1.current",
    etag: "a-opaque-version", properties: { nested: { new: true }, value: null },
  };
  try {
    fakeClient.emitRoomUpdated(replacement);
    assert.deepEqual(updates, [{ room: replacement }]);
    assert.deepEqual(client.rooms.find((room) => room.roomId === "room1"), {
      ...replacement, members: ["alice", "bob"],
    });
    assert.ok(client.hasJoinedRoom("room2"), "Other rooms must be unchanged");
    await client.sendToRoom("room1", "Uses the unchanged default");
    assert.deepEqual(fakeClient.sendCalls[0]?.payload, {
      conversation: { conversationId: "c.room1.current" }, content: "Uses the unchanged default",
    });
    const cleared = { ...replacement, title: "", properties: null, etag: "clear-version" };
    fakeClient.emitRoomUpdated(cleared, "server-message");
    assert.deepEqual(client.rooms.find((room) => room.roomId === "room1")?.properties, null);
    assert.deepEqual(updates.at(-1), { room: cleared });
    assert.deepEqual(joined, []);
  } finally {
    await client.stop();
  }
});

test("room-updated from an older room incarnation is exposed without overwriting the current cache", async () => {
  const fake = new FakeWebPubSubClient();
  fake.loginResponse = { userId: "alice", roomIds: ["room1"] };
  const current: RoomInfoWithMembers = {
    roomId: "room1", title: "Recreated", etag: "current-version", defaultConversationId: "c.room1.new",
    properties: { current: true }, members: ["alice", "bob"],
  };
  fake.roomResponses.set("room1", current);
  const client = createClient(fake);
  const updates: OnRoomUpdatedArgs[] = [];
  client.on("room-updated", (event) => {
    assert.equal(client.rooms[0], current, "Listeners must not see the older incarnation installed");
    updates.push(event);
  });
  await client.start();
  const stale: OnRoomUpdatedArgs["room"] = {
    roomId: "room1", title: "Deleted old room", etag: "old-version", defaultConversationId: "c.room1.old",
    properties: { old: true },
  };
  try {
    fake.emitRoomUpdated(stale, "group-message");
    fake.emitRoomUpdated(stale, "server-message");
    assert.deepEqual(updates, [{ room: stale }, { room: stale }]);
    assert.equal(client.rooms[0], current);
    await client.sendToRoom("room1", "Still the recreated room");
    assert.deepEqual(fake.sendCalls.at(-1)?.payload, {
      conversation: { conversationId: "c.room1.new" }, content: "Still the recreated room",
    });
  } finally {
    await client.stop();
  }
});

test("room-updated respects listener lifecycle and never adds unknown or departed rooms", async () => {
  const fakeClient = new FakeWebPubSubClient();
  const client = createClient(fakeClient);
  const room: OnRoomUpdatedArgs["room"] = {
    roomId: "room1", title: "Room", defaultConversationId: "c.room1.topic", properties: {}, etag: "v1",
  };
  const updates: OnRoomUpdatedArgs[] = [];
  const listener = (event: OnRoomUpdatedArgs) => updates.push(event);
  client.on("room-updated", listener);
  fakeClient.emitRoomUpdated(room);
  assert.deepEqual(updates, []);
  await client.start();
  try {
    fakeClient.emitRoomUpdated(room);
    assert.deepEqual(updates, [{ room }]);
    assert.equal(client.hasJoinedRoom("room1"), false);
    fakeClient.emitRoomJoined("room1");
    fakeClient.emitRoomLeft("room1");
    fakeClient.emitRoomUpdated({ ...room, etag: "after-leave" });
    assert.equal(client.hasJoinedRoom("room1"), false, "Late updates must not restore membership");
    assert.equal(updates.length, 2);
    client.off("room-updated", listener);
    fakeClient.emitRoomUpdated(room);
    assert.equal(updates.length, 2);
    client.on("room-updated", listener);
  } finally {
    await client.stop();
  }
  fakeClient.emitRoomUpdated(room);
  assert.equal(updates.length, 2);
});

test("conversation-created updates only the known room version before listeners", async () => {
  const fakeClient = new FakeWebPubSubClient();
  fakeClient.loginResponse = { userId: "alice", roomIds: ["room1", "room2"] };
  const original: RoomInfoWithMembers = {
    roomId: "room1", title: "Room title", defaultConversationId: "c.room1.default",
    etag: "z-version", properties: { keep: true }, members: ["alice", "bob"],
  };
  fakeClient.roomResponses.set("room1", original);
  const client = createClient(fakeClient);
  await client.start();
  const received: OnConversationCreatedArgs[] = [];
  const roomEvents: string[] = [];
  client.on("room-joined", () => roomEvents.push("joined"));
  client.on("room-updated", () => roomEvents.push("updated"));
  client.on("conversation-created", (event) => {
    assert.deepEqual(client.rooms.find((room) => room.roomId === "room1"), { ...original, etag: event.roomEtag });
    received.push(event);
  });
  const created: OnConversationCreatedArgs = {
    conversation: { roomId: "room1", topicId: "topic2", conversationId: "c.room1.topic2" },
    title: "Discussion", state: "Normal", roomEtag: "a-opaque-version",
  };
  try {
    fakeClient.emitConversationCreated(created);
    fakeClient.emitConversationCreated({ ...created, title: "", roomEtag: "next-version" }, "server-message");
    assert.deepEqual(received, [created, { ...created, title: "", roomEtag: "next-version" }]);
    assert.deepEqual(roomEvents, []);
    assert.ok(client.hasJoinedRoom("room2"));
    await client.sendToRoom("room1", "Still the default");
    assert.deepEqual(fakeClient.sendCalls[0]?.payload, {
      conversation: { conversationId: "c.room1.default" }, content: "Still the default",
    });
  } finally {
    await client.stop();
  }
});

test("conversation-created respects listener lifecycle and does not restore unknown room membership", async () => {
  const fakeClient = new FakeWebPubSubClient();
  const client = createClient(fakeClient);
  const created: OnConversationCreatedArgs = {
    conversation: { roomId: "room1", topicId: "topic2", conversationId: "c.room1.topic2" },
    title: "", state: "Normal", roomEtag: "v1",
  };
  const received: OnConversationCreatedArgs[] = [];
  const listener = (event: OnConversationCreatedArgs) => received.push(event);
  client.on("conversation-created", listener);
  fakeClient.emitConversationCreated(created);
  assert.deepEqual(received, []);
  await client.start();
  try {
    fakeClient.emitConversationCreated(created);
    assert.deepEqual(received, [created]);
    assert.equal(client.hasJoinedRoom("room1"), false);
    fakeClient.emitRoomJoined("room1");
    fakeClient.emitRoomLeft("room1");
    fakeClient.emitConversationCreated(created);
    assert.equal(client.hasJoinedRoom("room1"), false);
    assert.equal(received.length, 2);
    client.off("conversation-created", listener);
    fakeClient.emitConversationCreated(created);
    assert.equal(received.length, 2);
    client.on("conversation-created", listener);
  } finally {
    await client.stop();
  }
  fakeClient.emitConversationCreated(created);
  assert.equal(received.length, 2);
});

test("conversation-updated preserves all states and only updates the room version before listeners", async () => {
  const fakeClient = new FakeWebPubSubClient();
  fakeClient.loginResponse = { userId: "alice", roomIds: ["room1", "room2"] };
  const original: RoomInfoWithMembers = {
    roomId: "room1", title: "Keep room title", etag: "z-version",
    defaultConversationId: "c.room1.default", properties: { keep: true }, members: ["alice", "bob"],
  };
  fakeClient.roomResponses.set("room1", original);
  const client = createClient(fakeClient);
  await client.start();
  const received: OnConversationUpdatedArgs[] = [];
  const otherEvents: string[] = [];
  client.on("conversation-created", () => otherEvents.push("created"));
  client.on("room-joined", () => otherEvents.push("joined"));
  client.on("room-left", () => otherEvents.push("left"));
  client.on("room-updated", () => otherEvents.push("room-updated"));
  client.on("conversation-updated", (event) => {
    assert.deepEqual(client.rooms.find((room) => room.roomId === "room1"), { ...original, etag: event.roomEtag });
    received.push(event);
  });
  const states: OnConversationUpdatedArgs["state"][] = ["Normal", "Archived", "SoftDeleted"];
  try {
    for (const [index, state] of states.entries()) {
      const event: OnConversationUpdatedArgs = {
        conversation: { roomId: "room1", topicId: "topic2", conversationId: "c.room1.topic2" },
        title: index === 0 ? "" : "Updated title", state, roomEtag: `a-version-${index}`,
      };
      fakeClient.emitConversationUpdated(event, index === 1 ? "server-message" : "group-message");
      assert.deepEqual(received.at(-1), event);
    }
    assert.equal(received.length, 3);
    assert.deepEqual(otherEvents, []);
    assert.ok(client.hasJoinedRoom("room1"), "A soft-deleted conversation does not remove room membership");
    assert.ok(client.hasJoinedRoom("room2"));
    await client.sendToRoom("room1", "Still uses the default");
    assert.deepEqual(fakeClient.sendCalls[0]?.payload, {
      conversation: { conversationId: "c.room1.default" }, content: "Still uses the default",
    });
  } finally {
    await client.stop();
  }
});

test("conversation-updated respects listener lifecycle and never adds unknown or departed rooms", async () => {
  const fakeClient = new FakeWebPubSubClient();
  const client = createClient(fakeClient);
  const event: OnConversationUpdatedArgs = {
    conversation: { roomId: "room1", topicId: "topic2", conversationId: "c.room1.topic2" },
    title: "Updated", state: "SoftDeleted", roomEtag: "v1",
  };
  const received: OnConversationUpdatedArgs[] = [];
  const listener = (value: OnConversationUpdatedArgs) => received.push(value);
  client.on("conversation-updated", listener);
  fakeClient.emitConversationUpdated(event);
  assert.deepEqual(received, []);
  await client.start();
  try {
    fakeClient.emitConversationUpdated(event);
    assert.deepEqual(received, [event]);
    assert.equal(client.hasJoinedRoom("room1"), false);
    fakeClient.emitRoomJoined("room1");
    client.off("conversation-updated", listener);
    fakeClient.emitConversationUpdated({ ...event, roomEtag: "after-off" });
    assert.equal(client.rooms.find((room) => room.roomId === "room1")?.etag, "after-off");
    assert.equal(received.length, 1);
    fakeClient.emitRoomLeft("room1");
    client.on("conversation-updated", listener);
    fakeClient.emitConversationUpdated(event);
    assert.equal(client.hasJoinedRoom("room1"), false);
    assert.equal(received.length, 2);
  } finally {
    await client.stop();
  }
  fakeClient.emitConversationUpdated(event);
  assert.equal(received.length, 2);
});

test("updateRoomProperties preserves omitted, null, empty and replacement fields without refreshing or echoing", async () => {
  const fake = new FakeWebPubSubClient();
  fake.loginResponse = { userId: "alice", roomIds: ["room1"] };
  fake.roomResponses.set("room1", {
    roomId: "room1", etag: "v1", title: "Original", defaultConversationId: "c.room1.topic",
    properties: { original: true }, members: ["alice", "bob"],
  });
  const client = createClient(fake);
  await client.start();
  const cached = client.rooms[0];
  const readCount = fake.getRoomCalls.length;
  const events: OnRoomUpdatedArgs[] = [];
  client.on("room-updated", (event) => events.push(event));
  const options: UpdateRoomPropertiesOptions = { abortSignal: new AbortController().signal };
  const requests: UpdateRoomPropertiesRequest[] = [
    { roomId: "room1", etag: "v1" },
    { roomId: "room1", etag: "v1", title: undefined, properties: undefined },
    { roomId: "room1", etag: "v1", title: null, properties: null },
    { roomId: "room1", etag: "v1", title: "", properties: {} },
    { roomId: "room1", etag: "v1", title: "Replacement",
      properties: { nested: { list: [1, true, null] }, storedNull: null } },
    { roomId: "uncached-room", etag: "uncached-version", properties: { replacement: true } },
  ];
  try {
    for (const request of requests) {
      assert.deepEqual(await client.updateRoomProperties(request, options), { etag: "updated-room-etag" });
    }
    assert.deepEqual(fake.updateRoomPropertiesCalls.map(({ payload, dataType }) => ({ payload, dataType })),
      requests.map((request) => ({
        payload: Object.fromEntries(Object.entries(request).filter(([, value]) => value !== undefined)),
        dataType: "json",
      })));
    assert.ok(fake.updateRoomPropertiesCalls.every((call) => call.options?.abortSignal === options.abortSignal));
    assert.equal(client.rooms[0], cached);
    assert.equal(client.hasJoinedRoom("uncached-room"), false);
    assert.equal(fake.getRoomCalls.length, readCount, "Successful write must not become an implicit read");
    assert.deepEqual(events, []);
  } finally {
    await client.stop();
  }
});

test("updateRoomProperties requires start and preserves conflict, permission, cancellation and transport failures without retry", async () => {
  const fake = new FakeWebPubSubClient();
  const client = createClient(fake);
  const request: UpdateRoomPropertiesRequest = { roomId: "room1", etag: "v1", properties: null };
  await assert.rejects(() => client.updateRoomProperties(request),
    (error: unknown) => error instanceof ChatError && error.code === "NotStarted");
  assert.equal(fake.updateRoomPropertiesCalls.length, 0);
  await client.start();
  try {
    for (const code of ["RoomETagMismatch", "RoomNotFound", "UserNotInRoom", "NoPermissionInRoom", "InvalidRequest"]) {
      fake.updateRoomPropertiesError = new InvocationError("Cannot update room", {
        invocationId: "update-room-test", errorDetail: { name: code, message: "Cannot update room" },
      });
      const count: number = fake.updateRoomPropertiesCalls.length;
      await assert.rejects(() => client.updateRoomProperties(request),
        (error: unknown) => error instanceof ChatError && error.code === code);
      assert.equal(fake.updateRoomPropertiesCalls.length, count + 1);
    }
    for (const error of [
      new Error("Connection failed"),
      new InvocationError("Invocation cancelled by abortSignal.", { invocationId: "cancel-update-room" }),
    ]) {
      fake.updateRoomPropertiesError = error;
      await assert.rejects(() => client.updateRoomProperties(request), (actual: unknown) => actual === error);
    }
    assert.deepEqual(client.rooms, []);
    assert.equal(fake.getRoomCalls.length, 0);
  } finally {
    await client.stop();
  }
});

test("updateRoomProperties rejects invalid response versions without changing cached state or emitting events", async () => {
  const fake = new FakeWebPubSubClient();
  fake.loginResponse = { userId: "alice", roomIds: ["room1"] };
  const client = createClient(fake);
  await client.start();
  const cached = client.rooms[0];
  const events: OnRoomUpdatedArgs[] = [];
  client.on("room-updated", (event) => events.push(event));
  try {
    for (const response of [null, {}, { etag: null }, { etag: "" }, { etag: 123 }]) {
      fake.updateRoomPropertiesResponse = response;
      await assert.rejects(() => client.updateRoomProperties({ roomId: "room1", etag: "v1", title: "New" }),
        (error: unknown) => error instanceof ChatError && error.code === "InvalidServerResponse");
      assert.equal(client.rooms[0], cached);
    }
    assert.deepEqual(events, []);
  } finally {
    await client.stop();
  }
});

test("updateRoomProperties does not overwrite a concurrent room notification with its write result", async () => {
  const fake = new FakeWebPubSubClient();
  fake.loginResponse = { userId: "alice", roomIds: ["room1"] };
  const client = createClient(fake);
  await client.start();
  const gate = new Deferred<void>();
  fake.updateRoomPropertiesDelay = gate;
  const pending = client.updateRoomProperties({ roomId: "room1", etag: "v1", title: "My write" });
  try {
    const room = {
      roomId: "room1", etag: "concurrent-version", title: "Concurrent change",
      defaultConversationId: "c.room1.topic", properties: { concurrent: true },
    };
    fake.emitRoomUpdated(room);
    const cachedAfterNotification = client.rooms[0];
    gate.resolve();
    assert.deepEqual(await pending, { etag: "updated-room-etag" });
    assert.equal(client.rooms[0], cachedAfterNotification);
  } finally {
    gate.resolve();
    await pending;
    await client.stop();
  }
});

test("refreshRoom replaces canonical fields, preserves unrequested members and emits no synthetic event", async () => {
  const fake = new FakeWebPubSubClient();
  fake.loginResponse = { userId: "alice", roomIds: ["room1"] };
  fake.roomResponses.set("room1", {
    roomId: "room1", etag: "z-old", title: "Old", defaultConversationId: "c.room1.current",
    properties: { remove: true }, members: ["alice", "bob"],
  });
  const client = createClient(fake);
  await client.start();
  const events: string[] = [];
  client.on("room-joined", () => events.push("joined"));
  client.on("room-updated", () => events.push("updated"));
  const replacement: WireRoomInfo = {
    roomId: "room1", etag: "a-new", title: "New", defaultConversationId: "c.room1.current",
  };
  const signal = new AbortController().signal;
  try {
    fake.roomResponses.set("room1", replacement);
    assert.deepEqual(await client.refreshRoom("room1", { abortSignal: signal }), replacement);
    assert.deepEqual(client.rooms[0], { ...replacement, members: ["alice", "bob"] });
    assert.deepEqual(fake.getRoomCalls.at(-1)?.payload, { id: "room1", withMembers: false });
    assert.equal(fake.getRoomCalls.at(-1)?.options?.abortSignal, signal);
    await client.sendToRoom("room1", "Same default");
    assert.deepEqual(fake.sendCalls.at(-1)?.payload, {
      conversation: { conversationId: "c.room1.current" }, content: "Same default",
    });
    const withMembers = { ...replacement, etag: "next", properties: null, members: ["alice"] };
    fake.roomResponses.set("room1", withMembers);
    assert.deepEqual(await client.refreshRoom("room1", { withMembers: true }), withMembers);
    assert.deepEqual(client.rooms[0], withMembers);
    assert.deepEqual(fake.getRoomCalls.at(-1)?.payload, { id: "room1", withMembers: true });
    assert.deepEqual(events, []);
  } finally { await client.stop(); }
});

test("refreshRoom of a new incarnation discards old members and recovery without letting an old leave remove it", async () => {
  const fake = new FakeWebPubSubClient();
  fake.loginResponse = { userId: "alice", roomIds: ["room1"] };
  fake.roomResponses.set("room1", {
    roomId: "room1", etag: "old-room-version", title: "Old", defaultConversationId: "c.room1.old",
    properties: { old: true }, members: ["alice", "old-member"],
  });
  const client = createClient(fake);
  const conversation = { roomId: "room1", topicId: "old", conversationId: "c.room1.old" };
  fake.historyStarted = new Deferred<void>();
  fake.historyDelay = new Deferred<void>();
  fake.leaveRoomDelay = new Deferred<void>();
  fake.historyResponses = [{
    messages: [{
      messageId: "42", createdBy: "agent", createdAt: "2026-12-22T00:00:00Z", etag: "v1",
      streamId: "old-stream", metadata: { codecKind: "ag-ui-codec-v1" }, content: { items: [] },
    }], nextQuery: null,
  }];
  const messages: OnMessageArgs[] = [];
  const checkpoints: OnMessageCheckpointArgs[] = [];
  const roomEvents: string[] = [];
  client.on("message", (event) => messages.push(event));
  client.on("message-checkpoint", (event) => checkpoints.push(event));
  client.on("room-left", () => roomEvents.push("left"));
  client.on("room-joined", () => roomEvents.push("joined"));
  client.on("room-updated", () => roomEvents.push("updated"));
  await client.start();
  const leaving = client.leaveRoom("room1");
  const recovering = fake.emitGroupStream({
    groupName: "room1", streamId: "old-stream", abortSignal: new AbortController().signal,
    async *[Symbol.asyncIterator](): AsyncGenerator<GroupStreamMessage> {
      yield {
        groupName: "room1", fromUserId: "agent", dataType: "json",
        stream: { streamId: "old-stream", streamSequenceId: 5 },
        data: { operation: "MessageCheckPoint", body: { conversation, messageId: "42", etag: "v1" } },
      };
      await fake.historyDelay!.promise;
    },
  });
  try {
    await fake.historyStarted.promise;
    const replacement: WireRoomInfo = {
      roomId: "room1", title: "Recreated", etag: "new-room-version", defaultConversationId: "c.room1.new",
    };
    fake.roomResponses.set("room1", replacement);
    assert.deepEqual(await client.refreshRoom("room1"), replacement);
    assert.deepEqual(client.rooms[0], replacement, "Old incarnation's member IDs and properties must not survive");
    assert.equal(fake.historyCalls[0]?.options?.abortSignal?.aborted, true);
    const cached = client.rooms[0];
    fake.leaveRoomDelay.resolve();
    await leaving;
    assert.equal(client.rooms[0], cached, "Refresh must establish a new membership generation");
    fake.historyDelay.resolve();
    await recovering;
    await new Promise<void>((resolve) => setImmediate(resolve));
    assert.equal(messages.length, 0);
    assert.equal(checkpoints.length, 0);
    assert.deepEqual(roomEvents, []);
  } finally {
    fake.leaveRoomDelay.resolve();
    fake.historyDelay.resolve();
    await Promise.all([leaving, recovering]);
    await client.stop();
  }
});

for (const race of ["room-update", "conversation-update", "leave-rejoin", "restart", "other-refresh"] as const) {
  test(`refreshRoom does not overwrite cache changed by ${race} while reading`, async () => {
    const fake = new FakeWebPubSubClient();
    fake.loginResponse = { userId: "alice", roomIds: ["room1"] };
    const original: WireRoomInfo = {
      roomId: "room1", etag: "v1", title: "Original", defaultConversationId: "c.room1.topic",
    };
    fake.roomResponses.set("room1", original);
    const client = createClient(fake);
    await client.start();
    fake.captureRoomBeforeDelay = true;
    fake.getRoomStarted = new Deferred<void>();
    fake.getRoomDelay = new Deferred<void>();
    const delay = fake.getRoomDelay;
    const stale = { ...original, title: "Stale read", etag: "stale" };
    fake.roomResponses.set("room1", stale);
    const pending = client.refreshRoom("room1");
    await fake.getRoomStarted.promise;
    try {
      if (race === "room-update") {
        fake.emitRoomUpdated({ ...original, etag: "notification", title: "New title", properties: null });
      } else if (race === "conversation-update") {
        fake.emitConversationUpdated({
          conversation: { roomId: "room1" }, title: "Topic", state: "Archived", roomEtag: "conversation-version",
        });
      } else if (race === "leave-rejoin") {
        fake.emitRoomLeft("room1");
        fake.emitRoomJoined("room1");
      } else {
        fake.getRoomDelay = undefined;
        fake.roomResponses.set("room1", { ...original, etag: "fresh", title: "Fresh read" });
        if (race === "restart") {
          await client.stop();
          await client.start();
        } else await client.refreshRoom("room1");
      }
      const expected = client.rooms[0];
      delay.resolve();
      assert.deepEqual(await pending, stale);
      assert.equal(client.rooms[0], expected, "Do not replace an entry touched during the read");
    } finally {
      delay.resolve();
      await pending;
      await client.stop();
    }
  });
}

test("refreshRoom does not add unknown or departed rooms or cache a response after stop", async () => {
  const fake = new FakeWebPubSubClient();
  const client = createClient(fake);
  await assert.rejects(() => client.refreshRoom("room1"),
    (error: unknown) => error instanceof ChatError && error.code === "NotStarted");
  assert.equal(fake.getRoomCalls.length, 0);
  await client.start();
  const snapshot = { roomId: "room1", etag: "v1", title: "Room", defaultConversationId: "c.room1.topic" };
  fake.roomResponses.set("room1", snapshot);
  try {
    assert.deepEqual(await client.refreshRoom("room1"), snapshot);
    assert.equal(client.hasJoinedRoom("room1"), false);
    for (const action of ["leave", "stop"] as const) {
      fake.emitRoomJoined("room1");
      fake.getRoomStarted = new Deferred<void>();
      fake.getRoomDelay = new Deferred<void>();
      const pending = client.refreshRoom("room1");
      await fake.getRoomStarted.promise;
      if (action === "leave") fake.emitRoomLeft("room1");
      else await client.stop();
      fake.getRoomDelay.resolve();
      await pending;
      assert.equal(client.hasJoinedRoom("room1"), false);
    }
  } finally { await client.stop(); }
});

test("refreshRoom preserves failures and rejects invalid etags without changing the cache", async () => {
  const fake = new FakeWebPubSubClient();
  fake.loginResponse = { userId: "alice", roomIds: ["room1"] };
  const snapshot = { roomId: "room1", etag: "v1", title: "Room", defaultConversationId: "c.room1.topic" };
  fake.roomResponses.set("room1", snapshot);
  const client = createClient(fake);
  await client.start();
  try {
    for (const code of ["NoPermissionInRoom", "RoomNotFound"]) {
      fake.getRoomError = new InvocationError("Cannot get room", {
        invocationId: "refresh-test", errorDetail: { name: code, message: "Cannot get room" },
      });
      await assert.rejects(() => client.refreshRoom("room1"),
        (error: unknown) => error instanceof ChatError && error.code === code);
    }
    const transportError = new Error("Transport failed");
    fake.getRoomError = transportError;
    await assert.rejects(() => client.refreshRoom("room1"), (error: unknown) => error === transportError);
    fake.getRoomError = undefined;
    fake.roomResponses.set("room1", { ...snapshot, etag: "" });
    await assert.rejects(() => client.refreshRoom("room1"),
      (error: unknown) => error instanceof ChatError && error.code === "InvalidServerResponse");
    assert.equal(client.rooms[0], snapshot);
  } finally { await client.stop(); }
});

test("stop before start is a no-op", async () => {
  const fakeClient = new FakeWebPubSubClient();
  const client = createClient(fakeClient);

  await client.stop();

  assert.equal(isStarted(client), false);
  assert.equal(fakeClient.stopCalls, 0);
});

test("concurrent start calls wait for room hydration", async () => {
  const fakeClient = new FakeWebPubSubClient();
  fakeClient.loginResponse = {
    userId: "alice",
    roomIds: ["room1"],
    conversationIds: ["conversation-room1"],
  };
  fakeClient.getRoomStarted = new Deferred<void>();
  fakeClient.getRoomDelay = new Deferred<void>();
  const client = createClient(fakeClient);

  const firstStart = client.start();
  await fakeClient.getRoomStarted.promise;

  let secondStartResolved = false;
  const secondStart = client.start().then(() => {
    secondStartResolved = true;
  });
  await Promise.resolve();

  assert.equal(isStarted(client), false, "client should not be marked started until room hydration completes");
  assert.equal(secondStartResolved, false, "second start should wait for the in-flight start promise");

  fakeClient.getRoomDelay.resolve();
  await Promise.all([firstStart, secondStart]);

  assert.equal(isStarted(client), true);
  assert.deepEqual(client.rooms.map((roomInfo) => roomInfo.roomId), ["room1"]);
  assert.equal(fakeClient.startCalls, 1);
});

test("failed start rolls back chat state and stops the connection", async () => {
  const fakeClient = new FakeWebPubSubClient();
  fakeClient.loginResponse = { userId: "alice", roomIds: ["room1"], conversationIds: [] };
  fakeClient.getRoomError = new Error("get room failed");
  const client = createClient(fakeClient);

  await assert.rejects(client.start(), /get room failed/);

  assert.equal(isStarted(client), false);
  assert.throws(() => client.userId, /start\(\)/);
  assert.deepEqual(client.rooms, []);
  assert.equal(fakeClient.stopCalls, 1);
});

test("stop waits for stopped event before allowing restart", async () => {
  const fakeClient = new FakeWebPubSubClient();
  fakeClient.stopDelay = new Deferred<void>();
  const client = createClient(fakeClient);
  await client.start();

  let stopResolved = false;
  const stopPromise = client.stop().then(() => {
    stopResolved = true;
  });
  const restartPromise = client.start();
  await Promise.resolve();

  fakeClient.emitRoomJoined("late-room");
  assert.equal(client.hasJoinedRoom("late-room"), false, "late notifications after stop starts should be ignored");
  assert.equal(stopResolved, false, "stop should not resolve before the underlying stopped event");
  assert.equal(fakeClient.startCalls, 1, "restart should wait for stop to finish");

  fakeClient.stopDelay.resolve();
  await Promise.all([stopPromise, restartPromise]);

  assert.equal(stopResolved, true);
  assert.equal(isStarted(client), true);
  assert.equal(fakeClient.startCalls, 2);
  assert.equal(fakeClient.stopCalls, 1);
});

test("concurrent stop calls wait for the same stopped event", async () => {
  const fakeClient = new FakeWebPubSubClient();
  fakeClient.stopDelay = new Deferred<void>();
  const client = createClient(fakeClient);
  await client.start();

  let firstStopResolved = false;
  let secondStopResolved = false;
  const firstStop = client.stop().then(() => {
    firstStopResolved = true;
  });
  const secondStop = client.stop().then(() => {
    secondStopResolved = true;
  });
  await Promise.resolve();

  assert.equal(fakeClient.stopCalls, 1);
  assert.equal(firstStopResolved, false);
  assert.equal(secondStopResolved, false);

  fakeClient.stopDelay.resolve();
  await Promise.all([firstStop, secondStop]);

  assert.equal(firstStopResolved, true);
  assert.equal(secondStopResolved, true);
  assert.equal(isStarted(client), false);
});

test("concurrent start calls during stop share a single restart", async () => {
  const fakeClient = new FakeWebPubSubClient();
  fakeClient.stopDelay = new Deferred<void>();
  const client = createClient(fakeClient);
  await client.start();
  assert.equal(fakeClient.startCalls, 1);

  const stopPromise = client.stop();
  // Both restart attempts should wait for the same stop and share one new start.
  const firstRestart = client.start();
  const secondRestart = client.start();
  await Promise.resolve();

  assert.equal(fakeClient.startCalls, 1, "no new connection start until stop completes");

  fakeClient.stopDelay.resolve();
  await Promise.all([stopPromise, firstRestart, secondRestart]);

  assert.equal(isStarted(client), true);
  assert.equal(fakeClient.startCalls, 2, "restart should call connection.start() exactly once");
  assert.equal(fakeClient.stopCalls, 1);
});

test("started event fires once after start() completes with userId payload", async () => {
  const fakeClient = new FakeWebPubSubClient();
  fakeClient.loginResponse = { userId: "alice", roomIds: [], conversationIds: [] };
  const client = createClient(fakeClient);

  const startedEvents: Array<{ userId: string }> = [];
  client.on("started", (e) => startedEvents.push(e));

  await client.start();
  assert.equal(startedEvents.length, 1, "started should fire exactly once on successful start");
  assert.deepEqual(startedEvents[0], { userId: "alice" }, "started payload should carry the chat-domain userId");
  assert.equal(client.userId, "alice", "userId getter should be live by the time started fires");

  // Re-starting an already-started client must not re-emit.
  await client.start();
  assert.equal(startedEvents.length, 1, "started should not fire when start() is a no-op on an already-started client");
});

test("stopped event fires on started→not-started transitions only", async () => {
  const fakeClient = new FakeWebPubSubClient();
  fakeClient.loginResponse = {
    userId: "alice",
    roomIds: ["room1"],
    conversationIds: ["conversation-room1"],
  };
  const roomInfo: RoomInfoWithMembers = {
    roomId: "room1",
    etag: "room-version-1",
    title: "Room 1",
    defaultConversationId: "conversation-room1",
    members: [],
  };
  fakeClient.roomResponses.set("room1", roomInfo);
  const client = createClient(fakeClient);

  const stoppedEvents: OnStoppedArgs[] = [];
  client.on("stopped", (e) => stoppedEvents.push(e));

  // stop() before start() must not emit (no transition).
  await client.stop();
  assert.equal(stoppedEvents.length, 0, "stopped should not fire when stop() runs on a never-started client");

  // start → stop fires exactly once.
  await client.start();
  await client.stop();
  assert.equal(stoppedEvents.length, 1, "stopped should fire exactly once per explicit stop()");
  assert.deepEqual(
    stoppedEvents[0],
    {
      previousState: {
        userId: "alice",
        rooms: [{ roomId: "room1", title: "Room 1", properties: undefined, etag: "room-version-1" }],
      },
    },
    "stopped should carry a snapshot of the previous client state",
  );
  roomInfo.title = "Updated Room";
  assert.equal(stoppedEvents[0]?.previousState.rooms[0]?.title, "Room 1", "stopped room state should be copied");

  // Restart with another identity → network-driven stop also fires once with the new identity.
  fakeClient.loginResponse = { userId: "bob", roomIds: [], conversationIds: [] };
  await client.start();
  fakeClient.stop();
  // Allow the queued microtask that emits the underlying "stopped" to flush.
  await new Promise((resolve) => setTimeout(resolve, 0));
  assert.equal(stoppedEvents.length, 2, "stopped should fire when the transport terminates after a successful start");
  assert.deepEqual(
    stoppedEvents[1],
    { previousState: { userId: "bob", rooms: [] } },
    "transport-driven stopped should carry the state from the current lifecycle",
  );
});