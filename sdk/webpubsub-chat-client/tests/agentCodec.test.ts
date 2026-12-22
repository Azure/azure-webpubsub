import assert from "node:assert/strict";
import { test } from "node:test";
import { EventType, type AGUIEvent } from "@ag-ui/core";
import { EventSchemas } from "@ag-ui/core/schemas";
import type { GroupStreamMessage } from "@azure/web-pubsub-client";

import {
  AgUiMessageCodec,
  AgUiMessageDecoder,
  agUiCodecKind,
  type AgUiDecodedMessage,
} from "../src/agUiCodec.js";
import { AgentMessageReceiver, type AgentMessageCheckpoint } from "../src/agentMessageReceiver.js";
import { ChatClient } from "../src/chatClient.js";
import type { ChatMessage } from "../src/events.js";
import { logger } from "../src/logger.js";
import type {
  DecodedMessage,
  EmitChatMessage,
  MessageCodec,
  MessageDecoder,
  MessageDecoderInput,
} from "../src/messageCodec.js";
import type { MessageContentItem } from "../src/models.js";
import { ReceiverFactory } from "../src/receiverFactory.js";

const eventTypeTag = "ag-ui.eventType";
const toolCallNameTag = "ag-ui.toolCallName";
const streamingStatusTag = "x-ms-agent-streaming-status";

test("receiver factory selects the codec by codecKind", () => {
  const first = new RecordingCodec("codec-a");
  const second = new RecordingCodec("codec-b");
  const factory = new ReceiverFactory([first, second]);
  const message = createChatMessage([], second.codecKind);

  const received = factory.createReceiver(message, () => {})?.receiveHistory();

  assert.equal(first.messageIds.length, 0);
  assert.deepEqual(second.messageIds, [message.messageId]);
  assert.equal(received?.decodedMessage, undefined);
});

test("chat client injects AG-UI by default and supports replacing and clearing codecs", () => {
  const custom = new RecordingCodec("custom-codec");
  const client = new ChatClient(createFakeConnection(), [custom]);
  const factory = getReceiverFactory(client);

  assert.ok(factory.createReceiver(createChatMessage([]), () => {}));
  assert.ok(factory.createReceiver(createChatMessage([], custom.codecKind), () => {}));

  const replacement = new RecordingCodec(custom.codecKind);
  client.addCodec(replacement);
  factory.createReceiver(createChatMessage([], custom.codecKind), () => {});
  assert.equal(custom.messageIds.length, 1);
  assert.equal(replacement.messageIds.length, 1);

  client.clearCodec();
  const { result, warnings } = captureWarnings(() => ({
    agUi: factory.createReceiver(createChatMessage([]), () => {}),
    custom: factory.createReceiver(createChatMessage([], custom.codecKind), () => {}),
  }));
  assert.equal(result.agUi, undefined);
  assert.equal(result.custom, undefined);
  assert.equal(warnings.length, 2);

  client.addCodec(new AgUiMessageCodec());
  assert.ok(factory.createReceiver(createChatMessage([]), () => {}));
});

test("agent receiver logs and ignores unknown live message operations", () => {
  const receiver = createReceiver();
  const { warnings } = captureWarnings(() => receiver.receiveLive(
    {
      dataType: "json",
      data: { operation: "FutureOperation", body: {} },
    } as unknown as GroupStreamMessage,
  ));

  assert.ok(warnings.some((warning) => warning.includes("unknown operation 'FutureOperation'")));
});

test("agent receiver logs and ignores unknown history item types", () => {
  const message = createChatMessage([
    { type: "FutureContent", content: { text: "ignored" } },
    { type: "Text", content: { text: "accepted" } },
  ]);
  const inputs: MessageDecoderInput[] = [];
  const receiver = new AgentMessageReceiver(message, new RecordingDecoder(inputs), () => {});

  const { warnings } = captureWarnings(() => receiver.receiveHistory());

  assert.deepEqual(inputs, [{
    messageId: "42",
    itemId: 1,
    data: "accepted",
    metadata: undefined,
  }]);
  assert.ok(warnings.some((warning) => warning.includes("unknown content type 'FutureContent'")));
});

