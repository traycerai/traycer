import { carryStopHold } from "@/lib/composer/phone-stop-hold";
import { useAuthStore } from "@/stores/auth/auth-store";
import { deferRetryStop } from "../home/pending-task";
import {
  OpeningStop,
  type OpeningStopEntry,
  type OpeningTarget,
} from "../chats/opening-stop";
import {
  isEpicCreateIntentChatCommitted,
  type CreateEpicRequestV15,
  type CreateEpicResponseV17,
  type EpicCreateIntentStep,
  type EpicCreateIntentSummary,
} from "@traycer/protocol/host/epic/unary-schemas";
import { jsonValuesEqual, storedJsonEquals } from "@/lib/json-values-equal";
import { pressedHost, type HostOwnerRead } from "@/lib/host/host-owner";
import { plainTextParagraphs } from "@/lib/composer/plain-text-paragraphs";
import { appendBlocks } from "@/components/chat/quote/append-quote-to-draft";
import type { LandingDraftIntro } from "@/stores/home/landing-draft-intro";
import type {
  ConfirmedLandingDraftSource,
  SentLanding,
} from "@traycer-clients/shared/landing-send-operations";
import type { ChatDraftAddress } from "@/lib/drafts/chat-draft-address";
import {
  readComposerDraftSnapshot,
  useComposerDraftStore,
} from "@/stores/composer/composer-draft-store";
import { contentIsSubmittable } from "@/lib/composer/composer-content";
import type { BrowserAnnotationRecord } from "@traycer/protocol/persistence/epic/messages";
import { collectAnnotationImageHashes } from "@/lib/browser-view/annotation/browser-annotation-record";
import { create, type StateCreator, type StoreApi } from "zustand";
import {
  returnDesktopDraftTake,
  type DesktopDraftDelivery,
} from "@/lib/persist/landing-sends-port";
import type { TaskSyncTarget } from "@/stores/layout/host-local-tasks-store";
import { createJSONStorage, persist } from "zustand/middleware";
import { basePersistOptions, persistKey, STORE_KEYS } from "@/lib/persist";
import type { JsonContent } from "@traycer/protocol/common/registry";
import type { AccountContext } from "@traycer/protocol/common/schemas";
import type { ChatRunSettings } from "@traycer/protocol/host/agent/gui/subscribe";
import type {
  WorktreeBindingSelectorRowV12,
  WorktreeIntent,
} from "@traycer/protocol/host/worktree-schemas";
import type { ExplicitTilePlacement } from "@/lib/canvas/tile-open/intent";
import type { EdgeDropPosition } from "@/stores/epics/canvas/tile-tree";
import {
  registerContentRootSource,
  registerExtraImageRootSource,
} from "@/lib/composer/landing-image-budget";
import { stripBase64ImageNodes } from "@/lib/composer/strip-base64-image-nodes";
import {
  createRecordMapStorage,
  keptInMemoryWhenFull,
} from "@/lib/persist/record-map-storage";
import { createDesktopRecordMapStorage } from "@/lib/persist/desktop-record-map-storage";
import { installDesktopUndeliveredSendsFollow } from "@/lib/persist/cross-window-rehydrate";
import {
  desktopUndeliveredSends,
  readUndeliveredSend,
  requireUndeliveredSendsLoaded,
} from "@/lib/persist/undelivered-sends-port";
import { UNDELIVERED_SEND_TOMBSTONE } from "@traycer-clients/shared/undelivered-sends-operations";
import { recordMapStorageKey } from "@/lib/persist/keys";

export type InitialChatHandoffStatus =
  | "pending"
  | "waitingProjection"
  | "waitingChat"
  | "sending"
  | "failed";

export interface InitialChatHandoffScope {
  /** A New bot / New thread queue belongs to one draft, not the task's first chat. */
  readonly sentDraftId?: string;
  readonly hostId: string | null;
  readonly userId: string | null;
  readonly epicId: string;
}

export interface TaskOpening {
  readonly sentLanding?: SentLanding;
  readonly draftId: string;
  readonly request: CreateEpicRequestV15;
  /** These hashes were inline on the wire. The handoff roots their bytes. */
  readonly inlineHashes?: readonly string[];
  readonly confirmedSource?: ConfirmedLandingDraftSource;
  readonly source?: {
    readonly generation: number;
    readonly epoch: string | null;
    readonly editId: string | null;
    readonly intro: LandingDraftIntro | null;
    readonly stagedRevision: number;
    readonly stagedPick?: {
      readonly draftId: string | null;
      readonly revision: number;
      readonly intent: WorktreeIntent;
    };
  };
  readonly intent: {
    readonly intentId: string;
    readonly revision: number;
    readonly kind: EpicCreateIntentStep["kind"];
  } | null;
  /**
   * The `intent` storage still holds, while this window's newer one waits for
   * the chat's open view to end the record. In memory only.
   */
  readonly storedIntent?: TaskOpening["intent"];
  /** In send order, so a sibling can verify a shorter queue after a crash. */
  readonly sentFollowUps?: readonly Pick<
    TaskFollowUp,
    "clientActionId" | "messageId"
  >[];
  /** The delivery claim covers exactly this queue, even after a restart. */
  readonly withdrawn?: true;
  readonly committed: boolean;
}

export type OpeningFollowUpDeliveryPolicy = "after_turn" | "after_safe_point";

export interface TaskFollowUp {
  /** Who owned the chat's computer at the press. Absent on older queues. */
  readonly hostOwner?: HostOwnerRead | null;
  readonly settings?: ChatRunSettings;
  readonly content?: JsonContent;
  /** Older queues used the opening message's billing choice. */
  readonly accountContext?: AccountContext;
  /** Main holds this draft under the queued message and action ids. */
  readonly desktopDraft?: true;
  /**
   * Delivery policy captured when queued (`"after_safe_point"` in Focused
   * view so the follow-up steers into the opening turn; `"after_turn"` in
   * Detailed view). Absent on older persisted records, which wait after the
   * turn.
   */
  readonly deliveryPolicy?: OpeningFollowUpDeliveryPolicy;
  readonly text: string;
  readonly messageId: string;
  readonly clientActionId: string;
}

export interface InitialChatHandoff extends InitialChatHandoffScope {
  readonly opening?: TaskOpening;
  /** Who owned `hostId` at the press. Absent on older records. */
  readonly hostOwner?: HostOwnerRead | null;
  readonly followUps?: readonly TaskFollowUp[];
  /**
   * The opening was held back for its computer's new owner and never goes out.
   * `"kept"`: it is in the chat as "Not sent", and only its follow-ups are
   * left. `"saving"`: that could not be saved yet.
   */
  readonly notSent?: "saving" | "kept";
  readonly key: string;
  readonly chatId: string | null;
  readonly status: InitialChatHandoffStatus;
  readonly content: JsonContent;
  readonly browserAnnotations?: readonly BrowserAnnotationRecord[] | undefined;
  readonly accountContext?: AccountContext;
  readonly settings: ChatRunSettings;
  /**
   * Resolved worktree intent captured at landing-composer Send time. The
   * host orchestrator turns this into a local `WorktreeBinding` row when
   * `epic.createChat` lands. `null` when no worktree intent was captured -
   * the chat then opens in the unbound state and must be re-bound from the
   * chat tile chip.
   */
  readonly worktreeIntent: WorktreeIntent | null;
  /**
   * The folders a new task's Send picked, as the rows its create seeds into
   * the task's `worktree.listBindingsForEpic` listing; shown until that
   * listing answers. Absent when the sender seeds none.
   */
  readonly workspaceBindings?: readonly WorktreeBindingSelectorRowV12[];
  /**
   * Saved at the press of a Send whose create has not gone out: the record
   * stays in this window and out of storage until the create goes, so a quit
   * before then leaves nothing for a task that never existed. For an
   * existing task it pauses projection expiry while its file converts.
   * The submitted draft stays saved without this window's pause.
   */
  readonly unsent?: true | "file-converting";
  /**
   * Explicit placement for the eager-opened chat tile, or `null` to let the
   * conversation tile-placement setting decide. Only the in-pane
   * PaneOpener names a pane; the sidebar `+`, the landing composer and the
   * palette pass `null`.
   */
  readonly placement: ExplicitTilePlacement | null;
  /**
   * Registered by a new task's draft, whose chat is the task's first: it
   * opens as the task's bots pane. `false` for a chat added to a task.
   */
  readonly opensNewTask: boolean;
  /** Resolved after the desktop stamps the draft, before dispatching create. */
  readonly taskEnvironment?: TaskSyncTarget;
  readonly clientActionId: string | null;
  readonly messageId: string | null;
  readonly failureReason: string | null;
  readonly createdAt: number;
  readonly updatedAt: number;
  /** Imported from a build that had no main-process landing send stamp. */
  readonly importedPending?: true;
  readonly draftDeliveries?: readonly DesktopDraftDelivery[];
}

export interface RegisterInitialChatHandoffInput extends InitialChatHandoffScope {
  readonly opening?: TaskOpening;
  /** Who owned `hostId` at the press; read now when left out. */
  readonly hostOwner?: HostOwnerRead | null;
  /**
   * Client-generated chat id. Lets the renderer pre-populate the canvas tab
   * and dispatch chat-stream subscribes optimistically before the host's
   * `epic.createChat` round-trip completes.
   */
  readonly chatId: string;
  readonly content: JsonContent;
  readonly browserAnnotations?: readonly BrowserAnnotationRecord[] | undefined;
  readonly accountContext?: AccountContext;
  readonly settings: ChatRunSettings;
  readonly worktreeIntent: WorktreeIntent | null;
  readonly workspaceBindings?: readonly WorktreeBindingSelectorRowV12[];
  /** The record is the press's: see {@link InitialChatHandoff.unsent}. */
  readonly unsent?: true;
  readonly placement: ExplicitTilePlacement | null;
  readonly opensNewTask: boolean;
  readonly taskEnvironment?: TaskSyncTarget;
  // Pre-minted at submit so the same ids ride on `epic.createChat`'s
  // `initialMessage` (turn-overlap) and on any fallback `send`, letting the
  // host's idempotency gate dedupe.
  readonly messageId: string;
  readonly clientActionId: string;
  readonly createdAt: number;
  readonly draftDeliveries?: readonly DesktopDraftDelivery[];
}

interface NewTaskOpening {
  readonly handoffKey: string;
  readonly clientActionId: string;
}

