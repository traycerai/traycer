import type { ChatOldHistory } from "@traycer/protocol/host/epic/chat-records";
import {
  projectActivityTranscript,
  withoutRowsLeftOut,
  type CourierTranscriptInput,
} from "@/components/courier/courier-transcript-projection";
import { foldHoldsRowId, oldHistoryCut } from "@/lib/chat/old-history-cut";
import { personReactionOfRow } from "@/lib/chat/person-reaction-rows";
import { isTransientLiveAssistantMessageId } from "@/lib/chat/transient-live-assistant-message-id";
import { connectorHeaderLabel } from "@traycer/protocol/environment/connector-provider-labels";
import { personMessageOf } from "@traycer/protocol/persistence/chat-transcript/person-message";
import { chatTranscriptEventRowId } from "@traycer/protocol/persistence/chat-transcript/row-projection";
import type { ChatRequestSettlement } from "@traycer/protocol/persistence/epic/content-blocks";
import type { StreamConnectionStatus } from "@traycer/protocol/host-transport/stream-session";
import type { TranscriptRowLocator } from "@traycer/protocol/host/agent/gui/subscribe-windowed";
import type {
  ChatMessage as ChatMessageModel,
  MessageSegment,
} from "@/stores/composer/chat-store";
import type { ChatTranscriptJumpTarget } from "@/stores/chats/chat-transcript-jump-store";
import type { ChatMessageScrollRequest } from "@/components/chat/chat-messages";
import type {
  ChatLocateRowAnswer,
  LocatedRow,
} from "@/hooks/chats/use-chat-locate-row";
import type {
  ChatApprovalState,
  ChatFileEditApprovalState,
} from "@traycer/protocol/host/agent/gui/subscribe";
import { normalizedQuoteLines } from "@/components/chat/quote/append-quote-to-draft";
import { requestStampOf } from "@/components/chat/segments/request-answer-links";
import { requestIdOfAnswerMessage } from "@/components/chat/segments/use-request-session";
import { visibleComposerApprovals } from "@/components/epic-canvas/renderers/chat-approval-visibility";
import {
  focusedIndexLeavesOut,
  skeletonOrdinalByRowId,
  unhydratedRowCount,
  type TranscriptWindow,
} from "@/stores/chats/transcript-window";
import {
  sourceRecord,
  isLocalBlockTarget,
  localBlockTarget,
  segmentBlockChildren,
  segmentContainsBlockId,
  type SegmentBlockNode,
} from "@/stores/chats/segment-block-ids";

/**
 * Where a cross-tile jump LANDS, and who is able to say.
 *
 * Split out of `chat-tile.tsx` rather than exported from it: the tile is a
 * component module, so anything else it exports breaks fast refresh (and the
 * lint rule that guards it). These are pure decisions over a jump target, a
 * window and the rendered models, which is also what makes them testable
 * without the 100 KB tile behind them.
 *
 * The two questions are deliberately separate. {@link hostLocatorForJumpTarget}
 * decides whether to ASK the host, and answering `null` there means "this
 * client can place the row itself" - a request sent anyway is a round trip
 * whose answer is discarded. {@link coldJumpOrdinal} decides where the row IS,
 * and reads the host's answer only where its own reads have nothing.
 */

/**
 * How long a jump that could land on a held row waits for the host to name a
 * better one, and then again for that row to load.
 */
export const HELD_ROW_WAIT_MS = 2_000;

/** Whether the peer that serves the transcript can be asked for a row now. */
export function canAskForRow(input: {
  readonly connectionStatus: StreamConnectionStatus;
  readonly servedFromPool: boolean;
  readonly poolSubscriptionId: string | null;
  readonly computerOutOfReach: boolean;
}): boolean {
  if (input.connectionStatus !== "open") return false;
  return input.servedFromPool
    ? input.poolSubscriptionId !== null
    : !input.computerOutOfReach;
}

export function messageIdForBlock(
  messages: ReadonlyArray<ChatMessageModel>,
  blockId: string,
): string | null {
  return messageHoldingBlock(messages, blockId)?.id ?? null;
}

function messageHoldingBlock(
  messages: ReadonlyArray<ChatMessageModel>,
  blockId: string,
): ChatMessageModel | undefined {
  return messages.find((message) =>
    message.segments.some((segment) =>
      segmentContainsBlockId(segment, blockId),
    ),
  );
}

/** A protocol id alone cannot identify an occurrence in a record window. */
function needsBlockLocator(
  window: TranscriptWindow | null,
  blockId: string,
): boolean {
  return window?.turns !== undefined && !isLocalBlockTarget(window, blockId);
}

/**
 * The held row a jump to a block lands on, or `null` for the host to say.
 *
 * A helper that outlives its turn is held under one block id by every turn it
 * reported in, and the first of them is the one to land on. Only a window of
 * every row with no unloaded row before the held one can tell that it is: a
 * Focused window leaves out hidden turns and finished turns' cards. The card
 * cannot tell either, since a helper given more work has a task there too.
 */
export function heldRowOfBlock(
  messages: ReadonlyArray<ChatMessageModel>,
  blockId: string,
  transcriptWindow: TranscriptWindow | null,
): string | null {
  if (needsBlockLocator(transcriptWindow, blockId)) return null;
  const owner = messageHoldingBlock(messages, blockId);
  if (owner === undefined) return null;
  const isHelperCard = owner.segments.some((segment) =>
    holdsHelperCard(segment, blockId),
  );
  if (!isHelperCard || transcriptWindow === null) return owner.id;
  return everyEarlierRowSeated(transcriptWindow, owner.id) ? owner.id : null;
}

