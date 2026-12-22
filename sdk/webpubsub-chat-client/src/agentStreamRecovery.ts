import type { GroupStream, GroupStreamMessage } from "@azure/web-pubsub-client";
import { readAgentCheckpoint, type AgentMessageCheckpoint, type AgentMessageReceiver } from "./agentMessageReceiver.js";
import type { ChatMessage } from "./events.js";
import type { ChatConversation, ContentItemReference } from "./models.js";
import { logger } from "./logger.js";

interface RecoveryAttempt {
  checkpoint: AgentMessageCheckpoint;
  controller: AbortController;
  frames: GroupStreamMessage[];
  bytes: number;
  done: Promise<void>;
}

interface RecoveryOptions {
  signal: AbortSignal;
  conversation?: ChatConversation;
  loadSnapshot(checkpoint: AgentMessageCheckpoint, signal: AbortSignal): Promise<ChatMessage>;
  loadText(checkpoint: AgentMessageCheckpoint, reference: ContentItemReference, signal: AbortSignal): Promise<string>;
  createReceiver(message: ChatMessage, checkpoint: AgentMessageCheckpoint): AgentMessageReceiver | undefined;
  emit(message: ChatMessage, checkpoint: AgentMessageCheckpoint): void;
  checkpoint(checkpoint: AgentMessageCheckpoint): void;
}

/** Reconciles a persisted checkpoint with only the contiguous frames that follow it. */
export class AgentStreamRecovery {
  private _receiver?: AgentMessageReceiver;
  private _attempt?: RecoveryAttempt;
  private _lastSequence?: number;
  private _identity?: AgentMessageCheckpoint;
  private _ended = false;
  private _cancel?: () => void;
  private readonly _deletedMessages: Array<{ conversation: ChatConversation; messageId: string }> = [];

  public constructor(
    private readonly _stream: GroupStream,
    receiver: AgentMessageReceiver | undefined,
    private readonly _options: RecoveryOptions,
  ) {
    this._receiver = receiver;
  }

  public deleteMessage(conversation: ChatConversation, messageId: string): boolean {
    if (conversation.roomId !== this._stream.groupName) return false;
    const identity = this._identity ?? (this._receiver && this._options.conversation
      ? { messageId: this._receiver.messageId, conversation: this._options.conversation } : undefined);
    if (identity) {
      if (identity.messageId === messageId && sameConversation(identity.conversation, conversation)) {
        this._ended = true;
        this._receiver = undefined;
        this._cancel?.();
        return true;
      }
    } else {
      // An unannounced stream cannot be matched until its first checkpoint.
      if (!this._deletedMessages.some((item) => item.messageId === messageId
        && sameConversation(item.conversation, conversation))) {
        this._deletedMessages.push({ conversation, messageId });
      }
    }
    return false;
  }

  public async run(): Promise<void> {
    const canceledResult: IteratorResult<GroupStreamMessage> = { done: true, value: undefined };
    let finish!: (result: IteratorResult<GroupStreamMessage>) => void;
    const canceled = new Promise<IteratorResult<GroupStreamMessage>>((resolve) => { finish = resolve; });
    let cancelRead: (() => void) | undefined;
    let cancellationRequested = false;
    const cancel = () => {
      cancellationRequested = true;
      this._discardAttempt();
      finish(canceledResult);
      cancelRead?.();
    };
    this._cancel = cancel;
    this._options.signal.addEventListener("abort", cancel, { once: true });
    if (this._options.signal.aborted) cancel();
    const iterator = this._stream[Symbol.asyncIterator]();
    let pendingRead: Promise<IteratorResult<GroupStreamMessage>> | undefined;
    let transportEnded = false;
    try {
      while (!this._ended && !this._options.signal.aborted) {
        pendingRead = Promise.resolve(iterator.next());
        const readCanceled = new Promise<IteratorResult<GroupStreamMessage>>((resolve) => {
          cancelRead = () => resolve(canceledResult);
          if (cancellationRequested) cancelRead();
        });
        let next: IteratorResult<GroupStreamMessage>;
        try {
          next = await Promise.race([pendingRead, readCanceled]);
        } finally {
          cancelRead = undefined;
        }
        if (next === canceledResult) break;
        pendingRead = undefined;
        if (next.done) {
          transportEnded = true;
          break;
        }
        if (this._options.signal.aborted) break;
        if (this._ended) continue;
        this._receive(next.value);
        if (this._ended) break;
      }
      // A normally completed stream can still have a snapshot read in flight.
      while (this._attempt) await Promise.race([this._attempt.done, canceled]);
    } finally {
      this._ended = true;
      this._discardAttempt();
      this._receiver = undefined;
      this._options.signal.removeEventListener("abort", cancel);
      this._cancel = undefined;
      if (!transportEnded) {
        // Keep the existing pending next() as the sole reader; cleanup must not wait for stream end.
        void discardGroupStream(this._stream, iterator, pendingRead);
      }
    }
  }

  private _discardAttempt(): void {
    const attempt = this._attempt;
    this._attempt = undefined;
    attempt?.controller.abort();
  }

  private _loseBaseline(reason: string): void {
    logger.warning(`Agent stream '${this._stream.streamId}' ${reason}; waiting for a checkpoint.`);
    this._receiver = undefined;
    this._discardAttempt();
  }

