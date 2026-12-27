import { useSyncExternalStore } from "react";
import type { ChatServingKey } from "@traycer-clients/shared/host-client/host-rpc-routing";
import type { OpenMessage } from "@traycer/protocol/host/agent/gui/open-harness-wire";
import { CHAT_MOVE_FAILED } from "@/lib/chats/fatal-close-copy";
import {
  canBeTabOf,
  subscribeKnownChatTileOwners,
  type AskedChatTab,
} from "@/lib/chats/known-chat-tile-owner";
import type { TranscriptWindow } from "@/stores/chats/transcript-window";
import { chatRecordWatermarkRank } from "@/stores/epics/open-epic/chat-record-head";
import type { ChatRecordRef } from "@/stores/epics/open-epic/chat-record-refs";

export interface ChatStreamFailureRemovalInput {
  readonly epicId: string;
  readonly chatId: string;
  readonly originHostId: string | null;
  readonly excludeHostId: string | null;
}

let clearChatStreamFailuresHook: (
  input: ChatStreamFailureRemovalInput,
) => void = () => undefined;

/**
 * Wired by `app-local-notifications-store.ts` at module load so leaf chat-move
 * and tab-ownership helpers never statically import the notifications store
 * (which transitively imports host reachability and tab navigation).
 */
export function setMovedChatStreamFailureCleaner(
  cleaner: (input: ChatStreamFailureRemovalInput) => void,
): void {
  clearChatStreamFailuresHook = cleaner;
}

export function clearMovedChatStreamFailures(
  input: ChatStreamFailureRemovalInput,
): void {
  clearChatStreamFailuresHook(input);
}

/**
 * In-flight state of a live bot move between hosts (`chat.continueHere`).
 *
 * Keeps the conversation mounted in place and locks only the composer while
 * the destination host finishes hydrating (~0.5-1.3s), rather than tearing
 * down the live tile for a read-only published copy with a Clone button.
 *
 * Also keeps the tab on the destination host's own route
 * ({@link isChatLiveMoveActiveForHost}) so the serving witness's transitional
 * `catching-up` state does not bounce it to the pool while
 * `awaitPendingTransfer` is already pausing the live `chat.subscribe` stream on
 * the destination host.
 */
export interface ChatLiveMoveState {
  readonly epicId: string;
  readonly chatId: string;
  /** Whose chat moves: another person's can bear the same id on either computer. */
  readonly ownerUserId: string;
  readonly operationId: string | null;
  readonly sourceHostId: string;
  readonly targetHostId: string;
  readonly targetLabel: string | null;
  readonly phase: "moving" | "failed";
  /** The destination has taken this move, so its chat stream answers for it. */
  readonly accepted: boolean;
  readonly errorMessage: string | null;
  /**
   * Snapshot of the outgoing session's rendered transcript captured right
   * before the move swapped the tab, keeping the conversation visible while
   * the destination host delivers its first snapshot.
   */
  readonly carriedMessages: ReadonlyArray<OpenMessage> | null;
  readonly carriedTranscriptWindow: TranscriptWindow | null;
  readonly retry: (() => void) | null;
}

/** One person's chat of a task. */
export interface OwnedChat {
  readonly epicId: string;
  readonly chatId: string;
  readonly ownerUserId: string;
}

const entries = new Map<string, ChatLiveMoveState>();

interface UnansweredMoves {
  readonly latest: string;
  readonly waiting: Set<string>;
}

/**
 * Which press is the latest for each chat with one still to be answered. The
 * chat's entry cannot tell: it is what a tab shows, and goes before that.
 */
const unansweredMoves = new Map<string, UnansweredMoves>();
/**
 * Most recent confirmed destination host for `(epicId, chatId)` in this
 * window, kept after the move's entry goes so a late `CHAT_NOT_VISIBLE` close
 * from the fenced source host stays silent even if the cloud list is mid-fetch.
 */
const settledOwners = new Map<string, string>();
/**
 * The latest move this window saw finish, for each chat it saw move, until the
 * cloud says where that chat is.
 */
const finishedMoves = new Map<string, FinishedMoveMark>();

/** What a finished move leaves to tell the records before it from those after. */
export interface FinishedMoveMark extends OwnedChat {
  /** The computer it took the chat to. */
  readonly hostId: string;
  /**
   * The transfer number of the chat's record there, `null` until the task's
   * records have one. The move's answer states none, and a record on another
   * computer can be from before the move, whatever its number.
   */
  readonly transfer: number | null;
}

/** A move of a person's chat that has finished. */
export interface FinishedChatMove extends OwnedChat {
  readonly sourceHostId: string;
  readonly targetHostId: string;
}