function everyEarlierRowSeated(
  transcriptWindow: TranscriptWindow,
  rowId: string,
): boolean {
  if (transcriptWindow.focused !== null) return false;
  const bound =
    skeletonOrdinalOf(transcriptWindow, rowId) ?? transcriptWindow.rowCount;
  let cursor = 0;
  for (const span of [...transcriptWindow.spans].sort(
    (left, right) => left.fromOrdinal - right.fromOrdinal,
  )) {
    if (cursor >= bound) return true;
    if (span.fromOrdinal > cursor) return false;
    cursor = Math.max(cursor, span.fromOrdinal + span.rowIds.length);
  }
  return cursor >= bound;
}

function holdsHelperCard(node: SegmentBlockNode, blockId: string): boolean {
  if (node.id === blockId) return "kind" in node && node.kind === "subagent";
  return segmentBlockChildren(node).some((child) =>
    holdsHelperCard(child, blockId),
  );
}

/**
 * Resolve a durable protocol message id to the row id used by the rendered
 * transcript. User rows keep their protocol id, while assistant records are
 * projected into turn-keyed rows (`assistant:<turnId>`) and retain the
 * protocol id only as `persistentMessageId`. Terminal notifications point at
 * that durable id, so an id-only lookup silently waits forever for a row that
 * can never exist.
 *
 * Prefer an exact rendered id. When projection split one assistant turn into
 * several rows, choose the trailing matching slice: completion and failure
 * notifications describe the terminal edge of that persisted assistant
 * record, and the completion marker is stamped on the final assistant slice
 * in the current transcript projection.
 *
 * A turn folded from several records carries only its LAST record as
 * `persistentMessageId`; an earlier one resolves through the row's
 * `turnMessageIds`, onto the turn's first row.
 */
export function messageIdForTranscriptTarget(
  messages: ReadonlyArray<ChatMessageModel>,
  messageId: string,
): string | null {
  const exact = messages.find((message) => message.id === messageId);
  if (exact !== undefined) return exact.id;

  for (let index = messages.length - 1; index >= 0; index -= 1) {
    const message = messages[index];
    if (message.persistentMessageId === messageId) return message.id;
  }
  // An earlier record of a turn folded from several: the turn renders under
  // its last record's id, and a History or find hit names the record it
  // matched. The turn's first row, which is where its text starts.
  const folded = messages.find(
    (message) => message.turnMessageIds?.includes(messageId) === true,
  );
  return folded?.id ?? null;
}

/**
 * The row a `message` jump lands on. The rows of a Focused window leave out the
 * ones Focused hides, so an assistant record's last row THERE need not be its
 * last row: only the host can say. A record it does not know, or whose row it
 * does not bring in time, is resolved among the held rows, as in every other
 * window.
 */
export function messageJumpRowId(input: {
  readonly messages: ReadonlyArray<ChatMessageModel>;
  readonly messageId: string;
  readonly transcriptWindow: TranscriptWindow | null;
  readonly located: ChatLocateRowAnswer;
  readonly landed: LocatedRow | null;
  readonly locateGivenUp: boolean;
}): string | null {
  const { landed, located, messageId, messages, transcriptWindow } = input;
  if (
    transcriptWindow === null ||
    transcriptWindow.focused === null ||
    located.status === "missing" ||
    messages.some((message) => message.id === messageId) ||
    (landed === null && input.locateGivenUp)
  ) {
    return messageIdForTranscriptTarget(messages, messageId);
  }
  return landed?.rowId ?? null;
}

/** A cold or missing message alone is no reason to change the reader's
 * view. Only a row known to exist and omitted from Focused needs Detailed. */
export function detailedMessageRow(
  input: CourierTranscriptInput & {
    readonly focused: boolean;
    readonly target: ChatTranscriptJumpTarget;
    readonly landing: LocatedRow | null;
    readonly oldHistory: ChatOldHistory | null;
    readonly transcriptWindow: TranscriptWindow | null;
    readonly located: ChatLocateRowAnswer;
  },
): string | null {
  const { target, located, messages, transcriptWindow, oldHistory } = input;
  if (!input.focused || target.kind !== "message") return null;
  const history = { oldHistory, messages, window: transcriptWindow };
  const cut = oldHistoryCut(history);
  if (cut?.kind === "whole") return null;
  // The host may name a hidden last slice while an earlier one is loaded.
  // Check visibility for that exact row, never for a sibling of the turn.
  const hidden = located.status === "hidden" ? located.row : null;
  const found = located.status === "found" ? located.row : null;
  const rowId =
    hidden?.rowId ?? input.landing?.rowId ?? found?.rowId ?? target.messageId;
  if (cut?.kind === "fold" && foldHoldsRowId({ ...history, cut }, rowId))
    return null;

  return omittedMessageRow(input, rowId, hidden !== null);
}

function omittedMessageRow(
  input: CourierTranscriptInput & {
    readonly transcriptWindow: TranscriptWindow | null;
  },
  rowId: string,
  hidden: boolean,
): string | null {
  const window = input.transcriptWindow;
  const row = input.messages.find((message) => message.id === rowId);
  if (!row) return coldDetailedRow(window, rowId, input.exchangePeers, hidden);
  // The list reveals folded members itself. Its projection also keeps
  // outside stops and waiting controls that the plain bot view omits.
  if (
    personReactionOfRow(row) !== null ||
    (row.persistentMessageId !== null &&
      isTransientLiveAssistantMessageId(row.persistentMessageId))
  )
    return null;
  if (withoutRowsLeftOut([row], window).length === 0) return rowId;
  return projectActivityTranscript({
    ...input,
    skeleton: window?.skeleton,
    outsideView: window?.outsideView,
  }).some((message) => message.id === rowId)
    ? null
    : rowId;
}

function coldDetailedRow(
  window: TranscriptWindow | null,
  rowId: string,
  peers: CourierTranscriptInput["exchangePeers"],
  hidden: boolean,
): string | null {
  if (window?.focused) {
    const ordinal = skeletonOrdinalByRowId(window.skeleton).get(rowId);
    const entry = ordinal === undefined ? undefined : window.skeleton[ordinal];
    if (entry?.outside?.kind === "arrival") return null;
    if (entry && focusedIndexLeavesOut(entry, peers)) return rowId;
  }
  // Without a positive omission, let the ordinary locator and body read run.
  return hidden ? rowId : null;
}

