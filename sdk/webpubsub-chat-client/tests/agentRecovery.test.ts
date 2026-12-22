import assert from "node:assert/strict";
import { test } from "node:test";
import type { GroupStream, GroupStreamMessage } from "@azure/web-pubsub-client";
import { AgentStreamRecovery, discardGroupStream } from "../src/agentStreamRecovery.js";
import { AgentMessageReceiver, type AgentMessageCheckpoint } from "../src/agentMessageReceiver.js";
import { AgUiMessageDecoder, type AgUiDecodedMessage } from "../src/agUiCodec.js";
import type { ChatMessage } from "../src/events.js";
import { logger } from "../src/logger.js";

class Deferred<T> {
  public readonly promise: Promise<T>;
  public resolve!: (value: T) => void;
  public reject!: (error: Error) => void;
  public constructor() {
    this.promise = new Promise((resolve, reject) => { this.resolve = resolve; this.reject = reject; });
  }
}

class Stream implements GroupStream {
  public readonly groupName = "room";
  public readonly streamId = "stream";
  public readonly abortSignal = new AbortController().signal;
  public finished = false;
  private readonly queue: Array<GroupStreamMessage | null | Error> = [];
  private next?: (frame: GroupStreamMessage | null | Error) => void;

  public get queuedFrameCount(): number {
    return this.queue.length;
  }

  public push(frame: GroupStreamMessage | null | Error): void {
    if (this.next) {
      const next = this.next;
      this.next = undefined;
      next(frame);
    } else this.queue.push(frame);
  }

  public async *[Symbol.asyncIterator](): AsyncGenerator<GroupStreamMessage> {
    while (true) {
      const frame = this.queue.length ? this.queue.shift()! : await new Promise<GroupStreamMessage | null | Error>((resolve) => {
        this.next = resolve;
      });
      if (frame instanceof Error) {
        this.finished = true;
        throw frame;
      }
      if (frame === null) {
        this.finished = true;
        return;
      }
      yield frame;
    }
  }
}

const conversation = { roomId: "room", topicId: "topic", conversationId: "c.room.topic" };
const streaming = { "ag-ui.eventType": "text_message", "x-ms-agent-streaming-status": "streaming" };
const completed = { ...streaming, "x-ms-agent-streaming-status": "completed" };
const tick = () => new Promise<void>((resolve) => setImmediate(resolve));
function frame(sequence: number, data: GroupStreamMessage["data"]): GroupStreamMessage {
  return {
    groupName: "room", fromUserId: "agent", dataType: "json", data,
    stream: { streamId: "stream", streamSequenceId: sequence },
  };
}
const item = (sequence: number, data: string, metadata = streaming) =>
  frame(sequence, { operation: "MessageItem", body: { itemId: 0, data, metadata } });
const checkpoint = (sequence: number, etag = "v1", messageId = "42") =>
  frame(sequence, { operation: "MessageCheckPoint", body: { conversation, messageId, etag } });
function snapshot(text = "hel", etag = "v1", final = false): ChatMessage {
  return {
    messageId: "42", etag, ...(final ? {} : { streamId: "stream" }),
    metadata: { codecKind: "ag-ui-codec-v1" },
    content: { items: [{ type: "Text", isAttachment: false, content: { text },
      metadata: { custom: final ? completed : streaming } }] },
  };
}

