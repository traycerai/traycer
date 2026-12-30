import { useCallback, useSyncExternalStore } from "react";
import type { ChatServingKey } from "@traycer-clients/shared/host-client/host-rpc-routing";
import type { FatalErrorDetails } from "@traycer/protocol/framework/ws-protocol";
import type { ChatRunSettings } from "@traycer/protocol/host/agent/gui/subscribe";
import type { OpenMessage } from "@traycer/protocol/host/agent/gui/open-harness-wire";
import { holdChatOnItsHost } from "@/lib/chats/chat-continuing-on-host";
import { CHAT_MOVE_FAILED } from "@/lib/chats/fatal-close-copy";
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
  readonly operationId: string | null;
  readonly sourceHostId: string;
  readonly targetHostId: string;
  readonly targetLabel: string | null;
  readonly phase: "moving" | "failed";
  /** The destination has taken this move, so its chat stream answers for it. */
  readonly accepted: boolean;
  readonly errorMessage: string | null;
  readonly carriedSettings: ChatRunSettings | null;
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
export interface NumberedChatStay {
  readonly ownerHostId: string;
  readonly ownerUserId: string;
  readonly ownerEpoch: number;
}

interface ChatArrival {
  readonly targetHostId: string;
  readonly release: () => void;
  readonly streamSeen: boolean;
}

interface NumberedChatMove {
  readonly arrival: ChatArrival | null;
  readonly press: number;
  readonly operationId: string;
  /** Only a numbered answer can make records override the ordinary owner lookup. */
  readonly answered: boolean;
  readonly waitEnded: boolean;
  readonly confirmed: NumberedChatStay | null;
  readonly pending: (NumberedChatStay & { readonly press: number }) | null;
}

interface TaskChatMoves {
  readonly numbered: Map<string, NumberedChatMove>;
  /** For moves and redirects with no numbered answer or record yet. */
  readonly settled: Map<string, string>;
}

const taskMoves = new Map<string, TaskChatMoves>();

function chatMovesForTask(epicId: string): TaskChatMoves {
  const moves = taskMoves.get(epicId) ?? {
    numbered: new Map(),
    settled: new Map(),
  };
  taskMoves.set(epicId, moves);
  return moves;
}

const listeners = new Map<string, Set<() => void>>();

function keyOf(epicId: string, chatId: string | null): string {
  return JSON.stringify([epicId, chatId]);
}

function notify(epicId: string, key: string): void {
  for (const listener of listeners.get(key) ?? []) listener();
  for (const listener of listeners.get(keyOf(epicId, null)) ?? []) listener();
}

/** A task list watches its own moves. A row watches just its chat. */
export function subscribeChatLiveMoves(
  epicId: string,
  chatId: string | null,
  listener: () => void,
): () => void {
  const key = keyOf(epicId, chatId);
  const group = listeners.get(key) ?? new Set<() => void>();
  listeners.set(key, group);
  group.add(listener);
  return () => {
    group.delete(listener);
    if (!group.size) listeners.delete(key);
  };
}

function useMoveSubscription(epicId: string | null, chatId: string) {
  return useCallback(
    (listener: () => void) =>
      epicId === null
        ? () => {}
        : subscribeChatLiveMoves(epicId, chatId, listener),
    [epicId, chatId],
  );
}

/**
 * Starts tracking a live move for `(epicId, chatId)` and holds the target
 * host on its own route until the live stream arrives or the move clears.
 */
