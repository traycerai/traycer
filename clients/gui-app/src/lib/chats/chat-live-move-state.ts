import { useCallback, useSyncExternalStore } from "react";
import type { ChatServingKey } from "@traycer-clients/shared/host-client/host-rpc-routing";
import type { OpenMessage } from "@traycer/protocol/host/agent/gui/open-harness-wire";
import { holdChatOnItsHost } from "@/lib/chats/chat-continuing-on-host";
import { CHAT_MOVE_FAILED } from "@/lib/chats/fatal-close-copy";
import {
  canBeTabOf,
  subscribeKnownChatTileOwners,
  type AskedChatTab,
} from "@/lib/chats/known-chat-tile-owner";
import type { TranscriptWindow } from "@/stores/chats/transcript-window";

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
 * Also holds the destination host on its own route (`holdChatOnItsHost`) so
 * the serving witness's transitional `catching-up` state does not bounce the
 * tab to the pool while `awaitPendingTransfer` is already pausing the live
 * `chat.subscribe` stream on the destination host.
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

interface StoredLiveMoveEntry {
  readonly state: ChatLiveMoveState;
  readonly releaseHostHold: (() => void) | null;
}

const entries = new Map<string, StoredLiveMoveEntry>();
/**
 * Most recent confirmed destination host for `(epicId, chatId)` in this
 * window, kept after the move's entry goes so a late `CHAT_NOT_VISIBLE` close
 * from the fenced source host stays silent even if the cloud list is mid-fetch.
 */
const settledOwners = new Map<string, string>();
/** The latest move this window saw finish, for each chat it saw move. */
const finishedMoves = new Map<string, FinishedMoveMark>();

/** What a finished move leaves to tell the records before it from those after. */
export interface FinishedMoveMark {
  /** The computer it took the chat to. */
  readonly hostId: string;
  /**
   * The least transfer number the move can have. Its answer states none, and it
   * is above those of the transfers before it.
   */
  readonly leastTransfer: number;
}

/** A move of a person's chat that has finished. */
export interface FinishedChatMove {
  readonly epicId: string;
  readonly chatId: string;
  readonly ownerUserId: string;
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
 * Starts tracking a live move for `(epicId, chatId)` and holds the target
 * host on its own route until the live stream arrives or the move clears.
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
  const key = keyOf(input.epicId, input.chatId);
  const prior = entries.get(key);
  prior?.releaseHostHold?.();
  clearMovedChatStreamFailures({
    epicId: input.epicId,
    chatId: input.chatId,
    originHostId: input.sourceHostId,
    excludeHostId: input.targetHostId,
  });
  const releaseHostHold = holdChatOnItsHost({
    hostId: input.targetHostId,
    epicId: input.epicId,
    chatId: input.chatId,
  });
  entries.set(key, {
    state: {
      epicId: input.epicId,
      chatId: input.chatId,
      ownerUserId: input.ownerUserId,
      operationId: input.operationId ?? null,
      sourceHostId: input.sourceHostId,
      targetHostId: input.targetHostId,
      targetLabel: input.targetLabel,
      phase: "moving",
      accepted: false,
      errorMessage: null,
      carriedMessages: input.carriedMessages,
      carriedTranscriptWindow: input.carriedTranscriptWindow,
      retry: input.retry,
    },
    releaseHostHold,
  });
  notify();
}

function acquireOrReuseHostHold(
  existing: StoredLiveMoveEntry,
  chat: ChatServingKey,
): () => void {
  if (
    existing.releaseHostHold !== null &&
    existing.state.targetHostId === chat.hostId
  ) {
    return existing.releaseHostHold;
  }
  existing.releaseHostHold?.();
  return holdChatOnItsHost(chat);
}

function matchesOperation(
  existing: StoredLiveMoveEntry | undefined,
  operationId: string | null | undefined,
): boolean {
  if (operationId === undefined || operationId === null) return true;
  return existing !== undefined && existing.state.operationId === operationId;
}

/**
 * Takes the answer of `chat.continueHere`, which names the authoritative
 * destination `ownerHostId`. The move is finished by that answer alone: the
 * chat's open copies follow it also where its entry is gone, which the chat's
 * own tab or the person can have cleared by then. An entry still there holds
 * `ownerHostId` on its own route if the server resolved a different host (e.g.
 * `already-moved`).
 *
 * When `operationId` is supplied, ignores the answer of an earlier press.
 */
export function completeChatLiveMoveRequest(input: {
  readonly epicId: string;
  readonly chatId: string;
  readonly ownerUserId: string;
  /** The transfer number of the chat's record on `sourceHostId` at the press. */
  readonly sourceTransfer: number;
  readonly operationId?: string | null;
  readonly sourceHostId: string;
  readonly ownerHostId: string;
  readonly targetLabel: string | null;
}): void {
  const key = keyOf(input.epicId, input.chatId);
  const existing = entries.get(key);
  if (existing !== undefined && !matchesOperation(existing, input.operationId))
    return;
  settledOwners.set(key, input.ownerHostId);
  noteFinishedMove(input);
  clearMovedChatStreamFailures({
    epicId: input.epicId,
    chatId: input.chatId,
    originHostId: input.sourceHostId,
    excludeHostId: input.ownerHostId,
  });
  if (existing === undefined) return;
  if (input.ownerHostId === input.sourceHostId) {
    dropEntry(key, existing);
    return;
  }
  const releaseHostHold = acquireOrReuseHostHold(existing, {
    hostId: input.ownerHostId,
    epicId: input.epicId,
    chatId: input.chatId,
  });
  const prior = existing.state;
  entries.set(key, {
    state: {
      ...prior,
      operationId: prior.operationId ?? input.operationId ?? null,
      sourceHostId: input.sourceHostId,
      targetHostId: input.ownerHostId,
      targetLabel: input.targetLabel ?? prior.targetLabel,
      phase: "moving",
      accepted: true,
      errorMessage: null,
    },
    releaseHostHold,
  });
  notify();
}