interface InitialChatHandoffStore {
  readonly openingStops: readonly OpeningStopEntry[];
  /** Local to the window that sent the task. Only the delivery record is persisted. */
  readonly newTaskOpenings: ReadonlyMap<string, NewTaskOpening>;
  /**
   * The first messages this window's New bot and New thread tabs have sent, by
   * draft id: from the press until the chat draws its own copy. The saved draft
   * owns the delivery, so none of this is persisted.
   */
  readonly sentDrafts: ReadonlyMap<string, InitialChatHandoff>;
  /**
   * Follow-up `clientActionId`s already dispatched or restored for an opening
   * handoff while its persisted clear (`attachFollowUps([])` / `consume`) is
   * still owed. Local to memory so a failed desktop write/readback retries the
   * clear without resending or blocking newer submits behind already-sent items.
   */
  readonly settledFollowUpIds: ReadonlyMap<string, ReadonlySet<string>>;
  /**
   * Openings whose final `consume()` already ran in this window while desktop
   * deletion failed or conflicted. Eligible only for cleanup, never re-send.
   */
  readonly pendingConsumeKeys: ReadonlySet<string>;
  readonly handoffs: Readonly<Record<string, InitialChatHandoff>>;
  register: (input: RegisterInitialChatHandoffInput) => void;
  recordOpeningAnswer: (
    scope: InitialChatHandoffScope,
    clientActionId: string,
    response: CreateEpicResponseV17,
  ) => boolean;
  attachFollowUps: (
    scope: InitialChatHandoffScope,
    chatId: string,
    messageId: string,
    followUps: readonly TaskFollowUp[],
  ) => boolean;
  markFollowUpsSettled: (
    handoff: InitialChatHandoff,
    clientActionIds: readonly string[],
  ) => void;
  /** Answers whether that is saved; while it isn't, asking again retries. */
  markNotSent: (
    handoff: InitialChatHandoff,
    notSent: "saving" | "kept",
  ) => boolean;
  markChatCreated: (scope: InitialChatHandoffScope, chatId: string) => boolean;
  markWaitingChat: (scope: InitialChatHandoffScope) => boolean;
  markSending: (
    scope: InitialChatHandoffScope,
    chatId: string,
    clientActionId: string,
    messageId: string,
  ) => boolean;
  /**
   * Turn-overlap: the host already started the provider turn from the folded
   * chat's `initialMessage`, so jump straight to `sending` using the pre-minted
   * ids (no driver `send`). The existing `sending` policy then consumes the
   * handoff once the user message lands in the chat snapshot.
   */
  markInitialTurnStarted: (
    scope: InitialChatHandoffScope,
    chatId: string,
  ) => boolean;
  markFailed: (scope: InitialChatHandoffScope, reason: string) => boolean;
  markFailedByAction: (
    scope: InitialChatHandoffScope,
    chatId: string,
    clientActionId: string,
    reason: string,
  ) => boolean;
  consume: (scope: InitialChatHandoffScope) => boolean;
  finishImportedPending: (handoff: InitialChatHandoff, landed: boolean) => void;
  resetForTests: () => void;
}

const KEY_SEPARATOR = "\x1f";

interface InitialChatHandoffPersistedState {
  readonly handoffs: Readonly<Record<string, InitialChatHandoff>>;
}

// Everything the v1 -> v2 migration below touches is declared BEFORE the
// `create()` call, not after it beside the other selectors. `persist` runs
// `hydrate()` during store creation and `toThenable` keeps that synchronous
// for a sync storage, so `migrate` executes at MODULE EVALUATION - a `const`
// declared further down the file would still be in its temporal dead zone.
//
// Zustand catches migration errors, silently dropping the handoff during
// v1 hydration.
const HANDOFF_STATUSES: ReadonlySet<string> = new Set<InitialChatHandoffStatus>(
  ["pending", "waitingProjection", "waitingChat", "sending", "failed"],
);

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function isStringOrNull(value: unknown): boolean {
  return value === null || typeof value === "string";
}

/**
 * A persisted handoff, identified by the fields this store's own logic
 * BRANCHES on - the scope triple, `chatId`, and the status union.
 *
 * `content`, `settings` and `worktreeIntent` are deliberately not
 * re-validated: every version wrote them from this same interface at these
 * same types. `placement` is the exception and is re-read by
 * {@link readPersistedPlacement}. Checking the discriminators is what keeps a
 * truncated or hand-edited blob from rehydrating into a record whose `status`
 * no transition matches, which would strand it as unconsumable.
 */
function isPersistedHandoff(value: unknown): value is InitialChatHandoff {
  if (!isRecord(value)) return false;
  if (typeof value.epicId !== "string") return false;
  if (!isStringOrNull(value.userId)) return false;
  if (!isStringOrNull(value.hostId)) return false;
  if (!isStringOrNull(value.chatId)) return false;
  return typeof value.status === "string" && HANDOFF_STATUSES.has(value.status);
}

/**
 * v2 -> v3: the tile-opening refactor replaced the persisted
 * `ConversationTilePlacement` (`{ kind: "active-tile" | "target-group" |
 * "split" }`, no pane id) with {@link ExplicitTilePlacement}. A blob written
 * by the previous release would otherwise rehydrate into a field the resolver
 * reads as an explicit placement and cannot honour, so an unrecognized shape
 * falls back to `null` - the conversation placement setting then decides,
 * which is what every caller but the PaneOpener passes anyway.
 */
function readPersistedPlacement(value: unknown): ExplicitTilePlacement | null {
  if (!isRecord(value)) return null;
  if (typeof value.paneId !== "string") return null;
  if (value.kind === "tab") {
    return {
      kind: "tab",
      paneId: value.paneId,
      index: typeof value.index === "number" ? value.index : null,
    };
  }
  if (value.kind === "split" && isEdgeDropPosition(value.edge)) {
    return { kind: "split", paneId: value.paneId, edge: value.edge };
  }
  if (value.kind === "beside" && value.category === "side-chat") {
    return { kind: "beside", paneId: value.paneId, category: "side-chat" };
  }
  return null;
}

/** v4 -> v5: a handoff written before `opensNewTask` opens as it did then. */
function readPersistedOpensNewTask(value: unknown): boolean {
  return value === true;
}

// A total record rather than a literal list: adding an `EdgeDropPosition`
// fails the build here instead of silently reading a persisted placement
// carrying it back as `null`.
const PERSISTED_EDGES: Record<EdgeDropPosition, true> = {
  left: true,
  right: true,
  top: true,
  bottom: true,
};

function isEdgeDropPosition(value: unknown): value is EdgeDropPosition {
  return typeof value === "string" && Object.hasOwn(PERSISTED_EDGES, value);
}

/**
 * v1 -> v2: `initialChatHandoffKey` dropped its `hostId` segment, so every
 * persisted key names a bucket the new lookup can no longer address.
 *
 * RE-KEYED rather than dropped - contrast `worktree-intent-staging-store`,
 * whose v1 keys carried no host at all and so could not be attributed. Here
 * each record carries its own `userId`/`epicId`, so the v2 key is recoverable
 * exactly, and it is worth recovering: a handoff is a message the user already
 * SENT and whose chat the host already created, so dropping one strands a
 * seeded chat with nothing left to open it or clear its pending mark.
 *
 * Two v1 records for the same (user, epic) on different hosts would collapse
 * to one, last-writer-wins. That pair cannot arise from this store's own
 * writes - one epic is created on one host - and if it somehow did, the epic
 * only has one canvas to hand off to.
 */
export function migrateInitialChatHandoffState(
  persisted: unknown,
): InitialChatHandoffPersistedState {
  if (!isRecord(persisted) || !isRecord(persisted.handoffs)) {
    return { handoffs: {} };
  }
  const handoffs: Record<string, InitialChatHandoff> = {};
  for (const value of Object.values(persisted.handoffs)) {
    if (!isPersistedHandoff(value)) continue;
    const key = initialChatHandoffKey(value);
    handoffs[key] = {
      ...value,
      key,
      placement: readPersistedPlacement(value.placement),
      opensNewTask: readPersistedOpensNewTask(value.opensNewTask),
    };
  }
  return { handoffs };
}

function samePendingCreate(
  row: InitialChatHandoff,
  held: InitialChatHandoff,
): boolean {
  return (
    row.status === "pending" &&
    row.importedPending !== true &&
    row.hostId === held.hostId &&
    row.chatId === held.chatId &&
    row.messageId === held.messageId &&
    row.clientActionId === held.clientActionId
  );
}

/** A sibling's save may refresh a paused action, replace it, or remove it. */
function withUnsentHandoffs(
  stored: Readonly<Record<string, InitialChatHandoff>>,
  held: Readonly<Record<string, InitialChatHandoff>>,
  openings: InitialChatHandoffStore["openingStops"],
): Readonly<Record<string, InitialChatHandoff>> {
  const kept: Record<string, InitialChatHandoff> = {};
  for (const [key, handoff] of Object.entries(held)) {
    // A cancel can beat the storage lock that redirects the original
    // queue. Keep its confirmed address and content until the draft takes it.
    if (
      handoff.sentDraftId &&
      openings.some(
        ({ stop }) =>
          stop.queueCancelled && matchesOpeningSeed(stop.target, handoff),
      )
    ) {
      kept[key] = handoff;
    } else if (!Object.hasOwn(stored, key)) {
      if (handoff.unsent === true) kept[key] = handoff;
    } else if (
      handoff.unsent === "file-converting" &&
      samePendingCreate(stored[key], handoff)
    ) {
      kept[key] = { ...stored[key], unsent: "file-converting" };
    }
  }
  return { ...stored, ...kept };
}

function settledFollowUpKey(
  handoff: Pick<InitialChatHandoff, "key" | "chatId" | "messageId">,
): string | null {
  if (handoff.chatId === null || handoff.messageId === null) return null;
  return JSON.stringify([handoff.key, handoff.chatId, handoff.messageId]);
}

function withoutSettledEntry(
  settled: ReadonlyMap<string, ReadonlySet<string>>,
  handoff: Pick<InitialChatHandoff, "key" | "chatId" | "messageId"> | null,
): ReadonlyMap<string, ReadonlySet<string>> {
  const key = handoff === null ? null : settledFollowUpKey(handoff);
  if (key === null || !settled.has(key)) return settled;
  const next = new Map(settled);
  next.delete(key);
  return next;
}

// Persist the identities of a dispatched prefix in the very write that
// removes it. Local settlement is otherwise forgotten on a window change.
function queuedHandoff(
  state: InitialChatHandoffStore,
  previous: InitialChatHandoff,
  followUps: readonly TaskFollowUp[],
): InitialChatHandoff | null {
  const { opening } = previous;
  if (!opening || desktopUndeliveredSends()) return { ...previous, followUps };
  const settled = selectSettledFollowUpIds(state, previous);
  const queue = previous.followUps ?? [];
  let count = 0;
  for (const item of queue) {
    if (!settled?.has(item.clientActionId)) break;
    count++;
  }
  if (
    !queue
      .slice(count)
      .every((item, index) => jsonValuesEqual(item, followUps[index]))
  )
    return null;
  if (count === 0) return { ...previous, followUps };
  const sentFollowUps = [
    ...(opening.sentFollowUps ?? []),
    ...queue
      .slice(0, count)
      .map(({ clientActionId, messageId }) => ({ clientActionId, messageId })),
  ];
  return { ...previous, followUps, opening: { ...opening, sentFollowUps } };
}