  private _receive(frame: GroupStreamMessage): void {
    const sequence = frame.stream.streamSequenceId;
    if (!Number.isSafeInteger(sequence) || sequence < 1) {
      this._loseBaseline("has an invalid stream sequence");
      this._lastSequence = undefined;
      return;
    }
    if (this._lastSequence !== undefined && sequence <= this._lastSequence) return;
    if ((this._lastSequence === undefined && sequence !== 1)
      || (this._lastSequence !== undefined && sequence !== this._lastSequence + 1)) {
      this._loseBaseline("has a sequence gap");
    }
    this._lastSequence = sequence;
    const data = frame.data;
    const operation = data && typeof data === "object" && "operation" in data ? data.operation : undefined;
    if (operation === "Close") {
      this._ended = true;
      if (data && typeof data === "object" && "body" in data
        && data.body && typeof data.body === "object" && "code" in data.body
        && data.body.code !== "Success") {
        logger.warning(`Agent stream '${this._stream.streamId}' closed with code '${String(data.body.code)}'.`);
      }
      return;
    }
    const checkpoint = readAgentCheckpoint(frame);
    if (checkpoint) {
      if (checkpoint.conversation.roomId !== this._stream.groupName) {
        logger.warning(`Ignoring a checkpoint for another room on stream '${this._stream.streamId}'.`);
        return;
      }
      if (this._deletedMessages.some((item) => item.messageId === checkpoint.messageId
        && sameConversation(item.conversation, checkpoint.conversation))) {
        this._ended = true;
        this._cancel?.();
        return;
      }
      if (this._identity && (checkpoint.messageId !== this._identity.messageId
        || checkpoint.conversation.conversationId !== this._identity.conversation.conversationId)) {
        logger.warning(`Ignoring a checkpoint with mismatched identity on stream '${this._stream.streamId}'.`);
        return;
      }

      if (this._receiver && checkpoint.messageId !== this._receiver.messageId) {
        logger.warning(`Ignoring a checkpoint for another message on stream '${this._stream.streamId}'.`);
        return;
      }
      if (this._receiver) {
        if (this._receiver.receiveLive(frame)) this._identity = checkpoint;
      } else if (this._attempt?.checkpoint.etag !== checkpoint.etag) {
        this._identity = checkpoint;
        this._startRecovery(checkpoint);
      }
      return;
    }
    if (operation !== "MessageItem") {
      if (!frame.stream.endOfStream) {
        logger.warning(`Ignoring unsupported Agent stream operation '${String(operation)}'.`);
      }
      return;
    }
    if (this._receiver) {
      this._receiver.receiveLive(frame);
    } else if (this._attempt) {
      const size = JSON.stringify(frame.data).length * 2;
      if (this._attempt.frames.length >= 1024 || this._attempt.bytes + size > 4 * 1024 * 1024) {
        this._loseBaseline("exceeded its recovery buffer");
        return;
      }
      this._attempt.frames.push(frame);
      this._attempt.bytes += size;
    }
  }

  private _startRecovery(checkpoint: AgentMessageCheckpoint): void {
    this._discardAttempt();
    const attempt: RecoveryAttempt = {
      checkpoint, controller: new AbortController(), frames: [], bytes: 0, done: Promise.resolve(),
    };
    this._attempt = attempt;
    attempt.done = this._recover(attempt);
  }

  private async _recover(attempt: RecoveryAttempt): Promise<void> {
    const { checkpoint, controller } = attempt;
    const timer = setTimeout(() => controller.abort(), 30000);
    const current = () => this._attempt === attempt && !controller.signal.aborted && !this._options.signal.aborted;
    let installed = false;
    try {
      const snapshot = await this._options.loadSnapshot(checkpoint, controller.signal);
      if (!current()) return;
      if (snapshot.streamId && snapshot.streamId !== this._stream.streamId) {
        throw new Error("Persisted message belongs to a different stream.");
      }
      const final = !snapshot.streamId;
      if (!final && snapshot.etag !== checkpoint.etag) {
        logger.warning(`Agent stream '${this._stream.streamId}' snapshot etag differs from its checkpoint; waiting for a later checkpoint.`);
        return;
      }
      const receiver = this._options.createReceiver(snapshot, checkpoint);
      if (!receiver) return;
      const baseline = await receiver.resumeHistoryWithAttachments((reference) =>
        this._options.loadText(checkpoint, reference, controller.signal));
      if (!current()) return;
      this._attempt = undefined;
      this._receiver = receiver;
      installed = true;
      this._options.emit(baseline, checkpoint);
      if (this._options.signal.aborted) return;
      this._options.checkpoint(checkpoint);
      if (final) {
        this._ended = true;
        return;
      }
      for (const frame of attempt.frames) {
        if (this._options.signal.aborted) break;
        receiver.receiveLive(frame);
      }
    } catch (error) {
      if (!this._options.signal.aborted && (this._attempt === attempt || installed)) {
        this._receiver = undefined;
        logger.warning(`Failed to recover Agent stream '${this._stream.streamId}': ${error}`);
      }
    } finally {
      clearTimeout(timer);
      if (this._attempt === attempt) this._attempt = undefined;
    }
  }
}

export async function discardGroupStream(
  stream: GroupStream,
  iterator = stream[Symbol.asyncIterator](),
  pendingRead?: Promise<IteratorResult<GroupStreamMessage>>,
): Promise<void> {
  try {
    let next = await (pendingRead ?? iterator.next());
    while (!next.done) next = await iterator.next();
  } catch (error) {
    logger.warning(`Failed to drain discarded Agent stream '${stream.streamId}': ${error}`);
  }
}

export function sameConversation(left: ChatConversation, right: ChatConversation): boolean {
  if (left.conversationId && right.conversationId) return left.conversationId === right.conversationId;
  return Boolean(left.roomId && left.topicId
    && left.roomId === right.roomId && left.topicId === right.topicId);
}
