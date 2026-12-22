import type { GroupStreamMessage } from "@azure/web-pubsub-client";

import type { ChatMessage } from "./events.js";
import { logger } from "./logger.js";
import type {
  DecodedMessage,
  EmitChatMessage,
  MessageDecoder,
  MessageDecoderInput,
} from "./messageCodec.js";
import type { MessageContentItem, MessageContentItemMetadata, ChatConversation, ContentItemReference } from "./models.js";

// Each stored item occupies at least one byte of the service's 65536-byte content body.
const maxAgentItemCount = 65536;

/** One normalized agent item emitted by the receiver. */
interface AgentMessageItem extends MessageDecoderInput {
  readonly kind: "item";
}

/** One persisted-message checkpoint emitted by the writer. */
export interface AgentMessageCheckpoint {
  readonly kind: "checkpoint";
  readonly messageId: string;
  readonly etag: string;
  readonly conversation: ChatConversation;
  readonly itemIndex?: number | null;
}

type AgentMessageReceiverOutput = AgentMessageItem | AgentMessageCheckpoint;

/**
 * Normalizes live group-stream frames and historical chat messages into the
 * same per-item representation. It does not interpret codec semantics.
 */
export class AgentMessageReceiver {
  private readonly _dataByItemId = new Map<number, string>();
  private readonly _metadataByItemId = new Map<
    number,
    Readonly<Record<string, string>> | null
  >();
  private readonly _itemsByItemId = new Map<number, MessageContentItem>();
  private _current?: DecodedMessage;
  private _chatMessage: ChatMessage;

  public constructor(
    chatMessage: ChatMessage,
    private readonly _decoder: MessageDecoder,
    private readonly _emit: EmitChatMessage,
    private readonly _checkpoint?: (checkpoint: AgentMessageCheckpoint) => boolean | void,
  ) {
    this._chatMessage = chatMessage;
  }

  public get messageId(): string {
    return this._chatMessage.messageId;
  }

  public receiveLive(message: GroupStreamMessage): boolean {
    const output = readAgentLiveMessage(message, this.messageId);
    if (!output) {
      return false;
    }
    if (output.kind === "checkpoint") {
      if (this._checkpoint?.(output) === false) return false;
      this._chatMessage = { ...this._chatMessage, etag: output.etag };
      return true;
    }
    const { kind: _kind, ...item } = output;
    const previousType = this._itemsByItemId.get(item.itemId)?.type;
    if (previousType === "Text" || previousType === "Binary") item.type = previousType;
    this._receiveItem(item, true);
    return true;
  }

  public receiveHistory(): ChatMessage {
    return this._decodeHistory();
  }

  public async receiveHistoryWithAttachments(
    loadText: (reference: ContentItemReference) => Promise<string>,
  ): Promise<ChatMessage> {
    this._validateHistoryItemCount();
    const textByItemId = new Map<number, string>();
    for (const [itemId, item] of (this._chatMessage.content.items ?? []).entries()) {
      if ((item.type === undefined || item.type === "Text") && item.content?.reference) {
        textByItemId.set(itemId, await loadText(item.content.reference));
      }
    }
    return this._decodeHistory(textByItemId);
  }

  public async resumeHistoryWithAttachments(
    loadText: (reference: ContentItemReference) => Promise<string>,
  ): Promise<ChatMessage> {
    const snapshot = await this.receiveHistoryWithAttachments(loadText);
    for (const [itemId, item] of (this._chatMessage.content.items ?? []).entries()) {
      this._itemsByItemId.set(itemId, item);
    }
    return snapshot;
  }