function pruneSettledEntry(
  settled: ReadonlyMap<string, ReadonlySet<string>>,
  handoff: Pick<InitialChatHandoff, "key" | "chatId" | "messageId">,
  remaining: readonly TaskFollowUp[],
): ReadonlyMap<string, ReadonlySet<string>> {
  const key = settledFollowUpKey(handoff);
  const existing = key === null ? undefined : settled.get(key);
  if (key === null || existing === undefined) return settled;
  const kept = remaining.filter((item) => existing.has(item.clientActionId));
  const next = new Map(settled);
  if (kept.length === 0) next.delete(key);
  else next.set(key, new Set(kept.map((item) => item.clientActionId)));
  return next;
}

function withoutPendingConsumeKey(
  pending: ReadonlySet<string>,
  handoff: Pick<InitialChatHandoff, "key" | "chatId" | "messageId"> | null,
): ReadonlySet<string> {
  const key = handoff === null ? null : settledFollowUpKey(handoff);
  if (key === null || !pending.has(key)) return pending;
  const next = new Set(pending);
  next.delete(key);
  return next;
}

function withPendingConsumeKey(
  pending: ReadonlySet<string>,
  handoff: Pick<InitialChatHandoff, "key" | "chatId" | "messageId">,
): ReadonlySet<string> {
  const key = settledFollowUpKey(handoff);
  if (key === null || pending.has(key)) return pending;
  const next = new Set(pending);
  next.add(key);
  return next;
}

let setHandoffMemory: StoreApi<InitialChatHandoffStore>["setState"];

/** How many views of a chat this window has open, by record and chat. */
const openChatViews = new Map<string, number>();

function chatViewKey(scope: InitialChatHandoffScope, chatId: string): string {
  return JSON.stringify([initialChatHandoffKey(scope), chatId]);
}

/**
 * An open chat deletes its record once the first message has started, and a
 * restart before then hears the request's progress again, so progress after
 * the saved commit is not worth a write of its own.
 */
function progressCanWait(
  row: InitialChatHandoff,
  next: InitialChatHandoff,
): boolean {
  const kind = next.opening?.intent?.kind;
  return (
    desktopUndeliveredSends() &&
    row.opening?.committed === true &&
    row.chatId !== null &&
    (kind === "chat-committed" || kind === "delivered") &&
    openChatViews.has(chatViewKey(row, row.chatId))
  );
}

function withStoredIntent(
  next: InitialChatHandoff,
  row: InitialChatHandoff,
): InitialChatHandoff {
  if (!next.opening || !row.opening) return next;
  const { storedIntent = row.opening.intent } = row.opening;
  return { ...next, opening: { ...next.opening, storedIntent } };
}

function withoutStoredIntent(handoff: InitialChatHandoff): InitialChatHandoff {
  if (handoff.opening?.storedIntent === undefined) return handoff;
  const { storedIntent: _stored, ...opening } = handoff.opening;
  return { ...handoff, opening };
}

function openingAsStored(opening: TaskOpening): TaskOpening {
  const { storedIntent, ...rest } = opening;
  return storedIntent === undefined ? rest : { ...rest, intent: storedIntent };
}

const handoffState: StateCreator<
  InitialChatHandoffStore,
  [],
  [["zustand/persist", InitialChatHandoffPersistedState]]
> = (set, get, api) => {
  setHandoffMemory = set;
  return persist<
    InitialChatHandoffStore,
    [],
    [],
    InitialChatHandoffPersistedState
  >(
    (set) => ({
      handoffs: {},
      openingStops: [],
      newTaskOpenings: new Map(),
      sentDrafts: new Map(),
      settledFollowUpIds: new Map(),
      pendingConsumeKeys: new Set(),
      register: (input) => {
        const key = initialChatHandoffKey(input);
        set((state) => {
          const existing = Object.hasOwn(state.handoffs, key)
            ? state.handoffs[key]
            : null;
          const replaced =
            existing !== null &&
            (existing.chatId !== input.chatId ||
              existing.messageId !== input.messageId);
          const settledFollowUpIds = replaced
            ? withoutSettledEntry(state.settledFollowUpIds, existing)
            : state.settledFollowUpIds;
          const pendingConsumeKeys = replaced
            ? withoutPendingConsumeKey(state.pendingConsumeKeys, existing)
            : state.pendingConsumeKeys;
          return {
            settledFollowUpIds,
            pendingConsumeKeys,
            handoffs: {
              ...state.handoffs,
              [key]: {
                key,
                hostId: input.hostId,
                userId: input.userId,
                epicId: input.epicId,
                chatId: input.chatId,
                status: "pending",
                content: input.content,
                ...(input.opening === undefined
                  ? {}
                  : { opening: input.opening }),
                ...(input.browserAnnotations === undefined
                  ? {}
                  : { browserAnnotations: input.browserAnnotations }),
                ...(input.accountContext === undefined
                  ? {}
                  : { accountContext: input.accountContext }),
                hostOwner:
                  input.hostOwner === undefined
                    ? pressedHost(input.hostId).owner
                    : input.hostOwner,
                settings: input.settings,
                worktreeIntent: input.worktreeIntent,
                ...(input.workspaceBindings === undefined
                  ? {}
                  : { workspaceBindings: input.workspaceBindings }),
                // A record already kept in storage stays kept: leaving it out
                // would delete it there.
                ...(input.unsent === true &&
                (!Object.hasOwn(state.handoffs, key) ||
                  state.handoffs[key].unsent === true)
                  ? { unsent: true }
                  : {}),
                placement: input.placement,
                opensNewTask: input.opensNewTask,
                ...(input.taskEnvironment === undefined
                  ? {}
                  : { taskEnvironment: input.taskEnvironment }),
                clientActionId: input.clientActionId,
                messageId: input.messageId,
                failureReason: null,
                createdAt: input.createdAt,
                updatedAt: input.createdAt,
                // The same message registered again (a new task's record is
                // saved at its press and again at its create) keeps the
                // follow-ups queued behind it meanwhile, and its first date.
                ...sameMessageCarryOver(existing, input),
                ...(input.draftDeliveries === undefined
                  ? {}
                  : { draftDeliveries: input.draftDeliveries }),
              },
            },
          };
        });
      },
      recordOpeningAnswer: (scope, actionId, response) => {
        const row = selectInitialChatHandoff(get(), scope);
        if (row === null) return false;
        const answered = openingAnswer(row, scope, actionId, response);
        if (answered === null) return false;
        if (progressCanWait(row, answered))
          return updateHandoff(setHandoffMemory, scope, (current) =>
            current === row ? withStoredIntent(answered, row) : null,
          );
        const next = withoutStoredIntent(answered);
        try {
          if (
            !updateHandoff(set, scope, (current) =>
              current === row ? next : null,
            )
          )
            return false;

          const stored = readStoredHandoff(scope);
          if (
            stored?.hostId === scope.hostId &&
            stored.clientActionId === actionId &&
            jsonValuesEqual(stored.followUps, next.followUps) &&
            stored.opening?.committed === next.opening?.committed &&
            JSON.stringify(stored.opening?.intent) ===
              JSON.stringify(next.opening?.intent)
          )
            return true;
        } catch {
          // A rejected write must not authorize the queue from memory alone.
        }
        updateHandoff(setHandoffMemory, scope, (current) =>
          current === next ? row : null,
        );
        return false;
      },
      attachFollowUps: (scope, chatId, messageId, followUps) => {
        const previous = selectInitialChatHandoff(get(), scope);
        if (
          previous === null ||
          previous.hostId !== scope.hostId ||
          previous.chatId !== chatId ||
          previous.messageId !== messageId ||
          previous.opening?.withdrawn ||
          (previous.status === "failed" && followUps.length > 0)
        )
          return false;
        const next = queuedHandoff(get(), previous, followUps);
        if (!next) return false;
        const persistCommitted = (): boolean => {
          updateHandoff(set, scope, (row) => (row === previous ? next : null));
          if (previous.unsent === true) return true;
          const first = readStoredHandoff(scope);
          const stored = first === undefined ? readStoredHandoff(scope) : first;
          return (
            stored?.chatId === chatId &&
            stored.messageId === messageId &&
            jsonValuesEqual(
              stored.opening?.sentFollowUps,
              next.opening?.sentFollowUps,
            ) &&
            JSON.stringify(stored.followUps) === JSON.stringify(followUps)
          );
        };
        try {
          if (persistCommitted()) {
            setHandoffMemory((state) => {
              const settledFollowUpIds = pruneSettledEntry(
                state.settledFollowUpIds,
                previous,
                followUps,
              );
              return settledFollowUpIds === state.settledFollowUpIds
                ? state
                : { settledFollowUpIds };
            });
            return true;
          }
        } catch {
          // Persist updates memory first. Only the draft may own a rejected queue.
        }
        updateHandoff(setHandoffMemory, scope, (row) =>
          row.followUps === followUps ? previous : null,
        );
        return false;
      },
      markFollowUpsSettled: (handoff, clientActionIds) => {
        const key = settledFollowUpKey(handoff);
        if (key === null || clientActionIds.length === 0) return;
        setHandoffMemory((state) => {
          const existing = state.settledFollowUpIds.get(key);
          if (
            existing !== undefined &&
            clientActionIds.every((id) => existing.has(id))
          )
            return state;
          const nextIds = new Set(existing);
          for (const id of clientActionIds) nextIds.add(id);
          const next = new Map(state.settledFollowUpIds);
          next.set(key, nextIds);
          return { settledFollowUpIds: next };
        });
      },
      markNotSent: (handoff, notSent) => {
        const marked = () => {
          const stored = readStoredHandoff(handoff);
          return (
            stored?.messageId === handoff.messageId &&
            stored.notSent === notSent
          );
        };
        if (handoff.notSent === notSent && marked()) return true;
        try {
          updateHandoff(set, handoff, (current) => {
            if (current !== handoff) return null;
            if (current.notSent === notSent) return current;
            // It is back unsent, so no answer is coming for it.
            const status =
              notSent === "saving" && current.status === "sending"
                ? "waitingChat"
                : current.status;
            return { ...current, notSent, status };
          });
        } catch {
          // This window goes by its memory, and storage is read back below.
        }
        return marked();
      },
      markChatCreated: (scope, chatId) =>
        updateHandoff(set, scope, (handoff) => {
          if (
            handoff.status === "failed" ||
            handoff.status === "sending" ||
            handoff.importedPending === true
          )
            return null;
          if (handoff.chatId !== null && handoff.chatId !== chatId) return null;
          return {
            ...handoff,
            chatId,
            status: "waitingProjection",
            failureReason: null,
            updatedAt: Date.now(),
          };
        }),
      markWaitingChat: (scope) =>
        updateHandoff(set, scope, (handoff) => {
          if (handoff.status !== "waitingProjection") return null;
          return {
            ...handoff,
            status: "waitingChat",
            updatedAt: Date.now(),
          };
        }),
      markSending: (scope, chatId, clientActionId, messageId) =>
        updateHandoff(set, scope, (handoff) => {
          if (handoff.status !== "waitingChat") return null;
          if (handoff.chatId !== chatId) return null;
          return {
            ...handoff,
            status: "sending",
            clientActionId,
            messageId,
            failureReason: null,
            updatedAt: Date.now(),
          };
        }),
      markInitialTurnStarted: (scope, chatId) =>
        updateHandoff(set, scope, (handoff) => {
          // Allow from any pre-send, non-terminal status: `epic.create` resolves
          // (and calls this) while the handoff may still be `pending`, or the
          // projection-driven adoption may have already advanced it.
          if (handoff.status === "sending" || handoff.status === "failed") {
            return null;
          }
          if (handoff.chatId !== chatId) return null;
          if (handoff.clientActionId === null || handoff.messageId === null) {
            return null;
          }
          return {
            ...handoff,
            status: "sending",
            failureReason: null,
            updatedAt: Date.now(),
          };
        }),
      markFailed: (scope, reason) =>
        updateHandoff(set, scope, (handoff) =>
          handoff.importedPending === true
            ? null
            : {
                ...handoff,
                status: "failed",
                failureReason: reason,
                updatedAt: Date.now(),
              },
        ),
      markFailedByAction: (scope, chatId, clientActionId, reason) =>
        updateHandoff(set, scope, (handoff) => {
          if (handoff.chatId !== chatId) return null;
          if (handoff.clientActionId !== clientActionId) return null;
          return {
            ...handoff,
            status: "failed",
            failureReason: reason,
            updatedAt: Date.now(),
          };
        }),
      consume: (scope) => {
        const key = initialChatHandoffKey(scope);
        const state = get();
        if (!Object.hasOwn(state.handoffs, key)) return true;
        const previous = state.handoffs[key];
        const deleteCommitted = (): boolean => {
          set((current) => {
            if (!Object.hasOwn(current.handoffs, key)) return current;
            const next = { ...current.handoffs };
            delete next[key];
            return { handoffs: next };
          });
          if (!desktopUndeliveredSends() || previous.unsent === true)
            return true;
          const raw = readUndeliveredSend(
            recordMapStorageKey(persistKey(STORE_KEYS.initialChatHandoff), key),
          );
          if (raw === null || raw === UNDELIVERED_SEND_TOMBSTONE) return true;
          const parsed: unknown = JSON.parse(raw);
          const stored = isPersistedHandoff(parsed) ? parsed : null;
          return (
            stored === null ||
            stored.chatId !== previous.chatId ||
            stored.messageId !== previous.messageId
          );
        };
        try {
          if (deleteCommitted()) {
            setHandoffMemory((current) => {
              const settledFollowUpIds = withoutSettledEntry(
                current.settledFollowUpIds,
                previous,
              );
              const pendingConsumeKeys = withoutPendingConsumeKey(
                current.pendingConsumeKeys,
                previous,
              );
              return settledFollowUpIds === current.settledFollowUpIds &&
                pendingConsumeKeys === current.pendingConsumeKeys
                ? current
                : { settledFollowUpIds, pendingConsumeKeys };
            });
            return true;
          }
        } catch {
          // Persist updates memory first; keep the record and settled IDs until
          // desktop storage confirms the same opening is gone.
        }
        setHandoffMemory((current) => {
          const pendingConsumeKeys = withPendingConsumeKey(
            current.pendingConsumeKeys,
            previous,
          );
          if (Object.hasOwn(current.handoffs, key)) {
            return pendingConsumeKeys === current.pendingConsumeKeys
              ? current
              : { pendingConsumeKeys };
          }
          return {
            handoffs: { ...current.handoffs, [key]: previous },
            pendingConsumeKeys,
          };
        });
        return false;
      },
      finishImportedPending: (handoff, landed) => {
        set((state) => {
          const current = selectInitialChatHandoff(state, handoff);
          if (!sameImportedPending(current, handoff)) return state;
          const next = { ...state.handoffs };
          if (landed) {
            const { importedPending: _imported, ...confirmed } = current;
            // Observe the original message's confirmation through the chat
            // lifecycle. A positive deadline lookup must never resend it.
            next[handoff.key] = {
              ...confirmed,
              status: "sending",
              updatedAt: Date.now(),
            };
          } else delete next[handoff.key];
          return {
            handoffs: next,
            settledFollowUpIds: landed
              ? state.settledFollowUpIds
              : withoutSettledEntry(state.settledFollowUpIds, current),
            pendingConsumeKeys: landed
              ? state.pendingConsumeKeys
              : withoutPendingConsumeKey(state.pendingConsumeKeys, current),
          };
        });
      },
      resetForTests: () => {
        set({
          handoffs: {},
          openingStops: [],
          newTaskOpenings: new Map(),
          sentDrafts: new Map(),
          settledFollowUpIds: new Map(),
          pendingConsumeKeys: new Set(),
        });
        if (!desktopUndeliveredSends())
          useInitialChatHandoffStore.persist.clearStorage();
      },
    }),
    {
      ...basePersistOptions(persistKey(STORE_KEYS.initialChatHandoff)),
      // v2 dropped the `hostId` segment from every persisted map key (see
      // `initialChatHandoffKey` for why); v3 re-reads `placement`, whose shape
      // the tile-opening refactor changed; v4 is the base64 strip below; v5
      // adds `opensNewTask`. `migrateInitialChatHandoffState` handles all
      // four, and is idempotent for a blob already at any of them.
      version: 5,
      // A window changing another task must never overwrite this task's queue.
      storage: createJSONStorage(() =>
        desktopUndeliveredSends()
          ? createDesktopRecordMapStorage(
              "handoffs",
              () => [],
              () => true,
            )
          : keptInMemoryWhenFull(
              createRecordMapStorage("handoffs", () => true),
            ),
      ),
      migrate: (persisted) => migrateInitialChatHandoffState(persisted),
      // A rehydrate (another window wrote a record) brings what storage
      // holds. This window's unsent records were never in storage and
      // stay; what is not persisted (the openings) stays with them.
      merge: (persisted, current) => ({
        ...current,
        handoffs: withUnsentHandoffs(
          migrateInitialChatHandoffState(persisted).handoffs,
          current.handoffs,
          current.openingStops,
        ),
      }),
      // Serialization boundary: a persisted handoff NEVER carries base64. A
      // handoff registered by this build is hash-only already — the composers
      // register the hash-only document and the resend resolves bytes through
      // `prepareDraftImageInlining` — so this strip normally changes nothing.
      //
      // What it is FOR is the v3 blob: every handoff written before this change
      // carried the fully-inlined message, which is what put a multi-megabyte
      // image in `localStorage` under this key. Such an entry keeps its base64
      // IN MEMORY across the migration and still re-sends (the resend passes a
      // b64 node through untouched); only its next persisted copy loses the
      // image, and by then the entry has almost always been consumed. That
      // one-relaunch window is the accepted cost of not running an async byte
      // conversion inside a synchronous localStorage hydration.
      partialize: (state) => ({
        handoffs: Object.fromEntries(
          Object.entries(state.handoffs).flatMap(
            ([key, { unsent, ...handoff }]) =>
              unsent === true
                ? []
                : [
                    [
                      key,
                      {
                        ...handoff,
                        ...(handoff.opening === undefined
                          ? {}
                          : { opening: openingAsStored(handoff.opening) }),
                        content: stripBase64ImageNodes(handoff.content),
                      },
                    ],
                  ],
          ),
        ),
      }),
    },
  )(set, get, api);
};