/**
 * The host's answer as somewhere to land, or `null` while its row is still to
 * be loaded. A row Focused omits never loads there. Its id lets the Detailed
 * list pick up the landing when the view switches.
 */
export function locatedLanding(
  located: ChatLocateRowAnswer,
  messages: ReadonlyArray<ChatMessageModel>,
): LocatedRow | null {
  if (located.status === "hidden") return located.row;
  if (located.status !== "found") return null;
  const { row } = located;
  return row !== null && messages.some((message) => message.id === row.rowId)
    ? row
    : null;
}

/**
 * A row known by its id that Focused does not show: its complete index does not
 * list it, or lists it as one that left the view.
 */
function hiddenInFocusedIndex(
  transcriptWindow: TranscriptWindow | null,
  rowId: string,
): boolean {
  if (transcriptWindow === null || transcriptWindow.focused === null) {
    return false;
  }
  const ordinal = skeletonOrdinalOf(transcriptWindow, rowId);
  return ordinal === null
    ? transcriptWindow.skeletonComplete
    : transcriptWindow.skeleton.at(ordinal)?.focusedClass === "none";
}

/**
 * Resolves a `sent-message` transcript jump: the message holding this chat's
 * own "Sent message" card for one A2A exchange. Matched on receiver + the
 * VERBATIM text because those are the only identifiers the send block and the
 * comm-event row durably share - the sender's block id never reaches the
 * host's capture (origin refs are receiver-side). When the same text went to
 * the same receiver more than once, the send whose start time is nearest the
 * event's capture time wins; both clocks are the same host's.
 */
function sentMessageAnchor(
  messages: ReadonlyArray<ChatMessageModel>,
  target: {
    readonly receiverAgentId: string;
    readonly messageText: string;
    readonly timestamp: number;
  },
): { readonly messageId: string; readonly blockId: string } | null {
  const candidates: Array<{
    readonly messageId: string;
    readonly blockId: string;
    readonly distance: number;
  }> = [];
  const visit = (messageId: string, node: SegmentBlockNode): void => {
    if (
      "kind" in node &&
      node.kind === "tool" &&
      node.agentMessageSend !== null &&
      node.agentMessageSend.receiverAgentId === target.receiverAgentId &&
      node.agentMessageSend.message === target.messageText
    ) {
      candidates.push({
        messageId,
        blockId: localBlockTarget(node),
        distance: Math.abs(node.startedAt - target.timestamp),
      });
    }
    for (const child of segmentBlockChildren(node)) {
      visit(messageId, child);
    }
  };
  for (const message of messages) {
    for (const segment of message.segments) {
      visit(message.id, segment);
    }
  }
  let best: {
    readonly messageId: string;
    readonly blockId: string;
    readonly distance: number;
  } | null = null;
  for (const candidate of candidates) {
    if (best === null || candidate.distance < best.distance) best = candidate;
  }
  return best === null
    ? null
    : { messageId: best.messageId, blockId: best.blockId };
}

/**
 * Where a jump that names a row or a card lands: the row, and the card in it
 * for the kinds that name one. `null` while neither the held rows nor the host
 * can say, or while the row is still to be loaded.
 */
export function landingOfJumpTarget(input: {
  readonly target: ChatTranscriptJumpTarget;
  readonly messages: ReadonlyArray<ChatMessageModel>;
  readonly transcriptWindow: TranscriptWindow | null;
  readonly located: ChatLocateRowAnswer;
  /** The host cannot be asked, or has had its time: a held row will do. */
  readonly locateGivenUp: boolean;
}): LocatedRow | null {
  const { located, messages, target } = input;
  const landed = locatedLanding(located, messages);
  if (target.kind === "block") {
    const window = input.transcriptWindow;
    if (
      target.messageId !== undefined ||
      needsBlockLocator(window, target.blockId)
    )
      return recordBlockLanding(messages, window, located, target);
    if (located.status === "found") {
      const rowId =
        landed?.rowId ?? window?.skeleton.at(located.ordinal)?.rowId;
      const card = locatedBlock(messages, rowId, target.blockId);
      if (card && messageIdForBlock(messages, target.blockId) !== rowId)
        return card;
    }
  }
  const blockId =
    landingBlockIdForJumpTarget(messages, target) ?? landed?.blockId ?? null;
  const rowId = landingRowIdForJumpTarget({ ...input, landed, blockId });
  return rowId === null ? null : { rowId, blockId };
}

function recordBlockLanding(
  messages: readonly ChatMessageModel[],
  window: TranscriptWindow | null,
  located: ChatLocateRowAnswer,
  target: Extract<ChatTranscriptJumpTarget, { kind: "block" }>,
): LocatedRow | null {
  const { messageId, blockId } = target;
  if (messageId !== undefined) {
    const named = namedBlockLanding(
      messages,
      messageId,
      blockId,
      located.status === "missing" && located.cause === "absent",
    );
    // Until the named record loads, the locator names a message. Its answer
    // cannot authorize a different record's card.
    if (named || messageIdForTranscriptTarget(messages, messageId) === null)
      return named;
  }
  if (window?.turns === undefined) return null;
  return hostBlockLanding(messages, window, located, blockId);
}

// The record named by the link is preferred, but a later steer can
// move the card to a sibling. An unloaded record can still own its own
// copy. Only definitive absence permits a fallback without a host row.
function namedBlockLanding(
  messages: readonly ChatMessageModel[],
  messageId: string,
  blockId: string,
  absent: boolean,
): LocatedRow | null {
  const named = messageIdForTranscriptTarget(messages, messageId);
  const turnId = messages.find((row) => row.id === named)?.turnId;
  const candidates: LocatedRow[] = [];
  const siblings: LocatedRow[] = [];
  for (const row of messages) {
    for (const segment of blocksIn(row.segments)) {
      if (!("sourceMessageId" in segment)) continue;
      const exact = segment.blockAddresses?.find(
        (a) => a.messageId === messageId && a.blockId === blockId,
      );
      if (exact) return { rowId: row.id, blockId: exact.target };
      const landing = landingOnSegment(segment, row.id, blockId);
      if (!landing) continue;
      if (!segment.blockAddresses && sourceRecord(segment) === messageId)
        return landing;
      if (turnId !== undefined && row.turnId === turnId) siblings.push(landing);
      candidates.push(landing);
    }
  }
  if (siblings.length === 1) return siblings[0];
  return absent && candidates.length === 1 ? candidates[0] : null;
}