test("agent receiver normalizes live and history into the same decoder input", () => {
  const metadata = {
    [eventTypeTag]: "text_message",
    [streamingStatusTag]: "completed",
  };
  const historyInputs: MessageDecoderInput[] = [];
  const liveInputs: MessageDecoderInput[] = [];
  const historyMessage = createChatMessage([createTextItem("hello", metadata)]);

  new AgentMessageReceiver(
    historyMessage,
    new RecordingDecoder(historyInputs),
    () => {},
  ).receiveHistory();
  new AgentMessageReceiver(
    createChatMessage([]),
    new RecordingDecoder(liveInputs),
    () => {},
  ).receiveLive(createLiveItem(0, "hello", metadata));

  assert.deepEqual(liveInputs, historyInputs);
});

test("agent receiver publishes checkpoints without replaying deltas and updates subsequent message etags", () => {
  const emissions: ChatMessage[] = [];
  const checkpoints: AgentMessageCheckpoint[] = [];
  const receiver = new AgentMessageReceiver(createChatMessage([]), new AgUiMessageDecoder("42"), (message) => {
    emissions.push(message);
  }, (checkpoint) => { checkpoints.push(checkpoint); });

  receiver.receiveLive(createLiveItem(0, "hello", {
    [eventTypeTag]: "text_message",
    [streamingStatusTag]: "completed",
  }));
  const emissionCount = emissions.length;

  receiver.receiveLive({
    dataType: "json",
    data: { operation: "MessageCheckPoint", body: {
      conversation: { roomId: "room", topicId: "topic", conversationId: "c.room.topic" },
      messageId: "42", etag: "etag-1",
    } },
  } as unknown as GroupStreamMessage);

  assert.equal(emissions.length, emissionCount);
  assert.deepEqual(checkpoints, [{
    kind: "checkpoint", conversation: { roomId: "room", topicId: "topic", conversationId: "c.room.topic" },
    messageId: "42", etag: "etag-1",
  }]);
  receiver.receiveLive(createLiveItem(1, "more", {
    [eventTypeTag]: "text_message", [streamingStatusTag]: "completed",
  }));
  assert.equal(emissions.at(-1)?.etag, "etag-1");
});

test("live image placeholders retain media fields and item positions without becoming AG-UI text", () => {
  const messages: ChatMessage[] = [];
  const receiver = createReceiver(createChatMessage([]), (message) => messages.push(message));
  receiver.receiveLive(createLiveItem(0, "Before", {
    [eventTypeTag]: "text_message", [streamingStatusTag]: "completed",
  }));
  const image: GroupStreamMessage = {
    groupName: "room", fromUserId: "agent", dataType: "json",
    stream: { streamId: "stream", streamSequenceId: 1 },
    data: { operation: "MessageItem", body: {
      itemId: 2, data: "", isAttachment: true, contentType: "image/png", fileName: "image.png", size: 68,
    } },
  };
  receiver.receiveLive(image);
  assert.deepEqual(messages.at(-1)?.content.items?.[2], {
    type: "Binary", content: {}, isAttachment: true,
    metadata: { contentType: "image/png", fileName: "image.png", size: 68 },
  });
  assert.deepEqual(messages.at(-1)?.content.items?.[1], {}, "Unknown positions must not compress the array");
  assert.equal((messages.at(-1)?.decodedMessage as AgUiDecodedMessage).delta, undefined, "An image is not a repeated text delta");
  receiver.receiveLive(createLiveItem(1, "Middle", {
    [eventTypeTag]: "text_message", [streamingStatusTag]: "completed",
  }));
  receiver.receiveLive(createLiveItem(3, "After", {
    [eventTypeTag]: "text_message", [streamingStatusTag]: "completed",
  }));
  const last = messages.at(-1)!;
  assert.deepEqual(last.content.items?.map((item) => item.type), ["Text", "Text", "Binary", "Text"]);
  assert.equal(last.content.items?.[2].metadata?.size, 68);
  assert.equal(last.content.items?.[2].content?.text, undefined);
  assert.equal((last.decodedMessage as AgUiDecodedMessage).accumulated
    .filter((event) => event.type === EventType.TEXT_MESSAGE_CONTENT).map((event) => event.delta).join(""),
  "BeforeMiddleAfter");
});