export const useInitialChatHandoffStore =
  create<InitialChatHandoffStore>()(handoffState);

/**
 * A pinned composer can place a chat on a different host from the active
 * one the canvas reads. Keep hostId on the record but key by user and the
 * host-minted epic UUID so the canvas can find the handoff. Append the
 * sent draft ID when present to distinguish sends.
 */
export function initialChatHandoffKey(scope: InitialChatHandoffScope): string {
  const task = [scope.userId ?? "user:none", scope.epicId].join(KEY_SEPARATOR);
  return scope.sentDraftId === undefined
    ? task
    : [task, "draft", scope.sentDraftId].join(KEY_SEPARATOR);
}

function browserSlotRetired(scope: InitialChatHandoffScope): boolean {
  return (
    !desktopUndeliveredSends() &&
    localStorage.getItem(
      recordMapStorageKey(
        persistKey(STORE_KEYS.initialChatHandoff),
        initialChatHandoffKey(scope),
      ),
    ) === "null"
  );
}

/** A different chat cannot take a protected queue. A sibling may already
 * have consumed it; only a new press can reuse that retired slot. */
function previousForRegistration(
  input: RegisterInitialChatHandoffInput,
): InitialChatHandoff | null | undefined {
  const row = selectInitialChatHandoff(
    useInitialChatHandoffStore.getState(),
    input,
  );
  if (
    row?.clientActionId !== input.clientActionId &&
    browserSlotRetired(input)
  ) {
    const { persist } = useInitialChatHandoffStore;
    void persist.rehydrate();
    if (
      !persist.hasHydrated() ||
      selectInitialChatHandoff(useInitialChatHandoffStore.getState(), input)
    )
      return undefined;
    return null;
  }
  if (!row?.opening || row.status === "failed") return row;
  return !row.opening.withdrawn && row.clientActionId === input.clientActionId
    ? row
    : undefined;
}

export function selectSettledFollowUpIds(
  state: Pick<InitialChatHandoffStore, "settledFollowUpIds">,
  handoff: InitialChatHandoff | null,
): ReadonlySet<string> | undefined {
  const key = handoff === null ? null : settledFollowUpKey(handoff);
  return key === null ? undefined : state.settledFollowUpIds.get(key);
}

export function selectUnsettledFollowUps(
  state: Pick<InitialChatHandoffStore, "settledFollowUpIds">,
  handoff: InitialChatHandoff | null,
): readonly TaskFollowUp[] {
  const followUps = handoff?.followUps;
  if (followUps === undefined || followUps.length === 0) return [];
  const settled = selectSettledFollowUpIds(state, handoff);
  if (settled === undefined || settled.size === 0) return followUps;
  return followUps.filter((item) => !settled.has(item.clientActionId));
}

export function isOpeningPendingConsume(
  state: Pick<InitialChatHandoffStore, "pendingConsumeKeys">,
  handoff: InitialChatHandoff | null,
): boolean {
  const key = handoff === null ? null : settledFollowUpKey(handoff);
  return key !== null && state.pendingConsumeKeys.has(key);
}

/** Whether only the opening's follow-ups, if any, are left to settle. */
export function isOpeningSettled(
  state: Pick<InitialChatHandoffStore, "pendingConsumeKeys">,
  handoff: InitialChatHandoff | null,
): boolean {
  return handoff?.notSent === "kept" || isOpeningPendingConsume(state, handoff);
}

/**
 * Registers a handoff and answers whether it was saved; a caller sends no
 * create for one that was not, and keeps its draft. On the desktop main may
 * refuse the write (another window changed that record) without an error,
 * so the record is read back, as it is on the website, whose storage can be
 * full. On the phone a failed write throws.
 */