  private _decodeHistory(textByItemId = new Map<number, string>()): ChatMessage {
    this._validateHistoryItemCount();
    const items = (this._chatMessage.content.items ?? []).flatMap((item, itemId): MessageDecoderInput[] => {
      if (item.type !== undefined && item.type !== "Text" && item.type !== "Binary") {
        logger.warning(
          `Ignoring agent history item '${itemId}' for message '${this.messageId}' with unknown content type '${String(item.type)}'.`,
        );
        return [];
      }
      if (item.content?.reference && item.type !== "Binary" && !textByItemId.has(itemId)) {
        logger.warning(`Agent history attachment '${itemId}' for message '${this.messageId}' requires text loading.`);
        return [];
      }
      if (
        item.content?.text !== undefined
        && item.content.text !== null
        && typeof item.content.text !== "string"
      ) {
        logger.warning(
          `Ignoring agent history item '${itemId}' for message '${this.messageId}' with invalid text content.`,
        );
        return [];
      }
      const meta = item.metadata?.custom;
      if (meta !== undefined && meta !== null && !isStringRecord(meta)) {
        logger.warning(
          `Ignoring agent history item '${itemId}' for message '${this.messageId}' with invalid metadata.`,
        );
        return [];
      }
      return [{
        messageId: this.messageId,
        itemId,
        data: item.type === "Binary" ? item.content?.binary ?? "" : textByItemId.get(itemId) ?? item.content?.text ?? "",
        metadata: meta,
        ...(item.type === "Binary" ? { type: item.type } : {}),
        ...(item.isAttachment !== undefined ? { isAttachment: item.isAttachment } : {}),
        ...mediaFields(item.metadata),
        ...(item.content?.reference !== undefined ? { reference: item.content.reference } : {}),
      }];
    });
    for (const item of items) {
      this._receiveItem(item, false);
    }
    return this._createMessage(
      this._current === undefined ? undefined : { ...this._current, delta: undefined },
    );
  }

  private _receiveItem(item: MessageDecoderInput, emit: boolean): void {
    const data = (this._dataByItemId.get(item.itemId) ?? "") + item.data;
    this._dataByItemId.set(item.itemId, data);
    if (item.metadata !== undefined) {
      this._metadataByItemId.set(item.itemId, item.metadata);
    }
    if (emit) {
      const previous = this._itemsByItemId.get(item.itemId);
      const type = item.type ?? previous?.type ?? "Text";
      this._itemsByItemId.set(item.itemId, {
        type,
        content: type === "Binary" ? previous?.content ?? {} : { text: data },
        metadata: {
          ...previous?.metadata,
          ...toContentItemMetadata(this._metadataByItemId.get(item.itemId)),
          ...mediaFields(item),
        },
        isAttachment: item.isAttachment ?? previous?.isAttachment ?? false,
      });
      this._updateChatMessageItems();
    }

    const decodedMessages = this._decoder.decode(item);
    const current = decodedMessages.at(-1);
    if (current !== undefined) {
      this._current = current;
    }
    for (const decoded of decodedMessages) {
      if (emit) {
        this._emit(this._createMessage(decoded));
      }
    }
    if (emit && decodedMessages.length === 0 && this._itemsByItemId.get(item.itemId)?.isAttachment) {
      this._emit(this._createMessage(
        this._current === undefined ? undefined : { ...this._current, delta: undefined },
      ));
    }
  }

  private _createMessage(decodedMessage = this._current): ChatMessage {
    return decodedMessage === undefined
      ? this._chatMessage
      : { ...this._chatMessage, decodedMessage };
  }

  private _updateChatMessageItems(): void {
    let lastItemId = -1;
    for (const itemId of this._itemsByItemId.keys()) lastItemId = Math.max(lastItemId, itemId);
    const items = Array.from({ length: lastItemId + 1 }, (_, itemId) =>
      this._itemsByItemId.get(itemId) ?? this._chatMessage.content.items?.[itemId] ?? {});
    this._chatMessage = {
      ...this._chatMessage,
      content: { items },
    };
  }

  private _validateHistoryItemCount(): void {
    if ((this._chatMessage.content.items?.length ?? 0) > maxAgentItemCount) {
      throw new RangeError(`Agent message '${this.messageId}' exceeds the ${maxAgentItemCount}-item recovery limit.`);
    }
  }
}

export function readAgentCheckpoint(message: GroupStreamMessage): AgentMessageCheckpoint | undefined {
  if (!isRecord(message.data) || message.data.operation !== "MessageCheckPoint") return undefined;
  const body = message.data.body;
  if (!isRecord(body) || typeof body.messageId !== "string" || body.messageId.length === 0) {
    logger.warning("Ignoring an Agent checkpoint without a message identity.");
    return undefined;
  }
  const output = readAgentLiveMessage(message, body.messageId);
  return output?.kind === "checkpoint" ? output : undefined;
}