test("live binary attachments keep optional or unsupported media metadata without parsing bytes as text", () => {
  for (const fields of [{}, { fileName: "unknown.bin" }, { contentType: "application/x-unknown", size: 5 }]) {
    const emitted: ChatMessage[] = [];
    const receiver = createReceiver(createChatMessage([]), (message) => emitted.push(message));
    receiver.receiveLive({
      groupName: "room", fromUserId: "agent", dataType: "json",
      stream: { streamId: "stream", streamSequenceId: 1 },
      data: { operation: "MessageItem", body: { itemId: 0, data: "", isAttachment: true, ...fields } },
    });
    assert.deepEqual(emitted[0]?.content.items?.[0], {
      type: "Binary", content: {}, isAttachment: true, metadata: fields,
    });
    assert.equal(emitted[0]?.decodedMessage, undefined);
    receiver.receiveLive(createLiveItem(0, "", {}));
    assert.equal(emitted.at(-1)?.content.items?.[0].type, "Binary");
    assert.equal(emitted.at(-1)?.decodedMessage, undefined);
  }
});

test("live Text attachments preserve flags and replace custom metadata without dropping media details", () => {
  const inputs: MessageDecoderInput[] = [];
  const emitted: ChatMessage[] = [];
  const receiver = new AgentMessageReceiver(createChatMessage([]), new RecordingDecoder(inputs), (message) => emitted.push(message));
  const frame: GroupStreamMessage = {
    groupName: "room", fromUserId: "agent", dataType: "json",
    stream: { streamId: "stream", streamSequenceId: 1 },
    data: { operation: "MessageItem", body: { itemId: 0, data: "a", isAttachment: true, metadata: { old: "value" } } },
  };
  receiver.receiveLive(frame);
  receiver.receiveLive(createLiveItem(0, "b", {}));
  assert.deepEqual(emitted.at(-1)?.content.items?.[0], {
    type: "Text", content: { text: "ab" }, isAttachment: true, metadata: { custom: {} },
  });
  assert.equal(inputs[0].isAttachment, true);
});

test("live Text attachment data and empty updates retain Text identity alongside media metadata", () => {
  const emitted: ChatMessage[] = [];
  const receiver = createReceiver(createChatMessage([]), (message) => emitted.push(message));
  const media = { isAttachment: true, contentType: "text/plain", fileName: "note.txt", size: 5 };
  const send = (data: string, metadata?: Record<string, string>) => receiver.receiveLive({
    groupName: "room", fromUserId: "agent", dataType: "json",
    stream: { streamId: "stream", streamSequenceId: 1 },
    data: { operation: "MessageItem", body: { itemId: 0, data, ...media, ...(metadata ? { metadata } : {}) } },
  });
  send("hello", { [eventTypeTag]: "text_message", [streamingStatusTag]: "streaming" });
  assert.equal(emitted.at(-1)?.content.items?.[0].type, "Text");
  assert.equal(emitted.at(-1)?.content.items?.[0].content?.text, "hello");
  send("");
  send("", { [eventTypeTag]: "text_message", [streamingStatusTag]: "completed" });
  const last = emitted.at(-1)!;
  assert.deepEqual(last.content.items?.[0], {
    type: "Text", content: { text: "hello" }, isAttachment: true,
    metadata: {
      contentType: "text/plain", fileName: "note.txt", size: 5,
      custom: { [eventTypeTag]: "text_message", [streamingStatusTag]: "completed" },
    },
  });
  const decoded = last.decodedMessage as AgUiDecodedMessage;
  assert.equal(decoded.accumulated.filter((event) => event.type === EventType.TEXT_MESSAGE_CONTENT)
    .map((event) => event.delta).join(""), "hello");
  assert.equal(decoded.accumulated.filter((event) => event.type === EventType.TEXT_MESSAGE_START).length, 1);
  assert.equal(decoded.accumulated.filter((event) => event.type === EventType.TEXT_MESSAGE_END).length, 1);
});

