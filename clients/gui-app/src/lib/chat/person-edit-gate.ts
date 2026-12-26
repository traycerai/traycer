import type {
  OpenContentBlock,
  OpenMessage,
  OpenUserMessage,
} from "@traycer/protocol/host/agent/gui/open-harness-wire";
import { assistantTurnKey } from "@traycer/protocol/persistence/chat-transcript/fork-boundary";
import {
  accumulateDurableTurns,
  assistantRowId,
  assistantSliceRowId,
  planAssistantTurnRows,
} from "@traycer/protocol/persistence/chat-transcript/row-projection";
import { isPersonReactionRecord } from "@/lib/chat/person-reaction-rows";
import { otherPersonSenderId } from "@/lib/chat/sender-display";
import type { AuthProfile } from "@/stores/auth/auth-store";
import type { CourierQuotedMessage } from "@/stores/courier/courier-reply-store";
import {
  holdsEveryRecordFrom,
  skeletonOrdinalByRowId,
  type TranscriptWindow,
} from "@/stores/chats/transcript-window";

interface SplitPosition {
  readonly turnKey: string;
  readonly rowId: string;
  readonly time: number;
  readonly index: number;
}

// A steer and every continuation share one ordered sequence, even before
// the index arrives. The records themselves can arrive in any span order.
function splitPositions(messages: readonly OpenMessage[]) {
  const blocks = new Map<OpenContentBlock, SplitPosition>();
  const steers = new Map<string, SplitPosition>();
  for (const turn of accumulateDurableTurns(messages).values()) {
    const plan = planAssistantTurnRows(turn.blocks);
    if (!plan.split) continue;
    const turnKey = turn.turnKey;
    const time = turn.startedAt ?? turn.blocks[0].timestamp;
    for (const [index, entry] of plan.entries.entries()) {
      if (entry.kind === "steer") {
        const block = turn.blocks[entry.blockIndex];
        if (block.type === "steer") {
          steers.set(block.messageId, {
            turnKey,
            time,
            index,
            rowId: block.messageId,
          });
        }
        continue;
      }
      const rowId = assistantSliceRowId(turnKey, entry.chunkIndex, true);
      const position = { turnKey, time, index, rowId };
      for (const key of entry.blockIndices)
        blocks.set(turn.blocks[key], position);
    }
  }
  return { blocks, steers };
}

/**
 * A carried span still has its pre-refresh ordinal, and a provisional
 * acceptance follows the spans in storage. For edits, compare current
 * positions wherever known and use send time while a position is missing.
 * Keep this work off the streaming and scrolling paths.
 */
export function messagesInEditOrder(
  messages: readonly OpenMessage[],
  skeleton: TranscriptWindow["skeleton"],
): readonly OpenMessage[] {
  const positions = skeletonOrdinalByRowId(skeleton);
  const { blocks, steers } = splitPositions(messages);
  const ordered = messages.map((message) => {
    if (message.role === "user") {
      const position = steers.get(message.messageId);
      return {
        message,
        ordinal: positions.get(message.messageId),
        time: position?.time ?? message.timestamp,
        index: position?.index ?? 0,
      };
    }
    // A record spanning an edit point clears later text if its LAST
    // slice follows the edit. A quote checks its own exact block below.
    const lastBlock = message.blocks.findLast(
      (block) => block.type !== "steer",
    );
    const position =
      lastBlock === undefined ? undefined : blocks.get(lastBlock);
    return {
      message,
      ordinal: positions.get(
        position?.rowId ?? assistantRowId(assistantTurnKey(message)),
      ),
      time: position?.time ?? message.startedAt ?? message.timestamp,
      index: position?.index ?? 0,
    };
  });
  // Give unknown positions their chronological slots first. Using time
  // for just one side of a mixed comparison can reverse two known rows.
  ordered.sort((a, b) => a.time - b.time || a.index - b.index);
  const placed = ordered
    .flatMap(({ ordinal, message }) =>
      ordinal === undefined ? [] : [{ ordinal, message }],
    )
    .sort((a, b) => a.ordinal - b.ordinal);
  let next = 0;
  return ordered.map(({ message, ordinal }) =>
    ordinal === undefined ? message : placed[next++].message,
  );
}

/**
 * The viewer's own messages they may edit, by message id: those after the
 * last loaded message another person wrote.
 *
 * An edit clears the message and everything after it, so a message with
 * another person's message below it is not the viewer's to rewrite, and
 * neither is a message another person wrote. Agents' messages are not a
 * person's and do not count, and neither does a person's reaction to a bot's
 * send. A Slack post is its author's, whatever sender its row carries, and is
 * never editable here.
 *
 * Only loaded rows are read. Nobody but the viewer can write into a chat the
 * viewer can change, so another person's row is one carried in (a clone, a
 * chat from before that rule, a Slack post). One of those below a message,
 * in rows not loaded here, is not seen.
 */
export function ownEditableMessageIds(input: {
  readonly messages: ReadonlyArray<OpenMessage>;
  readonly profile: AuthProfile | null;
}): ReadonlySet<string> {
  const { messages, profile } = input;
  const editable = new Set<string>();
  for (let index = messages.length - 1; index >= 0; index -= 1) {
    const message = messages[index];
    if (message.role !== "user" || message.sender.type !== "user") continue;
    // A reaction, or its clearing, is no one's writing: it neither blocks the
    // messages above it nor is a message to edit.
    if (isPersonReactionRecord(message)) continue;
    if (writtenByAnotherPerson(message, profile)) break;
    if (message.message.kind !== "user") continue;
    editable.add(message.messageId);
  }
  return editable;
}