function harness(initial?: ChatMessage) {
  const stream = new Stream();
  const controller = new AbortController();
  const messages: ChatMessage[] = [];
  const checkpoints: AgentMessageCheckpoint[] = [];
  const reads: Array<{ checkpoint: AgentMessageCheckpoint; signal: AbortSignal; result: Deferred<ChatMessage> }> = [];
  const textReads: string[] = [];
  const receiver = (message: ChatMessage) => new AgentMessageReceiver(
    message, new AgUiMessageDecoder(message.messageId),
    (value) => messages.push(value), (value) => { checkpoints.push(value); },
  );
  const recovery = new AgentStreamRecovery(stream, initial ? receiver(initial) : undefined, {
    signal: controller.signal,
    conversation,
    loadSnapshot: async (cp, signal) => {
      const result = new Deferred<ChatMessage>();
      reads.push({ checkpoint: cp, signal, result });
      return result.promise;
    },
    loadText: async (_cp, reference) => { textReads.push(reference.uri); return "prefix"; },
    createReceiver: (message) => receiver(message),
    emit: (message) => messages.push(message),
    checkpoint: (cp) => { checkpoints.push(cp); },
  });
  const run = recovery.run();
  return { stream, controller, messages, checkpoints, reads, textReads, recovery, run };
}

test("mid-stream recovery ignores pre-checkpoint text and replays only post-checkpoint deltas onto the snapshot", async () => {
  const h = harness();
  h.stream.push(item(7, "already persisted"));
  h.stream.push(checkpoint(8));
  await tick();
  assert.equal(h.reads.length, 1);
  h.stream.push(item(9, "lo"));
  h.stream.push(checkpoint(10)); // Repeated checkpoint is not another baseline or delta.
  await tick();
  assert.equal(h.reads.length, 1);
  assert.equal(h.messages.length, 0);
  h.reads[0].result.resolve(snapshot());
  await tick();
  h.stream.push(item(11, "", completed));
  h.stream.push(frame(12, { operation: "Close", body: { code: "Success", message: "" } }));
  h.stream.push(null);
  await h.run;
  assert.equal(h.messages[0].content.items?.[0].content?.text, "hel");
  assert.equal(h.messages.at(-1)?.content.items?.[0].content?.text, "hello");
  const decoded = h.messages.at(-1)?.decodedMessage as AgUiDecodedMessage;
  assert.equal(decoded.accumulated.filter((event) => event.type === "TEXT_MESSAGE_START").length, 1);
  assert.equal(decoded.accumulated.filter((event) => event.type === "TEXT_MESSAGE_END").length, 1);
  assert.equal(decoded.accumulated.filter((event) => event.type === "TEXT_MESSAGE_CONTENT")
    .map((event) => event.delta).join(""), "hello");
});

for (const reason of ["version-mismatch", "read-failure", "gap-during-read"] as const) {
  test(`recovery waits for a new checkpoint after ${reason}`, async () => {
    const h = harness();
    h.stream.push(checkpoint(5));
    await tick();
    h.stream.push(item(reason === "gap-during-read" ? 7 : 6, "discard"));
    await tick();
    if (reason === "read-failure") h.reads[0].result.reject(new Error("History unavailable"));
    else h.reads[0].result.resolve(snapshot("not a baseline", "newer-etag"));
    await tick();
    assert.equal(h.messages.length, 0);
    h.stream.push(checkpoint(8, "v2"));
    await tick();
    assert.equal(h.reads.length, 2);
    h.stream.push(item(9, "+tail"));
    await tick();
    h.reads[1].result.resolve(snapshot("new", "v2"));
    await tick();
    h.stream.push(null);
    await h.run;
    assert.equal(h.messages.at(-1)?.content.items?.[0].content?.text, "new+tail");
  });
}

test("a gap in an announced live stream triggers checkpoint recovery and duplicate sequences are ignored", async () => {
  const h = harness({ ...snapshot(""), content: { items: [] } });
  h.stream.push(item(1, "before"));
  h.stream.push(item(3, "missing prefix"));
  h.stream.push(checkpoint(4));
  await tick();
  h.reads[0].result.resolve(snapshot("recovered"));
  await tick();
  h.stream.push(item(5, "tail"));
  h.stream.push(item(5, "tail"));
  h.stream.push(null);
  await h.run;
  assert.equal(h.messages.at(-1)?.content.items?.[0].content?.text, "recoveredtail");
});