test("an empty Text attachment start with codec metadata is not inferred as a binary placeholder", () => {
  const emitted: ChatMessage[] = [];
  const receiver = createReceiver(createChatMessage([]), (message) => emitted.push(message));
  receiver.receiveLive({
    groupName: "room", fromUserId: "agent", dataType: "json",
    stream: { streamId: "stream", streamSequenceId: 1 },
    data: { operation: "MessageItem", body: {
      itemId: 0, data: "", isAttachment: true, contentType: "text/plain", fileName: "note.txt", size: 0,
      metadata: { [eventTypeTag]: "text_message", [streamingStatusTag]: "streaming" },
    } },
  });
  assert.equal(emitted.at(-1)?.content.items?.[0].type, "Text");
  receiver.receiveLive(createLiveItem(0, "hello", {
    [eventTypeTag]: "text_message", [streamingStatusTag]: "completed",
  }));
  assert.equal(emitted.at(-1)?.content.items?.[0].content?.text, "hello");
  assert.equal((emitted.at(-1)?.decodedMessage as AgUiDecodedMessage).accumulated
    .filter((event) => event.type === EventType.TEXT_MESSAGE_CONTENT).map((event) => event.delta).join(""), "hello");
});

test("history preserves binary attachments, opaque references and original positions while decoding text", async () => {
  const reference = { storageType: "TABLE", uri: "Opaque/Keep%2FCase" };
  const items: MessageContentItem[] = [
    createTextItem("Before", { [eventTypeTag]: "text_message", [streamingStatusTag]: "completed" }),
    {
      type: "Binary", isAttachment: true, content: { reference },
      metadata: { contentType: "image/png", fileName: "image.png", size: 68 },
    },
    {
      type: "Text", isAttachment: true, content: { reference: { storageType: "table", uri: "text-ref" } },
      metadata: { contentType: "text/plain", fileName: null, size: 5,
        custom: { [eventTypeTag]: "text_message", [streamingStatusTag]: "completed" } },
    },
    createTextItem("After", { [eventTypeTag]: "text_message", [streamingStatusTag]: "completed" }),
  ];
  const original = createChatMessage(items);
  const receiver = createReceiver(original);
  const loaded: string[] = [];
  const result = await receiver.receiveHistoryWithAttachments(async (ref) => {
    loaded.push(ref.uri);
    return "Loaded";
  });
  assert.deepEqual(loaded, ["text-ref"], "Binary media is loaded on demand, not for text replay");
  assert.deepEqual(result.content.items, items, "Decoding must not replace or compress stored items");
  assert.deepEqual(original.content.items, items);
  const events = (result.decodedMessage as AgUiDecodedMessage).accumulated;
  assert.deepEqual(events.filter((event) => event.type === EventType.TEXT_MESSAGE_START).map((event) => event.messageId),
    ["42:0", "42:2", "42:3"]);
  assert.equal(events.filter((event) => event.type === EventType.TEXT_MESSAGE_CONTENT).map((event) => event.delta).join(""),
    "BeforeLoadedAfter");
});

test("custom decoders receive binary and external Text attachment identity and metadata", async () => {
  const inputs: MessageDecoderInput[] = [];
  const reference = { storageType: "table", uri: "ref" };
  const items: MessageContentItem[] = [
    { type: "Binary", isAttachment: true, content: { reference }, metadata: { contentType: "application/octet-stream", size: 4 } },
    { type: "Text", isAttachment: true, content: { reference }, metadata: { contentType: "text/plain", custom: { key: "value" } } },
  ];
  const receiver = new AgentMessageReceiver(createChatMessage(items), new RecordingDecoder(inputs), () => {});
  await receiver.receiveHistoryWithAttachments(async () => "loaded");
  assert.deepEqual(inputs, [
    { messageId: "42", itemId: 0, data: "", metadata: undefined, type: "Binary", isAttachment: true,
      contentType: "application/octet-stream", size: 4, reference },
    { messageId: "42", itemId: 1, data: "loaded", metadata: { key: "value" }, isAttachment: true,
      contentType: "text/plain", reference },
  ]);
});