function* blocksIn(
  segments: readonly SegmentBlockNode[],
): Generator<SegmentBlockNode> {
  for (const segment of segments) {
    yield segment;
    yield* blocksIn(segmentBlockChildren(segment));
  }
}

// An external reference has no record address. Resolve the protocol id
// strictly within the row named by the host, even if another copy is hot.
function hostBlockLanding(
  messages: readonly ChatMessageModel[],
  window: TranscriptWindow,
  located: ChatLocateRowAnswer,
  blockId: string,
): LocatedRow | null {
  if (located.status === "hidden") return located.row;
  if (located.status !== "found") return null;
  const rowId =
    located.row?.rowId ?? window.skeleton.at(located.ordinal)?.rowId;
  return locatedBlock(messages, rowId, blockId);
}

function landingOnSegment(
  segment: Extract<SegmentBlockNode, { kind: string }>,
  rowId: string,
  blockId: string,
): LocatedRow | null {
  const address = segment.blockAddresses?.find((a) => a.blockId === blockId);
  if (address) return { rowId, blockId: address.target };
  return segment.id === blockId
    ? { rowId, blockId: localBlockTarget(segment) }
    : null;
}

function locatedBlock(
  messages: readonly ChatMessageModel[],
  rowId: string | undefined,
  blockId: string,
): LocatedRow | null {
  if (!rowId) return null;
  const row = messages.find((message) => message.id === rowId);
  for (const segment of blocksIn(row?.segments ?? [])) {
    if (!("sourceMessageId" in segment)) continue;
    const landing = landingOnSegment(segment, rowId, blockId);
    if (landing) return landing;
  }
  return null;
}

function landingRowIdForJumpTarget(input: {
  readonly target: ChatTranscriptJumpTarget;
  readonly messages: ReadonlyArray<ChatMessageModel>;
  readonly transcriptWindow: TranscriptWindow | null;
  readonly located: ChatLocateRowAnswer;
  readonly locateGivenUp: boolean;
  readonly landed: LocatedRow | null;
  readonly blockId: string | null;
}): string | null {
  const { blockId, landed, messages, target, transcriptWindow } = input;
  const held = (rowId: string): boolean =>
    messages.some((message) => message.id === rowId);
  switch (target.kind) {
    case "message":
      return messageJumpRowId({ ...input, messageId: target.messageId });
    case "event": {
      const rowId = chatTranscriptEventRowId(target.eventId);
      return held(rowId) || hiddenInFocusedIndex(transcriptWindow, rowId)
        ? rowId
        : null;
    }
    case "first-message": {
      const rowId = firstRowIdOf(messages, transcriptWindow);
      return rowId !== null && held(rowId) ? rowId : null;
    }
    default:
      if (blockId === null) return null;
      return (
        heldRowOfBlock(messages, blockId, transcriptWindow) ??
        landed?.rowId ??
        locatedDetailedRowId(input.located, transcriptWindow, held) ??
        (input.locateGivenUp || input.located.status === "missing"
          ? messageIdForBlock(messages, blockId)
          : null)
      );
  }
}

function locatedDetailedRowId(
  located: ChatLocateRowAnswer,
  transcriptWindow: TranscriptWindow | null,
  held: (rowId: string) => boolean,
): string | null {
  if (
    located.status !== "found" ||
    transcriptWindow === null ||
    transcriptWindow.focused !== null
  ) {
    return null;
  }
  const rowId = transcriptWindow.skeleton.at(located.ordinal)?.rowId ?? null;
  return rowId !== null && held(rowId) ? rowId : null;
}

/**
 * Ordinal 0 of the WHOLE transcript, not the first row this client happens to
 * hold. On the windowed line the held rows are a bounded slice, so the first of
 * them is the top of the hydrated tail - and "jump to the first message" then
 * navigated confidently to the middle of the chat, which is worse than not
 * moving at all. The skeleton names every row of the view: its entry at ordinal
 * 0 is the real first one, and a jump waits for that row as every other kind
 * does.
 */
function firstRowIdOf(
  messages: ReadonlyArray<ChatMessageModel>,
  transcriptWindow: TranscriptWindow | null,
): string | null {
  const first =
    transcriptWindow === null
      ? messages.at(0)?.id
      : transcriptWindow.skeleton.at(0)?.rowId;
  return first ?? null;
}

/**
 * The plan card an `approval` jump lands on: one the held rows draw, else the
 * one the host located, whose row then has to be named with it.
 */
export function approvalPlanLanding(
  landing: ApprovalJumpLanding,
  landed: LocatedRow | null,
): { readonly blockId: string; readonly rowId: string | null } | null {
  if (landing.kind === "plan") return { blockId: landing.blockId, rowId: null };
  if (landed === null || landed.blockId === null) return null;
  return { blockId: landed.blockId, rowId: landed.rowId };
}

export function sentMessageAnchorId(
  messages: ReadonlyArray<ChatMessageModel>,
  target: {
    readonly receiverAgentId: string;
    readonly messageText: string;
    readonly timestamp: number;
  },
): string | null {
  return sentMessageAnchor(messages, target)?.messageId ?? null;
}