export function registerInitialChatHandoff(
  input: RegisterInitialChatHandoffInput,
): boolean {
  const previous = previousForRegistration(input);
  if (previous === undefined) return false;
  const beforeState = useInitialChatHandoffStore.getState();
  const previousSettlement: PreviousOpeningSettlement = {
    key: previous === null ? null : settledFollowUpKey(previous),
    followUpIds: selectSettledFollowUpIds(beforeState, previous),
    pendingConsume: isOpeningPendingConsume(beforeState, previous),
  };
  const previousUnsettledFollowUps = selectUnsettledFollowUps(
    beforeState,
    previous,
  );
  const desktop = desktopUndeliveredSends();
  try {
    useInitialChatHandoffStore.getState().register(input);
  } catch (error) {
    forgetUnsavedHandoff(input, previous, previousSettlement);
    if (!desktop) throw error;
    return false;
  }
  const saved = selectInitialChatHandoff(
    useInitialChatHandoffStore.getState(),
    input,
  );
  if (saved?.unsent !== true) {
    const stored = readStoredHandoff(input);
    if (
      stored?.chatId !== input.chatId ||
      stored.clientActionId !== input.clientActionId ||
      !savedOpeningMatches(stored, input)
    ) {
      forgetUnsavedHandoff(input, stored ?? previous, previousSettlement);
      return false;
    }
  }
  markNewTaskOpening(input, previous);
  // A task has one opening slot. When a second chat takes it, the old
  // queue belongs in its original chat, ahead of any newer typing.
  if (
    previous !== null &&
    previousUnsettledFollowUps.length > 0 &&
    previous.chatId !== null &&
    previous.clientActionId !== input.clientActionId
  ) {
    restoreTaskFollowUps(
      { epicId: previous.epicId, chatId: previous.chatId },
      previousUnsettledFollowUps,
      null,
    );
    releaseRestoredFollowUps(previous, previousUnsettledFollowUps);
  }
  return true;
}

function savedOpeningMatches(
  stored: InitialChatHandoff,
  input: RegisterInitialChatHandoffInput,
): boolean {
  return (
    input.opening === undefined ||
    (stored.hostId === input.hostId &&
      stored.messageId === input.messageId &&
      JSON.stringify(stored.opening) === JSON.stringify(input.opening))
  );
}

/** The merged draft now holds these words. Main can release the takes
 * without writing a second copy into the composer's slot. */
export function releaseRestoredFollowUps(
  handoff: InitialChatHandoff | null,
  items: readonly TaskFollowUp[],
): void {
  if (handoff === null) return;
  const { hostId, userId, epicId, chatId } = handoff;
  if (hostId === null || userId === null || chatId === null) return;
  for (const item of items) {
    if (item.desktopDraft !== true) continue;
    returnDesktopDraftTake(
      { accountId: userId, hostId, epicId, chatId },
      item.messageId,
      { clientActionId: item.clientActionId, savedHandBack: true },
    );
  }
}

export function taskFollowUpBlocks(
  items: readonly TaskFollowUp[],
): JsonContent[] {
  return items.flatMap(
    (item) => item.content?.content ?? plainTextParagraphs(item.text),
  );
}

export function restoreTaskFollowUps(
  address: ChatDraftAddress,
  items: readonly TaskFollowUp[],
  opening: JsonContent | null,
): void {
  const prior = readComposerDraftSnapshot(address).content;
  const paragraphs = taskFollowUpBlocks(items);
  const restored =
    opening === null
      ? { type: "doc", content: paragraphs }
      : appendBlocks(opening, paragraphs);
  useComposerDraftStore
    .getState()
    .replaceDraft(
      address,
      contentIsSubmittable(prior)
        ? appendBlocks(restored, prior.content ?? [])
        : restored,
      null,
    );
}

function validSentFollowUps(value: unknown): boolean {
  if (!Array.isArray(value)) return false;
  return value.every(
    (item: unknown) =>
      isRecord(item) &&
      typeof item.clientActionId === "string" &&
      typeof item.messageId === "string",
  );
}

function queueContinues(
  held: InitialChatHandoff,
  saved: InitialChatHandoff,
): boolean {
  const before = held.opening?.sentFollowUps ?? [];
  const sent = saved.opening?.sentFollowUps ?? [];
  if (
    !validSentFollowUps(sent) ||
    !before.every((item, index) => jsonValuesEqual(item, sent[index]))
  )
    return false;
  const removed = sent.length - before.length;
  const remaining = saved.followUps ?? [];
  const sentActions = new Set(sent.map((item) => item.clientActionId));
  const sentMessages = new Set(sent.map((item) => item.messageId));
  if (
    sentActions.size !== sent.length ||
    sentMessages.size !== sent.length ||
    remaining.some(
      (item) =>
        sentActions.has(item.clientActionId) ||
        sentMessages.has(item.messageId),
    )
  )
    return false;
  return (held.followUps ?? []).every((item, index) => {
    if (index >= removed)
      return jsonValuesEqual(item, remaining[index - removed]);
    const proof = sent[before.length + index];
    return (
      proof.clientActionId === item.clientActionId &&
      proof.messageId === item.messageId
    );
  });
}

function canRefreshOpening(
  held: InitialChatHandoff,
  saved: InitialChatHandoff | null,
  acceptRetirement: boolean,
): boolean {
  if (!saved) return acceptRetirement && browserSlotRetired(held);
  return (
    saved.clientActionId === held.clientActionId &&
    saved.hostId === held.hostId &&
    saved.chatId === held.chatId &&
    saved.messageId === held.messageId &&
    (!held.opening?.withdrawn || saved.opening?.withdrawn === true) &&
    saved.userId === held.userId &&
    saved.epicId === held.epicId &&
    saved.opening !== undefined &&
    queueContinues(held, saved)
  );
}

/** A tab may adopt an append or a confirmed delivery. Refuse any other
 * queue change before hydration so retries still see the conflict. */
export function refreshInitialHandoff(
  scope: InitialChatHandoffScope,
  acceptRetirement: boolean,
): InitialChatHandoff | null | undefined {
  const held = selectInitialChatHandoff(
    useInitialChatHandoffStore.getState(),
    scope,
  );
  if (
    held?.sentDraftId &&
    interruptedOpening(useInitialChatHandoffStore.getState(), held)
      ?.queueCancelled
  )
    return held;
  const saved = readStoredHandoff(scope);
  if (saved === undefined) return undefined;
  if (held?.opening && !canRefreshOpening(held, saved, acceptRetirement))
    return undefined;
  if (jsonValuesEqual(held, saved)) return held;
  const { persist } = useInitialChatHandoffStore;
  void persist.rehydrate();
  if (!persist.hasHydrated()) return undefined;
  const current = selectInitialChatHandoff(
    useInitialChatHandoffStore.getState(),
    scope,
  );
  return jsonValuesEqual(current, saved) ? current : undefined;
}

/** The browser holds the composer lock shared with enqueue. Desktop main
 * compares the update with the record this window just read. */
export function freezeWithdrawnOpening(
  scope: InitialChatHandoffScope,
  chatId: string,
  messageId: string,
): InitialChatHandoff | null | undefined {
  const row = refreshInitialHandoff(scope, false);
  if (row === undefined) return undefined;
  if (!row?.opening || row.chatId !== chatId || row.messageId !== messageId)
    return null;
  if (
    row.hostId !== scope.hostId ||
    !row.opening.committed ||
    row.status !== "sending"
  )
    return undefined;
  if (row.opening.withdrawn) return row;
  const frozen = {
    ...row,
    opening: { ...row.opening, withdrawn: true as const },
  };
  try {
    if (
      !updateHandoff(
        (update) => useInitialChatHandoffStore.setState(update),
        scope,
        (live) => (live === row ? frozen : null),
      )
    )
      return undefined;
    if (sameWithdrawnOpening(readStoredHandoff(scope), frozen)) return frozen;
  } catch {
    // Roll back the in-memory projection of a refused write.
  }
  updateHandoff(setHandoffMemory, scope, (live) =>
    live === frozen ? row : null,
  );
  return undefined;
}

/** The composer claim already holds the complete draft. A failed cleanup
 * keeps the handoff for the next pass, which finds the claim before merging. */
export function consumeWithdrawnOpening(row: InitialChatHandoff): boolean {
  const store = useInitialChatHandoffStore.getState();
  if (selectInitialChatHandoff(store, row) !== row) return false;
  releaseRestoredFollowUps(row, row.followUps ?? []);
  try {
    store.consume(row);
    if (readStoredHandoff(row) === null) return true;
  } catch {
    // The memory removal precedes the storage write.
  }
  void useInitialChatHandoffStore.persist.rehydrate();
  return false;
}

export function sameWithdrawnOpening(
  row: InitialChatHandoff | null | undefined,
  frozen: InitialChatHandoff,
): boolean {
  return (
    row?.opening?.withdrawn === true &&
    row.hostId === frozen.hostId &&
    row.chatId === frozen.chatId &&
    row.messageId === frozen.messageId &&
    row.clientActionId === frozen.clientActionId &&
    jsonValuesEqual(row.followUps, frozen.followUps)
  );
}

function readStoredHandoff(
  scope: InitialChatHandoffScope,
): InitialChatHandoff | null | undefined {
  try {
    const key = recordMapStorageKey(
      persistKey(STORE_KEYS.initialChatHandoff),
      initialChatHandoffKey(scope),
    );
    const raw = desktopUndeliveredSends()
      ? readUndeliveredSend(key)
      : localStorage.getItem(key);
    if (raw === null || raw === "null") return null;
    const stored: unknown = JSON.parse(raw);
    return isPersistedHandoff(stored) ? stored : undefined;
  } catch {
    return undefined;
  }
}

interface PreviousOpeningSettlement {
  readonly key: string | null;
  readonly followUpIds: ReadonlySet<string> | undefined;
  readonly pendingConsume: boolean;
}

/** Roll back only the optimistic registration. Writing the rollback to
 * desktop could delete the previous queue or replace a newer window's row. */
function forgetUnsavedHandoff(
  input: RegisterInitialChatHandoffInput,
  previous: InitialChatHandoff | null,
  previousSettlement: PreviousOpeningSettlement,
): void {
  const key = initialChatHandoffKey(input);
  try {
    const rollback = (
      state: InitialChatHandoffStore,
    ): Partial<InitialChatHandoffStore> => {
      const current = Object.hasOwn(state.handoffs, key)
        ? state.handoffs[key]
        : null;
      if (current?.clientActionId !== input.clientActionId) return state;
      const next = { ...state.handoffs };
      if (previous === null) delete next[key];
      else next[key] = previous;
      const settledKey =
        previous === null ? null : settledFollowUpKey(previous);
      if (settledKey === null || settledKey !== previousSettlement.key) {
        return { handoffs: next };
      }
      const nextSettled =
        previousSettlement.followUpIds === undefined
          ? state.settledFollowUpIds
          : new Map(state.settledFollowUpIds).set(
              settledKey,
              previousSettlement.followUpIds,
            );
      const nextPendingConsume = previousSettlement.pendingConsume
        ? new Set(state.pendingConsumeKeys).add(settledKey)
        : state.pendingConsumeKeys;
      return {
        handoffs: next,
        settledFollowUpIds: nextSettled,
        pendingConsumeKeys: nextPendingConsume,
      };
    };
    setHandoffMemory(rollback);
  } catch {
    // The in-memory update precedes persistence and listener notification.
  }
}