/**
 * Whether another person wrote this row, by the rule the host applies to an
 * edit or a delete. A Slack post's row carries the bot's own sender, so its
 * author is the Slack user's Traycer account, and one with none is someone
 * else's. A row whose sender id is empty (rebuilt without a readable sender)
 * names nobody, as "system" does.
 */
function writtenByAnotherPerson(
  message: OpenUserMessage,
  profile: AuthProfile | null,
): boolean {
  if (message.message.kind === "slack") {
    const authorId = message.message.author.traycerUserId;
    return authorId === null || authorId !== profile?.userId;
  }
  if (message.sender.type === "user" && message.sender.userId === "") {
    return false;
  }
  return otherPersonSenderId(message.sender, profile) !== null;
}

/**
 * Whether a message held here follows `messageId`, or `undefined` when that
 * one is not held. A person's reaction is no message: an edit takes it away
 * with the rest, but it is not one of the messages the person is warned of.
 */
export function messageFollows(
  messages: ReadonlyArray<OpenMessage>,
  messageId: string,
): boolean | undefined {
  const index = messages.findIndex(
    (message) => message.role === "user" && message.messageId === messageId,
  );
  return index === -1
    ? undefined
    : messages
        .slice(index + 1)
        .some((message) => !isPersonReactionRecord(message));
}

/**
 * Whether sending an edit of `messageId` clears any message after it: so
 * when one follows it, or when the window does not hold every row below it.
 */
export function editClearsLaterMessages(input: {
  readonly messages: ReadonlyArray<OpenMessage>;
  readonly transcriptWindow: TranscriptWindow | null;
  readonly messageId: string;
}): boolean {
  const { messageId, messages, transcriptWindow } = input;
  if (
    transcriptWindow !== null &&
    !holdsEveryRecordFrom(transcriptWindow, messageId)
  ) {
    return true;
  }
  return messageFollows(messages, messageId) ?? true;
}

interface QuotedMessageQuestion {
  readonly messages: ReadonlyArray<OpenMessage>;
  readonly transcriptWindow: TranscriptWindow | null;
  readonly editedMessageId: string;
  readonly quoted: CourierQuotedMessage;
}

/**
 * Whether an edit of `editedMessageId` clears the message a pending reply
 * quotes: a person's message by its id or a bot's bubble by its block id, at
 * or after the edited one. One not loaded here may be below it whenever the
 * window does not hold every row from the edited message, so it counts as
 * cleared.
 */
export function editClearsQuotedMessage(input: QuotedMessageQuestion): boolean {
  return quotedMessageCleared(input) ?? true;
}

/** As above, or `undefined` when these records cannot tell. */
export function quotedMessageCleared(
  input: QuotedMessageQuestion,
): boolean | undefined {
  const { messages: records, quoted, transcriptWindow } = input;
  if (transcriptWindow !== null) {
    const positions = skeletonOrdinalByRowId(transcriptWindow.skeleton);
    const from = positions.get(input.editedMessageId);
    if (quoted.kind === "message") {
      const target = positions.get(quoted.messageId);
      if (from !== undefined && target !== undefined) return target >= from;
    } else {
      const clears = clearsIndexedBlock(
        records,
        positions,
        quoted.blockId,
        input.editedMessageId,
      );
      if (clears !== undefined) return clears;
    }
  }
  // Fold quoted blocks in stored order above. Sorting a steer-only
  // continuation before its siblings changes which slice owns the quote.
  const messages =
    transcriptWindow === null
      ? records
      : messagesInEditOrder(records, transcriptWindow.skeleton);
  const edited = messages.findIndex(
    (message) =>
      message.role === "user" && message.messageId === input.editedMessageId,
  );
  const quotedAt = messages.findIndex((message) =>
    quoted.kind === "message"
      ? message.messageId === quoted.messageId
      : message.role === "assistant" &&
        message.blocks.some((block) => block.blockId === quoted.blockId),
  );
  if (edited !== -1 && quotedAt !== -1) return quotedAt >= edited;
  return transcriptWindow === null ||
    holdsEveryRecordFrom(transcriptWindow, input.editedMessageId)
    ? false
    : undefined;
}

// An assistant record can straddle the edited steer. Use the slice
// containing the quoted block rather than the turn's first row.
function clearsIndexedBlock(
  messages: readonly OpenMessage[],
  positions: ReadonlyMap<string, number>,
  blockId: string,
  editedId: string,
): boolean | undefined {
  for (const message of messages) {
    if (message.role !== "assistant") continue;
    const target = message.blocks.find((block) => block.blockId === blockId);
    if (target === undefined) continue;
    const { blocks, steers } = splitPositions(messages);
    const row = blocks.get(target);
    const edited = steers.get(editedId);
    if (row !== undefined && edited?.turnKey === row.turnKey)
      return row.index >= edited.index;
    const from = positions.get(editedId);
    const at = positions.get(
      row?.rowId ?? assistantRowId(assistantTurnKey(message)),
    );
    return from === undefined || at === undefined ? undefined : at >= from;
  }
  return undefined;
}