/**
 * Resolves a `person-reply` transcript jump: the send to the person, among the
 * rows record `messageId` is drawn as, that holds the search's first match.
 * Only sends the bots view draws count (completed, no error), the same ones
 * the host indexed. The host joins their trimmed texts one per line, so the
 * snippet is found in that same joined text and the match's offset names the
 * send it falls in. When the snippet is not found there, the record's first
 * such send. `null` while none of those rows is rendered.
 */
function personReplyAnchor(
  messages: ReadonlyArray<ChatMessageModel>,
  target: {
    readonly messageId: string;
    readonly snippet: string;
    readonly at: number;
  },
): { readonly messageId: string; readonly blockId: string } | null {
  const sends: Array<{
    readonly messageId: string;
    readonly blockId: string;
    readonly text: string;
  }> = [];
  const visit = (rowId: string, node: SegmentBlockNode): void => {
    if (
      "kind" in node &&
      node.kind === "tool" &&
      (sourceRecord(node) === undefined ||
        sourceRecord(node) === target.messageId)
    ) {
      const message = personMessageOf(node);
      if (message !== null && message.reached) {
        const text = message.text.trim();
        if (text.length > 0) {
          sends.push({
            messageId: rowId,
            blockId: localBlockTarget(node),
            text,
          });
        }
      }
    }
    for (const child of segmentBlockChildren(node)) {
      visit(rowId, child);
    }
  };
  for (const message of messages) {
    if (
      message.id !== target.messageId &&
      message.persistentMessageId !== target.messageId &&
      message.turnMessageIds?.includes(target.messageId) !== true
    ) {
      continue;
    }
    for (const segment of message.segments) {
      visit(message.id, segment);
    }
  }
  if (sends.length === 0) return null;
  const first = sends[0];
  const found =
    target.snippet.length === 0
      ? -1
      : sends
          .map((send) => send.text)
          .join("\n")
          .indexOf(target.snippet);
  let send = first;
  if (found >= 0) {
    const at = found + target.at;
    let start = 0;
    for (const candidate of sends) {
      if (at < start + candidate.text.length) {
        send = candidate;
        break;
      }
      start += candidate.text.length + 1;
    }
  }
  return { messageId: send.messageId, blockId: send.blockId };
}

/**
 * Resolves a `receipt` transcript jump: the block id of this chat's own "Sent
 * message" card whose `agentMessageReceipt` names the delivered message. Exact
 * where `sentMessageAnchorId` is nearest-by-clock: the receipt is a host-minted
 * id one delivery owns. `null` when no rendered tool segment carries it - the
 * row is cold, or the send predates receipts.
 */
export function receiptAnchorBlockId(
  messages: ReadonlyArray<ChatMessageModel>,
  messageId: string,
): string | null {
  const visit = (node: SegmentBlockNode): string | null => {
    if (
      "kind" in node &&
      node.kind === "tool" &&
      node.agentMessageReceipt !== null &&
      node.agentMessageReceipt.messageId === messageId
    ) {
      return localBlockTarget(node);
    }
    for (const child of segmentBlockChildren(node)) {
      const found = visit(child);
      if (found !== null) return found;
    }
    return null;
  };
  for (const message of messages) {
    for (const segment of message.segments) {
      const found = visit(segment);
      if (found !== null) return found;
    }
  }
  return null;
}

/**
 * A `request` target as the block that draws the request, or the target
 * unchanged while nothing held names that block. `openBlockId` is the block
 * the chat's open requests give, which places a card whose row is cold; a
 * request already answered is found by the stamp on its rendered card.
 */
export function resolveRequestJumpTarget(
  messages: ReadonlyArray<ChatMessageModel>,
  target: ChatTranscriptJumpTarget,
  openBlockId: string | null,
): ChatTranscriptJumpTarget {
  if (target.kind !== "request") return target;
  const blockId =
    openBlockId ?? stampedRequestBlockId(messages, target.requestId);
  return blockId === null ? target : { kind: "block", blockId };
}

function requestIdOfSegment(segment: MessageSegment): string | null {
  switch (segment.kind) {
    case "tool":
    case "approval":
      return segment.request?.requestId ?? null;
    case "file_change":
      return segment.request?.stamp.requestId ?? null;
    default:
      return null;
  }
}

function stampedRequestBlockId(
  messages: ReadonlyArray<ChatMessageModel>,
  requestId: string,
): string | null {
  const visit = (node: SegmentBlockNode): string | null => {
    if ("kind" in node && requestIdOfSegment(node) === requestId) {
      return localBlockTarget(node);
    }
    for (const child of segmentBlockChildren(node)) {
      const found = visit(child);
      if (found !== null) return found;
    }
    return null;
  };
  for (const message of messages) {
    for (const segment of message.segments) {
      const found = visit(segment);
      if (found !== null) return found;
    }
  }
  return null;
}

/** True when this block is a streaming interview, which the transcript hides. */
export function isStreamingInterviewBlock(
  messages: ReadonlyArray<ChatMessageModel>,
  blockId: string,
): boolean {
  for (const message of messages) {
    for (const segment of message.segments) {
      if (
        segment.kind === "interview" &&
        segment.id === blockId &&
        segment.status === "streaming"
      ) {
        return true;
      }
    }
  }
  return false;
}

export function isComposerPendingApproval(
  pendingApprovals: ReadonlyArray<ChatApprovalState>,
  pendingFileEditApprovals: ReadonlyArray<ChatFileEditApprovalState>,
  approvalId: string,
): boolean {
  if (
    visibleComposerApprovals(pendingApprovals).some(
      (approval) => approval.approvalId === approvalId,
    )
  ) {
    return true;
  }
  return pendingFileEditApprovals.some(
    (approval) => approval.approvalId === approvalId,
  );
}

export type ApprovalJumpLanding =
  | { readonly kind: "composer"; readonly approvalId: string }
  | { readonly kind: "plan"; readonly blockId: string }
  | { readonly kind: "hold" };