export function beginChatLiveMove(input: {
  readonly onArrival?: (() => void) | null;
  readonly epicId: string;
  readonly chatId: string;
  readonly operationId?: string | null;
  readonly sourceHostId: string;
  readonly targetHostId: string;
  readonly targetLabel: string | null;
  readonly carriedSettings?: ChatRunSettings | null;
  readonly carriedMessages: ReadonlyArray<OpenMessage> | null;
  readonly carriedTranscriptWindow: TranscriptWindow | null;
  readonly retry: (() => void) | null;
}): number {
  const key = keyOf(input.epicId, input.chatId);
  const operationId = input.operationId ?? null;
  let press = 0;
  if (operationId !== null) {
    const numbered = chatMovesForTask(input.epicId).numbered;
    const previous = numbered.get(input.chatId);
    press = (previous?.press ?? 0) + 1;
    numbered.set(input.chatId, {
      press,
      operationId,
      arrival:
        input.onArrival && input.sourceHostId !== input.targetHostId
          ? {
              targetHostId: input.targetHostId,
              release: input.onArrival,
              streamSeen: false,
            }
          : null,
      answered: previous?.answered ?? false,
      waitEnded: false,
      confirmed: previous?.confirmed ?? null,
      pending: null,
    });
  }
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
      operationId,
      sourceHostId: input.sourceHostId,
      targetHostId: input.targetHostId,
      targetLabel: input.targetLabel,
      phase: "moving",
      accepted: false,
      errorMessage: null,
      carriedSettings: input.carriedSettings ?? null,
      carriedMessages: input.carriedMessages,
      carriedTranscriptWindow: input.carriedTranscriptWindow,
      retry: input.retry,
    },
    releaseHostHold,
  });
  notify(input.epicId, key);
  return press;
}

function acquireOrReuseHostHold(
  existing: StoredLiveMoveEntry | undefined,
  chat: ChatServingKey,
): () => void {
  if (
    existing !== undefined &&
    existing.releaseHostHold !== null &&
    existing.state.targetHostId === chat.hostId
  ) {
    return existing.releaseHostHold;
  }
  existing?.releaseHostHold?.();
  return holdChatOnItsHost(chat);
}

function matchesOperation(
  existing: StoredLiveMoveEntry | undefined,
  operationId: string | null | undefined,
): boolean {
  if (operationId === undefined || operationId === null) return true;
  return existing !== undefined && existing.state.operationId === operationId;
}

// An accepted Give can fail after its last chat stream has gone away.
// Bound the unconfirmed wait by the host's GIVE_WAIT_MAX_MS. Expiry
// releases the route without declaring either computer the owner.
function boundUnconfirmedHold(
  epicId: string,
  chatId: string,
  operationId: string | null,
  release: () => void,
): () => void {
  const pending = readNumberedChatMove(epicId, chatId)?.pending;
  if (!pending || operationId === null) return release;
  const deadline = setTimeout(() => {
    if (readNumberedChatMove(epicId, chatId)?.pending === pending)
      clearChatLiveMoveForOperation(epicId, chatId, operationId);
  }, 15 * 60_000);
  return () => {
    clearTimeout(deadline);
    release();
  };
}

/**
 * Updates an in-flight live move once `chat.continueHere` names the
 * authoritative destination `ownerHostId`. Holds `ownerHostId` on its own
 * route if the server resolved a different host (e.g. `already-moved`).
 *
 * When `operationId` is supplied, ignores stale completions from an earlier
 * press or a move the user already dismissed.
 */
export function completeChatLiveMoveRequest(input: {
  readonly epicId: string;
  readonly chatId: string;
  readonly operationId?: string | null;
  readonly sourceHostId: string;
  readonly ownerHostId: string;
  readonly targetLabel: string | null;
}): void {
  const key = keyOf(input.epicId, input.chatId);
  const existing = entries.get(key);
  if (!matchesOperation(existing, input.operationId)) return;
  recordChatMovedOwner(input.epicId, input.chatId, input.ownerHostId);
  clearMovedChatStreamFailures({
    epicId: input.epicId,
    chatId: input.chatId,
    originHostId: input.sourceHostId,
    excludeHostId: input.ownerHostId,
  });
  if (input.ownerHostId === input.sourceHostId) {
    clearChatLiveMove(input.epicId, input.chatId);
    return;
  }
  const releaseHostHold = acquireOrReuseHostHold(existing, {
    hostId: input.ownerHostId,
    epicId: input.epicId,
    chatId: input.chatId,
  });
  const prior = existing?.state ?? {
    operationId: null,
    targetLabel: null,
    carriedSettings: null,
    carriedMessages: null,
    carriedTranscriptWindow: null,
    retry: null,
  };
  const { epicId, chatId } = input;
  const operationId = prior.operationId ?? input.operationId ?? null;
  entries.set(key, {
    state: {
      epicId: input.epicId,
      chatId: input.chatId,
      operationId,
      sourceHostId: input.sourceHostId,
      targetHostId: input.ownerHostId,
      targetLabel: input.targetLabel ?? prior.targetLabel,
      phase: "moving",
      accepted: true,
      errorMessage: null,
      carriedSettings: prior.carriedSettings,
      carriedMessages: prior.carriedMessages,
      carriedTranscriptWindow: prior.carriedTranscriptWindow,
      retry: prior.retry,
    },
    releaseHostHold: boundUnconfirmedHold(
      epicId,
      chatId,
      operationId,
      releaseHostHold,
    ),
  });
  notify(input.epicId, key);
}