test("a newer checkpoint supersedes an in-flight read and late old results cannot replace it", async () => {
  const h = harness();
  h.stream.push(checkpoint(3));
  await tick();
  h.stream.push(item(4, "old buffer"));
  h.stream.push(checkpoint(5, "v2"));
  await tick();
  assert.equal(h.reads[0].signal.aborted, true);
  h.reads[1].result.resolve(snapshot("latest", "v2"));
  await tick();
  h.reads[0].result.resolve(snapshot("stale"));
  await tick();
  h.stream.push(item(6, "tail"));
  h.stream.push(null);
  await h.run;
  assert.equal(h.messages[0].content.items?.[0].content?.text, "latest");
  assert.equal(h.messages.at(-1)?.content.items?.[0].content?.text, "latesttail");
});

test("a final snapshot wins despite an etag mismatch and buffered deltas are not appended to it", async () => {
  const h = harness();
  h.stream.push(checkpoint(5));
  await tick();
  h.stream.push(item(6, "do not duplicate"));
  await tick();
  h.reads[0].result.resolve(snapshot("final", "final-version", true));
  await tick();
  h.stream.push(item(7, "also ignore"));
  h.stream.push(null);
  await h.run;
  assert.equal(h.messages.length, 1);
  assert.equal(h.messages[0].content.items?.[0].content?.text, "final");
  assert.equal(h.messages[0].etag, "final-version");
});

test("recovery seeds external Text and preserves completed binary/reference items when appending live text", async () => {
  const h = harness();
  const reference = { storageType: "table", uri: "image-ref" };
  const base = snapshot();
  base.content.items = [
    { type: "Text", content: { reference: { storageType: "table", uri: "text-ref" } },
      isAttachment: true, metadata: { custom: completed } },
    { type: "Binary", content: { reference }, isAttachment: true,
      metadata: { contentType: "image/png", size: 68 } },
    { type: "Text", content: { text: "start" }, isAttachment: false, metadata: { custom: streaming } },
  ];
  h.stream.push(checkpoint(3));
  await tick();
  h.reads[0].result.resolve(base);
  await tick();
  h.stream.push(frame(4, { operation: "MessageItem", body: { itemId: 2, data: "end", metadata: completed } }));
  h.stream.push(null);
  await h.run;
  assert.deepEqual(h.textReads, ["text-ref"]);
  const content = h.messages.at(-1)?.content.items;
  assert.deepEqual(content?.slice(0, 2), base.content.items.slice(0, 2));
  assert.equal(content?.[2].content?.text, "startend");
});

test("cancellation invalidates pending reads and ignores their eventual result", async () => {
  const h = harness();
  h.stream.push(checkpoint(5));
  await tick();
  h.controller.abort();
  assert.equal(h.reads[0].signal.aborted, true);
  h.reads[0].result.resolve(snapshot());
  await tick();
  h.stream.push(null);
  await h.run;
  assert.deepEqual(h.messages, []);
  assert.deepEqual(h.checkpoints, []);
});

for (const cancellation of ["abort", "delete"] as const) {
  test(`${cancellation} completes recovery cleanup immediately but keeps draining unread transport frames`, async () => {
    const h = harness({ ...snapshot(""), content: { items: [] } });
    h.stream.push(item(1, "before cancellation"));
    await tick();
    const messageCount = h.messages.length;
    try {
      if (cancellation === "abort") h.controller.abort();
      else assert.equal(h.recovery.deleteMessage(conversation, "42"), true);
      await h.run;
      for (let batch = 0; batch < 3; batch++) {
        h.stream.push(checkpoint(2 + batch * 101));
        for (let index = 0; index < 100; index++) {
          h.stream.push(item(3 + batch * 101 + index, "discard"));
        }
        await tick();
        assert.equal(h.stream.queuedFrameCount, 0, "Cancellation must not leave the transport buffering unread frames");
      }
      assert.equal(h.messages.length, messageCount);
      assert.equal(h.checkpoints.length, 0);
      assert.equal(h.reads.length, 0);
    } finally {
      h.stream.push(null);
      await tick();
      assert.equal(h.stream.finished, true, "Discard reader stops when the transport ends");
    }
  });
}