/** Where an `approval` jump paints: composer queue, inline plan card, or wait. */
export function resolveApprovalJumpLanding(input: {
  readonly approvalId: string;
  readonly pendingApprovals: ReadonlyArray<ChatApprovalState>;
  readonly pendingFileEditApprovals: ReadonlyArray<ChatFileEditApprovalState>;
  readonly messages: ReadonlyArray<ChatMessageModel>;
}): ApprovalJumpLanding {
  if (
    isComposerPendingApproval(
      input.pendingApprovals,
      input.pendingFileEditApprovals,
      input.approvalId,
    )
  ) {
    return { kind: "composer", approvalId: input.approvalId };
  }
  const planBlockId = planSegmentIdForApproval(
    input.messages,
    input.approvalId,
  );
  if (planBlockId !== null) {
    return { kind: "plan", blockId: planBlockId };
  }
  return { kind: "hold" };
}

/** Plan approvals are answered on the inline plan card, not the composer queue. */
export function planSegmentIdForApproval(
  messages: ReadonlyArray<ChatMessageModel>,
  approvalId: string,
): string | null {
  for (const message of messages) {
    for (const segment of message.segments) {
      if (segment.kind === "plan" && segment.approvalId === approvalId) {
        return localBlockTarget(segment);
      }
    }
  }
  return null;
}

/**
 * The block a jump LANDS ON, for the kinds that name a card rather than a
 * row: a `block` target names it outright, a `receipt` target resolves it via
 * {@link receiptAnchorBlockId}, and a `sent-message` or `person-reply` target
 * resolves it via the send tool's own id. `null` for every row-landing kind,
 * and for a receipt/send no rendered segment carries yet.
 */
export function landingBlockIdForJumpTarget(
  messages: ReadonlyArray<ChatMessageModel>,
  target: ChatTranscriptJumpTarget,
): string | null {
  if (target.kind === "block") return target.blockId;
  if (target.kind === "receipt") {
    return receiptAnchorBlockId(messages, target.messageId);
  }
  if (target.kind === "sent-message") {
    return sentMessageAnchor(messages, target)?.blockId ?? null;
  }
  if (target.kind === "person-reply") {
    return personReplyAnchor(messages, target)?.blockId ?? null;
  }
  return null;
}

/**
 * The ordinal a cold jump target sits at. `null` means "nothing to ask for":
 * the legacy line, or a host-locatable target whose answer has not landed.
 *
 * Module scope rather than a closure over `hostLocatedOrdinal`, which is why
 * that value is a parameter. A function declared in the render body is a new
 * identity every render, so the effect that calls it would have to carry it as
 * a dependency and would re-run on every frame - on the hot path this is
 * deliberately not on.
 */
export function coldJumpOrdinal(
  transcriptWindow: TranscriptWindow | null,
  target: ChatTranscriptJumpTarget,
  hostLocatedOrdinal: number | null,
): number | null {
  if (transcriptWindow === null) return null;
  switch (target.kind) {
    // The two whose row id needs rendered models, which a cold row has none of.
    case "block":
    case "sent-message":
    case "receipt":
      return hostLocatedOrdinal;
    // A message id is a row id for a USER record only. An assistant record is
    // projected into turn-keyed rows and keeps its durable id off the skeleton
    // entirely, so the skeleton read misses and the host is the only answer -
    // and it is asked only when this read has already missed, so the fallback
    // costs a cold user row nothing.
    case "message":
    case "person-reply":
      return (
        skeletonOrdinalOf(transcriptWindow, target.messageId) ??
        hostLocatedOrdinal
      );
    case "event":
      return skeletonOrdinalOf(
        transcriptWindow,
        chatTranscriptEventRowId(target.eventId),
      );
    // Ordinal 0 of the WHOLE transcript. The skeleton is whole-chat, so its
    // first entry names the real first row rather than the top of the
    // hydrated tail.
    case "first-message":
      return transcriptWindow.skeleton[0] === undefined ? null : 0;
    case "end":
      return null;
    // Its block is not known yet; once it is, the target is that `block`.
    case "request":
      return null;
    case "approval":
      // Composer-pending tool/file-edit approvals never reach here with a
      // host answer: `hostLocatorForJumpTarget` returns null for those.
      // A cold inline plan card is the same deadlock as a cold block — the
      // host names the ordinal, the planner hydrates it.
      return hostLocatedOrdinal;
  }
}

/**
 * The ordinal the skeleton places `rowId` at, or `null` when no skeleton entry
 * names it. A user or steer row's id is its message id; an assistant record's
 * row ids are turn-keyed.
 */
export function skeletonOrdinalOf(
  transcriptWindow: TranscriptWindow,
  rowId: string,
): number | null {
  const ordinal = transcriptWindow.skeleton.findIndex(
    (entry) => entry !== undefined && entry.rowId === rowId,
  );
  return ordinal < 0 ? null : ordinal;
}

/**
 * The row a scroll request waits for in `transcriptWindow`, or `null` once it
 * is held, or when the window shows no such row. `ordinal` is `null` while the
 * index is still arriving.
 */
export function scrollRequestRowToLoad(
  request: ChatMessageScrollRequest,
  messages: ReadonlyArray<ChatMessageModel>,
  transcriptWindow: TranscriptWindow | null,
): { readonly ordinal: number | null } | null {
  if (request.kind !== "message" || transcriptWindow === null) return null;
  const { messageId } = request;
  if (messages.some((message) => message.id === messageId)) return null;
  if (hiddenInFocusedIndex(transcriptWindow, messageId)) return null;
  const ordinal = skeletonOrdinalOf(transcriptWindow, messageId);
  return ordinal === null && transcriptWindow.skeletonComplete
    ? null
    : { ordinal };
}

/**
 * The locator to ask the host for, or `null` when this client can place the row
 * itself.
 *
 * The gate is "every read this client has has already missed", never "this kind
 * usually needs the host" - a request sent while the answer is derivable is a
 * round trip whose result is discarded, and on the windowed line that is the
 * common case for two of the three kinds.
 *
 * Scoped to the windowed line: with `transcriptWindow === null` the client
 * holds the whole transcript, so an unmatched anchor genuinely is absent and
 * there is nothing for the host to find that the client has not already looked
 * at.
 *
 * A composer-pending interview is already on screen, so a `block` target
 * matching `pendingInterviewBlockId` must not spend a locate-row RPC.
 *
 * Module scope for the same reason {@link coldJumpOrdinal} is, and so the
 * decision can be tested without the tile.
 */