test("unreadable external Text attachments reject replay without mutating stored items", async () => {
  const items: MessageContentItem[] = [{
    type: "Text", isAttachment: true, content: { reference: { storageType: "table", uri: "missing" } },
  }];
  const receiver = createReceiver(createChatMessage(items));
  const error = new Error("Attachment read failed");
  await assert.rejects(() => receiver.receiveHistoryWithAttachments(async () => { throw error; }),
    (actual: unknown) => actual === error);
  assert.deepEqual(items[0].content, { reference: { storageType: "table", uri: "missing" } });
});

test("malformed media metadata and checkpoints for another message are explicitly rejected", () => {
  const messages: ChatMessage[] = [];
  const receiver = createReceiver(createChatMessage([]), (message) => messages.push(message));
  const { warnings } = captureWarnings(() => {
    for (const body of [
      { itemId: 0, data: "", isAttachment: "true" },
      { itemId: 0, data: "", isAttachment: true, size: -1 },
      { itemId: 0, data: "", isAttachment: true, contentType: 123 },
    ]) receiver.receiveLive({ dataType: "json", data: { operation: "MessageItem", body } } as unknown as GroupStreamMessage);
    receiver.receiveLive({ dataType: "json", data: { operation: "MessageCheckPoint", body: {
      messageId: "another", etag: "v1", conversation: { roomId: "room", topicId: "topic", conversationId: "c.room.topic" },
    } } } as unknown as GroupStreamMessage);
  });
  assert.equal(warnings.length, 4);
  assert.deepEqual(messages, []);
});

test("Agent receiver rejects an item ID beyond the storage-derived bound without retaining its content", () => {
  const emitted: ChatMessage[] = [];
  const inputs: MessageDecoderInput[] = [];
  const receiver = new AgentMessageReceiver(createChatMessage([]), new RecordingDecoder(inputs), (message) => emitted.push(message));
  const { warnings } = captureWarnings(() => {
    assert.equal(receiver.receiveLive(createLiveItem(65536, "out of range", {})), false);
  });
  assert.equal(warnings.length, 1);
  assert.equal(inputs.length, 0);
  assert.equal(emitted.length, 0);
  receiver.receiveLive({
    groupName: "room", fromUserId: "agent", dataType: "json",
    stream: { streamId: "stream", streamSequenceId: 2 },
    data: { operation: "MessageItem", body: { itemId: 0, data: "", isAttachment: true, contentType: "image/png" } },
  });
  assert.equal(emitted.at(-1)?.content.items?.length, 1, "An invalid index must not pollute receiver state");
});

test("Agent receiver accepts the largest bounded index and preserves dense item positions", () => {
  const emitted: ChatMessage[] = [];
  const receiver = createReceiver(createChatMessage([]), (message) => emitted.push(message));
  assert.equal(receiver.receiveLive(createLiveItem(65535, "last", {
    [eventTypeTag]: "text_message", [streamingStatusTag]: "completed",
  })), true);
  const content = emitted.at(-1)?.content.items;
  assert.equal(content?.length, 65536);
  assert.deepEqual(content?.[0], {});
  assert.deepEqual(content?.[65534], {});
  assert.equal(content?.[65535].content?.text, "last");
  assert.equal(receiver.receiveLive(createLiveItem(0, "first", {
    [eventTypeTag]: "text_message", [streamingStatusTag]: "completed",
  })), true);
  assert.equal(emitted.at(-1)?.content.items?.[0].content?.text, "first");
  assert.equal(emitted.at(-1)?.content.items?.[65535].content?.text, "last");
});

test("Agent receiver rejects unsafe and invalid-array-length item IDs before decoding", () => {
  const inputs: MessageDecoderInput[] = [];
  const receiver = new AgentMessageReceiver(createChatMessage([]), new RecordingDecoder(inputs), () => {
    assert.fail("Invalid indexes must not emit messages");
  });
  const { warnings } = captureWarnings(() => {
    for (const itemId of [2 ** 32, Number.MAX_SAFE_INTEGER, Number.MAX_SAFE_INTEGER + 1, -1, 0.5, Infinity, NaN]) {
      assert.equal(receiver.receiveLive(createLiveItem(itemId, "invalid", {})), false);
    }
  });
  assert.equal(warnings.length, 7);
  assert.equal(inputs.length, 0);
});