// An open stream can prove arrival even if the RPC answer was lost.
// Either can arrive first, and the stream may already have removed the banner.
function endNumberedWait(
  epicId: string,
  chatId: string,
  operationId: string | null | undefined,
  outcomeUnknown: boolean,
): void {
  const numbered = taskMoves.get(epicId)?.numbered;
  const move = numbered?.get(chatId);
  if (!numbered || !move || move.operationId !== operationId) return;
  const ended = { ...move, waitEnded: true, pending: null };
  if (outcomeUnknown && move.arrival?.streamSeen)
    finishArrival(numbered, chatId, ended);
  else
    numbered.set(chatId, {
      ...ended,
      arrival: outcomeUnknown ? move.arrival : null,
    });
}

/**
 * Releases the destination host hold and records a clean inline failure state
 * with retry/change-host actions when a live move fails.
 *
 * When `operationId` is supplied, ignores stale errors from an earlier press
 * or a move the user already dismissed.
 */
export function failChatLiveMove(input: {
  readonly outcomeUnknown?: boolean;
  readonly epicId: string;
  readonly chatId: string;
  readonly operationId?: string | null;
  readonly sourceHostId: string;
  readonly targetHostId: string;
  readonly targetLabel: string | null;
  readonly errorMessage: string | null;
  readonly retry: (() => void) | null;
}): void {
  const key = keyOf(input.epicId, input.chatId);
  const existing = entries.get(key);
  endNumberedWait(
    input.epicId,
    input.chatId,
    input.operationId,
    input.outcomeUnknown === true,
  );
  if (!matchesOperation(existing, input.operationId)) return;
  existing?.releaseHostHold?.();
  entries.set(key, {
    state: {
      epicId: input.epicId,
      chatId: input.chatId,
      operationId: existing?.state.operationId ?? input.operationId ?? null,
      sourceHostId: existing?.state.sourceHostId ?? input.sourceHostId,
      targetHostId: existing?.state.targetHostId ?? input.targetHostId,
      targetLabel: existing?.state.targetLabel ?? input.targetLabel,
      phase: "failed",
      accepted: false,
      errorMessage: input.errorMessage,
      carriedSettings: null,
      carriedMessages: null,
      carriedTranscriptWindow: null,
      retry: input.retry ?? existing?.state.retry ?? null,
    },
    releaseHostHold: null,
  });
  notify(input.epicId, key);
}

/** A destination stream can outlive the tab that opened it. */
export function settleChatLiveMoveFromStream(
  move: ChatLiveMoveState,
  failure: FatalErrorDetails | null,
): void {
  const { epicId, chatId, targetHostId } = move;
  if (getChatLiveMove(epicId, chatId) !== move) return;
  if (failure !== null) {
    failChatLiveMove({ ...move, errorMessage: failure.reason });
    return;
  }
  const numbered = taskMoves.get(epicId)?.numbered;
  const current = numbered?.get(chatId);
  if (
    numbered &&
    current &&
    current.operationId === move.operationId &&
    current.arrival?.targetHostId === targetHostId
  ) {
    if (move.accepted || move.phase === "failed")
      finishArrival(numbered, chatId, current);
    else
      numbered.set(chatId, {
        ...current,
        arrival: { ...current.arrival, streamSeen: true },
      });
  }
  clearChatLiveMove(epicId, chatId);
  clearMovedChatStreamFailures({
    epicId,
    chatId,
    originHostId: null,
    excludeHostId: targetHostId,
  });
}

