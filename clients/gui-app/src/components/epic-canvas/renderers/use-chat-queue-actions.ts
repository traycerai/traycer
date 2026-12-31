import { mapComposerBlocks } from "@/lib/composer/composer-block-mapping";
import type { ChatDraftAddress } from "@/lib/drafts/chat-draft-address";
import {
  type RefObject,
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import { useStore } from "zustand";
import { useShallow } from "zustand/react/shallow";
import { v4 as uuidv4 } from "uuid";
import type {
  ChatActiveTurn,
  ChatQueueSteerRestartReason,
  OpenChatQueuedItem,
  OpenChatQueuedPromptItem,
  ChatRunSettings,
} from "@traycer/protocol/host/agent/gui/subscribe";
import type { WaitingDialogMode } from "@/components/chat/segments/steer-settings-conflict-dialog";
import type { QueueEditBox } from "@/components/chat/composer/chat-composer";
import { composingChatTiles } from "@/components/chat/composer/composer-composition";
import { normalizeComposerContentWithSelection } from "@/lib/composer/composer-content-normalizer";
import { jsonValuesEqual } from "@/lib/json-values-equal";
import type { JsonContent } from "@traycer/protocol/common/registry";
import {
  isChatRunInProgress,
  type ChatSessionState,
  type ChatSessionStoreHandle,
  type SteerRestartRefusal,
} from "@/stores/chats/chat-session-store";
import { queueItemsInFlight } from "@/stores/chats/queue-edit-custody";
import {
  decideSteerSettings,
  type AgentSwitch,
} from "@/lib/chats/decide-steer-settings";
import { useSettingsStore } from "@/stores/settings/settings-store";
import type { ChatActions } from "@/hooks/chats/use-chat-actions";
import {
  endDraftAside,
  setDraftAside,
  takeRequestsFromQueue,
} from "@/lib/factory-dashboard/drafted-requests";
import {
  EMPTY_COMPOSER_DRAFT,
  recordComposerAuthoredEdit,
  selectComposerDraft,
  useComposerDraftStore,
} from "@/stores/composer/composer-draft-store";
import {
  hostHeldImageHashes,
  clearHostHeldImageHashes,
  setHostHeldImageHashes,
} from "@/lib/composer/host-held-image-hashes";
import {
  holdComposerContentImageRoots,
  releaseComposerContentImageRoots,
} from "@/lib/composer/composer-content-image-roots";
import { blobHashesFromContent } from "@/lib/drafts/draft-write-codec";
import type { QueueEditFollowUpReplacement } from "@/stores/chats/queue-edit-custody";
import { queuedPromptHasBegun } from "@/stores/chats/chat-effective-queue";
import { contentHasInput } from "@/lib/composer/composer-blocks";
import {
  sameDraftHostContent,
  sameJsonContent,
} from "@/stores/home/landing-draft-content";
import { appendBelow } from "@/components/chat/quote/append-quote-to-draft";
import {
  heldReplyQuoteOf,
  withHeldReplyQuote,
  type HeldReplyQuote,
} from "@/components/courier/courier-reply-quote";
import { toast } from "sonner";
import type {
  WaitingSend,
  WaitingSendOffer,
} from "@/components/chat/waiting-send-context";
import type { ChatTileUiAction } from "./chat-tile-session-state";

const SETTINGS_RESTART_REASONS: ReadonlyArray<ChatQueueSteerRestartReason> = [
  "settings",
];

/**
 * The question a person's message waiting for the running turn asks, decided
 * when it opens and bound to that turn and to the item as it was then
 * (`itemUpdatedAt`): any change to either closes it unanswered, and nothing
 * changes it while it is open.
 * - `restart`: the turn cannot take it (other settings, a harness that cannot
 *   steer, or the host's refusal of this tile's Send now, `refusal`);
 *   answering ends the turn and sends it, confirmed.
 * - `send_now`: the turn might take it; answering tries an unconfirmed steer
 *   and closes. The host takes it, keeps it queued, or refuses: a refusal opens
 *   nothing, and the next tap on Waiting asks about ending the turn.
 * - `explain`: nothing can be sent now (the turn is stopping, or this chat
 *   cannot act); it only says why it waits.
 */
interface WaitingSendQuestion {
  readonly queueItemId: string;
  readonly turnId: string;
  readonly itemUpdatedAt: number;
  readonly kind: "restart" | "send_now" | "explain";
  readonly reasons: ReadonlyArray<ChatQueueSteerRestartReason>;
  readonly changed: ReadonlyArray<string>;
  readonly agentSwitch: AgentSwitch | null;
  /** The host's own reason the item was held, when it named one. */
  readonly heldReason: string | null;
  /** The refusal a `restart` answers, taken from the store once answered. */
  readonly refusal: SteerRestartRefusal | null;
}

/** A Send now this tile sent, with the turn and the item as they were then. */
interface SentNow {
  readonly queueItemId: string;
  readonly turnId: string;
  readonly itemUpdatedAt: number;
}

/**
 * The host's refusals of this tile's Send now for the item (`initiatorId`):
 * the one that still speaks for the item as it is and the turn now running,
 * and the others, which speak for nothing any more.
 */
function sendNowRefusals(
  state: ChatSessionState,
  initiatorId: string,
  queueItemId: string,
  sent: ReadonlyMap<string, SentNow>,
): {
  readonly current: SteerRestartRefusal | null;
  readonly stale: ReadonlyArray<SteerRestartRefusal>;
} {
  const turnId = state.activeTurn?.turnId ?? null;
  const item = waitingPromptItem(state, queueItemId);
  let current: SteerRestartRefusal | null = null;
  const stale: SteerRestartRefusal[] = [];
  for (const refusal of state.steerRestartRefusals) {
    if (
      refusal.initiatorId !== initiatorId ||
      refusal.queueItemId !== queueItemId
    ) {
      continue;
    }
    const send = sent.get(refusal.clientActionId);
    const holds =
      send !== undefined &&
      turnId !== null &&
      refusal.turnId === turnId &&
      send.turnId === turnId &&
      item?.updatedAt === send.itemUpdatedAt;
    if (!holds) stale.push(refusal);
    else {
      if (current !== null) stale.push(current);
      current = refusal;
    }
  }
  return { current, stale };
}

/** The person's waiting prompt the question is about, while it still waits. */
function waitingPromptItem(
  state: ChatSessionState,
  queueItemId: string,
): OpenChatQueuedPromptItem | null {
  const item = state.queue.items.find(
    (candidate) => candidate.queueItemId === queueItemId,
  );
  if (item === undefined || item.kind !== "prompt") return null;
  if (item.delivery !== "next_turn") return null;
  if (item.status !== "pending" && item.status !== "fallback") return null;
  return item;
}

/** Whether a frame about the item may be sent now. */
function canActOnWaitingItem(
  state: ChatSessionState,
  queueItemId: string,
): boolean {
  return (
    chatCanActOnWaitingSends(state) &&
    !queueItemsInFlight(state.pendingActions).has(queueItemId)
  );
}

/**
 * Whether this chat can answer a waiting message's question at all: it is
 * connected, may act, and a turn runs that is not stopping.
 */
function chatCanActOnWaitingSends(state: ChatSessionState): boolean {
  return (
    state.connectionStatus === "open" &&
    state.access?.canAct === true &&
    state.activeTurn !== null &&
    state.activeTurn.status !== "stopping"
  );
}

/**
 * What a host's refusal that names other settings says differs: the labels
 * and agent switch of `settings` against the running turn, or none.
 */
function refusedSettingsAsked(
  activeTurn: ChatActiveTurn | null,
  settings: ChatRunSettings | null,
  reasons: ReadonlyArray<ChatQueueSteerRestartReason>,
): Pick<WaitingSendQuestion, "changed" | "agentSwitch"> {
  const decision = reasons.includes("settings")
    ? decideSteerSettings(activeTurn, settings)
    : null;
  return decision?.kind === "interrupt_restart"
    ? { changed: decision.changed, agentSwitch: decision.agentSwitch }
    : { changed: [], agentSwitch: null };
}

/**
 * What the question about a waiting message offers, whether or not it can be
 * answered now: ending the turn (`restart`: other settings, a harness that
 * cannot steer, or the host's refusal), or an unconfirmed steer (`send_now`).
 */
function waitingSendStep(
  activeTurn: ChatActiveTurn,
  item: OpenChatQueuedPromptItem,
  refusal: SteerRestartRefusal | null,
): Pick<WaitingSendQuestion, "reasons" | "changed" | "agentSwitch"> & {
  readonly kind: "restart" | "send_now";
} {
  if (refusal !== null) {
    return {
      kind: "restart",
      reasons: refusal.reasons,
      ...refusedSettingsAsked(activeTurn, item.settings, refusal.reasons),
    };
  }
  const decision = decideSteerSettings(activeTurn, item.settings);
  if (decision.kind === "interrupt_restart") {
    return {
      kind: "restart",
      reasons: SETTINGS_RESTART_REASONS,
      changed: decision.changed,
      agentSwitch: decision.agentSwitch,
    };
  }
  if (!activeTurn.sameTurnSteeringSupported) {
    return {
      kind: "restart",
      reasons: ["harness"],
      changed: [],
      agentSwitch: null,
    };
  }
  return { kind: "send_now", reasons: [], changed: [], agentSwitch: null };
}

/**
 * What a tap on a waiting message's "Waiting" leads to, by its queue item,
 * before the tap: the question's offer, and whether a frame about the item
 * is on its way (`pending`: a tap does nothing). `null` where the question
 * could only explain: the word is then text, and opens nothing.
 */
function waitingSendOffer(
  state: ChatSessionState,
  queueItemId: string,
  refusal: SteerRestartRefusal | null,
): WaitingSendOffer | null {
  const activeTurn = state.activeTurn;
  const item = waitingPromptItem(state, queueItemId);
  if (activeTurn === null || item === null) return null;
  if (!chatCanActOnWaitingSends(state)) return null;
  const step = waitingSendStep(activeTurn, item, refusal);
  return {
    queueItemId,
    action: step.kind === "restart" ? "end_turn" : "send_now",
    pending: queueItemsInFlight(state.pendingActions).has(queueItemId),
  };
}

/**
 * Every waiting message's offer, one string each, so a store update that
 * changes none (a streamed token) re-renders nothing: the action, then
 * `1` or `0` for pending, then the queue item's id, which may hold a colon.
 */
function waitingSendOfferTokens(
  state: ChatSessionState,
  initiatorId: string,
  sent: ReadonlyMap<string, SentNow>,
): string[] {
  const tokens: string[] = [];
  for (const item of state.queue.items) {
    if (item.kind !== "prompt") continue;
    const { queueItemId } = item;
    const refusal = sendNowRefusals(state, initiatorId, queueItemId, sent);
    const offer = waitingSendOffer(state, queueItemId, refusal.current);
    if (offer === null) continue;
    tokens.push(
      `${offer.action}:${offer.pending ? "1" : "0"}:${offer.queueItemId}`,
    );
  }
  return tokens;
}

function waitingSendOffersFromTokens(
  tokens: ReadonlyArray<string>,
): ReadonlyMap<string, WaitingSendOffer> {
  const offers = new Map<string, WaitingSendOffer>();
  for (const token of tokens) {
    const action = token.startsWith("end_turn:") ? "end_turn" : "send_now";
    const rest = token.slice(action.length + 1);
    const queueItemId = rest.slice(2);
    offers.set(queueItemId, {
      queueItemId,
      action,
      pending: rest.startsWith("1"),
    });
  }
  return offers;
}

/**
 * The question for `queueItemId` now, or `null` when it no longer waits.
 * `refusal`: the host's current refusal of this tile's Send now for it.
 */
function waitingSendQuestion(
  state: ChatSessionState,
  queueItemId: string,
  refusal: SteerRestartRefusal | null,
): WaitingSendQuestion | null {
  const activeTurn = state.activeTurn;
  const item = waitingPromptItem(state, queueItemId);
  if (activeTurn === null || item === null) return null;
  const bound = {
    queueItemId,
    turnId: activeTurn.turnId,
    itemUpdatedAt: item.updatedAt,
    heldReason: item.fallbackReason,
    refusal: null,
  };
  const step = waitingSendStep(activeTurn, item, refusal);
  return {
    ...bound,
    ...step,
    kind: canActOnWaitingItem(state, queueItemId) ? step.kind : "explain",
    refusal,
  };
}

/** Whether the question still names the same turn and the same item. */
function waitingQuestionHolds(
  state: ChatSessionState,
  question: WaitingSendQuestion,
): boolean {
  const item = waitingPromptItem(state, question.queueItemId);
  return (
    item !== null &&
    item.updatedAt === question.itemUpdatedAt &&
    state.activeTurn?.turnId === question.turnId
  );
}

// Shown once when a queued message leaves the queue under an open edit whose
// text was changed, the changed text kept in the composer.
const EDITED_ROW_STARTED_NOTICE =
  "This message started before your edit was saved. Your changes are in the composer.";
const EDITED_ROW_REMOVED_NOTICE =
  "This message was removed before your edit was saved. Your changes are in the composer.";

interface MovedBlock {
  readonly queueItemId: string;
  readonly messageId: string;
  readonly start: number;
  readonly source: JsonContent;
  readonly content: JsonContent;
}

function afterPrepend(
  moves: readonly MovedBlock[],
  count: number,
): MovedBlock[] {
  return moves.map((move) => ({ ...move, start: move.start + count }));
}

function watchMovedDraft(
  address: ChatDraftAddress,
  onChange: (document: JsonContent | null) => void,
): () => void {
  const id = selectComposerDraft(
    useComposerDraftStore.getState().drafts,
    address,
  )?.draftId;
  return useComposerDraftStore.subscribe((state, before) => {
    const live = selectComposerDraft(state.drafts, address);
    const prior = selectComposerDraft(before.drafts, address);
    if (live === prior) return;
    if (!live || live.draftId !== id) onChange(null);
    else if (live.content !== prior?.content) onChange(live.content);
  });
}

// An explicit Move records the row and its own block, never the separator.
// Watch writes so deleting a block and later retyping its words cannot revive it.
function useMovedBlocks(address: ChatDraftAddress) {
  const blocks = useRef<readonly MovedBlock[]>([]);
  const stop = useRef<(() => void) | null>(null);
  const clear = useCallback(() => {
    stop.current?.();
    stop.current = null;
    blocks.current = [];
  }, []);
  useEffect(() => clear, [address, clear]);

  const track = useCallback(
    (moves: readonly MovedBlock[]) => {
      clear();
      if (moves.length === 0) return;
      blocks.current = moves;
      stop.current = watchMovedDraft(address, (document) => {
        if (document === null) {
          clear();
          return;
        }
        const content = document.content ?? [];
        blocks.current = blocks.current.flatMap((move) => {
          const count = move.content.content?.length ?? 0;
          const start = mapComposerBlocks(document, move.start, count);
          if (start === null) return [];
          const unchanged = sameDraftHostContent(move.content, {
            type: "doc",
            content: content.slice(start, start + count),
          });
          return unchanged ? [{ ...move, start }] : [];
        });
        if (blocks.current.length === 0) clear();
      });
    },
    [address, clear],
  );
  return { blocks, track };
}

interface QueuedEditDraftSnapshot {
  readonly moves: readonly MovedBlock[];
  readonly inherited: readonly string[];
  readonly hadDraft: boolean;
  readonly content: JsonContent;
  readonly selection: { readonly from: number; readonly to: number } | null;
  /** The row the edit last loaded and the content it put in the composer. */
  readonly loaded: {
    readonly queueItemId: string;
    readonly settings: ChatRunSettings;
    readonly changedSettings: boolean;
    readonly messageId: string;
    readonly content: JsonContent;
    /** The reply quote held out of `content`, put back with kept text. */
    readonly replyQuote: HeldReplyQuote | null;
  };
}

export interface ChatQueueActionsInput {
  readonly editPending?: () => boolean;
  readonly chatActions: ChatActions;
  readonly handle: ChatSessionStoreHandle;
  readonly nodeId: string;
  /**
   * The mounted TAB, not the chat. Used only as the image-root holder identity:
   * two tiles can show one chat, each with its own saved-draft snapshot in its
   * own ref, and a holder keyed by the chat id would have them share one entry
   * in a process-wide map - so one tile's cleanup releases the other's roots
   * while its restore still needs those bytes. Everything else here is keyed by
   * `nodeId`, correctly: the draft row (the chat in its task) and the host-held
   * hashes are the CHAT's.
   */
  readonly tileInstanceId: string;
  readonly replaceDraftContent: (
    address: ChatDraftAddress,
    content: JsonContent,
    selection: { readonly from: number; readonly to: number } | null,
  ) => void;
  readonly clearDraftContent: (address: ChatDraftAddress) => void;
  readonly currentComposerSettings: ChatRunSettings;
  /**
   * The same tuple after the tile's permission clamp - what may go ON THE WIRE.
   *
   * Separate from `currentComposerSettings` because the two are asked different
   * questions here and only one of them is a frame. Steer sends a
   * `newSettings` tuple that `carriesAutoPermissionMode` inspects, so it takes
   * the clamped value; `handleComposerSettingsChange` compares an incoming edit
   * against what the user is PRESENTED, so it keeps the raw one - comparing
   * against a clamped value would read "no change" for an edit to the very mode
   * the clamp had substituted.
   *
   * Safe to substitute here because `decideSteerSettings` compares harness,
   * model, reasoning effort, service tier and profile - never `permissionMode`
   * - so the clamp cannot move its verdict, and `newSettings` is the tuple it
   * was handed, which is how `confirmSteerRestart` inherits the clamp too: it
   * sends again the tuple the steer was first sent or decided with.
   */
  readonly nextStepSettings: ChatRunSettings;
  readonly currentEpicId: string;
  readonly editingQueueItemId: string | null;
  readonly activeEditingQueueItemId: string | null;
  readonly dispatchUi: (action: ChatTileUiAction) => void;
  readonly setEpicRunSettings: (
    epicId: string,
    settings: ChatRunSettings,
    timestamp: number,
  ) => void;
  /**
   * Fire-and-forget durable sync of the chat's run settings to the host
   * (`epic.updateChatRunSettings`), so a profile/model switch that is never
   * followed by a send still governs headless turns (e.g. incoming
   * agent-to-agent messages). Failures (old host: E_HOST_UNSUPPORTED) fall
   * back to the legacy persist-on-next-send behavior.
   */
  readonly persistChatRunSettings: (settings: ChatRunSettings) => void;
  /**
   * The row under an open edit has left the queue, begun or removed. Called
   * before the edit ends, so the tile's folder dialog for that edit closes
   * with its sentence before the composer's notice.
   */
  readonly onEditedRowLeftQueue: (queueItemId: string) => void;
  /**
   * Why no person may write to this chat now (an agent's), read when the
   * restart question is confirmed; `null` while one may. A confirm it
   * refuses sends nothing and says why. (Every steer is also refused at
   * dispatch by the tile's `refusingPersonWrites`.)
   */
  readonly personWriteRefusal: () => string | null;
  /** Why the chat's sandbox or its agent, still installing, can't run yet. */
  readonly sendWaitsRefusal: () => string | null;
}

export interface ChatQueueActionsResult {
  readonly editBoxRef: RefObject<QueueEditBox | null>;
  readonly editQueuedItem: (item: OpenChatQueuedPromptItem) => void;
  readonly cancelQueuedItem: (item: OpenChatQueuedItem) => void;
  readonly abortSteerQueuedItem: (item: OpenChatQueuedPromptItem) => void;
  readonly finishQueueEdit: () => void;
  readonly cancelQueueEditMode: () => void;
  readonly reorderQueuedItem: (
    item: OpenChatQueuedItem,
    beforeQueueItemId: string | null,
  ) => void;
  readonly steerQueuedItemNow: (item: OpenChatQueuedPromptItem) => void;
  /**
   * A waiting message's "Waiting": what a tap on it offers, by queue item, and
   * the question the tap opens, saying why it waits. Nothing is sent until
   * the person confirms; a message no longer waiting asks nothing.
   */
  readonly waitingSend: WaitingSend;
  readonly handleComposerSettingsChange: (
    settings: ChatRunSettings,
    settingsForHistory: ChatRunSettings,
  ) => void;
  readonly steerRestart: {
    /** Names the question shown: a new one mounts a new dialog. */
    readonly identity: string;
    readonly open: boolean;
    readonly reasons: ReadonlyArray<ChatQueueSteerRestartReason>;
    readonly changed: ReadonlyArray<string>;
    readonly agentSwitch: AgentSwitch | null;
    /** How a waiting message's question differs, or `null` for none. */
    readonly waiting: WaitingDialogMode | null;
    readonly onOpenChange: (open: boolean) => void;
    readonly onRestart: () => void;
  };
}

/**
 * Encapsulates the queue steer/edit/cancel/reorder action callbacks and the
 * pending-steer-restart confirmation state. The `handleComposerSettingsChange`
 * callback lives here because it drives `restampQueuedItemSettings` and the
 * live permission-mode update (both queue-scoped side effects).
 *
 * Callbacks stay memoized around stable queue/action inputs so memoized
 * children are not disturbed during streaming updates.
 */
export function useChatQueueActions(
  input: ChatQueueActionsInput,
): ChatQueueActionsResult {
  const {
    chatActions,
    handle,
    nodeId,
    tileInstanceId,
    replaceDraftContent,
    clearDraftContent,
    currentComposerSettings,
    nextStepSettings,
    currentEpicId,
    editingQueueItemId,
    activeEditingQueueItemId,
    editPending,
    dispatchUi,
    setEpicRunSettings,
    persistChatRunSettings,
    onEditedRowLeftQueue,
    personWriteRefusal,
    sendWaitsRefusal,
  } = input;
  // The draft row is this chat's in this task.
  const draftAddress = useMemo(
    () => ({ epicId: currentEpicId, chatId: nodeId }),
    [currentEpicId, nodeId],
  );

  // Set when steering a queued prompt needs a turn-start-baked setting the
  // running turn can't absorb; drives the confirm dialog before anything is
  // sent.
  const [pendingSteerRestart, setPendingSteerRestart] = useState<{
    readonly queueItemId: string;
    readonly newSettings: ChatRunSettings | null;
    readonly changed: ReadonlyArray<string>;
    readonly agentSwitch: AgentSwitch | null;
  } | null>(null);
  // A steer this tile sent unconfirmed - the row's Steer button, or a queue
  // edit's Cmd/Ctrl+Enter - that a host on `chat.subscribe@1.40` refused
  // because it would end the running turn. Read, not taken: it stays in the
  // store until this tile's dialog is answered, so a pane that was unfocused
  // when the refusal arrived asks once it is focused again. A closed tile
  // releases its questions for another tile to claim, including a steer whose
  // refusal arrives after it closed. This tile's oldest refusal is asked
  // first; the next one opens once it is answered. An older host never
  // refuses: it restarts the turn as it always did.
  const ownRefusal = useStore(
    handle.store,
    (state) =>
      state.steerRestartRefusals.find(
        (refusal) => refusal.initiatorId === tileInstanceId,
      ) ?? null,
  );
  const orphanRefusalId = useStore(
    handle.store,
    (state) =>
      state.steerRestartRefusals.find((refusal) => refusal.initiatorId === null)
        ?.clientActionId ?? null,
  );
  const mountedSteerOwner = useRef<{
    readonly store: ChatSessionStoreHandle["store"];
    readonly initiatorId: string;
  } | null>(null);
  useEffect(() => {
    const owner = { store: handle.store, initiatorId: tileInstanceId };
    mountedSteerOwner.current = owner;
    return () => {
      mountedSteerOwner.current = null;
      // StrictMode replays effects without closing the tile. Let that setup
      // keep ownership, but release a real teardown or a changed binding.
      queueMicrotask(() => {
        const mounted = mountedSteerOwner.current;
        if (
          mounted?.store === owner.store &&
          mounted.initiatorId === owner.initiatorId
        ) {
          return;
        }
        owner.store.getState().releaseSteerRestartInitiator(owner.initiatorId);
      });
    };
  }, [handle.store, tileInstanceId]);
  useEffect(() => {
    if (ownRefusal !== null || orphanRefusalId === null) return;
    handle.store
      .getState()
      .claimSteerRestartRefusal(orphanRefusalId, tileInstanceId);
  }, [handle.store, orphanRefusalId, ownRefusal, tileInstanceId]);
  const steerRestartPrompt: {
    readonly queueItemId: string;
    readonly newSettings: ChatRunSettings | null;
    readonly reasons: ReadonlyArray<ChatQueueSteerRestartReason>;
    readonly changed: ReadonlyArray<string>;
    readonly agentSwitch: AgentSwitch | null;
    readonly refusedTurnId: string | null;
    readonly editSettings: ChatRunSettings | null;
  } | null = useMemo(() => {
    if (pendingSteerRestart !== null) {
      return {
        ...pendingSteerRestart,
        reasons: SETTINGS_RESTART_REASONS,
        refusedTurnId: null,
        editSettings: null,
      };
    }
    if (ownRefusal === null) return null;
    const state = handle.store.getState();
    const item = state.queue.items.find(
      (candidate) => candidate.queueItemId === ownRefusal.queueItemId,
    );
    return {
      queueItemId: ownRefusal.queueItemId,
      newSettings: ownRefusal.newSettings,
      reasons: ownRefusal.reasons,
      ...refusedSettingsAsked(
        state.activeTurn,
        ownRefusal.newSettings ??
          (item?.kind === "prompt" ? item.settings : null),
        ownRefusal.reasons,
      ),
      refusedTurnId: ownRefusal.turnId,
      editSettings: ownRefusal.editSettings,
    };
  }, [handle.store, ownRefusal, pendingSteerRestart]);
  const queuedEditRestoreDraftRef = useRef<QueuedEditDraftSnapshot | null>(
    null,
  );
  /**
   * The composer draft saved underneath a queue edit is held ONLY by the ref
   * above: `editQueuedItem` replaces the persisted row with the queued content,
   * so from that moment no root source names the saved document's images. A
   * reconcile in that window reaps their bytes, and the cancel that restores the
   * document hands back a hash-only draft that can no longer be resolved.
   */
  const savedDraftHolderId = `queue-edit-saved-draft:${tileInstanceId}`;
  // Released on unmount too - a tile closed mid-queue-edit would otherwise pin
  // those bytes for the life of the renderer.
  useEffect(
    () => () => {
      releaseComposerContentImageRoots(savedDraftHolderId);
      endDraftAside(savedDraftHolderId);
    },
    [savedDraftHolderId],
  );

  // Keep the hold until the draft has a new root or is discarded.
  const dropQueuedEditSnapshot =
    useCallback((): QueuedEditDraftSnapshot | null => {
      const snapshot = queuedEditRestoreDraftRef.current;
      queuedEditRestoreDraftRef.current = null;
      releaseComposerContentImageRoots(savedDraftHolderId);
      endDraftAside(savedDraftHolderId);
      return snapshot;
    }, [savedDraftHolderId]);

  const { blocks: movedBlocks, track: trackMoves } =
    useMovedBlocks(draftAddress);
  const restoreQueuedEditDraft = useCallback((): void => {
    // Peek at the snapshot WITHOUT dropping it. Both branches below do their
    // store write first and only then call `dropQueuedEditSnapshot`, which is
    // what releases the root - so the hold outlives the write and custody is
    // handed over rather than dropped on the floor. Dropping here instead
    // would release before either branch had written anything.
    const snapshot = queuedEditRestoreDraftRef.current;
    if (snapshot === null) return;
    // The inherited document is being put back, so its host-custody claim goes
    // with it. Cleared unconditionally rather than per branch: whichever way
    // the restore goes, the queued prompt's images are no longer in this
    // composer.
    clearHostHeldImageHashes(nodeId);
    if (!snapshot.hadDraft) {
      // Nothing to transfer custody TO - the draft is being discarded - so the
      // clear and the release are simply ordered, not paired.
      clearDraftContent(draftAddress);
      // The queued text stands announced in the desktop's main process, whose
      // next record would put it back over a clear it was not told of.
      recordComposerAuthoredEdit(draftAddress);
      dropQueuedEditSnapshot();
      return;
    }
    // Custody TRANSFERS to the restored row, and the ORDER is the mechanism:
    // the write lands first, so the composer-draft root source already names
    // these hashes by the time the hold is released. There is never a moment
    // when no root names them. Releasing first would open exactly the window a
    // debounced reconcile runs in.
    setHostHeldImageHashes(nodeId, null, snapshot.inherited);
    replaceDraftContent(draftAddress, snapshot.content, snapshot.selection);
    trackMoves(snapshot.moves);
    dropQueuedEditSnapshot();
  }, [
    clearDraftContent,
    trackMoves,
    draftAddress,
    dropQueuedEditSnapshot,
    nodeId,
    replaceDraftContent,
  ]);

  /**
   * A queued prompt's content comes from the HOST, so every image in it is
   * already an epic attachment and travels to the wire as a bare hash - as it
   * has since message editing existed. Recording that here is what stops
   * submit's byte resolver from re-inlining megabytes of base64 for an image
   * the host can resolve itself. See `lib/composer/host-held-image-hashes.ts`.
   *
   * No incarnation to name from here (this hook does not hold the editor
   * handle), so the claim matches whichever editor the composer is running -
   * which is correct, because the content it describes was just written into
   * that composer's draft row.
   */
  const inheritQueuedItemImageCustody = useCallback(
    (content: JsonContent): void => {
      setHostHeldImageHashes(nodeId, null, blobHashesFromContent(content));
    },
    [nodeId],
  );

  const moveQueuedItem = useCallback(
    (item: OpenChatQueuedPromptItem) => {
      if (chatActions.queueCancel(item.queueItemId) === null) return;
      const previous = movedBlocks.current;
      if (
        previous.some(
          (move) =>
            move.queueItemId === item.queueItemId &&
            move.messageId === item.messageId &&
            sameDraftHostContent(move.source, item.message.content),
        )
      )
        return;
      const draft = selectComposerDraft(
        useComposerDraftStore.getState().drafts,
        draftAddress,
      );
      const below =
        draft && contentHasInput(draft.content)
          ? (draft.content.content ?? [])
          : [];
      const next = below.length
        ? appendBelow(item.message.content, below)
        : item.message.content;
      const inherited = hostHeldImageHashes(nodeId, null);
      const hashes = new Set(blobHashesFromContent(item.message.content));
      for (const hash of blobHashesFromContent(next)) {
        if (inherited.has(hash)) hashes.add(hash);
      }
      setHostHeldImageHashes(nodeId, null, [...hashes]);
      replaceDraftContent(draftAddress, next, null);
      const blocks = next.content ?? [];
      const added = blocks.length - below.length;
      const ownLength = below.length ? added - 1 : added;
      trackMoves([
        {
          queueItemId: item.queueItemId,
          messageId: item.messageId,
          start: 0,
          source: item.message.content,
          content: { type: "doc", content: blocks.slice(0, ownLength) },
        },
        ...afterPrepend(previous, added),
      ]);
      dispatchUi({ type: "endQueueEdit" });
    },
    [
      chatActions,
      draftAddress,
      nodeId,
      replaceDraftContent,
      dispatchUi,
      movedBlocks,
      trackMoves,
    ],
  );

  const editBoxRef = useRef<QueueEditBox | null>(null);
  const keepQueueEdit = useCallback(
    (
      loaded: QueuedEditDraftSnapshot["loaded"],
      item: OpenChatQueuedPromptItem,
    ) => {
      if (loaded.queueItemId === item.queueItemId) return true;
      const editor = editBoxRef.current;
      const draft = selectComposerDraft(
        useComposerDraftStore.getState().drafts,
        draftAddress,
      );
      const unchanged = sameDraftHostContent(
        normalizeComposerContentWithSelection(loaded.content, null).content,
        normalizeComposerContentWithSelection(
          draft?.content ?? EMPTY_COMPOSER_DRAFT.content,
          null,
        ).content,
      );
      if (
        item.delivery !== "same_turn" &&
        unchanged &&
        !loaded.changedSettings &&
        !editPending?.() &&
        !composingChatTiles.has(tileInstanceId) &&
        !editor?.changedOrPending()
      )
        return false;
      toast("Finish editing the queued message first.");
      editor?.focus();
      return true;
    },
    [draftAddress, editPending, tileInstanceId],
  );

  const editQueuedItem = useCallback(
    (item: OpenChatQueuedPromptItem): void => {
      const current = queuedEditRestoreDraftRef.current;
      if (current && keepQueueEdit(current.loaded, item)) return;
      if (item.delivery === "same_turn") {
        moveQueuedItem(item);
        return;
      }
      // A reply's quote is not the person's to edit: the composer gets what
      // they wrote, and the save puts the quote back in front as stored.
      const replyQuote = heldReplyQuoteOf(item.message.content);
      const loaded = {
        queueItemId: item.queueItemId,
        settings: item.settings,
        changedSettings: false,
        messageId: item.messageId,
        content: replyQuote?.quote.rest ?? item.message.content,
        replyQuote,
      };
      if (current === null) {
        const draft = selectComposerDraft(
          useComposerDraftStore.getState().drafts,
          draftAddress,
        );
        const snapshot = {
          moves: movedBlocks.current,
          inherited: draft
            ? blobHashesFromContent(draft.content).filter((hash) =>
                hostHeldImageHashes(nodeId, null).has(hash),
              )
            : [],
          hadDraft: draft !== undefined,
          content: draft?.content ?? EMPTY_COMPOSER_DRAFT.content,
          selection: draft?.selection ?? null,
          loaded,
        };
        queuedEditRestoreDraftRef.current = snapshot;
        // Held from capture until restored or discarded. The row this content
        // came from is about to be overwritten by the queued prompt.
        holdComposerContentImageRoots(savedDraftHolderId, snapshot.content);
        setDraftAside(savedDraftHolderId, {
          address: draftAddress,
          content: snapshot.content,
        });
      } else {
        // Switching rows keeps the draft saved under the first edit.
        queuedEditRestoreDraftRef.current = { ...current, loaded };
      }
      inheritQueuedItemImageCustody(item.message.content);
      replaceDraftContent(draftAddress, loaded.content, null);
      dispatchUi({
        type: "beginQueueEdit",
        queueItemId: item.queueItemId,
        // Minted here rather than in the reducer, so a double-invoked reducer
        // cannot mint two.
        sessionId: uuidv4(),
        replyQuote,
      });
    },
    [
      moveQueuedItem,
      movedBlocks,
      nodeId,
      keepQueueEdit,
      dispatchUi,
      draftAddress,
      inheritQueuedItemImageCustody,
      replaceDraftContent,
      savedDraftHolderId,
    ],
  );

  /**
   * The edited row has left the queue, so nothing can save this edit: it
   * began, or another window removed it. Changed text is never dropped. It
   * stays in the composer as an ordinary draft, above the draft saved under
   * the edit, and one notice says so. Text the edit left as loaded restores
   * the saved draft, as Cancel does, with no notice.
   */
  const settleEditOfDepartedRow = useCallback(
    (queueItemId: string): void => {
      const snapshot = queuedEditRestoreDraftRef.current;
      if (snapshot === null) return;
      onEditedRowLeftQueue(queueItemId);
      const edited =
        selectComposerDraft(
          useComposerDraftStore.getState().drafts,
          draftAddress,
        )?.content ?? EMPTY_COMPOSER_DRAFT.content;
      if (sameJsonContent(edited, snapshot.loaded.content)) {
        restoreQueuedEditDraft();
        return;
      }
      // The host-held claim stays: the kept text still names the queued
      // prompt's images. The saved draft's own images change custody as on
      // restore, written into the row before the hold is released. A reply's
      // held quote goes back in front of the kept text, as it was loaded.
      const { replyQuote } = snapshot.loaded;
      const kept =
        replyQuote === null ? edited : withHeldReplyQuote(replyQuote, edited);
      if (snapshot.hadDraft) {
        const below = snapshot.content.content ?? [];
        const joined = appendBelow(kept, below);
        replaceDraftContent(draftAddress, joined, null);
        trackMoves(
          afterPrepend(
            snapshot.moves,
            (joined.content?.length ?? 0) - below.length,
          ),
        );
      } else if (kept !== edited) {
        replaceDraftContent(draftAddress, kept, null);
      }
      dropQueuedEditSnapshot();
      toast(
        queuedPromptHasBegun(handle.store.getState(), snapshot.loaded.messageId)
          ? EDITED_ROW_STARTED_NOTICE
          : EDITED_ROW_REMOVED_NOTICE,
      );
    },
    [
      draftAddress,
      dropQueuedEditSnapshot,
      handle.store,
      onEditedRowLeftQueue,
      trackMoves,
      replaceDraftContent,
      restoreQueuedEditDraft,
    ],
  );

  useEffect(() => {
    if (editingQueueItemId === null) {
      // Side questions and Move end editing without saving this row.
      dropQueuedEditSnapshot();
      return;
    }
    if (activeEditingQueueItemId !== null) return;
    settleEditOfDepartedRow(editingQueueItemId);
    dispatchUi({ type: "endQueueEdit" });
  }, [
    activeEditingQueueItemId,
    dispatchUi,
    dropQueuedEditSnapshot,
    editingQueueItemId,
    settleEditOfDepartedRow,
  ]);

  const cancelQueuedItem = useCallback(
    (item: OpenChatQueuedItem): void => {
      const actionId = chatActions.queueCancel(item.queueItemId);
      if (actionId === null) return;
      if (editingQueueItemId === item.queueItemId) {
        restoreQueuedEditDraft();
        dispatchUi({ type: "endQueueEdit" });
      }
      if (item.kind === "prompt")
        takeRequestsFromQueue(draftAddress.epicId, item.message.content, null);
    },
    [
      chatActions,
      dispatchUi,
      draftAddress,
      editingQueueItemId,
      restoreQueuedEditDraft,
    ],
  );

  const abortSteerQueuedItem = useCallback(
    (item: OpenChatQueuedItem): void => {
      // Un-stage a still-pending steer: the host reverts it to a plain queued
      // item. Rejected host-side if the steer already began folding into the
      // turn - the row's affordance is only shown while it is safe to undo.
      chatActions.queueAbortSteer(item.queueItemId);
    },
    [chatActions],
  );

  // The submitter has already cleared or detached the accepted edit. A
  // second clear here could retire the new desktop draft identity.
  const finishQueueEdit = useCallback(() => {
    if (queuedEditRestoreDraftRef.current?.hadDraft) restoreQueuedEditDraft();
    else dropQueuedEditSnapshot();
    dispatchUi({ type: "endQueueEdit" });
  }, [dispatchUi, dropQueuedEditSnapshot, restoreQueuedEditDraft]);

  const cancelQueueEditMode = useCallback((): void => {
    restoreQueuedEditDraft();
    dispatchUi({ type: "endQueueEdit" });
  }, [dispatchUi, restoreQueuedEditDraft]);

  const reorderQueuedItem = useCallback(
    (item: OpenChatQueuedItem, beforeQueueItemId: string | null): void => {
      chatActions.queueReorder(item.queueItemId, beforeQueueItemId);
    },
    [chatActions],
  );

  // The turn each of this tile's Send now presses was made against, by its
  // action: only a refusal naming that turn is confirmed without asking.
  const sendNowPressTurns = useRef(new Map<string, string>());

  const steerQueuedItemNow = useCallback(
    (item: OpenChatQueuedItem): void => {
      // It can end the running turn to run the picked agent, so it waits for
      // that agent, and for the chat's sandbox, as Send does.
      const waits = sendWaitsRefusal();
      if (waits !== null) {
        toast(waits);
        return;
      }
      // Read the live turn at call time instead of closing over `state.activeTurn`
      // (the store assigns a fresh object every snapshot, so depending on it would
      // re-create this callback every streamed token → lowerQueue → composerModel
      // churn -> composer re-render).
      const state = handle.store.getState();
      if (state.queuedSteerRestartConfirmationSupported()) {
        const actionId = chatActions.queueSteerNow(
          item.queueItemId,
          nextStepSettings,
          false,
          { initiatorId: tileInstanceId, editSettings: null },
        );
        const turnId = state.activeTurn?.turnId;
        if (actionId !== null && turnId !== undefined) {
          // A press made against an earlier turn can no longer be confirmed.
          for (const [pressId, pressTurnId] of sendNowPressTurns.current) {
            if (pressTurnId !== turnId) {
              sendNowPressTurns.current.delete(pressId);
            }
          }
          sendNowPressTurns.current.set(actionId, turnId);
        }
        return;
      }
      const decision = decideSteerSettings(state.activeTurn, nextStepSettings);
      if (decision.kind !== "interrupt_restart") {
        // No turn-start-baked setting changed, or only ones the running turn
        // switches to: fold into the running turn at the next safe point. Pass the settings explicitly so the host's mode
        // decision can't race a lagging restamp of this item.
        //
        // They match WHAT THE COMPOSER WOULD SEND, not necessarily the running
        // turn - and the difference is real rather than pedantic. The clamp is
        // computed from this tab's evidence, so a tab with no recorded harness
        // line demotes a mode a turn may genuinely be running at. That is the
        // direction this whole gate is built to fail in: a steer the host
        // refuses outright kills the button for the session, while a demoted
        // one still lands and costs the judge on a turn the user can re-run.
        //
        // Sent unconfirmed: if the host would still have to end the turn
        // (images or a harness that cannot steer), it
        // refuses and names why, and the dialog asks.
        chatActions.queueSteerNow(item.queueItemId, nextStepSettings, false, {
          initiatorId: tileInstanceId,
          editSettings: null,
        });
        return;
      }
      // A change the running turn can't absorb: confirm ending the turn first,
      // unless the person asked not to be asked.
      if (!useSettingsStore.getState().askBeforeEndingTurn) {
        chatActions.queueSteerNow(
          item.queueItemId,
          decision.newSettings,
          true,
          {
            initiatorId: tileInstanceId,
            editSettings: null,
          },
        );
        return;
      }
      setPendingSteerRestart({
        queueItemId: item.queueItemId,
        newSettings: decision.newSettings,
        changed: decision.changed,
        agentSwitch: decision.agentSwitch,
      });
    },
    [
      sendWaitsRefusal,
      chatActions,
      nextStepSettings,
      handle.store,
      tileInstanceId,
    ],
  );

  // With asking turned off, the host's refusal of a Send now is confirmed
  // before it paints, while the turn it names is the one the press was made
  // against and still runs. Anything else asks.
  useLayoutEffect(() => {
    if (ownRefusal === null) return;
    const pressTurnId = sendNowPressTurns.current.get(
      ownRefusal.clientActionId,
    );
    if (pressTurnId === undefined) return;
    sendNowPressTurns.current.delete(ownRefusal.clientActionId);
    const state = handle.store.getState();
    if (
      useSettingsStore.getState().askBeforeEndingTurn ||
      ownRefusal.turnId !== pressTurnId ||
      state.activeTurn?.turnId !== pressTurnId ||
      personWriteRefusal() !== null
    ) {
      return;
    }
    const actionId = chatActions.queueSteerNow(
      ownRefusal.queueItemId,
      ownRefusal.newSettings,
      true,
      { initiatorId: tileInstanceId, editSettings: ownRefusal.editSettings },
    );
    if (actionId === null) return;
    state.takeSteerRestartRefusal(ownRefusal.clientActionId, {
      clientActionId: actionId,
      intent: "steer",
    });
  }, [
    chatActions,
    handle.store,
    ownRefusal,
    personWriteRefusal,
    tileInstanceId,
  ]);

  const [waitingQuestion, setWaitingQuestion] =
    useState<WaitingSendQuestion | null>(null);
  // The Focus view's frames go out under an initiator no tile answers as its
  // own or claims as an orphan, so the host's refusal of a Send now is held
  // in the store and opens nothing: the next tap on Waiting reads it.
  const waitingInitiatorId = `waiting-send:${tileInstanceId}`;
  const sentNow = useRef(new Map<string, SentNow>());
  useEffect(
    () => () => {
      const store = handle.store.getState();
      for (const refusal of store.steerRestartRefusals) {
        if (refusal.initiatorId === waitingInitiatorId) {
          store.takeSteerRestartRefusal(refusal.clientActionId, null);
        }
      }
    },
    [handle.store, waitingInitiatorId],
  );
  const sendWaitingAnswer = useCallback(
    (question: WaitingSendQuestion): void => {
      const state = handle.store.getState();
      if (
        question.kind === "explain" ||
        !waitingQuestionHolds(state, question) ||
        !canActOnWaitingItem(state, question.queueItemId)
      ) {
        return;
      }
      const refusal = personWriteRefusal() ?? sendWaitsRefusal();
      if (refusal !== null) {
        toast(refusal);
        return;
      }
      // Its own settings (`null`: unchanged). A restart is confirmed: the
      // person was just told the turn ends, or asked not to be told. Sending
      // now is not: the host steers it in, or refuses before it would end the
      // turn.
      const actionId = chatActions.queueSteerNow(
        question.queueItemId,
        null,
        question.kind === "restart",
        { initiatorId: waitingInitiatorId, editSettings: null },
      );
      if (actionId === null) return;
      if (question.refusal !== null) {
        state.takeSteerRestartRefusal(question.refusal.clientActionId, null);
        sentNow.current.delete(question.refusal.clientActionId);
      }
      if (question.kind === "send_now") {
        sentNow.current.set(actionId, {
          queueItemId: question.queueItemId,
          turnId: question.turnId,
          itemUpdatedAt: question.itemUpdatedAt,
        });
      }
    },
    [
      chatActions,
      handle.store,
      personWriteRefusal,
      sendWaitsRefusal,
      waitingInitiatorId,
    ],
  );
  const explainWaitingSend = useCallback(
    (queueItemId: string): void => {
      const state = handle.store.getState();
      // A frame about it is already on its way: its answer settles the row.
      if (queueItemsInFlight(state.pendingActions).has(queueItemId)) return;
      const refusals = sendNowRefusals(
        state,
        waitingInitiatorId,
        queueItemId,
        sentNow.current,
      );
      for (const refusal of refusals.stale) {
        state.takeSteerRestartRefusal(refusal.clientActionId, null);
        sentNow.current.delete(refusal.clientActionId);
      }
      const question = waitingSendQuestion(
        state,
        queueItemId,
        refusals.current,
      );
      // Asked against the turn running at this tap, which it is bound to.
      if (
        question?.kind === "restart" &&
        !useSettingsStore.getState().askBeforeEndingTurn
      ) {
        sendWaitingAnswer(question);
        return;
      }
      setWaitingQuestion(question);
    },
    [handle.store, sendWaitingAnswer, waitingInitiatorId],
  );
  const waitingOfferTokens = useStore(
    handle.store,
    useShallow((state) =>
      waitingSendOfferTokens(state, waitingInitiatorId, sentNow.current),
    ),
  );
  const waitingSend = useMemo(
    (): WaitingSend => ({
      open: explainWaitingSend,
      offers: waitingSendOffersFromTokens(waitingOfferTokens),
    }),
    [explainWaitingSend, waitingOfferTokens],
  );
  // The question closes, unanswered, once its turn or its item moves on,
  // including while the tile is hidden.
  useEffect(() => {
    if (waitingQuestion === null) return undefined;
    const closeIfMoved = (state: ChatSessionState): void => {
      if (!waitingQuestionHolds(state, waitingQuestion)) {
        setWaitingQuestion(null);
      }
    };
    closeIfMoved(handle.store.getState());
    return handle.store.subscribe(closeIfMoved);
  }, [handle.store, waitingQuestion]);
  const answerWaitingQuestion = useCallback((): void => {
    if (waitingQuestion === null) return;
    setWaitingQuestion(null);
    sendWaitingAnswer(waitingQuestion);
  }, [sendWaitingAnswer, waitingQuestion]);

  // Answering the dialog settles whichever question it showed: the local
  // settings one, or the host's refusal, which leaves the store with it. A
  // queue edit's refused steer hands its custody to the frame the answer sent.
  const settleSteerRestart = useCallback(
    (replacement: QueueEditFollowUpReplacement | null): void => {
      if (pendingSteerRestart !== null) {
        setPendingSteerRestart(null);
        return;
      }
      if (ownRefusal !== null) {
        handle.store
          .getState()
          .takeSteerRestartRefusal(ownRefusal.clientActionId, replacement);
      }
    },
    [handle.store, ownRefusal, pendingSteerRestart],
  );

  const confirmSteerRestart = useCallback((): void => {
    if (steerRestartPrompt === null) return;
    // Labelled an agent's chat, its agent being installed again or its sandbox
    // going to sleep while the dialog was open: nothing is sent, the question
    // stays, and the person is told why.
    const refusal = personWriteRefusal() ?? sendWaitsRefusal();
    if (refusal !== null) {
      toast(refusal);
      return;
    }
    const { queueItemId, newSettings, refusedTurnId, editSettings } =
      steerRestartPrompt;
    // The host asked about the turn running when it refused. Once another has
    // started, confirming would end a turn the person never saw: the steer
    // goes again unconfirmed, and the host asks about the turn now running.
    // A refusal that arrived while this client showed no turn names none, so
    // it is confirmed against whichever turn is running, as is the settings
    // question a host below `chat.subscribe@1.40` leaves to this client.
    const liveTurnId = handle.store.getState().activeTurn?.turnId ?? null;
    const actionId = chatActions.queueSteerNow(
      queueItemId,
      newSettings,
      refusedTurnId === null || refusedTurnId === liveTurnId,
      { initiatorId: tileInstanceId, editSettings },
    );
    if (actionId === null) return;
    settleSteerRestart({ clientActionId: actionId, intent: "steer" });
  }, [
    sendWaitsRefusal,
    chatActions,
    handle.store,
    personWriteRefusal,
    settleSteerRestart,
    steerRestartPrompt,
    tileInstanceId,
  ]);

  const handleSteerRestartOpenChange = useCallback(
    (open: boolean): void => {
      if (open) return;
      // Declining a queue edit's steer keeps the rest of the edit: the
      // settings it asked for rode only on the steer, so they go as a save of
      // their own. A save that cannot go out leaves the question open, as
      // Confirm does.
      if (
        steerRestartPrompt !== null &&
        steerRestartPrompt.editSettings !== null
      ) {
        const saveId = chatActions.queueSettingsUpdate(
          steerRestartPrompt.queueItemId,
          steerRestartPrompt.editSettings,
        );
        if (saveId === null) return;
        settleSteerRestart({ clientActionId: saveId, intent: "save" });
        return;
      }
      settleSteerRestart(null);
    },
    [chatActions, settleSteerRestart, steerRestartPrompt],
  );

  const handleComposerSettingsChange = useCallback(
    (settings: ChatRunSettings, settingsForHistory: ChatRunSettings): void => {
      const snapshot = queuedEditRestoreDraftRef.current;
      if (snapshot) {
        const loaded = snapshot.loaded;
        queuedEditRestoreDraftRef.current = {
          ...snapshot,
          loaded: {
            ...loaded,
            changedSettings: !jsonValuesEqual(
              settingsForHistory,
              loaded.settings,
            ),
          },
        };
      }
      const permissionModeChanged =
        settings.permissionMode !== currentComposerSettings.permissionMode;
      const profileChanged =
        settings.profileId !== currentComposerSettings.profileId &&
        settings.harnessId === currentComposerSettings.harnessId;
      setEpicRunSettings(currentEpicId, settingsForHistory, Date.now());
      handle.store.getState().setCurrentComposerSettings(settings);
      // Durable sync: the host's per-chat settings must not lag the composer,
      // or a headless agent-to-agent turn runs on the previously sent profile.
      persistChatRunSettings(settings);
      // Live-mirror: pending queued prompts always resolve the latest toolbar
      // settings. Exclude the item open for editing (it commits on submit); the
      // store also skips no-op updates and when there are no pending items.
      chatActions.restampQueuedItemSettings(settings, activeEditingQueueItemId);
      // Both live-turn forwards below read store state at call time (see
      // steerQueuedItemNow): closing over per-snapshot objects would
      // re-create this callback every streamed token → lowerComposer →
      // composerModel churn → composer re-render. Both gate on `runStatus`
      // rather than `activeTurn`: the pre-spawn window they target begins at
      // accept, before an activeTurn is broadcast, and the host honors both
      // updates through that whole window (`turnActivating` onward).
      if (
        permissionModeChanged &&
        isChatRunInProgress(handle.store.getState().runStatus)
      ) {
        chatActions.updateActivePermissionMode(settings.permissionMode);
      }
      // Narrow in-flight profile switch (same shape as the permission-mode
      // update above): a same-harness profile change while a run is in
      // progress is forwarded so a turn still parked on worktree setup
      // adopts the switched profile before it spawns, instead of erroring
      // on the rate-limited profile the user just moved off. A
      // cross-harness change is NOT a profile switch (profile ids are
      // harness-scoped) - the full tuple on the next send covers it.
      if (
        profileChanged &&
        isChatRunInProgress(handle.store.getState().runStatus)
      ) {
        chatActions.updateActiveProfile(settings.harnessId, settings.profileId);
      }
    },
    [
      activeEditingQueueItemId,
      chatActions,
      currentComposerSettings.permissionMode,
      currentComposerSettings.profileId,
      currentComposerSettings.harnessId,
      currentEpicId,
      handle.store,
      persistChatRunSettings,
      setEpicRunSettings,
    ],
  );

  return {
    editQueuedItem,
    editBoxRef,
    cancelQueuedItem,
    abortSteerQueuedItem,
    finishQueueEdit,
    cancelQueueEditMode,
    reorderQueuedItem,
    steerQueuedItemNow,
    waitingSend,
    handleComposerSettingsChange,
    // An open Waiting question is answered before any other: nothing replaces
    // a dialog on screen, and each question mounts its own (`identity`).
    steerRestart:
      waitingQuestion !== null
        ? {
            identity: `waiting:${waitingQuestion.queueItemId}:${waitingQuestion.turnId}:${String(waitingQuestion.itemUpdatedAt)}:${waitingQuestion.kind}`,
            open: true,
            reasons: waitingQuestion.reasons,
            changed: waitingQuestion.changed,
            agentSwitch: waitingQuestion.agentSwitch,
            waiting: waitingDialogMode(
              waitingQuestion,
              handle.store.getState().queuedSteerRestartConfirmationSupported(),
            ),
            onOpenChange: (open) => {
              if (!open) setWaitingQuestion(null);
            },
            onRestart: answerWaitingQuestion,
          }
        : {
            identity:
              ownRefusal !== null && pendingSteerRestart === null
                ? `refusal:${ownRefusal.clientActionId}`
                : `settings:${steerRestartPrompt?.queueItemId ?? ""}`,
            open: steerRestartPrompt !== null,
            reasons: steerRestartPrompt?.reasons ?? [],
            changed: steerRestartPrompt?.changed ?? [],
            agentSwitch: steerRestartPrompt?.agentSwitch ?? null,
            waiting: null,
            onOpenChange: handleSteerRestartOpenChange,
            onRestart: confirmSteerRestart,
          },
  };
}

/**
 * What the dialog asks for a waiting message: `null` for a known restart,
 * which keeps the ending-the-turn question. A host that cannot ask before a
 * steer ends the turn may end it on Send now, which the dialog says.
 */
function waitingDialogMode(
  question: WaitingSendQuestion,
  restartConfirmationSupported: boolean,
): WaitingDialogMode | null {
  switch (question.kind) {
    case "restart":
      return null;
    case "send_now":
      return {
        kind: "send_now",
        heldReason: question.heldReason,
        mayEndTurn: !restartConfirmationSupported,
      };
    case "explain":
      return { kind: "explain", heldReason: question.heldReason };
  }
}