function readAgentLiveMessage(
  message: GroupStreamMessage,
  messageId: string,
): AgentMessageReceiverOutput | undefined {
  if (message.dataType !== "json") {
    logger.warning(
      `Ignoring agent stream message for '${messageId}' with unknown data type '${message.dataType}'.`,
    );
    return undefined;
  }
  if (!isRecord(message.data)) {
    logger.warning(`Ignoring malformed agent stream message for '${messageId}'.`);
    return undefined;
  }
  const envelope = message.data;
  if (!isRecord(envelope.body)) {
    logger.warning(`Ignoring malformed agent stream message for '${messageId}' without a body.`);
    return undefined;
  }
  const body = envelope.body;
  if (envelope.operation === "MessageCheckPoint") {
    if (typeof body.etag !== "string" || body.etag.length === 0
      || body.messageId !== messageId || !isRecord(body.conversation)
      || typeof body.conversation.roomId !== "string"
      || (message.groupName && body.conversation.roomId !== message.groupName)
      || typeof body.conversation.topicId !== "string"
      || typeof body.conversation.conversationId !== "string"
      || (body.itemIndex !== undefined && body.itemIndex !== null
        && (typeof body.itemIndex !== "number" || !Number.isInteger(body.itemIndex) || body.itemIndex < 0))) {
      logger.warning(`Ignoring malformed agent checkpoint for message '${messageId}'.`);
      return undefined;
    }
    return {
      kind: "checkpoint", messageId, etag: body.etag,
      conversation: {
        roomId: body.conversation.roomId, topicId: body.conversation.topicId, conversationId: body.conversation.conversationId,
      },
      ...(body.itemIndex !== undefined ? { itemIndex: body.itemIndex } : {}),
    };
  }
  if (envelope.operation !== "MessageItem") {
    logger.warning(
      `Ignoring agent stream message for '${messageId}' with unknown operation '${String(envelope.operation)}'.`,
    );
    return undefined;
  }
  if (
    typeof body.itemId !== "number" || !Number.isSafeInteger(body.itemId)
    || body.itemId < 0 || body.itemId >= maxAgentItemCount
    || typeof body.data !== "string"
    || (body.metadata !== undefined && body.metadata !== null && !isStringRecord(body.metadata))
    || (body.isAttachment !== undefined && typeof body.isAttachment !== "boolean")
    || (body.contentType !== undefined && typeof body.contentType !== "string")
    || (body.fileName !== undefined && typeof body.fileName !== "string")
    || (body.size !== undefined && (typeof body.size !== "number" || !Number.isSafeInteger(body.size) || body.size < 0))
  ) {
    logger.warning(`Ignoring malformed agent item for message '${messageId}'.`);
    return undefined;
  }
  return {
    kind: "item",
    messageId,
    itemId: body.itemId,
    data: body.data,
    metadata: body.metadata,
    ...(body.isAttachment !== undefined ? { isAttachment: body.isAttachment } : {}),
    // Binary placeholders carry neither inline bytes nor codec metadata; media fields alone do not imply Binary.
    ...(body.isAttachment === true && body.data === "" && body.metadata == null ? { type: "Binary" } : {}),
    ...mediaFields(body),
  };
}

function mediaFields(value?: { contentType?: unknown; fileName?: unknown; size?: unknown } | null): MessageContentItemMetadata {
  return {
    ...(typeof value?.contentType === "string" || value?.contentType === null ? { contentType: value.contentType } : {}),
    ...(typeof value?.fileName === "string" || value?.fileName === null ? { fileName: value.fileName } : {}),
    ...(typeof value?.size === "number" || value?.size === null ? { size: value.size } : {}),
  };
}

function toContentItemMetadata(
  metadata: Readonly<Record<string, string>> | null | undefined,
): { custom?: Record<string, string> | null } | undefined {
  return metadata === undefined
    ? undefined
    : { custom: metadata === null ? null : { ...metadata } };
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function isStringRecord(value: unknown): value is Record<string, string> {
  return isRecord(value) && Object.values(value).every((item) => typeof item === "string");
}