/** Releases any host hold and removes the live-move entry for `(epicId, chatId)`. */
export function clearChatLiveMove(epicId: string, chatId: string): void {
  const key = keyOf(epicId, chatId);
  const existing = entries.get(key);
  if (existing === undefined) return;
  existing.releaseHostHold?.();
  entries.delete(key);
  notify(epicId, key);
}

/** Clears the live-move entry only when it still belongs to `operationId`. */
export function clearChatLiveMoveForOperation(
  epicId: string,
  chatId: string,
  operationId: string,
): void {
  endPendingChatMove(epicId, chatId, operationId);
  const key = keyOf(epicId, chatId);
  const existing = entries.get(key);
  if (existing === undefined || existing.state.operationId !== operationId) {
    return;
  }
  existing.releaseHostHold?.();
  entries.delete(key);
  notify(epicId, key);
}

/** The press order survives the move surface and resets with the task session. */
export function isChatLiveMoveSuperseded(
  epicId: string,
  chatId: string,
  operationId: string,
  press: number,
): boolean {
  const move = readNumberedChatMove(epicId, chatId);
  return move?.press !== press || move.operationId !== operationId;
}

/** Terminal evidence ends the pending stay without erasing confirmed records. */
export function endPendingChatMove(
  epicId: string,
  chatId: string,
  operationId: string | null | undefined,
): void {
  endNumberedWait(epicId, chatId, operationId, false);
}

/** The numbered wait can outlive the destination's move banner. */
export function endPendingChatMoveOnHost(
  epicId: string,
  chatId: string,
  hostId: string,
): void {
  const move = readNumberedChatMove(epicId, chatId);
  if (
    move?.pending?.ownerHostId === hostId &&
    move.pending.press === move.press
  )
    endPendingChatMove(epicId, chatId, move.operationId);
}

export function* acceptedChatMoves(epicId: string) {
  for (const { state } of entries.values()) {
    if (state.epicId === epicId && state.accepted && state.phase === "moving")
      yield state;
  }
}