function hostLocatorForApprovalTarget(input: {
  readonly approvalId: string;
  readonly messages: ReadonlyArray<ChatMessageModel>;
  readonly pendingApprovals: ReadonlyArray<ChatApprovalState>;
  readonly pendingFileEditApprovals: ReadonlyArray<ChatFileEditApprovalState>;
}): TranscriptRowLocator | null {
  if (
    isComposerPendingApproval(
      input.pendingApprovals,
      input.pendingFileEditApprovals,
      input.approvalId,
    ) ||
    planSegmentIdForApproval(input.messages, input.approvalId) !== null
  ) {
    return null;
  }
  return { kind: "approval", approvalId: input.approvalId };
}

export function hostLocatorForJumpTarget(input: {
  readonly target: ChatTranscriptJumpTarget;
  readonly transcriptWindow: TranscriptWindow | null;
  readonly messages: ReadonlyArray<ChatMessageModel>;
  readonly pendingInterviewBlockId: string | null;
  readonly pendingApprovals?: ReadonlyArray<ChatApprovalState>;
  readonly pendingFileEditApprovals?: ReadonlyArray<ChatFileEditApprovalState>;
}): TranscriptRowLocator | null {
  const { messages, pendingInterviewBlockId, target, transcriptWindow } = input;
  if (transcriptWindow === null) return null;
  if (target.kind === "block") {
    return hostLocatorForBlockTarget({
      messages,
      pendingInterviewBlockId,
      target,
      transcriptWindow,
    });
  }
  if (target.kind === "sent-message") {
    return sentMessageAnchorId(messages, target) === null
      ? {
          kind: "sent-message",
          receiverAgentId: target.receiverAgentId,
          messageText: target.messageText,
          timestamp: target.timestamp,
        }
      : null;
  }
  if (target.kind === "receipt") {
    return receiptAnchorBlockId(messages, target.messageId) === null
      ? { kind: "receipt", messageId: target.messageId }
      : null;
  }
  // The host locates the record; its rows then render, and the send among
  // them resolves here.
  if (target.kind === "person-reply") {
    return personReplyAnchor(messages, target) === null
      ? { kind: "message", messageId: target.messageId }
      : null;
  }
  if (target.kind === "approval") {
    return hostLocatorForApprovalTarget({
      approvalId: target.approvalId,
      messages,
      pendingApprovals: input.pendingApprovals ?? [],
      pendingFileEditApprovals: input.pendingFileEditApprovals ?? [],
    });
  }
  if (target.kind === "message") {
    return hostLocatorForMessageTarget(
      transcriptWindow,
      messages,
      target.messageId,
    );
  }
  return null;
}

function hostLocatorForBlockTarget(input: {
  readonly messages: ReadonlyArray<ChatMessageModel>;
  readonly pendingInterviewBlockId: string | null;
  readonly target: Extract<ChatTranscriptJumpTarget, { kind: "block" }>;
  readonly transcriptWindow: TranscriptWindow;
}): TranscriptRowLocator | null {
  const { target, messages, pendingInterviewBlockId, transcriptWindow } = input;
  const { blockId, messageId } = target;
  if (isLocalBlockTarget(transcriptWindow, blockId)) return null;
  if (messageId !== undefined) {
    if (namedBlockLanding(messages, messageId, blockId, false)) return null;
    if (
      !("turns" in transcriptWindow) ||
      messageIdForTranscriptTarget(messages, messageId) === null
    )
      return { kind: "message", messageId };
    return { kind: "block", blockId };
  }
  if (
    pendingInterviewBlockId === blockId ||
    isStreamingInterviewBlock(messages, blockId)
  ) {
    return null;
  }
  return heldRowOfBlock(messages, blockId, transcriptWindow) === null
    ? { kind: "block", blockId }
    : null;
}

function hostLocatorForMessageTarget(
  transcriptWindow: TranscriptWindow,
  messages: ReadonlyArray<ChatMessageModel>,
  messageId: string,
): TranscriptRowLocator | null {
  // BOTH client reads have to miss before the host is worth asking, and they
  // miss for different reasons. The skeleton read covers a cold USER row,
  // whose row id IS its message id - the common case, and one no round trip
  // should be spent on. The rendered read covers a HYDRATED assistant row,
  // which carries the durable id as `persistentMessageId`. What is left over
  // is exactly the case the host exists for here: an assistant record whose
  // turn-keyed rows are cold. A Focused window's rows place only a record
  // drawn under its own id (see `messageJumpRowId`).
  const placeable =
    skeletonOrdinalOf(transcriptWindow, messageId) !== null ||
    (transcriptWindow.focused === null
      ? messageIdForTranscriptTarget(messages, messageId) !== null
      : messages.some((message) => message.id === messageId));
  return placeable ? null : { kind: "message", messageId };
}

/**
 * The message a reply's quote answers: a bot's bubble by its send's block id,
 * a person's message by its id, or, for a reply sent before replies named
 * their message, the bot's send to the person found again by its text among
 * the sends at or before the reply.
 */
export type ReplyQuoteTarget =
  | { readonly kind: "block"; readonly blockId: string }
  | { readonly kind: "message"; readonly messageId: string }
  | {
      readonly kind: "sent-text";
      readonly receiverAgentId: string;
      readonly messageText: string;
      readonly repliedAt: number;
    };