/**
 * Releases the destination host hold and records a clean inline failure state
 * with retry/change-host actions when a live move fails.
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
  existing?.releaseHostHold?.();
  entries.set(key, {
    state: {
      epicId: input.epicId,
      chatId: input.chatId,
      ownerUserId: input.ownerUserId,
      operationId: existing?.state.operationId ?? input.operationId ?? null,
      sourceHostId: existing?.state.sourceHostId ?? input.sourceHostId,
      targetHostId: existing?.state.targetHostId ?? input.targetHostId,
      targetLabel: existing?.state.targetLabel ?? input.targetLabel,
      phase: "failed",
      accepted: false,
      errorMessage: input.errorMessage,
      carriedMessages: null,
      carriedTranscriptWindow: null,
      retry: input.retry ?? existing?.state.retry ?? null,
    },
    releaseHostHold: null,
  });
  notify();
}

function dropEntry(key: string, entry: StoredLiveMoveEntry): void {
  entry.releaseHostHold?.();
  entries.delete(key);
  notify();
}

/** Clears `move`, as {@link chatMoveOfTab} gave it, if it still stands so. */
export function clearChatLiveMove(move: ChatLiveMoveState): void {
  const key = keyOf(move.epicId, move.chatId);
  const existing = entries.get(key);
  if (existing?.state === move) dropEntry(key, existing);
}

/** Clears the live-move entry only when it still belongs to `operationId`. */
export function clearChatLiveMoveForOperation(
  epicId: string,
  chatId: string,
  operationId: string,
): void {
  const key = keyOf(epicId, chatId);
  const existing = entries.get(key);
  if (existing?.state.operationId === operationId) dropEntry(key, existing);
}

/**
 * Whether a newer live move with a different `operationId` has superseded
 * `operationId` for `(epicId, chatId)`.
 */
export function isChatLiveMoveSuperseded(
  epicId: string,
  chatId: string,
  operationId: string,
): boolean {
  const existing = entries.get(keyOf(epicId, chatId));
  return (
    existing !== undefined &&
    existing.state.operationId !== null &&
    existing.state.operationId !== operationId
  );
}

/**
 * The move under way or failed of the chat a tab is of, `null` for none. It is
 * the tab's only on the computer it leaves or goes to, and only where the tab
 * can be its owner's: another person's chat can bear the same id there.
 */
export function chatMoveOfTab(tab: AskedChatTab): ChatLiveMoveState | null {
  const move = entries.get(keyOf(tab.epicId, tab.chatId))?.state;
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

export function isChatLiveMoveActiveForHost(chat: ChatServingKey): boolean {
  const state = entries.get(keyOf(chat.epicId, chat.chatId))?.state;
  return state?.phase === "moving" && state.targetHostId === chat.hostId;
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

export function useChatLiveMoveActiveForHost(chat: ChatServingKey): boolean {
  const key = keyOf(chat.epicId, chat.chatId);
  const hostId = chat.hostId;
  const read = useCallback(() => {
    const state = entries.get(key)?.state;
    return state?.phase === "moving" && state.targetHostId === hostId;
  }, [hostId, key]);
  return useSyncExternalStore(subscribe, read, read);
}

function ownedChatKeyOf(chat: {
  readonly epicId: string;
  readonly chatId: string;
  readonly ownerUserId: string;
}): string {
  return JSON.stringify([chat.epicId, chat.ownerUserId, chat.chatId]);
}

function noteFinishedMove(answer: {
  readonly epicId: string;
  readonly chatId: string;
  readonly ownerUserId: string;
  readonly sourceHostId: string;
  readonly ownerHostId: string;
  readonly sourceTransfer: number;
}): void {
  const { epicId, chatId, ownerUserId, sourceHostId, ownerHostId } = answer;
  if (ownerHostId === sourceHostId) return;
  const chat = { epicId, chatId, ownerUserId };
  const key = ownedChatKeyOf(chat);
  const before = finishedMoves.get(key);
  // The records can still lack the move that brought it to the source.
  const known = before?.hostId === sourceHostId ? before.leastTransfer : 0;
  finishedMoves.set(key, {
    hostId: ownerHostId,
    leastTransfer: Math.max(known, answer.sourceTransfer) + 1,
  });
  followFinishedMove({ ...chat, sourceHostId, targetHostId: ownerHostId });
}

/**
 * The latest move of the chat this window saw finish; `null` for none. Unlike
 * the owner {@link recordChatMovedOwner} records, it is never read off a list.
 */
export function finishedChatMove(chat: {
  readonly epicId: string;
  readonly chatId: string;
  readonly ownerUserId: string;
}): FinishedMoveMark | null {
  return finishedMoves.get(ownedChatKeyOf(chat)) ?? null;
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
  const liveMove = entries.get(key)?.state;
  if (liveMove?.phase === "moving") {
    return liveMove.sourceHostId === hostId || liveMove.targetHostId !== hostId;
  }
  const settledOwner = settledOwners.get(key);
  return settledOwner !== undefined && settledOwner !== hostId;
}

export function resetChatLiveMovesForTests(): void {
  for (const entry of entries.values()) {
    entry.releaseHostHold?.();
  }
  entries.clear();
  settledOwners.clear();
  finishedMoves.clear();
  notify();
}