export function getChatLiveMove(
  epicId: string,
  chatId: string,
): ChatLiveMoveState | null {
  return entries.get(keyOf(epicId, chatId))?.state ?? null;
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

export function useChatLiveMove(
  epicId: string | null,
  chatId: string,
): ChatLiveMoveState | null {
  const key = epicId === null ? null : keyOf(epicId, chatId);
  const read = useCallback(
    () => (key === null ? null : (entries.get(key)?.state ?? null)),
    [key],
  );
  return useSyncExternalStore(useMoveSubscription(epicId, chatId), read, read);
}

export function useChatLiveMoveActiveForHost(chat: ChatServingKey): boolean {
  const key = keyOf(chat.epicId, chat.chatId);
  const hostId = chat.hostId;
  const read = useCallback(() => {
    const state = entries.get(key)?.state;
    return state?.phase === "moving" && state.targetHostId === hostId;
  }, [hostId, key]);
  return useSyncExternalStore(
    useMoveSubscription(chat.epicId, chat.chatId),
    read,
    read,
  );
}

export function readNumberedChatMove(
  epicId: string,
  chatId: string,
): NumberedChatMove | undefined {
  return taskMoves.get(epicId)?.numbered.get(chatId);
}

function finishArrival(
  numbered: Map<string, NumberedChatMove>,
  chatId: string,
  move: NumberedChatMove,
): void {
  numbered.set(chatId, { ...move, arrival: null });
  move.arrival?.release();
}

/** The record and answer can arrive in either order. Only the same stay confirms the move. */
function reconcileArrival(
  numbered: Map<string, NumberedChatMove>,
  chatId: string,
  move: NumberedChatMove & { readonly confirmed: NumberedChatStay },
  answer: NumberedChatStay,
): boolean {
  const record = move.confirmed;
  const matches =
    record.ownerEpoch === answer.ownerEpoch &&
    record.ownerHostId === answer.ownerHostId;
  if (matches && record.ownerUserId === answer.ownerUserId)
    finishArrival(numbered, chatId, move);
  else numbered.set(chatId, { ...move, arrival: null });
  return matches;
}

// An already-moved reply opens the chat too, but it did not apply this press.
function answeredMove(
  move: NumberedChatMove,
  stay: NumberedChatStay,
  redirected: boolean,
): NumberedChatMove {
  const arrival =
    !redirected && move.arrival?.targetHostId === stay.ownerHostId
      ? move.arrival
      : null;
  return { ...move, answered: true, arrival };
}

/** A successful reply can promise a future stay or state an existing one. */
export function recordNumberedChatAnswer(input: {
  readonly epicId: string;
  readonly chatId: string;
  readonly operationId: string;
  readonly press: number;
  readonly stay: NumberedChatStay;
  readonly confirmed: boolean;
  readonly redirected?: boolean;
}): boolean {
  const { epicId, chatId, operationId, press, stay, confirmed } = input;
  const numbered = taskMoves.get(epicId)?.numbered;
  const move = numbered?.get(chatId);
  if (
    numbered === undefined ||
    move?.press !== press ||
    move.operationId !== operationId
  )
    return false;
  const answered = answeredMove(move, stay, input.redirected === true);
  if (!confirmed && move.waitEnded) {
    numbered.set(chatId, answered);
    return false;
  }
  const prior = move.confirmed;
  if (prior !== null && prior.ownerEpoch >= stay.ownerEpoch)
    return reconcileArrival(
      numbered,
      chatId,
      { ...answered, confirmed: prior },
      stay,
    );
  const next = confirmed
    ? { ...answered, confirmed: stay, pending: null }
    : { ...answered, pending: { ...stay, press } };
  if (confirmed || answered.arrival?.streamSeen)
    finishArrival(numbered, chatId, next);
  else numbered.set(chatId, next);
  return true;
}

/** Called by ownership resolution, including when a closed tab is reopened. */
export function observeNumberedChatRecord(
  epicId: string,
  chatId: string,
  stay: NumberedChatStay,
): void {
  const numbered = taskMoves.get(epicId)?.numbered;
  const move = numbered?.get(chatId);
  if (numbered === undefined || move === undefined) return;
  const { confirmed, pending } = move;
  if (confirmed !== null && confirmed.ownerEpoch >= stay.ownerEpoch) return;
  const observed = { ...move, confirmed: stay };
  if (pending === null || pending.ownerEpoch > stay.ownerEpoch) {
    numbered.set(chatId, observed);
    return;
  }
  reconcileArrival(numbered, chatId, { ...observed, pending: null }, pending);
}

/** Records an unnumbered owner host for ordinary redirects and legacy moves. */
export function recordChatMovedOwner(
  epicId: string,
  chatId: string,
  ownerHostId: string,
): void {
  if (ownerHostId.length === 0) return;
  const move = readNumberedChatMove(epicId, chatId);
  const stay =
    move?.answered === true ? (move.pending ?? move.confirmed) : null;
  if (stay === null) {
    chatMovesForTask(epicId).settled.set(chatId, ownerHostId);
    return;
  }
  const liveMove = getChatLiveMove(epicId, chatId);
  if (
    stay.ownerHostId === ownerHostId &&
    liveMove?.accepted &&
    liveMove.targetHostId !== ownerHostId
  ) {
    clearChatLiveMove(epicId, chatId);
  }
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
  const move = readNumberedChatMove(epicId, chatId);
  const settledOwner =
    (move?.answered === true
      ? (move.pending ?? move.confirmed)?.ownerHostId
      : undefined) ?? taskMoves.get(epicId)?.settled.get(chatId);
  return settledOwner !== undefined && settledOwner !== hostId;
}

/** Drops the viewer's move state when the task session is discarded. */
export function discardChatMovesForTask(epicId: string): void {
  taskMoves.delete(epicId);
  for (const entry of entries.values()) {
    if (entry.state.epicId === epicId)
      clearChatLiveMove(epicId, entry.state.chatId);
  }
}

export function discardAllChatMoves(): void {
  const active = Array.from(entries.values());
  for (const entry of active) entry.releaseHostHold?.();
  entries.clear();
  taskMoves.clear();
  for (const { state } of active)
    notify(state.epicId, keyOf(state.epicId, state.chatId));
}

export function resetChatLiveMovesForTests(): void {
  discardAllChatMoves();
}