test("oversized Agent history is rejected before attachment reads or decoder state can seed dense live arrays", async () => {
  const inputs: MessageDecoderInput[] = [];
  const item: MessageContentItem = {
    type: "Text", isAttachment: true,
    content: { reference: { storageType: "table", uri: "reference" } },
  };
  const message = createChatMessage(Array<MessageContentItem>(65537).fill(item));
  const receiver = new AgentMessageReceiver(message, new RecordingDecoder(inputs), () => {});
  assert.throws(() => receiver.receiveHistory(), /65536-item recovery limit/);
  let loaded = false;
  await assert.rejects(() => receiver.resumeHistoryWithAttachments(async () => {
    loaded = true;
    return "must not read";
  }), /65536-item recovery limit/);
  assert.equal(loaded, false);
  assert.equal(inputs.length, 0);
});

test("AG-UI codec logs and ignores unknown event types while decoding known items", () => {
  const message = createChatMessage([
    createTextItem("ignored", { [eventTypeTag]: "FUTURE_EVENT" }),
    createTextItem("hello", {
      [eventTypeTag]: "text_message",
      [streamingStatusTag]: "completed",
    }),
  ]);
  const receiver = createReceiver(message);

  const { result, warnings } = captureWarnings(() => receiver.receiveHistory());
  const decoded = result.decodedMessage as AgUiDecodedMessage;

  assert.deepEqual(decoded.accumulated, [
    { type: EventType.TEXT_MESSAGE_START, messageId: "42:1", role: "assistant" },
    { type: EventType.TEXT_MESSAGE_CONTENT, messageId: "42:1", delta: "hello" },
    { type: EventType.TEXT_MESSAGE_END, messageId: "42:1" },
  ]);
  assert.ok(warnings.some((warning) => warning.includes("unknown event type 'FUTURE_EVENT'")));
});

test("AG-UI codec logs and ignores unknown metadata without rejecting known items", () => {
  const message = createChatMessage([
    createTextItem("ignored", {
      [eventTypeTag]: "text_message",
      [streamingStatusTag]: "future-status",
    }),
    createTextItem("accepted", {
      [eventTypeTag]: "text_message",
      [streamingStatusTag]: "completed",
      "ag-ui.future-tag": "future-value",
    }),
  ]);
  const receiver = createReceiver(message);

  const { result, warnings } = captureWarnings(() => receiver.receiveHistory());
  const decoded = result.decodedMessage as AgUiDecodedMessage;

  assert.deepEqual(decoded.accumulated, [
    { type: EventType.TEXT_MESSAGE_START, messageId: "42:1", role: "assistant" },
    { type: EventType.TEXT_MESSAGE_CONTENT, messageId: "42:1", delta: "accepted" },
    { type: EventType.TEXT_MESSAGE_END, messageId: "42:1" },
  ]);
  assert.ok(warnings.some((warning) => warning.includes("future-status")));
  assert.ok(warnings.some((warning) => warning.includes("unknown AG-UI metadata tag 'ag-ui.future-tag'")));
});

test("AG-UI codec logs unknown metadata whenever it is received", () => {
  const receiver = createReceiver();
  const metadata = {
    [eventTypeTag]: "text_message",
    [streamingStatusTag]: "streaming",
    "ag-ui.future-tag": "future-value",
  };

  const { warnings } = captureWarnings(() => {
    receiver.receiveLive(createLiveItem(0, "hello", metadata));
    receiver.receiveLive(createLiveItem(0, " world", {
      ...metadata,
      [streamingStatusTag]: "completed",
    }));
  });

  assert.equal(
    warnings.filter((warning) => warning.includes("unknown AG-UI metadata tag 'ag-ui.future-tag'")).length,
    2,
  );
});