export function selectDraftOpening(
  state: Pick<InitialChatHandoffStore, "handoffs">,
  draftId: string,
  userId: string | null,
): InitialChatHandoff | null {
  if (userId === null) return null;
  return (
    Object.values(state.handoffs).find(
      (row) =>
        row.userId === userId &&
        row.opening?.draftId === draftId &&
        !row.opening.committed &&
        row.status !== "failed",
    ) ?? null
  );
}

export function selectInitialChatHandoff(
  state: Pick<InitialChatHandoffStore, "handoffs">,
  scope: InitialChatHandoffScope,
): InitialChatHandoff | null {
  const key = initialChatHandoffKey(scope);
  return Object.hasOwn(state.handoffs, key) ? state.handoffs[key] : null;
}

/** Dispatch can save the same send twice. It must not reopen a closed tab's preview. */
function markNewTaskOpening(
  input: RegisterInitialChatHandoffInput,
  previous: InitialChatHandoff | null,
): void {
  if (!input.opensNewTask || input.userId === null) return;
  if (
    previous?.clientActionId === input.clientActionId &&
    previous.status !== "failed"
  )
    return;
  const state = useInitialChatHandoffStore.getState();
  const saved = selectInitialChatHandoff(state, input);
  if (
    saved?.status !== "pending" ||
    saved.clientActionId !== input.clientActionId
  )
    return;
  setHandoffMemory({
    newTaskOpenings: new Map(state.newTaskOpenings).set(input.epicId, {
      handoffKey: saved.key,
      clientActionId: input.clientActionId,
    }),
  });
}

/** A first-message record may outlive the tab or come from another window. */
export function selectNewTaskHandoff(
  state: Pick<InitialChatHandoffStore, "handoffs" | "newTaskOpenings">,
  epicId: string | null,
  userId: string | null,
): InitialChatHandoff | null {
  if (epicId === null || userId === null) return null;
  const opening = state.newTaskOpenings.get(epicId);
  if (
    opening === undefined ||
    !Object.hasOwn(state.handoffs, opening.handoffKey)
  )
    return null;
  const handoff = state.handoffs[opening.handoffKey];
  return handoff.userId === userId &&
    handoff.chatId !== null &&
    handoff.opensNewTask &&
    handoff.status !== "failed" &&
    handoff.clientActionId === opening.clientActionId
    ? handoff
    : null;
}

/** An added chat keeps its live tab while loading; a new-task preview is window-local. */
export function selectShowsInitialChatHandoff(
  state: Pick<InitialChatHandoffStore, "handoffs" | "newTaskOpenings">,
  epicId: string,
  userId: string | null,
): boolean {
  if (userId === null) return false;
  const handoff = selectInitialChatHandoff(state, {
    epicId,
    userId,
    hostId: null,
  });
  if (handoff === null || handoff.status === "failed") return false;
  return (
    !handoff.opensNewTask ||
    selectNewTaskHandoff(state, epicId, userId) !== null
  );
}

/**
 * Counts an open view of a chat and returns its close. When the last view
 * closes with the record still there, the progress that waited is saved: the
 * chat may not open again for days, and every start until then would ask the
 * host about a request it has finished.
 */
export function trackChatView(
  scope: InitialChatHandoffScope,
  chatId: string,
): () => void {
  const key = chatViewKey(scope, chatId);
  openChatViews.set(key, (openChatViews.get(key) ?? 0) + 1);
  return () => {
    const left = (openChatViews.get(key) ?? 1) - 1;
    if (left > 0) {
      openChatViews.set(key, left);
      return;
    }
    openChatViews.delete(key);
    const row = selectInitialChatHandoff(
      useInitialChatHandoffStore.getState(),
      scope,
    );
    if (row?.chatId !== chatId || row.opening?.storedIntent === undefined)
      return;
    try {
      updateHandoff(
        (update) => useInitialChatHandoffStore.setState(update),
        scope,
        withoutStoredIntent,
      );
    } catch {
      // Storage keeps the committed record, which a restart picks up as it is.
    }
  };
}

/** Delivery survives a sign-in change, but the outgoing renderer presentation ends. */
export function clearNewTaskOpenings(): void {
  const { newTaskOpenings, sentDrafts, openingStops } =
    useInitialChatHandoffStore.getState();
  for (const { stop } of openingStops) stop.finish(false);
  if (newTaskOpenings.size > 0 || sentDrafts.size > 0)
    setHandoffMemory({
      openingStops: [],
      newTaskOpenings: new Map(),
      sentDrafts: new Map(),
    });
}

/** What a draft's Send shows of its first message while it is on its way. */
export type SentDraftInput = Pick<
  InitialChatHandoff,
  | "content"
  | "browserAnnotations"
  | "settings"
  | "worktreeIntent"
  | "workspaceBindings"
  | "createdAt"
> & {
  readonly draftId: string;
  readonly userId: string;
  readonly hostId: string;
  readonly epicId: string;
  readonly chatId: string;
  readonly messageId: string;
  readonly clientActionId: string;
};

/** Stamp the preview at the press. A redirect preserves that timestamp. */
export function showSentDraft(input: Omit<SentDraftInput, "createdAt">) {
  openSentDraft({ ...input, createdAt: Date.now() });
}

export function openSentDraft(input: SentDraftInput): void {
  const { draftId, ...fields } = input;
  const previous = useInitialChatHandoffStore
    .getState()
    .sentDrafts.get(draftId);
  const delivered =
    previous?.status === "sending" &&
    previous.clientActionId === fields.clientActionId &&
    previous.chatId === fields.chatId;
  putSentDraft(draftId, {
    ...fields,
    key: draftId,
    status: delivered ? "sending" : "pending",
    placement: null,
    opensNewTask: false,
    failureReason: null,
    updatedAt: input.createdAt,
  });
}

/** A queue survives the window-local preview and the deletion of its draft.
 * Only the first message's create may send that first message. This row starts
 * at "sending", so the driver waits for the matching delivery or transcript. */
export function selectSentDraftQueue(
  state: Pick<InitialChatHandoffStore, "handoffs">,
  scope: InitialChatHandoffScope,
  chatId: string,
): InitialChatHandoff | null {
  return (
    Object.values(state.handoffs).find(
      (row) =>
        row.sentDraftId !== undefined &&
        row.chatId === chatId &&
        row.hostId === scope.hostId &&
        row.epicId === scope.epicId &&
        row.userId === scope.userId,
    ) ?? null
  );
}

export function sentDraftScope(
  handoff: InitialChatHandoff,
): InitialChatHandoff | null {
  if (handoff.sentDraftId !== undefined) return handoff;
  const state = useInitialChatHandoffStore.getState();
  if (state.sentDrafts.get(handoff.key) !== handoff) return null;
  const scope = { ...handoff, sentDraftId: handoff.key };
  return { ...scope, key: initialChatHandoffKey(scope), status: "sending" };
}

/** Write through the existing record map. A failed write never takes the box. */
export function saveSentDraftQueue(row: InitialChatHandoff): boolean {
  const before = useInitialChatHandoffStore.getState().handoffs;
  try {
    useInitialChatHandoffStore.setState({
      handoffs: { ...before, [row.key]: row },
    });
    // A transient read error must not turn a committed send into a second press.
    const first = readStoredHandoff(row);
    const stored = first === undefined ? readStoredHandoff(row) : first;
    if (
      stored?.messageId === row.messageId &&
      stored.chatId === row.chatId &&
      storedJsonEquals(JSON.stringify(stored.followUps), row.followUps)
    )
      return true;
  } catch {
    // The editor still owns its text.
  }
  setHandoffMemory((state) => {
    if (state.handoffs[row.key] !== row) return state;
    const handoffs = { ...state.handoffs };
    if (Object.hasOwn(before, row.key)) handoffs[row.key] = before[row.key];
    else delete handoffs[row.key];
    return { handoffs };
  });
  return false;
}

type DraftSend = Pick<
  OpeningTarget,
  "userId" | "epicId" | "hostId" | "messageId" | "clientActionId"
> & { readonly id: string };

function draftStopFor(draft: DraftSend) {
  return useInitialChatHandoffStore
    .getState()
    .openingStops.find(
      ({ stop: { target } }) =>
        target.sentDraftId === draft.id &&
        target.messageId === draft.messageId &&
        target.clientActionId === draft.clientActionId &&
        target.hostId === draft.hostId &&
        target.userId === draft.userId &&
        target.epicId === draft.epicId,
    )?.stop;
}

export function releaseDraftStop(draft: DraftSend): void {
  const stop = draftStopFor(draft);
  if (stop?.reserved) stop.finish(false);
}

/** Only the create receipt can redirect a press. Saving the editor or its queue may still fail. */
export function confirmDraftDestination(
  draft: DraftSend,
  chatId: string,
): void {
  const state = useInitialChatHandoffStore.getState();
  const sent = state.sentDrafts.get(draft.id);
  const stop = draftStopFor(draft);
  if (stop?.reserved) {
    stop.target = { ...stop.target, chatId };
    stop.reserved = false;
    stop.confirmed = true;
  }
  carryStopHold(draft.id, chatId);
  if (sent && matchesOpeningSeed({ ...draft, chatId: sent.chatId ?? "" }, sent))
    putSentDraft(draft.id, { ...sent, chatId, status: "sending" });
  if (stop) publishDraftStop(stop);
}

function publishDraftStop(stop: OpeningStop) {
  setHandoffMemory((state) => ({
    openingStops: state.openingStops.map((entry) =>
      entry.stop === stop ? { ...entry, committed: stop.confirmed } : entry,
    ),
  }));
}

export function confirmDraftStop(stop: OpeningStop): void {
  if (!stop.confirming || stop.finished) return;
  if (stop.target.userId !== useAuthStore.getState().profile?.userId) return;
  stop.confirming = false;
  publishDraftStop(stop);
}

export function requestDraftStop(draft: DraftSend, phone: boolean): void {
  if (draft.userId !== useAuthStore.getState().profile?.userId) return;
  const row = useInitialChatHandoffStore.getState().sentDrafts.get(draft.id);
  if (!row?.chatId) return;
  const target: OpeningTarget = {
    userId: draft.userId,
    hostId: draft.hostId,
    epicId: draft.epicId,
    chatId: row.chatId,
    messageId: draft.messageId,
    clientActionId: draft.clientActionId,
    sentDraftId: draft.id,
  };
  if (!matchesOpeningSeed(target, row) || draftStopFor(draft)) return;
  captureOpeningStop(target, phone, row.status !== "sending");
}