test("cancellation during the final snapshot read does not wait for an uncooperative read to settle", { timeout: 1000 }, async () => {
  const h = harness();
  h.stream.push(checkpoint(5));
  h.stream.push(null);
  await tick();
  assert.equal(h.reads.length, 1);
  h.controller.abort();
  await h.run;
  assert.equal(h.reads[0].signal.aborted, true);
  h.reads[0].result.resolve(snapshot("late"));
  await tick();
  assert.equal(h.messages.length, 0);
});

test("protocol Close hands unread frames to a discard reader without waiting for transport completion", async () => {
  const h = harness();
  h.stream.push(frame(5, { operation: "Close", body: { code: "Success", message: "" } }));
  await h.run;
  try {
    h.stream.push(checkpoint(6));
    h.stream.push(item(7, "discard"));
    await tick();
    assert.equal(h.stream.queuedFrameCount, 0);
    assert.equal(h.reads.length, 0);
    assert.equal(h.messages.length, 0);
  } finally {
    h.stream.push(null);
    await tick();
    assert.equal(h.stream.finished, true);
  }
});

test("discard reader reuses the outstanding next call and reports terminal transport errors", async (t) => {
  const stream = new Stream();
  const iterator = stream[Symbol.asyncIterator]();
  const pending = iterator.next();
  const warnings: string[] = [];
  t.mock.method(logger, "warning", (...args: unknown[]) => { warnings.push(args.map(String).join(" ")); });
  const drained = discardGroupStream(stream, iterator, pending);
  stream.push(item(1, "first pending read"));
  stream.push(item(2, "subsequent read"));
  stream.push(new Error("Transport drain failure"));
  await drained;
  assert.equal(stream.queuedFrameCount, 0);
  assert.equal(stream.finished, true);
  assert.equal(warnings.length, 1);
  assert.match(warnings[0], /Transport drain failure/);
});

test("a discarded stream's pending read rejection is handled after cancellation has completed", async (t) => {
  const h = harness();
  const warnings: string[] = [];
  t.mock.method(logger, "warning", (...args: unknown[]) => { warnings.push(args.map(String).join(" ")); });
  h.controller.abort();
  await h.run;
  h.stream.push(new Error("Transport failed after cancellation"));
  await tick();
  assert.equal(h.stream.finished, true);
  assert.equal(warnings.length, 1);
  assert.match(warnings[0], /Transport failed after cancellation/);
  assert.equal(h.messages.length, 0);
});

test("Close and transport end before a checkpoint do not request history or emit partial text", async () => {
  for (const close of [true, false]) {
    const h = harness();
    h.stream.push(item(6, "partial"));
    if (close) {
      h.stream.push(frame(7, { operation: "Close", body: { code: "Success", message: "" } }));
      h.stream.push(checkpoint(8));
    }
    h.stream.push(null);
    await h.run;
    assert.deepEqual(h.reads, []);
    assert.deepEqual(h.messages, []);
  }
});

test("deletion before an unannounced stream's first checkpoint prevents recovery of that message", async () => {
  const h = harness();
  h.stream.push(item(5, "partial"));
  await tick();
  h.recovery.deleteMessage(conversation, "42");
  h.stream.push(checkpoint(6));
  h.stream.push(item(7, "must not recover"));
  h.stream.push(null);
  await h.run;
  assert.deepEqual(h.reads, []);
  assert.deepEqual(h.messages, []);
});

test("an unannounced stream is not discarded for deletion in another conversation", async () => {
  const h = harness();
  h.recovery.deleteMessage({ roomId: "room", topicId: "other", conversationId: "c.room.other" }, "42");
  h.stream.push(checkpoint(5));
  await tick();
  h.reads[0].result.resolve(snapshot("keep"));
  await tick();
  h.stream.push(item(6, "tail"));
  h.stream.push(null);
  await h.run;
  assert.equal(h.messages.at(-1)?.content.items?.[0].content?.text, "keeptail");
});