test("AG-UI codec emits the outer reasoning lifecycle around a reasoning message", () => {
  const deltas: AGUIEvent[] = [];
  const accumulated: Array<readonly AGUIEvent[]> = [];
  const receiver = createReceiver(createChatMessage([]), (message) => {
    const decoded = message.decodedMessage as AgUiDecodedMessage;
    const delta = decoded.delta;
    if (delta) {
      deltas.push(delta);
      accumulated.push(decoded.accumulated);
    }
  });

  receiver.receiveLive(createLiveItem(0, "thinking", {
    [eventTypeTag]: "reasoning_message",
    [streamingStatusTag]: "completed",
  }));

  assert.deepEqual(deltas.map((event) => event.type), [
    EventType.REASONING_START,
    EventType.REASONING_MESSAGE_START,
    EventType.REASONING_MESSAGE_CONTENT,
    EventType.REASONING_MESSAGE_END,
    EventType.REASONING_END,
  ]);
  assert.ok(deltas.every((event) => "messageId" in event && event.messageId === "42:0"));
  assert.deepEqual(accumulated.at(-1), deltas);
  assert.deepEqual(accumulated.map((events) => events.length), [1, 2, 3, 4, 5]);
});

test("AG-UI codec combines live deltas in the accumulated event stream", () => {
  const emissions: AgUiDecodedMessage[] = [];
  const receiver = createReceiver(createChatMessage([]), (message) => {
    emissions.push(message.decodedMessage as AgUiDecodedMessage);
  });
  const metadata = {
    [eventTypeTag]: "text_message",
    [streamingStatusTag]: "streaming",
  };

  receiver.receiveLive(createLiveItem(0, "hel", metadata));
  receiver.receiveLive(createLiveItem(0, "lo", {
    ...metadata,
    [streamingStatusTag]: "completed",
  }));

  const contentEmissions = emissions.filter(
    (decoded) => decoded.delta?.type === EventType.TEXT_MESSAGE_CONTENT,
  );
  assert.deepEqual(contentEmissions.map((decoded) => decoded.delta), [
    { type: EventType.TEXT_MESSAGE_CONTENT, messageId: "42:0", delta: "hel" },
    { type: EventType.TEXT_MESSAGE_CONTENT, messageId: "42:0", delta: "lo" },
  ]);
  assert.deepEqual(emissions.at(-1)?.accumulated, [
    { type: EventType.TEXT_MESSAGE_START, messageId: "42:0", role: "assistant" },
    { type: EventType.TEXT_MESSAGE_CONTENT, messageId: "42:0", delta: "hello" },
    { type: EventType.TEXT_MESSAGE_END, messageId: "42:0" },
  ]);
  assert.deepEqual(contentEmissions[0]?.accumulated[1], {
    type: EventType.TEXT_MESSAGE_CONTENT,
    messageId: "42:0",
    delta: "hel",
  });
});

test("AG-UI codec combines tool-call and reasoning deltas in accumulation", () => {
  const emissions: AgUiDecodedMessage[] = [];
  const receiver = createReceiver(createChatMessage([]), (message) => {
    emissions.push(message.decodedMessage as AgUiDecodedMessage);
  });
  const toolMetadata = {
    [eventTypeTag]: "tool_call",
    [toolCallNameTag]: "search",
    [streamingStatusTag]: "streaming",
  };
  const reasoningMetadata = {
    [eventTypeTag]: "reasoning_message",
    [streamingStatusTag]: "streaming",
  };

  receiver.receiveLive(createLiveItem(0, '{"query":', toolMetadata));
  receiver.receiveLive(createLiveItem(1, "think", reasoningMetadata));
  receiver.receiveLive(createLiveItem(0, '"azure"}', {
    ...toolMetadata,
    [streamingStatusTag]: "completed",
  }));
  receiver.receiveLive(createLiveItem(1, "ing", {
    ...reasoningMetadata,
    [streamingStatusTag]: "completed",
  }));

  const accumulated = emissions.at(-1)?.accumulated ?? [];
  assert.deepEqual(
    accumulated.find((event) => event.type === EventType.TOOL_CALL_ARGS),
    { type: EventType.TOOL_CALL_ARGS, toolCallId: "42:0", delta: '{"query":"azure"}' },
  );
  assert.deepEqual(
    accumulated.find((event) => event.type === EventType.REASONING_MESSAGE_CONTENT),
    { type: EventType.REASONING_MESSAGE_CONTENT, messageId: "42:1", delta: "thinking" },
  );
  assert.ok(accumulated.every((event) => EventSchemas.safeParse(event).success));
});