/** The host has created the chat with its first message. */
export function markSentDraftDelivered(draftId: string): void {
  const sent = useInitialChatHandoffStore.getState().sentDrafts.get(draftId);
  if (
    sent &&
    sent.chatId &&
    sent.messageId &&
    sent.clientActionId &&
    sent.userId &&
    sent.hostId
  )
    confirmDraftDestination(
      {
        id: draftId,
        messageId: sent.messageId,
        clientActionId: sent.clientActionId,
        userId: sent.userId,
        hostId: sent.hostId,
        epicId: sent.epicId,
      },
      sent.chatId,
    );
}

function putSentDraft(draftId: string, sent: InitialChatHandoff): void {
  const { sentDrafts } = useInitialChatHandoffStore.getState();
  setHandoffMemory({ sentDrafts: new Map(sentDrafts).set(draftId, sent) });
}

/** The first message is the draft's to show again, or its chat's own. */
export function closeSentDraft(draftId: string): void {
  const { sentDrafts } = useInitialChatHandoffStore.getState();
  if (!sentDrafts.has(draftId)) return;
  const next = new Map(sentDrafts);
  next.delete(draftId);
  setHandoffMemory({ sentDrafts: next });
}

export function retireNewTaskOpening(epicId: string): void {
  const state = useInitialChatHandoffStore.getState();
  if (!state.newTaskOpenings.has(epicId)) return;
  const openings = new Map(state.newTaskOpenings);
  openings.delete(epicId);
  setHandoffMemory({ newTaskOpenings: openings });
}

// Refusal, withdrawal, consumption and a desktop rehydrate can all replace the
// durable row. A local opening belongs only to its own surviving delivery.
useInitialChatHandoffStore.subscribe((state, previous) => {
  if (state.handoffs === previous.handoffs) return;
  for (const [epicId, opening] of state.newTaskOpenings) {
    const row = state.handoffs[opening.handoffKey];
    if (
      !Object.hasOwn(state.handoffs, opening.handoffKey) ||
      row.clientActionId !== opening.clientActionId ||
      row.status === "failed"
    )
      retireNewTaskOpening(epicId);
  }
});

export function sameImportedPending(
  current: InitialChatHandoff | null,
  original: InitialChatHandoff,
): current is InitialChatHandoff {
  return (
    current?.importedPending === true &&
    current.status === "pending" &&
    current.createdAt === original.createdAt &&
    current.clientActionId === original.clientActionId
  );
}

export function importedPendingStillSaved(
  handoff: InitialChatHandoff,
): boolean {
  const raw = readUndeliveredSend(
    recordMapStorageKey(persistKey(STORE_KEYS.initialChatHandoff), handoff.key),
  );
  if (raw === null) return false;
  const current: unknown = JSON.parse(raw);
  return isPersistedHandoff(current) && sameImportedPending(current, handoff);
}

/**
 * True while a freshly-created epic still has a live (non-terminal) initial-chat
 * handoff. The canvas uses this to render the eager-opened chat optimistically
 * during the epic-snapshot load instead of the skeleton, so the user's first
 * message appears immediately. Only the current account's handoff counts.
 */
export function selectHasActiveInitialChatHandoffForEpic(
  state: Pick<InitialChatHandoffStore, "handoffs">,
  epicId: string,
  userId: string | null,
): boolean {
  return Object.values(state.handoffs).some(
    (handoff) =>
      userId !== null &&
      handoff.userId === userId &&
      handoff.epicId === epicId &&
      handoff.status !== "failed",
  );
}

/** Only this window's Send can lend a Stop button to a chat that is still opening. */
export function localOpeningSeed(
  state: InitialChatHandoffStore,
  chat: InitialChatHandoffScope & {
    readonly hostId: string;
    readonly chatId: string;
  },
): InitialChatHandoff | null {
  const row = selectOpeningHandoff(state, chat);
  if (!row) return null;
  if (row.opensNewTask)
    return selectNewTaskHandoff(state, chat.epicId, chat.userId) === row
      ? row
      : null;
  const preview = state.sentDrafts.get(row.sentDraftId ?? row.key);
  return preview?.status === "sending" &&
    preview.chatId === chat.chatId &&
    preview.hostId === chat.hostId &&
    preview.userId === chat.userId &&
    preview.messageId === row.messageId &&
    preview.clientActionId === row.clientActionId
    ? preview
    : null;
}

/**
 * A chat's first message, still on its way to it: the new task this window
 * sent (`selectNewTaskHandoff`), or the New bot or New thread draft it sent
 * (`sentDrafts`), for this chat on this host. Its chat draws it as a running
 * turn until the chat's own records arrive.
 * Presentation only: nothing reads it as the host's confirmation.
 */
export function selectOpeningHandoff(
  state: Pick<
    InitialChatHandoffStore,
    "handoffs" | "newTaskOpenings" | "sentDrafts"
  >,
  chat: InitialChatHandoffScope & {
    readonly chatId: string;
    readonly hostId: string;
  },
): InitialChatHandoff | null {
  if (chat.sentDraftId !== undefined) {
    const row =
      selectInitialChatHandoff(state, chat) ??
      state.sentDrafts.get(chat.sentDraftId) ??
      null;
    return opensChat(row, chat) ? row : null;
  }
  const draft = selectSentDraftQueue(state, chat, chat.chatId);
  if (draft !== null) return draft;
  const saved = selectInitialChatHandoff(state, chat);
  const handoff =
    saved?.opening?.committed && saved.status === "sending"
      ? saved
      : selectNewTaskHandoff(state, chat.epicId, chat.userId);
  if (opensChat(handoff, chat)) return handoff;
  for (const sent of state.sentDrafts.values())
    if (opensChat(sent, chat)) return sent;
  return null;
}

function opensChat(
  handoff: InitialChatHandoff | null,
  chat: {
    readonly userId: string | null;
    readonly hostId: string;
    readonly epicId: string;
    readonly chatId: string;
  },
): handoff is InitialChatHandoff {
  return (
    handoff !== null &&
    handoff.userId === chat.userId &&
    handoff.epicId === chat.epicId &&
    handoff.hostId === chat.hostId &&
    handoff.chatId === chat.chatId &&
    handoff.messageId !== null
  );
}

/** A create refused while its task's chat file converts, paused until it is sent again or fails. */
export interface PausedChatCreate {
  /** The original request goes out again: its projection window starts now. */
  readonly resume: () => boolean;
  /** It will not go out again: the record is back as it was, for the caller's failure. */
  readonly release: () => void;
}

/** A blocked create owes no projection until its original request goes out again. */
export function pauseChatCreateProjection(
  handoff: InitialChatHandoff,
): PausedChatCreate {
  const paused = updateHandoff(setHandoffMemory, handoff, (row) =>
    samePendingCreate(row, handoff) && row.unsent === undefined
      ? { ...row, unsent: "file-converting" }
      : null,
  );
  const unpause = (
    set: StoreApi<InitialChatHandoffStore>["setState"],
    sentAt: number | null,
  ): boolean =>
    paused &&
    updateHandoff(set, handoff, (row) => {
      if (!samePendingCreate(row, handoff) || row.unsent !== "file-converting")
        return null;
      const { unsent: _unsent, ...unpaused } = row;
      return sentAt === null ? unpaused : { ...unpaused, updatedAt: sentAt };
    });
  return {
    resume: () =>
      unpause(
        (update) => useInitialChatHandoffStore.setState(update),
        Date.now(),
      ),
    release: () => {
      unpause(setHandoffMemory, null);
    },
  };
}

function matchesOpeningIntent(
  row: Pick<InitialChatHandoff, "epicId" | "chatId" | "messageId">,
  prior: TaskOpening["intent"],
  intent: EpicCreateIntentSummary,
): boolean {
  return (
    intent.epicId === row.epicId &&
    intent.chatId === row.chatId &&
    intent.messageId === row.messageId &&
    (!("task" in intent.step) ||
      intent.step.task.epic?.light?.id === row.epicId) &&
    (prior === null ||
      (prior.intentId === intent.intentId && prior.revision < intent.revision))
  );
}

function openingAnswer(
  row: InitialChatHandoff,
  scope: InitialChatHandoffScope,
  actionId: string,
  response: CreateEpicResponseV17,
): InitialChatHandoff | null {
  const opening = row.opening;
  if (
    !opening ||
    row.status === "failed" ||
    row.hostId !== scope.hostId ||
    row.clientActionId !== actionId
  )
    return null;
  const { intent, task } = response;
  if (intent === undefined) {
    if (task?.epic?.light?.id !== row.epicId || opening.committed) return null;
    return {
      ...row,
      status: "sending",
      opening: { ...opening, intent: null, committed: true },
    };
  }
  if (!matchesOpeningIntent(row, opening.intent, intent)) return null;
  const { intentId, revision, step } = intent;
  const committed = isEpicCreateIntentChatCommitted(step);
  if (opening.committed && !committed) return null;
  return {
    ...row,
    status: committed ? "sending" : row.status,
    opening: {
      ...opening,
      committed,
      intent: { intentId, revision, kind: step.kind },
    },
  };
}

function updateHandoff(
  set: StoreApi<InitialChatHandoffStore>["setState"],
  scope: InitialChatHandoffScope,
  updater: (handoff: InitialChatHandoff) => InitialChatHandoff | null,
): boolean {
  let updated = false;
  set((state) => {
    const key = initialChatHandoffKey(scope);
    const handoff = Object.hasOwn(state.handoffs, key)
      ? state.handoffs[key]
      : null;
    if (handoff === null) return state;
    const next = updater(handoff);
    if (next === null) return state;
    updated = true;
    return {
      handoffs: {
        ...state.handoffs,
        [key]: next,
      },
    };
  });
  return updated;
}

function sameMessageCarryOver(
  previous: InitialChatHandoff | null,
  input: RegisterInitialChatHandoffInput,
): {
  readonly followUps?: readonly TaskFollowUp[];
  readonly opening?: TaskOpening;
  readonly createdAt?: number;
  readonly hostOwner?: HostOwnerRead | null | undefined;
} {
  if (
    previous === null ||
    previous.status === "failed" ||
    previous.chatId !== input.chatId ||
    previous.messageId !== input.messageId ||
    previous.clientActionId !== input.clientActionId
  )
    return {};
  return {
    createdAt: previous.createdAt,
    // The press is the first one's, even where it kept no owner.
    hostOwner: previous.hostOwner,
    ...(previous.followUps === undefined
      ? {}
      : { followUps: previous.followUps }),
    ...(previous.opening === undefined ? {} : { opening: previous.opening }),
  };
}

/**
 * Deletes the record of a first message whose task does not exist (its create
 * never went out, or the host refused it): there is nothing for it to open,
 * and its text is back in the draft. Only this window's exact record is
 * deleted, an imported one never.
 */