/** One walk over a chat's rows, which every reply quote in it reads. */
export interface ReplyQuoteIndex {
  /** Every row of the chat is held: a miss means the message is gone. */
  readonly complete: boolean;
  readonly blockIds: ReadonlySet<string>;
  /**
   * Row ids, the durable ids assistant rows keep, and, once `complete`, the
   * skeleton's rows: until then no miss is read from this set.
   */
  readonly messageIds: ReadonlySet<string>;
  readonly sends: ReadonlyArray<{
    readonly blockId: string;
    readonly receiverAgentId: string;
    readonly message: string;
    readonly startedAt: number;
  }>;
  /**
   * Who wrote each person's message the rows hold, by its row id: another
   * person's name, `""` for one the chat cannot name, or `null` for the
   * viewer's own.
   */
  readonly personAuthors: ReadonlyMap<string, string | null>;
  /**
   * How the request each person's answer the rows hold answers was settled, by
   * the answer's row id; `null` while the rows do not hold the request.
   */
  readonly settlements: ReadonlyMap<string, ChatRequestSettlement | null>;
}

/**
 * Whether every row of the chat is held: the legacy line, or a window with no
 * row left unhydrated. Elsewhere a miss may be a row not loaded yet, which
 * the jump asks the host for (`hostLocatorForJumpTarget`).
 */
function replyQuoteRowsComplete(
  transcriptWindow: TranscriptWindow | null,
): boolean {
  return (
    transcriptWindow === null || unhydratedRowCount(transcriptWindow) === 0
  );
}

/**
 * Who wrote a person's row: `null` for the viewer's own, which names no
 * sender and came from no other service, else the sender's label, `""` where
 * that label is only the member id the chat could not put a name to.
 */
function personAuthorOf(message: ChatMessageModel): string | null {
  if (message.externalMessage?.webhook !== undefined) {
    return connectorHeaderLabel(message.externalMessage.webhook.name);
  }
  const userId = message.senderUserId;
  if (userId === undefined && message.externalMessage === undefined) {
    return null;
  }
  const label = message.senderLabel?.trim() ?? "";
  return label === userId ? "" : label;
}

function skeletonRowIds(
  transcriptWindow: TranscriptWindow | null,
): ReadonlyArray<string> {
  return (transcriptWindow?.skeleton ?? []).flatMap((entry) =>
    entry === undefined ? [] : [entry.rowId],
  );
}

export function buildReplyQuoteIndex(
  messages: ReadonlyArray<ChatMessageModel>,
  transcriptWindow: TranscriptWindow | null,
): ReplyQuoteIndex {
  const blockIds = new Set<string>();
  const messageIds = new Set<string>();
  const sends: Array<ReplyQuoteIndex["sends"][number]> = [];
  const personAuthors = new Map<string, string | null>();
  const requestOfAnswer = new Map<string, string>();
  const settled = new Map<string, ChatRequestSettlement>();
  const visit = (node: SegmentBlockNode): void => {
    blockIds.add(node.id);
    // Only a send that reached its receiver is a message there: a refused
    // one is drawn nowhere a quote could have been made from.
    if (
      "kind" in node &&
      node.kind === "tool" &&
      node.status === "completed" &&
      node.error === null
    ) {
      const send = node.agentMessageSend;
      if (send !== null) {
        sends.push({
          blockId: localBlockTarget(node),
          receiverAgentId: send.receiverAgentId,
          message: send.message,
          startedAt: node.startedAt,
        });
      }
    }
    for (const child of segmentBlockChildren(node)) visit(child);
  };
  for (const message of messages) {
    messageIds.add(message.id);
    if (message.role === "user" && message.agentSenderInfo === null) {
      personAuthors.set(message.id, personAuthorOf(message));
    }
    if (message.persistentMessageId !== null) {
      messageIds.add(message.persistentMessageId);
    }
    for (const id of message.turnMessageIds ?? []) messageIds.add(id);
    const requestId = requestIdOfAnswerMessage(message.id);
    if (message.role === "user" && requestId !== null) {
      requestOfAnswer.set(message.id, requestId);
    }
    for (const segment of message.segments) {
      visit(segment);
      const stamp = requestStampOf(segment);
      if (stamp !== null && stamp.settlement !== null) {
        settled.set(stamp.requestId, stamp.settlement);
      }
    }
  }
  const complete = replyQuoteRowsComplete(transcriptWindow);
  if (complete) {
    for (const rowId of skeletonRowIds(transcriptWindow)) messageIds.add(rowId);
  }
  return {
    complete,
    blockIds,
    messageIds,
    sends,
    personAuthors,
    settlements: new Map(
      [...requestOfAnswer].map(([messageId, requestId]) => [
        messageId,
        settled.get(requestId) ?? null,
      ]),
    ),
  };
}

/**
 * The id a press on a reply's quote lands on, a block id or a message id as
 * the target names, or `null` where the quote is only text. A message named
 * by id is jumped to unless every row is held and none is it. A message named
 * by text is the latest send at or before the reply among the rows held whose
 * text, as a quote holds it, is the quote's, so a later send of the same text
 * is never the one; while it is not among them the quote stays text.
 */
export function replyQuoteLandingId(
  target: ReplyQuoteTarget,
  index: ReplyQuoteIndex,
): string | null {
  switch (target.kind) {
    case "block":
      return !index.complete || index.blockIds.has(target.blockId)
        ? target.blockId
        : null;
    case "message":
      return !index.complete || index.messageIds.has(target.messageId)
        ? target.messageId
        : null;
    case "sent-text": {
      // Both sides as a quote holds its lines: a quote drops each line's
      // trailing whitespace and the trailing blank lines.
      const quoted = quotedText(target.messageText);
      let best: ReplyQuoteIndex["sends"][number] | null = null;
      for (const send of index.sends) {
        if (
          send.receiverAgentId === target.receiverAgentId &&
          send.startedAt <= target.repliedAt &&
          (best === null || send.startedAt > best.startedAt) &&
          quotedText(send.message) === quoted
        ) {
          best = send;
        }
      }
      return best?.blockId ?? null;
    }
  }
}

function quotedText(text: string): string {
  return normalizedQuoteLines(text).join("\n");
}