let followFinishedMove: (move: FinishedChatMove) => void = () => undefined;

/**
 * Wired by `chat-open-gate.ts` at module load, which puts the open copies of
 * the chat on its new computer: the canvas it writes to imports this module.
 */
export function followFinishedChatMovesWith(
  follow: (move: FinishedChatMove) => void,
): void {
  followFinishedMove = follow;
}

const listeners = new Set<() => void>();

function keyOf(epicId: string, chatId: string): string {
  return JSON.stringify([epicId, chatId]);
}

function notify(): void {
  for (const listener of listeners) listener();
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

export function subscribeChatLiveMoves(listener: () => void): () => void {
  return subscribe(listener);
}

/**
 * Starts tracking a live move for `(epicId, chatId)` and keeps its tab on the
 * target host's own route until the live stream arrives or the move clears.
 */
export function beginChatLiveMove(input: {
  readonly epicId: string;
  readonly chatId: string;
  readonly ownerUserId: string;
  readonly operationId?: string | null;
  readonly sourceHostId: string;
  readonly targetHostId: string;
  readonly targetLabel: string | null;
  readonly carriedMessages: ReadonlyArray<OpenMessage> | null;
  readonly carriedTranscriptWindow: TranscriptWindow | null;
  readonly retry: (() => void) | null;
}): void {
  const operationId = input.operationId ?? null;
  if (operationId !== null) noteMovePress(input, operationId);
  clearMovedChatStreamFailures({
    epicId: input.epicId,
    chatId: input.chatId,
    originHostId: input.sourceHostId,
    excludeHostId: input.targetHostId,
  });
  entries.set(keyOf(input.epicId, input.chatId), {
    epicId: input.epicId,
    chatId: input.chatId,
    ownerUserId: input.ownerUserId,
    operationId,
    sourceHostId: input.sourceHostId,
    targetHostId: input.targetHostId,
    targetLabel: input.targetLabel,
    phase: "moving",
    accepted: false,
    errorMessage: null,
    carriedMessages: input.carriedMessages,
    carriedTranscriptWindow: input.carriedTranscriptWindow,
    retry: input.retry,
  });
  notify();
}

function noteMovePress(chat: OwnedChat, operationId: string): void {
  const key = ownedChatKeyOf(chat);
  const waiting = unansweredMoves.get(key)?.waiting ?? new Set<string>();
  waiting.add(operationId);
  unansweredMoves.set(key, { latest: operationId, waiting });
}

/**
 * Takes a press as answered, by a result or an error, and says whether the
 * answer counts: that of any press but the chat's latest changes nothing.
 */
export function settleChatMovePress(
  chat: OwnedChat,
  operationId: string,
): boolean {
  const key = ownedChatKeyOf(chat);
  const moves = unansweredMoves.get(key);
  if (moves === undefined) return false;
  moves.waiting.delete(operationId);
  if (moves.waiting.size === 0) unansweredMoves.delete(key);
  return moves.latest === operationId;
}

function matchesOperation(
  existing: ChatLiveMoveState | undefined,
  operationId: string | null | undefined,
): boolean {
  if (operationId === undefined || operationId === null) return true;
  return existing?.operationId === operationId;
}

/**
 * Takes the answer of `chat.continueHere`, which names the authoritative
 * destination `ownerHostId`. The move is finished by that answer alone: the
 * chat's open copies follow it also where its entry is gone, which the chat's
 * own tab or the person can have cleared by then. Its own entry, if still
 * there, goes to `ownerHostId`, which can be another host than the one asked
 * for (e.g. `already-moved`).
 *
 * Asked only for an answer that counts ({@link settleChatMovePress}).
 */
export function completeChatLiveMoveRequest(input: {
  readonly epicId: string;
  readonly chatId: string;
  readonly ownerUserId: string;
  readonly operationId?: string | null;
  readonly sourceHostId: string;
  readonly ownerHostId: string;
  readonly targetLabel: string | null;
}): void {
  const key = keyOf(input.epicId, input.chatId);
  settledOwners.set(key, input.ownerHostId);
  noteFinishedMove(input);
  clearMovedChatStreamFailures({
    epicId: input.epicId,
    chatId: input.chatId,
    originHostId: input.sourceHostId,
    excludeHostId: input.ownerHostId,
  });
  const prior = entries.get(key);
  if (prior === undefined || !matchesOperation(prior, input.operationId))
    return;
  if (input.ownerHostId === input.sourceHostId) {
    dropEntry(key);
    return;
  }
  entries.set(key, {
    ...prior,
    operationId: prior.operationId ?? input.operationId ?? null,
    sourceHostId: input.sourceHostId,
    targetHostId: input.ownerHostId,
    targetLabel: input.targetLabel ?? prior.targetLabel,
    phase: "moving",
    accepted: true,
    errorMessage: null,
  });
  notify();
}

/**
 * Records a clean inline failure state with retry/change-host actions when a
 * live move fails.
 *
 * When `operationId` is supplied, ignores stale errors from an earlier press
 * or a move the user already dismissed.
 */
export function failChatLiveMove(input: {
  readonly epicId: string;
  readonly chatId: string;
  readonly ownerUserId: string;
  readonly operationId?: string | null;
  readonly sourceHostId: string;
  readonly targetHostId: string;
  readonly targetLabel: string | null;
  readonly errorMessage: string | null;
  readonly retry: (() => void) | null;
}): void {
  const key = keyOf(input.epicId, input.chatId);
  const existing = entries.get(key);
  if (!matchesOperation(existing, input.operationId)) return;
  entries.set(key, {
    epicId: input.epicId,
    chatId: input.chatId,
    ownerUserId: input.ownerUserId,
    operationId: existing?.operationId ?? input.operationId ?? null,
    sourceHostId: existing?.sourceHostId ?? input.sourceHostId,
    targetHostId: existing?.targetHostId ?? input.targetHostId,
    targetLabel: existing?.targetLabel ?? input.targetLabel,
    phase: "failed",
    accepted: false,
    errorMessage: input.errorMessage,
    carriedMessages: null,
    carriedTranscriptWindow: null,
    retry: input.retry ?? existing?.retry ?? null,
  });
  notify();
}

function dropEntry(key: string): void {
  entries.delete(key);
  notify();
}

/** Clears `move`, as {@link chatMoveOfTab} gave it, if it still stands so. */
export function clearChatLiveMove(move: ChatLiveMoveState): void {
  const key = keyOf(move.epicId, move.chatId);
  if (entries.get(key) === move) dropEntry(key);
}

/** Clears the live-move entry only when it still belongs to `operationId`. */
export function clearChatLiveMoveForOperation(
  epicId: string,
  chatId: string,
  operationId: string,
): void {
  const key = keyOf(epicId, chatId);
  if (entries.get(key)?.operationId === operationId) dropEntry(key);
}

/**
 * The move under way or failed of the chat a tab is of, `null` for none. It is
 * the tab's only on the computer it leaves or goes to, and only where the tab
 * can be its owner's: another person's chat can bear the same id there.
 */
export function chatMoveOfTab(tab: AskedChatTab): ChatLiveMoveState | null {
  const move = entries.get(keyOf(tab.epicId, tab.chatId));
  return move !== undefined &&
    (tab.hostId === move.sourceHostId || tab.hostId === move.targetHostId) &&
    canBeTabOf(move.ownerUserId, tab)
    ? move
    : null;
}

/**
 * Whether a chat session's close at `hostId` is from an earlier move there,
 * while `liveMove` still waits for the host to take it.
 */
export function isEarlierMoveClose(
  liveMove: ChatLiveMoveState,
  hostId: string,
  fatalCode: string,
): boolean {
  return (
    fatalCode === CHAT_MOVE_FAILED &&
    liveMove.phase === "moving" &&
    !liveMove.accepted &&
    liveMove.targetHostId === hostId
  );
}

/**
 * Whether a move under way brings the chat to its host: that of `tab`, or any
 * chat at the address where the caller has no tab (`null`).
 */
export function isChatLiveMoveActiveForHost(
  chat: ChatServingKey,
  tab: AskedChatTab | null,
): boolean {
  const move =
    tab === null
      ? entries.get(keyOf(chat.epicId, chat.chatId))
      : chatMoveOfTab(tab);
  return move?.phase === "moving" && move.targetHostId === chat.hostId;
}

function subscribeTabMoves(listener: () => void): () => void {
  const stopMoves = subscribe(listener);
  const stopOwners = subscribeKnownChatTileOwners(listener);
  return () => {
    stopMoves();
    stopOwners();
  };
}

export function useChatMoveOfTab(tab: AskedChatTab): ChatLiveMoveState | null {
  const read = () => chatMoveOfTab(tab);
  return useSyncExternalStore(subscribeTabMoves, read, read);
}

/** {@link isChatLiveMoveActiveForHost}, re-read on every change. */
export function useChatLiveMoveActiveForHost(
  chat: ChatServingKey,
  tab: AskedChatTab | null,
): boolean {
  const read = () => isChatLiveMoveActiveForHost(chat, tab);
  return useSyncExternalStore(subscribeTabMoves, read, read);
}

function ownedChatKeyOf(chat: OwnedChat): string {
  return JSON.stringify([chat.epicId, chat.ownerUserId, chat.chatId]);
}

function noteFinishedMove(
  answer: OwnedChat & {
    readonly sourceHostId: string;
    readonly ownerHostId: string;
  },
): void {
  const { epicId, chatId, ownerUserId, sourceHostId, ownerHostId } = answer;
  if (ownerHostId === sourceHostId) return;
  const chat = { epicId, chatId, ownerUserId };
  finishedMoves.set(ownedChatKeyOf(chat), {
    ...chat,
    hostId: ownerHostId,
    transfer: null,
  });
  followFinishedMove({ ...chat, sourceHostId, targetHostId: ownerHostId });
}

/**
 * The latest move of the chat this window saw finish; `null` for none. Unlike
 * the owner {@link recordChatMovedOwner} records, it is never read off a list.
 */
export function finishedChatMove(chat: OwnedChat): FinishedMoveMark | null {
  return finishedMoves.get(ownedChatKeyOf(chat)) ?? null;
}

/**
 * Takes what the task's loaded records `refs` say of the moves this window saw
 * finish there.
 */
export function noteRecordsOfFinishedMoves(
  epicId: string,
  refs: Readonly<Record<string, ChatRecordRef>>,
): void {
  for (const [key, move] of finishedMoves) {
    if (move.epicId !== epicId) continue;
    const next = finishedMoveInRecords(move, refs);
    if (next !== move) finishedMoves.set(key, next);
  }
}

/**
 * `move` as the records have it. They have it once they give the chat on its
 * new computer the highest transfer number of all: a lower one is from an
 * earlier stay there. Later they can have the chat on another computer alone,
 * with a higher number still: a move made elsewhere since.
 */
function finishedMoveInRecords(
  move: FinishedMoveMark,
  refs: Readonly<Record<string, ChatRecordRef>>,
): FinishedMoveMark {
  const known = move.transfer ?? 0;
  const records = Object.values(refs).filter(
    (ref) => ref.chatId === move.chatId && ref.ownerUserId === move.ownerUserId,
  );
  const taken = records
    .map((ref) => ({
      hostId: ref.hostId,
      transfer: chatRecordWatermarkRank(ref.ownerEpoch),
    }))
    .filter(({ transfer }) => transfer > 0);
  const there = taken.find(({ hostId }) => hostId === move.hostId);
  if (there !== undefined) {
    return there.transfer > known &&
      taken.every((ref) => ref === there || ref.transfer < there.transfer)
      ? { ...move, transfer: there.transfer }
      : move;
  }
  const since = taken.at(0);
  return move.transfer !== null &&
    taken.length === 1 &&
    since !== undefined &&
    since.transfer > known &&
    records.every((ref) => ref.hostId !== move.hostId)
    ? { ...move, ...since }
    : move;
}

/**
 * Ends `move` by the computer the cloud names for its chat. The chat's copies
 * go there, and records alone move them again.
 */
export function endFinishedMove(move: FinishedMoveMark, hostId: string): void {
  if (finishedChatMove(move) !== move) return;
  finishedMoves.delete(ownedChatKeyOf(move));
  if (hostId === move.hostId) return;
  const { epicId, chatId, ownerUserId } = move;
  followFinishedMove({
    epicId,
    chatId,
    ownerUserId,
    sourceHostId: move.hostId,
    targetHostId: hostId,
  });
}

/** Records a confirmed owner host after a move or redirect settles. */
export function recordChatMovedOwner(
  epicId: string,
  chatId: string,
  ownerHostId: string,
): void {
  if (ownerHostId.length === 0) return;
  settledOwners.set(keyOf(epicId, chatId), ownerHostId);
}

/**
 * Whether `(epicId, chatId)` is currently moving away from `hostId` or has
 * already settled on a different host in this window. Used to keep old-host
 * `CHAT_NOT_VISIBLE` closes silent.
 */
export function isChatMovingOrMovedAwayFromHost(
  epicId: string,
  chatId: string,
  hostId: string,
): boolean {
  const key = keyOf(epicId, chatId);
  const liveMove = entries.get(key);
  if (liveMove?.phase === "moving") {
    return liveMove.sourceHostId === hostId || liveMove.targetHostId !== hostId;
  }
  const settledOwner = settledOwners.get(key);
  return settledOwner !== undefined && settledOwner !== hostId;
}

export function resetChatLiveMovesForTests(): void {
  entries.clear();
  unansweredMoves.clear();
  settledOwners.clear();
  finishedMoves.clear();
  notify();
}