export function withdrawInitialChatHandoff(
  scope: InitialChatHandoffScope,
  chatId: string,
  clientActionId: string,
): void {
  useInitialChatHandoffStore.setState((state) => {
    const handoff = selectInitialChatHandoff(state, scope);
    if (
      handoff === null ||
      handoff.hostId !== scope.hostId ||
      (handoff.status !== "pending" && handoff.status !== "failed") ||
      handoff.importedPending === true ||
      handoff.chatId !== chatId ||
      handoff.clientActionId !== clientActionId
    )
      return state;
    const next = { ...state.handoffs };
    delete next[handoff.key];
    return { handoffs: next };
  });
}

/** Fail only the still-pending handoff for a create that was never sent. */
export function failPendingInitialChatHandoffByAction(
  scope: InitialChatHandoffScope,
  chatId: string,
  clientActionId: string,
  reason: string,
): boolean {
  return updateHandoff(
    (update) => useInitialChatHandoffStore.setState(update),
    scope,
    (handoff) => {
      if (
        handoff.hostId !== scope.hostId ||
        handoff.status !== "pending" ||
        handoff.importedPending === true ||
        handoff.chatId !== chatId ||
        handoff.clientActionId !== clientActionId
      )
        return null;
      return {
        ...handoff,
        status: "failed",
        failureReason: reason,
        updatedAt: Date.now(),
      };
    },
  );
}

/**
 * A registered handoff's prompt is a GC root for its images.
 *
 * The new-chat create hands its document to this store and clears the composer
 * draft SYNCHRONOUSLY, well before `epic.createChat` answers. Between those two
 * moments the prompt exists only here, so a `landing-image-gc` reconcile in
 * that window would reap the bytes of an image the initial message is still
 * carrying - and the retry/fallback `send` the driver may run afterwards reads
 * the same document. The root stands until the handoff is consumed or fails,
 * which is strictly longer than "until `epic.createChat` returns" and is the
 * span that actually matters.
 *
 * Registered here rather than in the draft mirror's root source so the walk
 * lives beside the state it walks, mirroring `composer-draft-store.ts`.
 *
 * A `failed` handoff is NOT a root, and the exclusion is load-bearing rather
 * than tidy. `markFailed` keeps the record - nothing deletes it, and this store
 * is PERSISTED - while `useInitialChatHandoff` never consumes a terminal one.
 * So walking every record unconditionally pinned an image-bearing failed
 * handoff's bytes for the life of the install, across reloads, and repeated
 * failures would accumulate until the shared landing-image budget refused the
 * next attachment.
 */
installDesktopUndeliveredSendsFollow(
  useInitialChatHandoffStore,
  persistKey(STORE_KEYS.initialChatHandoff),
);

function unconsumedHandoffs() {
  // Unknown until this window has read the handoffs from main.
  requireUndeliveredSendsLoaded(persistKey(STORE_KEYS.initialChatHandoff));
  return Object.values(useInitialChatHandoffStore.getState().handoffs).filter(
    (handoff) => handoff.status !== "failed",
  );
}

registerContentRootSource({
  contents: () =>
    unconsumedHandoffs().flatMap((handoff) => [
      handoff.content,
      ...(handoff.followUps ?? []).flatMap((item) => item.content ?? []),
    ]),
});

registerExtraImageRootSource({
  hashes: () =>
    unconsumedHandoffs().flatMap((handoff) =>
      collectAnnotationImageHashes(handoff.browserAnnotations ?? []),
    ),
});

export function openingStopFor(
  state: InitialChatHandoffStore,
  chat: InitialChatHandoffScope & { readonly chatId: string | null },
): OpeningStop | undefined {
  return state.openingStops.find(
    ({ stop: { target, parked, confirming, reserved } }) =>
      !parked &&
      !confirming &&
      (chat.sentDraftId === undefined
        ? !target.sentDraftId || !reserved
        : target.sentDraftId === chat.sentDraftId) &&
      target.userId === chat.userId &&
      target.epicId === chat.epicId &&
      target.hostId === chat.hostId &&
      target.chatId === chat.chatId,
  )?.stop;
}

export function matchesOpeningSeed(
  target: OpeningTarget,
  row: InitialChatHandoff | null,
): row is InitialChatHandoff {
  return (
    row !== null &&
    row.userId === target.userId &&
    row.hostId === target.hostId &&
    row.epicId === target.epicId &&
    row.chatId === target.chatId &&
    row.messageId === target.messageId &&
    row.clientActionId === target.clientActionId
  );
}

// Each mount owns its own upload. A late completion cannot clear another
// mount's upload or a repeat of the same action after reconnect.
const supplying = new Set<{ readonly actionId: string }>();
export function trackSeedUpload(actionId: string): () => void {
  const upload = { actionId };
  supplying.add(upload);
  return () => {
    supplying.delete(upload);
  };
}

export function interruptedOpening(
  state: InitialChatHandoffStore,
  row: InitialChatHandoff | null,
): OpeningStop | undefined {
  return state.openingStops.find(
    ({ stop }) =>
      stop.parked && !stop.returned && matchesOpeningSeed(stop.target, row),
  )?.stop;
}

/** A queue cancellation has no message delivery. Let the same handoff
 * driver that returns interrupted uploads restore the draft, including
 * when its editor is away or a queue edit still owns it. */
function holdCancelledDraft(
  stop: OpeningStop,
  preview: InitialChatHandoff,
): void {
  const target = stop.target;
  const state = useInitialChatHandoffStore.getState();
  const saved = selectInitialChatHandoff(state, target);
  const base = saved ?? preview;
  if (
    base.messageId !== target.messageId ||
    base.clientActionId !== target.clientActionId ||
    base.hostId !== target.hostId ||
    base.userId !== target.userId
  ) {
    stop.finish(false);
    return;
  }
  const handoff: InitialChatHandoff = {
    ...base,
    ...target,
    key: initialChatHandoffKey(target),
    status: "sending",
  };
  const sentDrafts = new Map(state.sentDrafts);
  if (target.sentDraftId) sentDrafts.delete(target.sentDraftId);
  setHandoffMemory({
    sentDrafts,
    handoffs: { ...state.handoffs, [handoff.key]: handoff },
    openingStops: [...state.openingStops],
    pendingConsumeKeys: withPendingConsumeKey(
      state.pendingConsumeKeys,
      handoff,
    ),
  });
}

export function stopOpening(target: OpeningTarget): OpeningStop {
  return captureOpeningStop(target, false, false);
}

export function confirmLiveDraftStop(target: OpeningTarget): void {
  captureOpeningStop(target, true, false);
}

function interruptsSeedUpload(
  state: InitialChatHandoffStore,
  seed: InitialChatHandoff | null,
  target: OpeningTarget,
): boolean {
  return (
    seed?.opensNewTask === true &&
    seed.status === "waitingChat" &&
    !seed.opening &&
    !isOpeningPendingConsume(state, seed) &&
    [...supplying].some((upload) => upload.actionId === target.clientActionId)
  );
}

function captureOpeningStop(
  target: OpeningTarget,
  confirming: boolean,
  reserved: boolean,
): OpeningStop {
  const state = useInitialChatHandoffStore.getState();
  const row = selectInitialChatHandoff(state, target);
  const seed = matchesOpeningSeed(target, row) ? row : null;
  const preview = target.sentDraftId
    ? state.sentDrafts.get(target.sentDraftId)
    : undefined;
  const previous = target.sentDraftId
    ? draftStopFor({ ...target, id: target.sentDraftId })
    : openingStopFor(state, target);
  if (
    previous &&
    previous.target.messageId === target.messageId &&
    previous.target.clientActionId === target.clientActionId
  )
    return previous;
  const stop: OpeningStop = new OpeningStop(
    target,
    () => {
      const latest = selectInitialChatHandoff(
        useInitialChatHandoffStore.getState(),
        target,
      );
      return (
        !matchesOpeningSeed(target, latest) ||
        (latest.opening !== undefined && latest.unsent !== true) ||
        latest.status === "waitingChat" ||
        latest.status === "sending" ||
        latest.status === "failed"
      );
    },
    (retireFallback) => {
      if (stop.queueCancelled && !stop.finished && preview) {
        holdCancelledDraft(stop, preview);
        return;
      }
      setHandoffMemory((current) => {
        const latest = selectInitialChatHandoff(current, stop.target);
        return {
          openingStops: current.openingStops.filter(
            (entry) => entry.stop !== stop || !stop.finished,
          ),
          ...(retireFallback &&
          matchesOpeningSeed(stop.target, latest) &&
          !latest.opening
            ? {
                pendingConsumeKeys: withPendingConsumeKey(
                  current.pendingConsumeKeys,
                  latest,
                ),
              }
            : {}),
        };
      });
    },
  );
  stop.interrupted = interruptsSeedUpload(state, seed, target);
  stop.confirming = confirming;
  if (target.sentDraftId) {
    stop.reserved = reserved;
    stop.confirmed = !reserved;
  } else
    stop.reserved = deferRetryStop(target.clientActionId, (ids) => {
      if (stop.finished) return;
      if (ids?.clientActionId === target.clientActionId) {
        stop.reserved = false;
        setHandoffMemory((current) => ({
          openingStops: [...current.openingStops],
        }));
        return;
      }
      stop.finish(false);
      if (ids) stopOpening({ ...target, ...ids });
    });
  setHandoffMemory({
    openingStops: [
      ...state.openingStops,
      {
        stop,
        intent: seed?.opening?.intent ?? null,
        committed: stop.confirmed || seed?.opening?.committed === true,
      },
    ],
  });
  return stop;
}

function refusedOpening(response: CreateEpicResponseV17): boolean {
  const kind = response.intent?.step.kind;
  return (
    Boolean(response.refusal) || kind === "task-refused" || kind === "abandoned"
  );
}

export function noteOpeningAnswer(
  scope: InitialChatHandoffScope,
  actionId: string,
  response: CreateEpicResponseV17,
): void {
  const { openingStops } = useInitialChatHandoffStore.getState();
  const entry = openingStops.find(
    ({ stop: { target } }) =>
      target.clientActionId === actionId &&
      target.epicId === scope.epicId &&
      target.hostId === scope.hostId &&
      target.userId === scope.userId,
  );
  if (!entry || entry.stop.reserved) return;
  const { intent } = response;
  const { target } = entry.stop;
  if (intent && !matchesOpeningIntent(target, entry.intent, intent)) return;
  if (refusedOpening(response)) {
    if (!entry.committed) entry.stop.finish(false);
    return;
  }
  const committed = intent
    ? isEpicCreateIntentChatCommitted(intent.step)
    : response.task?.epic?.light?.id === target.epicId;
  if (!committed && (!intent || entry.committed)) return;
  const next = {
    ...entry,
    committed,
    intent: intent
      ? {
          intentId: intent.intentId,
          revision: intent.revision,
          kind: intent.step.kind,
        }
      : null,
  };
  setHandoffMemory({
    openingStops: openingStops.map((item) => (item === entry ? next : item)),
  });
}