test("normal stream end lets an already started snapshot read finish and replay buffered data", async () => {
  const h = harness();
  h.stream.push(checkpoint(5));
  await tick();
  h.stream.push(item(6, "tail"));
  h.stream.push(frame(7, { operation: "Close", body: { code: "Success", message: "" } }));
  h.stream.push(null);
  await tick();
  h.reads[0].result.resolve(snapshot("head"));
  await h.run;
  assert.equal(h.messages.at(-1)?.content.items?.[0].content?.text, "headtail");
});

test("idle repeated checkpoints on an announced stream never reload or replay message content", async () => {
  const h = harness({ ...snapshot(""), content: { items: [] } });
  h.stream.push(checkpoint(1));
  h.stream.push(checkpoint(2));
  h.stream.push(item(3, "first", completed));
  h.stream.push(checkpoint(4, "v2"));
  h.stream.push(checkpoint(5, "v2"));
  h.stream.push(null);
  await h.run;
  assert.equal(h.reads.length, 0);
  assert.equal(h.checkpoints.length, 4);
  assert.equal(h.messages.at(-1)?.content.items?.[0].content?.text, "first");
});

for (const count of [1024, 1025]) {
  test(`recovery buffer safely handles ${count} queued frames at the 1024-frame boundary`, async () => {
    const h = harness();
    h.stream.push(checkpoint(5));
    await tick();
    for (let index = 0; index < count; index++) h.stream.push(item(6 + index, "x"));
    await tick();
    h.reads[0].result.resolve(snapshot("base"));
    await tick();
    if (count === 1024) {
      assert.equal(h.messages.at(-1)?.content.items?.[0].content?.text, `base${"x".repeat(count)}`);
    } else {
      assert.equal(h.reads[0].signal.aborted, true);
      assert.equal(h.messages.length, 0);
      h.stream.push(checkpoint(6 + count, "v2"));
      await tick();
      h.reads[1].result.resolve(snapshot("recovered", "v2"));
      await tick();
      assert.equal(h.messages.at(-1)?.content.items?.[0].content?.text, "recovered");
    }
    h.stream.push(null);
    await h.run;
  });
}

test("a buffered decoder failure is not treated as a healthy baseline", async () => {
  const h = harness();
  h.stream.push(checkpoint(5));
  await tick();
  h.stream.push(item(6, "invalid append to a completed item"));
  await tick();
  const base = snapshot();
  base.content.items![0].metadata = { custom: completed };
  h.reads[0].result.resolve(base);
  await tick();
  h.stream.push(checkpoint(7, "v2"));
  await tick();
  assert.equal(h.reads.length, 2, "A new checkpoint must retry rather than reuse the broken decoder");
  h.reads[1].result.resolve(snapshot("recovered", "v2"));
  await tick();
  h.stream.push(null);
  await h.run;
  assert.equal(h.messages.at(-1)?.content.items?.[0].content?.text, "recovered");
});

for (const extraCharacters of [0, 1]) {
  test(`recovery enforces the 4 MiB serialized UTF-16 boundary with ${extraCharacters} extra characters`, async () => {
    const h = harness();
    const overhead = JSON.stringify(item(6, "").data).length;
    const textLength = 2 * 1024 * 1024 - overhead + extraCharacters;
    h.stream.push(checkpoint(5));
    await tick();
    h.stream.push(item(6, "x".repeat(textLength)));
    await tick();
    h.reads[0].result.resolve(snapshot("base"));
    await tick();
    if (extraCharacters === 0) {
      assert.equal(h.messages.at(-1)?.content.items?.[0].content?.text?.length, 4 + textLength);
    } else {
      assert.equal(h.reads[0].signal.aborted, true);
      assert.equal(h.messages.length, 0);
    }
    h.stream.push(null);
    await h.run;
  });
}