test("AG-UI codec accumulates a replayable event stream for history", () => {
  const message = createChatMessage([
    createTextItem(JSON.stringify({
      type: EventType.RUN_STARTED,
      threadId: "thread-1",
      runId: "run-1",
    }), { [eventTypeTag]: EventType.RUN_STARTED }),
    createTextItem("hello", {
      [eventTypeTag]: "text_message",
      [streamingStatusTag]: "completed",
    }),
    createTextItem('{"query":"azure"}', {
      [eventTypeTag]: "tool_call",
      [toolCallNameTag]: "search",
      [streamingStatusTag]: "completed",
    }),
    createTextItem("thinking", {
      [eventTypeTag]: "reasoning_message",
      [streamingStatusTag]: "completed",
    }),
    createTextItem(JSON.stringify({
      type: EventType.RUN_FINISHED,
      threadId: "thread-1",
      runId: "run-1",
    }), { [eventTypeTag]: EventType.RUN_FINISHED }),
  ]);
  const receiver = createReceiver(message);

  const decoded = receiver.receiveHistory().decodedMessage as AgUiDecodedMessage;

  assert.equal(decoded.delta, undefined);
  assert.deepEqual(decoded.accumulated.map((event) => event.type), [
    EventType.RUN_STARTED,
    EventType.TEXT_MESSAGE_START,
    EventType.TEXT_MESSAGE_CONTENT,
    EventType.TEXT_MESSAGE_END,
    EventType.TOOL_CALL_START,
    EventType.TOOL_CALL_ARGS,
    EventType.TOOL_CALL_END,
    EventType.REASONING_START,
    EventType.REASONING_MESSAGE_START,
    EventType.REASONING_MESSAGE_CONTENT,
    EventType.REASONING_MESSAGE_END,
    EventType.REASONING_END,
    EventType.RUN_FINISHED,
  ]);
  assert.ok(decoded.accumulated.every((event) => EventSchemas.safeParse(event).success));
});

function createChatMessage(
  items: MessageContentItem[],
  codecKind: string = agUiCodecKind,
): ChatMessage {
  return {
    messageId: "42",
    messageBodyType: "ContentItems",
    content: { items },
    metadata: { codecKind },
  };
}

function createFakeConnection(): any {
  return {
    start: () => {},
    stop: () => {},
    on: () => {},
    onGroupStream: () => {},
  };
}

function getReceiverFactory(client: ChatClient): ReceiverFactory {
  return (client as unknown as { _receiverFactory: ReceiverFactory })._receiverFactory;
}

function createReceiver(
  message: ChatMessage = createChatMessage([]),
  emit: EmitChatMessage = () => {},
): AgentMessageReceiver {
  return new AgentMessageReceiver(
    message,
    new AgUiMessageDecoder(message.messageId),
    emit,
  );
}

class RecordingDecoder implements MessageDecoder {
  public constructor(
    private readonly _inputs: MessageDecoderInput[],
    public readonly codecKind: string = agUiCodecKind,
  ) {}

  public decode(item: MessageDecoderInput): readonly DecodedMessage[] {
    this._inputs.push(item);
    return [];
  }
}

class RecordingCodec implements MessageCodec {
  public readonly messageIds: string[] = [];

  public constructor(public readonly codecKind: string) {}

  public createDecoder(messageId: string): MessageDecoder {
    this.messageIds.push(messageId);
    return new RecordingDecoder([], this.codecKind);
  }
}

function createTextItem(
  text: string,
  custom: Record<string, string>,
): MessageContentItem {
  return {
    type: "Text",
    content: { text },
    metadata: { custom },
  };
}

function createLiveItem(
  itemId: number,
  data: string,
  metadata: Record<string, string>,
): GroupStreamMessage {
  return {
    dataType: "json",
    data: { operation: "MessageItem", body: { itemId, data, metadata } },
  } as unknown as GroupStreamMessage;
}

function captureWarnings<T>(action: () => T): { result: T; warnings: string[] } {
  const mutableLogger = logger as unknown as { warning: (...args: unknown[]) => void };
  const originalWarning = mutableLogger.warning;
  const warnings: string[] = [];
  mutableLogger.warning = (...args: unknown[]) => {
    warnings.push(args.map(String).join(" "));
  };
  try {
    return { result: action(), warnings };
  } finally {
    mutableLogger.warning = originalWarning;
  }
}
