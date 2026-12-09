import { OwedBodyWork } from "./runtime/worker/owed-body-work";
import type {
  OpenEpicState,
  OpenEpicStoreHandle,
  PendingChatCreationsRead,
  PoolReplacementWriteSettlements,
} from "@/stores/epics/open-epic/store";
import type { PoolReplacementWriteEvidence } from "./runtime/epic-runtime-projection";
import {
  createArtifactBodyConvergence,
  type ArtifactBodyConvergence,
  type BodyProgressDestination,
  type BodyProgressHeldContext,
  type BodyProgressStatus,
} from "./artifact-body-convergence";
import type {
  BodyTarget,
  WriteBinding,
} from "@traycer-clients/shared/replica-runtime/worker/bridge-protocol";
import {
  archiveBodyCut,
  type RendererBodyCutEvent,
  type RendererBodyCutRef,
} from "./runtime/worker/renderer-body-cut";
import { isUncoveredBodyCarry } from "./runtime/worker/body-carry-coverage";
import type {
  HeldBodyJournal,
  HeldBodyRestore,
} from "@/lib/persist/held-body-journal";
import { useAuthStore } from "@/stores/auth/auth-store";
import type {
  AdoptedCommand,
  CommandRecord,
} from "@traycer-clients/shared/replica-runtime";
import type { EpicWriteCommandIntent } from "./runtime/epic-write-command";
import {
  commandOwesWork,
  createSessionRegistry,
  type SessionRegistry,
  type SessionDisposeCause,
  type RuntimeTimer,
  type WarmCapBlocker,
  type WarmCapEvaluation,
} from "@traycer-clients/shared/replica-runtime";
import {
  createRendererRuntimeEnvironment,
  type RendererRuntimeEnvironment,
} from "@/stores/epics/open-epic/runtime/runtime-environment";
import { appLogger, describeLogError } from "@/lib/logger";
import { POOL_HOST_ID } from "@traycer-clients/shared/host-client/host-directory";
import { getRetentionProfile } from "@/stores/replica-memory/retention-profile";
import { epicHoldsUnsavedDraft } from "@/lib/epics/epic-draft-guard";
import { useSyncExternalStore } from "react";
import {
  agentActivityPlaneAnswers,
  agentActivityPlaneCoversHost,
  agentActivityPlaneReportsEpicTurn,
  agentActivityPlaneSpansFleet,
  getEpicAgentActivity,
  subscribeAgentActivity,
  subscribeAgentActivityPlaneHealth,
} from "@/stores/agent-activity-store";

/**
 * MRU registry for live Epic sessions. Keeps up to `maxLive` open in the
 * background so tab-switching is instant; evicts the oldest **synced /
 * inactive** handle once the cap is exceeded.
 *
 * Soft-cap rule: if every entry is dirty (unsynced edits pending, or
 * unflushed writes) or has active agent work - or the activity plane cannot
 * say whether it has - the registry temporarily stays above the cap until at
 * least one entry becomes clean and inactive, at which point it prunes down
 * to the cap. Whether the entry's transport is open is NOT part of the rule
 * (see `holdsNothingToLose`). Closing an Epic tab forcibly disposes that
 * session regardless of the cap.
 *
 * The warm-pool CORE - the entry map, the mounted-reference count, the MRU
 * ordering, the cap walk, the one teardown path, the listener set - is the
 * shared `createSessionRegistry`, which the chat and terminal registries also
 * run on. What is genuinely this plane's stays here: the retention of dirty
 * handles across a host re-point, the unsynced-edits projection over both
 * collections, the desktop ownership release listener, and the per-entry
 * eligibility subscriptions that make a prune-relevant change observable at
 * all.
 */
export { DEFAULT_MAX_LIVE_EPICS } from "@/stores/replica-memory/budget-limits";

export type EpicCapExemptionReason =
  | "demand"
  | "activity-plane-blind"
  | "host-uncovered"
  | "agent-working"
  | "unsynced-edits"
  | "unsynced-queue"
  | "unflushed-writes"
  | "eligible-after-walk"
  | "not-evictable";

export type EpicCapExemptionCounts = Readonly<
  Record<EpicCapExemptionReason, number>
>;

export interface EpicCapExemptionTelemetry {
  /** Entries currently retained in an over-cap population, by first blocker. */
  readonly current: EpicCapExemptionCounts;
  /** Each key/reason once per continuous over-cap episode. */
  readonly occurrences: EpicCapExemptionCounts;
}

function emptyCapExemptionCounts(): Record<EpicCapExemptionReason, number> {
  return {
    demand: 0,
    "activity-plane-blind": 0,
    "host-uncovered": 0,
    "agent-working": 0,
    "unsynced-edits": 0,
    "unsynced-queue": 0,
    "unflushed-writes": 0,
    "eligible-after-walk": 0,
    "not-evictable": 0,
  };
}

/**
 * Soft threshold on retained-dirty buffers (see {@link RetainedUnsyncedBuffer}).
 *
 * Deliberately a MONITOR, not an enforced cap. Every eviction policy available
 * at this layer destroys unsynced edits the user has not been offered a
 * decision about - which is the exact defect the retention exists to fix, so a
 * hard cap would reintroduce it through a different door. Crossing this logs
 * once at `error`; nothing is dropped.
 *
 * What actually bounds the collection is the retirement set: only dirty
 * handles are retained at all, a second retention for the same
 * `(epicId, hostStamp)` merges rather than appends, and closing the tab,
 * draining, or signing out reclaims. Growing past this therefore means an
 * epic is being re-pointed repeatedly, dirty every time, with its tab never
 * closed - worth a log line, not worth deleting a user's work over.
 */
const RETAINED_UNSYNCED_SOFT_CAP = 16;

/**
 * Whether the runtime worker behind a handle has reported a FATAL.
 *
 * A cell per handle rather than a `WeakSet<OpenEpicStoreHandle>`, and the
 * indirection is the point: a protocol-mismatch fatal is delivered
 * SYNCHRONOUSLY inside `spawnEpicRuntimeWorker`, which runs inside the handle
 * factory, which runs inside {@link OpenEpicSessionRegistry.acquireMounted}'s
 * own transaction - so at the moment the fatal is reported the handle object
 * does not exist yet and cannot be a key. The provider's factory creates the
 * cell first, the fatal relay writes it, and the finished handle is mapped to
 * the same cell. A death before the handle escapes is therefore already
 * recorded when the entry appears, with no ordering to get wrong.
 *
 * It lives in THIS module rather than beside the app-wide registry singleton
 * because `acquireMounted` is what has to consult it, and that module imports
 * this one. It is re-exported there so the provider's import path is unchanged.
 *
 * Reported by the relay rather than acted on there: the fatal arrives on a
 * bridge callback that can be inside the spawning transaction, and disposing
 * from within one would re-enter it. The retirement happens at the acquire
 * seam, which is a fresh transaction on every later pass.
 */
const handleWorkerLiveness = new WeakMap<
  OpenEpicStoreHandle,
  { dead: boolean }
>();

/**
 * Why the Epic SESSION owner deliberately ended its durable transport.
 *
 * This is deliberately narrower than the shared registry's disposal causes:
 * staging needs the product-level churn source (prune, tab close, rebuild or
 * re-point), not the registry mechanism that happened to carry it.
 */
export type EpicSessionTransportCloseTrigger =
  | "prune"
  | "tab-close"
  | "retry-rebuild"
  | "repoint"
  | "sign-out"
  | "construction-failed"
  /**
   * Renderer parking: no pane of this epic has been visible in any window for
   * `PARK_HIDDEN_EPIC_AFTER_MS`, so its subscriptions are released while the
   * tab stays open. Distinct from `prune` (which is the cap reclaiming an
   * epic nothing is mounted on) and from `tab-close` (which ends the tab), and
   * the distinction is the whole point of the label: a parked epic is expected
   * back, and staging reads this to tell an attention-driven close apart from
   * a capacity-driven one.
   */
  | "park";

const handleTransportCloseAttribution = new WeakMap<
  OpenEpicStoreHandle,
  (trigger: EpicSessionTransportCloseTrigger) => void
>();

/** Binds a provider-owned transport to the registry that decides its fate. */
export function trackEpicSessionTransportCloseAttribution(
  handle: OpenEpicStoreHandle,
  attribute: (trigger: EpicSessionTransportCloseTrigger) => void,
): void {
  handleTransportCloseAttribution.set(handle, attribute);
}

/**
 * The first trigger attributed to each handle, the one its transport closes
 * with, kept readable for the controller's release log.
 */
const handleFirstCloseTrigger = new WeakMap<
  OpenEpicStoreHandle,
  EpicSessionTransportCloseTrigger
>();

/** Records the next close trigger without widening the store-handle API. */
export function attributeEpicSessionTransportClose(
  handle: OpenEpicStoreHandle,
  trigger: EpicSessionTransportCloseTrigger,
): void {
  if (!handleFirstCloseTrigger.has(handle)) {
    handleFirstCloseTrigger.set(handle, trigger);
  }
  handleTransportCloseAttribution.get(handle)?.(trigger);
}

export function readEpicSessionTransportCloseTrigger(
  handle: OpenEpicStoreHandle,
): EpicSessionTransportCloseTrigger | null {
  return handleFirstCloseTrigger.get(handle) ?? null;
}

function transportCloseTriggerForCause(
  cause: SessionDisposeCause,
): EpicSessionTransportCloseTrigger {
  switch (cause) {
    case "idle-expired":
    case "warm-overflow":
      return "prune";
    case "released":
      return "tab-close";
    case "scope-mismatch":
    case "unusable":
      return "retry-rebuild";
    case "replaced":
      return "repoint";
    case "dispose-all":
      return "sign-out";
  }
}

/** Binds a handle to the liveness cell its own fatal relay writes. */
export function trackEpicSessionHandleLiveness(
  handle: OpenEpicStoreHandle,
  liveness: { dead: boolean },
): void {
  handleWorkerLiveness.set(handle, liveness);
}

/**
 * Whether this handle's runtime is gone.
 *
 * An untracked handle answers `false`: absence means "no fatal was recorded",
 * and the fail-open direction is the safe one here - a live handle wrongly
 * called dead would be retired under a tab that was working.
 */
export function isEpicSessionHandleDead(handle: OpenEpicStoreHandle): boolean {
  return handleWorkerLiveness.get(handle)?.dead ?? false;
}

/**
 * Every epic entry shares one scope. The registry's scope key discriminates
 * REBUILDS within one identity, and this plane has none: a re-point goes
 * through {@link OpenEpicSessionRegistry.replaceMounted}, which is an explicit
 * swap with its own retention rules, not a rebuild the registry may perform on
 * its own.
 */
const EPIC_SESSION_SCOPE = "epic";

interface PoolReplacementWrite {
  readonly command: AdoptedCommand<EpicWriteCommandIntent>;
  readonly dispatch: PoolReplacementWriteEvidence["dispatch"];
  readonly baseline: PoolReplacementWriteEvidence["baseline"];
}

/**
 * Called inside the winning swap, before disposing the old handle. Return a
 * terminal promise for each fenced command whose outcome the disposition owns.
 * A local failure can reject that promise without becoming a wire refusal.
 */
export type PoolReplacementWriteDisposition = (replacement: {
  readonly outgoing: OpenEpicStoreHandle;
  readonly successor: OpenEpicStoreHandle;
  readonly ownsSuccessor: () => boolean;
  readonly writes: readonly PoolReplacementWrite[];
}) => PoolReplacementWriteSettlements;

function collectPoolReplacementWrites(
  state: OpenEpicState,
  evidence: readonly PoolReplacementWriteEvidence[],
): PoolReplacementWrite[] {
  const commands = new Map(
    state.writeCommands.map((command) => [command.commandId, command]),
  );
  const preparing = new Map(
    state
      .pendingPoolReplacementAdoptions()
      .map((entry) => [entry.command.commandId, entry]),
  );
  const writes: PoolReplacementWrite[] = [];
  for (const { commandId, dispatch, baseline } of evidence) {
    const projected = commands.get(commandId);
    const command = projected ?? preparing.get(commandId)?.command;
    preparing.delete(commandId);
    if (
      command !== undefined &&
      (projected === undefined || projected.state === "pending")
    ) {
      writes.push({ command, dispatch, baseline });
    }
  }
  for (const { command, activationPosted } of preparing.values()) {
    const projected = commands.get(command.commandId);
    if (projected !== undefined && projected.state !== "pending") continue;
    // Without positive worker evidence this entry can settle its original
    // waiter but cannot move. An activation message may already have run.
    writes.push({
      command,
      dispatch: activationPosted ? "sent-or-possibly-sent" : "not-sent",
      baseline: null,
    });
  }
  return writes;
}

export interface OpenEpicSessionRegistryOptions {
  /**
   * The resident cap. A function is resolved on every cap walk, which is how
   * the production singleton follows the shell's retention profile without
   * having to be constructed after the shell selected it.
   */
  readonly maxLive: number | (() => number);
  readonly onPoolReplacementWrites?: PoolReplacementWriteDisposition;
  /** The device copy of the owed document edits; none keeps them in memory only. */
  readonly heldBodyJournal?: HeldBodyJournal;
  /**
   * Finishes the images an account's task left owed on the device: called
   * once each take of its kept edits answers, and again as each artifact's
   * restored words are placed, since an image's node may be only in them.
   */
  readonly restoreHeldImages?: (accountSubject: string, epicId: string) => void;
}

/**
 * One account's restore of its kept edits into an epic's sessions: one window,
 * from its take to the last of its edits placed, in which the bodies it
 * restores take no typing.
 */
interface HeldBodyRestoreState {
  readonly userId: string;
  /**
   * A first open's sessions hold their body installs until its take answers,
   * or until the window's bound; a retake's bodies are already installing.
   */
  readonly installs: {
    readonly held: Promise<void>;
    readonly open: () => void;
  } | null;
  /** Starts a bound for this take, unless one is running. */
  readonly startBound: () => void;
  readonly endBound: () => void;
  settled: boolean;
  /** More records became takeable while this take ran: take again after it. */
  again: boolean;
  /** The bound passed: what is not placed by then stays for the next open. */
  expired: boolean;
  /**
   * Gives back each restore into a shown body not placed yet. A body not
   * shown yet takes no typing before its first install, which places the
   * edits whenever it comes, so the bound gives none of those back.
   */
  readonly unplaced: Set<() => void>;
}

/**
 * The longest a restore waits. It bounds reading the kept edits from the
 * device: a read takes milliseconds, and a storage engine that stops answering
 * must not keep the document from opening. For a body already shown it also
 * bounds placing them, because that body is read-only only for the restore. A
 * body not shown yet places them in its first install whenever it comes. What
 * is not placed in time stays on the device for the next open.
 */
const HELD_BODY_RESTORE_HOLD_MS = 5_000;

/**
 * What the registry holds per epic: the handle, the subscriptions that make a
 * prune-relevant change observable, and the call-scoped retention answer for
 * whichever teardown is about to happen.
 */
interface EpicRegistrySession {
  readonly epicId: string;
  readonly handle: OpenEpicStoreHandle;
  /** Monotonic elapsed-time origin; survives repeated acquires and re-points. */
  unknownActivitySinceMs: number | null;
  /**
   * Unsubscribe from the handle's unsynced-queue signal. Reaped on
   * release / disposeAll so we don't leak a zustand subscription after
   * the underlying session is gone.
   */
  unsubscribe: (() => void) | null;
  /**
   * Unsubscribe from the cross-epic agent-activity signal that gates
   * this entry's prune eligibility.
   */
  unsubscribeActivity: (() => void) | null;
  /**
   * Last-seen value of the store/doc fields that affect prune eligibility or
   * the unsynced-edits projection. The zustand subscription fires on every
   * `projection.revision` bump (i.e. every keystroke); gating prune/emit on
   * this cache key keeps Y-update bursts from re-running the MRU walk and
   * re-emitting to every React subscriber per character.
   */
  lastEligibilityKey: string;
  /**
   * The retention answer for the teardown that is about to happen, or `null`
   * to destroy the handle with its edits.
   *
   * Recorded on the outgoing session BY THE CALL that knows it, because that is
   * where the answer lives: whether a dirty handle should be retained depends
   * on the host stamp and owner identity the caller can prove, and on whether
   * the caller already transferred those edits into a replacement - none of
   * which is readable off the session. `onBeforeDispose` consumes it and clears
   * it, so it can never be read by a later, unrelated teardown.
   */
  pendingRetention: RetainedHandleIdentity | null;
  poolRecoverySuccessor: OpenEpicStoreHandle | null;
  /**
   * Whether the teardown about to happen is a PARK - the epic went unwatched
   * for the park window and is releasing its subscriptions with its tabs still
   * open.
   *
   * Recorded on the session for the same reason `pendingRetention` is: the fact
   * lives at the call that knows it, and `onBeforeDispose` sees only the shared
   * `released` cause. What it decides is the DESKTOP OWNERSHIP announcement.
   * Ownership belongs to the tab/Epic, not to one transient transport during
   * that tab's lifetime - the `replaced` arm already says so for a re-point -
   * and a park keeps the tab. Announcing a release here would let a second
   * window claim an epic this window still has open, and nothing would re-claim
   * it on show: the provider claims once per mount, and parking is not one.
   */
  pendingPark: boolean;
}

function countPendingWriteCommands(state: OpenEpicState): number {
  return state.writeCommands.filter((command) => command.state === "pending")
    .length;
}

function eligibilityKeyFor(
  epicId: string,
  handle: OpenEpicStoreHandle,
): string {
  const state = handle.store.getState();
  const metaTitle = state.snapshotMeta?.epicLight?.title ?? "";
  // `resolveUnsyncedTitle` PREFERS the live `Y.Doc` title over `metaTitle`
  // (see below), so a key that only watched `metaTitle` could sit unchanged
  // while the title the projection would actually show moved - a title
  // landing in the doc on an already-dirty session bumps nothing here, no
  // `emit()` fires, and the React-subscribed quit sheet keeps showing the
  // bare epicId while an imperative `getUnsyncedEdits()` call already sees
  // the real title. Reading it here too keeps the two in lockstep.
  const liveTitle = readLiveTitle(handle);
  // The data-loss guards and directly reported turn are in the key, or a
  // session that just became evictable would wait for an unrelated write.
  // The separate unknown-episode timestamp detects changes in fleet reach
  // and stale turn evidence even when the terms below stay unchanged.
  return `${holdsNothingToLose(state) ? 1 : 0}:${agentActivityPlaneAnswers() ? 1 : 0}:${agentActivityPlaneCoversHost(handle.hostId) ? 1 : 0}:${agentActivityPlaneReportsEpicTurn(epicId) ? 1 : 0}:${state.isDirty ? 1 : 0}:${state.unsyncedQueueSize}:${state.writeCommands.length}:${liveWorkRevision(state)}:${metaTitle}:${liveTitle}`;
}

/**
 * THE cap's data-loss gate: nothing this session holds would be lost by
 * disposing it. `isDirty` is latched on every local doc update before the
 * transport branch runs and clears only when the host's state vector covers
 * the local watermark, so it covers edits queued while offline AND edits sent
 * but never acknowledged; of `writeCommands` it counts only those that still
 * owe something (`commandOwesWork`: pending, rejected or superseded), since a
 * committed or abandoned command stays listed until the person dismisses it
 * and loses nothing; `unsyncedQueueSize` is redundant with `isDirty` but is the
 * field the access coordinator's `holdsUnsyncedWork` reads, and the two
 * "holds unsynced work" readers must agree.
 *
 * Deliberately NOT `handle.isClean()`. That predicate also requires
 * `snapshotLoaded` and an OPEN transport, and an offline host never reads
 * `closed` - the stream client reports `reconnecting` and keeps redialing -
 * so an unmounted epic whose host went away failed the transport clause
 * forever and nothing else could dispose it (no idle TTL on this plane,
 * `retireIfDead` only runs from a mounted acquire). On the phone every
 * backgrounding kills every socket, so all five resident sessions were
 * un-evictable for the whole background period: the cap was inert exactly
 * when memory pressure was highest (2026-09-03 field report: 8 resident, iOS
 * jetsam at 2 GB). The transport says nothing about what would be LOST; the
 * three fields above do. `replaceMounted` made the same call for its own
 * gate, with the same reasoning. A never-loaded session
 * has nothing to lose either, which is why `snapshotLoaded` is not read.
 */
export function holdsNothingToLose(state: OpenEpicState): boolean {
  return (
    !liveHandleHasUnsyncedEdits(state) &&
    !state.writeCommands.some(commandOwesWork) &&
    state.unsyncedQueueSize === 0
  );
}

/** Whether resetting this handle would discard edits held by its own replica. */
export function liveHandleHasUnsyncedEdits(state: OpenEpicState): boolean {
  return state.retainedUnsyncedEdits?.liveIsDirty ?? state.isDirty;
}

function setRetainedUnsyncedEdits(
  handle: OpenEpicStoreHandle,
  hasRetained: boolean,
): void {
  const state = handle.store.getState();
  if (Boolean(state.retainedUnsyncedEdits) === hasRetained) return;
  const liveIsDirty = liveHandleHasUnsyncedEdits(state);
  handle.store.setState({
    isDirty: liveIsDirty || hasRetained,
    retainedUnsyncedEdits: hasRetained ? { liveIsDirty } : null,
  });
}

/**
 * The strict park gate over every host an Epic has live state on, not just the
 * one its own session is bound to. A park disposes the chat plane too, and a
 * chat can be served from a different host - coverage is per host, so checking
 * only the epic's host can pass while the plane is blind to the host whose
 * chats are about to go.
 */
function epicIsBusyAcrossHosts(
  epicId: string,
  hostIds: Iterable<string>,
): boolean {
  return epicBusyReason(epicId, hostIds) !== null;
}

/**
 * Which arm of {@link epicIsBusyAcrossHosts} holds, or `null` when none does.
 */
type EpicBusyReason =
  | "activity-plane-blind"
  | "turn-in-progress"
  | "host-not-covered";

/**
 * The strict parking gate: an agent turn is running in the epic, OR the
 * activity plane cannot currently say that none is. Background-only work does
 * not count - see {@link hasActiveAgentWork}. The cap has its own bounded
 * unknown-activity grace in {@link epicCapActivityBlocker}.
 *
 * The second arm is what the transport clause used to cover by accident: an
 * outage that closes the activity stream also puts every epic transport into
 * `reconnecting`, and `openAgentActivityStream` empties `byEpic` on close -
 * so during an outage every epic reads idle. With the transport no longer in
 * the gate, an unknown plane must initially fail CLOSED. Parking keeps this
 * strict verdict for its whole lifetime; cap eviction relaxes only the
 * unknown arm after the profile's grace, with data-loss guards still in force.
 *
 * The third arm bounds WHICH epics an answering plane can speak for. The union
 * is built by the serving host, so it can prove an epic idle only for a
 * session bound to THAT host, or when the union is known to span the fleet
 * (a cloud link, or the cloud itself serving it) - a host with no cloud claim
 * reports the agents IT can see, and this registry can hold sessions bound to
 * other hosts entirely. `agentActivityPlaneCoversHost` is the exact question:
 * does the current union reach `hostId`. A session it does not reach reads
 * busy, regardless of that session's own transport - the transport is a fact
 * about THIS renderer's socket to that host, not about whether the ACTIVITY
 * union (a separate stream, to whichever host is currently serving it) can
 * see it, so it is not read here at all.
 *
 * This is the real fix for the gap an earlier revision of this gate left
 * open and documented: an OPEN-transport session on another host used to be
 * evicted on a narrow union's silence, because `hasActiveAgentWork` has
 * always read the plane's map with no per-session host to check it against.
 * `OpenEpicStoreHandle.hostId` closes that - every session's own host is now
 * checked, open transport or not.
 */
function epicBusyReason(
  epicId: string,
  hostIds: Iterable<string>,
): EpicBusyReason | null {
  if (!agentActivityPlaneAnswers()) return "activity-plane-blind";
  if (hasActiveAgentWork(epicId)) return "turn-in-progress";
  for (const hostId of hostIds) {
    if (!agentActivityPlaneCoversHost(hostId)) return "host-not-covered";
  }
  return null;
}

type EpicCapUnknownReason = "activity-plane-blind" | "host-uncovered";

export interface EpicCapActivityWindow {
  /** Both timestamps use the same monotonic clock, never the wall clock. */
  readonly unknownSinceMs: number | null;
  readonly nowMs: number;
  readonly graceMs: number;
}

function epicCapUnknownReason(
  epicId: string,
  hostId: string,
): EpicCapUnknownReason | null {
  if (!agentActivityPlaneAnswers()) return "activity-plane-blind";
  if (!agentActivityPlaneCoversHost(hostId)) return "host-uncovered";
  // A narrow answer from the session's host does not settle a turn last
  // reported by another host whose slice has since lost attestation. A fresh
  // fleet answer or that host's own new frame ends this unknown episode.
  if (
    !agentActivityPlaneSpansFleet() &&
    hasActiveAgentWork(epicId) &&
    !agentActivityPlaneReportsEpicTurn(epicId)
  ) {
    return "host-uncovered";
  }
  return null;
}

/**
 * The epic cap's activity gate. The shared cap walk and byte-accounting caller
 * use this verdict; parking deliberately uses the stricter gate above.
 */
export function epicCapActivityBlocker(
  epicId: string,
  hostId: string,
  window: EpicCapActivityWindow,
): "agent-working" | EpicCapUnknownReason | null {
  if (agentActivityPlaneReportsEpicTurn(epicId)) return "agent-working";
  const unknownReason = epicCapUnknownReason(epicId, hostId);
  if (unknownReason === null) return null;
  if (
    window.unknownSinceMs === null ||
    window.nowMs - window.unknownSinceMs < window.graceMs
  ) {
    return unknownReason;
  }
  return null;
}

function epicCapExemptionReason(
  session: EpicRegistrySession,
  blocker: WarmCapBlocker,
  nowMs: number,
  graceMs: number,
): EpicCapExemptionReason {
  if (blocker === "demand") return "demand";
  if (blocker === "eligible-after-walk") return "eligible-after-walk";
  if (blocker === "active-work") {
    const reason = epicCapActivityBlocker(
      session.epicId,
      session.handle.hostId,
      {
        unknownSinceMs: session.unknownActivitySinceMs,
        nowMs,
        graceMs,
      },
    );
    if (reason !== null) return reason;
    // Grace can expire between the cap walk and this read. Classify the
    // present data-loss guard instead of inventing a reported turn.
  }
  const state = session.handle.store.getState();
  if (liveHandleHasUnsyncedEdits(state)) return "unsynced-edits";
  if (state.writeCommands.some(commandOwesWork)) return "unflushed-writes";
  if (state.unsyncedQueueSize > 0) return "unsynced-queue";
  return blocker === "active-work" ? "eligible-after-walk" : "not-evictable";
}

/**
 * The chat plane's half of the park verdict, injected rather than imported.
 *
 * The dependency has to run this way round: `lib/registries/chat-session-registry.ts`
 * imports `lib/epics/epic-parking.ts`, which imports THIS module, so importing
 * the chat registry here would close a cycle - and a cycle through a module
 * with import-time subscriptions is how ten unrelated suites died at module
 * load last round. The downstream module registers the probe instead.
 *
 * Absent probe answers "no chat state", which is the correct reading anywhere
 * the chat plane is not wired up at all (tests).
 */
export interface EpicChatWorkProbe {
  (epicId: string): {
    readonly unsettled: boolean;
    readonly hostIds: readonly string[];
  };
}

let chatWorkProbe: EpicChatWorkProbe | null = null;

export function setEpicChatWorkProbe(probe: EpicChatWorkProbe | null): void {
  chatWorkProbe = probe;
}

/**
 * Per-Epic unsynced-edits summary, aggregated across every live session
 * in the registry. The desktop app-quit intercept subscribes to this so
 * it can render the "these tabs have unsynced edits" confirmation sheet
 * without knowing which browser hooks live in which provider.
 */
export interface UnsyncedEditsEntry {
  readonly epicId: string;
  readonly title: string;
  readonly queueSize: number;
  readonly isDirty: boolean;
  /**
   * True when some part of this row's work can NEVER sync: a buffer retained
   * across a host re-point had `detachTransport()` called on it, so it is a
   * live `Y.Doc` with no socket and no local persistence, and its store is
   * frozen at retention time. A dirty LIVE session is not unsyncable - it
   * still holds a transport and drains when its host returns.
   *
   * Also true while a body held across a host change is unreadable: its seed,
   * its outgoing body or its edits hold content this app version's contract
   * does not declare, so no attempt from this window places them. That lasts
   * until a seed without the content arrives, which only the computer can
   * send.
   *
   * ON THE WIRE DELIBERATELY, and this is the moment the note that used to sit
   * on `UnsyncedRow` reserved for it: "if a main-side consumer ever genuinely
   * needs durability, that is the moment to extend the wire contract
   * deliberately, with the parser and the merge updated together." The
   * consumer arrived - `requestAppUpdateInstall` has to know about work in
   * ANOTHER WINDOW, because `installUpdate()` restarts the whole app and the
   * update quit deliberately bypasses the unsynced-edits interception. A
   * per-renderer registry cannot see it; only main's per-window map can.
   *
   * The three sites that rebuild this object literally therefore move
   * together, and each drops the field silently if it does not:
   * `ipc-parsers.ts` (main parsing a renderer push), `aggregateUnsyncedSnapshots`
   * (main's cross-window merge), and `mergeEntries` (the renderer's union of
   * a frozen snapshot with live rows).
   */
  readonly unsyncable: boolean;
}

/**
 * The walk's own row.
 *
 * `unsyncable` used to be INTERNAL here, off the wire on purpose, because the
 * hops that rebuild the entry as a fresh object literal would each have
 * dropped an added field silently. Those hops are now enumerated on the field
 * itself and moved with it; the reason the exclusion existed - no main-side
 * consumer needed durability - stopped holding when `installUpdate()` had to
 * ask about other windows.
 *
 * The row type stays distinct anyway, because the WALK still has facts the
 * wire does not need, and because a name for "the row before it is narrowed"
 * is what keeps `toWireEntry` an explicit projection rather than a spread.
 */
export interface UnsyncedExitRow extends UnsyncedEditsEntry {
  readonly workRevision: string;
}

type UnsyncedRow = UnsyncedExitRow;

const rendererWorkIdentity = globalThis.crypto.randomUUID();

function liveWorkRevision(state: OpenEpicState): string {
  return JSON.stringify([
    rendererWorkIdentity,
    state.ingestFenceIdentity,
    state.localRootEditRevision,
    state.localBodyEditRevision,
    state.writeCommands.flatMap((command) =>
      command.state === "pending" ? [command.commandId] : [],
    ),
  ]);
}

function toWireEntry(row: UnsyncedRow): UnsyncedEditsEntry {
  return {
    epicId: row.epicId,
    title: row.title,
    queueSize: row.queueSize,
    isDirty: row.isDirty,
    unsyncable: row.unsyncable,
  };
}

/**
 * A dirty session preserved across a host re-point (F10).
 *
 * Below protocol `@1.2` the host sends no `roomId`, so the cross-host document
 * merge is unreachable and `replaceMounted` would otherwise destroy the
 * outgoing handle's unsynced edits outright. Retaining it keeps the user's work
 * addressable until they are actually offered a decision about it.
 *
 * The handle here has had `detachTransport()` called on it: it holds a live
 * `Y.Doc` and no socket. Its store is frozen at retention time, which is why
 * `queueSize` is captured on the record rather than read back through the
 * store - a merge has to be able to sum it.
 */
interface RetainedUnsyncedBuffer {
  readonly epicId: string;
  /**
   * The construction stamp of the handle that was retained - the host it was
   * built for. Never substituted: a retention whose stamp is unknown is kept
   * separate rather than given a placeholder, because the merge decision keys
   * on this and a placeholder would merge two different hosts' buffers.
   */
  readonly hostStamp: string | null;
  /**
   * The owner identity this buffer belongs to, or `null` when the reading was
   * not available at retention time (legitimate after B5's honest-absent
   * write). `null` never matches anything, including another `null`.
   */
  readonly ownerIdentityKey: string | null;
  /** Monotonic, so two retentions for one epic can never collide in storage. */
  readonly seq: number;
  readonly handle: OpenEpicStoreHandle;
  readonly keepsBodyCarrySource: boolean;
  /** Coverage of released bodies that this retained source can still offer. */
  readonly coveredBodyWork: Map<string, OwedBodyWork>;
  /** Summed on merge; frozen otherwise. */
  queueSize: number;
}

/**
 * How a handle being retained identifies itself: the host it was constructed
 * for, and the owner identity that host was proven to have at the time.
 *
 * Supplied by the caller rather than read here on purpose. The construction
 * stamp lives in a `WeakMap` owned by the provider layer, and reaching back
 * for it would make this module import from its own consumer.
 */
export interface RetainedHandleIdentity {
  readonly hostStamp: string | null;
  readonly ownerIdentityKey: string | null;
  /** Body carry must keep the original replica until successor coverage. */
  readonly keepsBodyCarrySource?: true;
}

/**
 * What `replaceMounted` needs to know about the handle it is displacing: who
 * it was (for the retention's merge rules) and whether its edits ALREADY
 * reached the replacement.
 *
 * The second half exists because retention and the same-room document merge
 * are two answers to the same question, and only one of them can be right per
 * re-point. When both snapshots name the same room, `EpicSessionProvider`
 * applies the outgoing `Y.Doc` into the replacement under `LOCAL_ORIGIN`
 * FIRST, which makes those edits syncable again through the new handle's
 * transport. Retaining the outgoing handle as well leaves a second buffer
 * holding the same edits with no socket - one that can never observe the
 * acknowledgements the replacement is about to receive. `isDirty` on that
 * corpse never clears, so the epic is reported unsyncable forever and the
 * quit and update-install prompts keep naming work that synced long ago,
 * until the tab is closed or the buffer is explicitly discarded.
 *
 * So a transfer is a disposal, not a retention: the edits are not lost, they
 * are in the replacement. Retention stays the answer for the case it was
 * written for (F10) - a room swap, or a host below `@1.2` that sends no
 * `roomId` at all, where nothing was transferred and destroying the handle
 * would destroy the only copy.
 */
export interface HeldArtifactBody {
  readonly artifactId: string;
  readonly source: OpenEpicStoreHandle;
  readonly binding: WriteBinding | undefined;
  readonly ownsBinding: () => boolean;
  readonly release: () => void;
}

export interface ReplacedHandleDisposition extends RetainedHandleIdentity {
  readonly editsTransferredToReplacement: boolean;
  readonly heldBodies?: readonly HeldArtifactBody[];
  readonly poolRecovery?: true;
  /** The outgoing session's pending chat creations, read before the swap. */
  readonly pendingChatCreations?: PendingChatCreationsRead;
}

/**
 * What a successor shows from the session it replaces until its own reads
 * answer.
 *
 * A created chat whose record has not arrived is held only by the outgoing
 * session's chat table. The successor starts with none, so the row would
 * vanish until the successor's own record stream serves it. Carried only from
 * a read no later input has overtaken, so a removal the outgoing session took
 * after the read cannot be undone by the carry.
 *
 * The rows the outgoing session shows are carried as they are on screen now,
 * so the agents list is not empty until the successor's first list answer.
 */
function carryIntoSuccessor(
  read: PendingChatCreationsRead | undefined,
  previous: OpenEpicStoreHandle,
  successor: OpenEpicStoreHandle,
): void {
  const successorState = successor.store.getState();
  if (read !== undefined && read.isCurrent() && read.creations.length > 0) {
    successorState.carryPendingChatCreations(read.creations);
  }
  const shown = previous.store.getState();
  successorState.carryProvisionalRecords(shown.chats, shown.recordStandIns);
}

/**
 * The existing retention a new one should merge into, or `null` for none.
 *
 * **A merge requires positive proof on all three axes.** Same epic and same
 * host is not enough: an owner-identity rotation is only ever reachable on a
 * single host (the identity comparison returns "stable" whenever the reading
 * describes a different host), so two retentions straddling a rotation share
 * an epic and a stamp while belonging to different identities. Merging those
 * produces one buffer with no owner it can honestly flush to.
 *
 * A `null` on either side is absence of proof, not a match - including
 * `null === null`, which is why this cannot be a plain equality check. That
 * also keeps two retentions whose identity reading had not landed yet from
 * colliding on a shared "unknown" key. Costing an extra inert retention is the
 * safe direction; a wrong merge is not recoverable.
 */
function findMergeTarget(
  bucket: readonly RetainedUnsyncedBuffer[],
  identity: RetainedHandleIdentity,
): RetainedUnsyncedBuffer | null {
  if (identity.hostStamp === null) return null;
  if (identity.ownerIdentityKey === null) return null;
  return (
    bucket.find(
      (buffer) =>
        !buffer.keepsBodyCarrySource &&
        buffer.hostStamp === identity.hostStamp &&
        buffer.ownerIdentityKey === identity.ownerIdentityKey,
    ) ?? null
  );
}

/**
 * Registry lifecycle:
 *   - `acquire(epicId, factory)` returns the existing handle or constructs a
 *     new one via `factory(epicId)`; recency is bumped on every call so the
 *     most-recently-interacted Epic stays alive.
 *   - `release(epicId, retainedBuffers, dirtyLiveHandle)` ends that entry (tab
 *     closed): disposed, or retained as an unsynced buffer when it is dirty
 *     and the caller named an identity to retain it under.
 *   - `prune()` is run after every acquire; it disposes the least-recently
 *     used clean/inactive entries until size <= maxLive, skipping dirty or
 *     active entries.
 */
type RegistryBodyDestination = BodyProgressDestination<
  RendererBodyCutRef,
  BodyTarget,
  OpenEpicStoreHandle
>;

interface RegistryBodyProgress {
  readonly work: OwedBodyWork;
  readonly userId: string;
  readonly carrySources: Set<OpenEpicStoreHandle>;
  heldBody: HeldArtifactBody | null;
  /**
   * What this body holds that this app version cannot read, while that holds
   * (the driver's `unreadable` verdict). The owed edits and their sources stay
   * held. A new seed or later host frame for the body, a change of demand or
   * a repoint reads the body again; a capture, an admission or coverage does
   * not. The epic's row reports the work as unsyncable meanwhile, because no
   * attempt from this window can save it.
   */
  unreadable: string | null;
  /**
   * The live handle whose named room refused an install for unreadable
   * content while it owed body work (a same-host move carrying the
   * acknowledged archive, for one). That work stays in the handle; this
   * record owns it until an install succeeds, the binding is fenced or the
   * handle stops being live.
   */
  refusedInstall: OpenEpicStoreHandle | null;
  readonly driver: ArtifactBodyConvergence<
    RendererBodyCutRef,
    BodyTarget,
    OpenEpicStoreHandle
  >;
  destination: {
    readonly handle: OpenEpicStoreHandle;
    readonly port: RegistryBodyDestination | null;
  } | null;
}

/** What `from` knew to be on the revision chain is as true for `to`. */
function handOnBodiesOnChain(
  from: OpenEpicStoreHandle,
  to: OpenEpicStoreHandle,
): void {
  const onChain = from.bodiesOnChain?.();
  if (onChain !== undefined) to.inheritBodiesOnChain?.(onChain);
}

export class OpenEpicSessionRegistry {
  private readonly environment: RendererRuntimeEnvironment =
    createRendererRuntimeEnvironment();
  private readonly sessions: SessionRegistry<EpicRegistrySession>;
  private capExemptionEpisodes = new Map<string, EpicCapExemptionReason>();
  private readonly capExemptionSeenReasons = new Map<
    string,
    Set<EpicCapExemptionReason>
  >();
  private readonly capExemptionOccurrences = emptyCapExemptionCounts();
  private capGraceTimer: RuntimeTimer | null = null;
  /** Deadline on the renderer's monotonic clock. */
  private capGraceDeadlineMs: number | null = null;
  private releaseListener: ((epicId: string) => void) | null = null;
  /**
   * Cached snapshot of the last-computed `getUnsyncedEdits()` result. We
   * keep it keyed by a structural cache key so `useSyncExternalStore`
   * returns a stable reference across polls where nothing changed -
   * otherwise React tears every frame.
   */
  private cachedUnsynced: ReadonlyArray<UnsyncedEditsEntry> = [];
  private cachedKey: string = "";
  /**
   * Dirty sessions preserved across a host re-point, by epic. Parallel to the
   * registry's entries and deliberately NOT reachable through them: a retained
   * buffer has no mounted tab and must never be handed back by
   * `get`/`peek`/`acquire`, or a re-point would adopt the corpse of the session
   * it just replaced.
   *
   * `prune()` cannot reach these and must not: MRU eviction exists to reclaim
   * idle *clean* sessions, and every entry here is dirty by construction.
   * Reclamation is `release` (tab closed - the user has answered the close
   * confirmation), `drainUnsyncedEdits` (the user discarded), and
   * `disposeAll` (sign-out).
   */
  private readonly bodyProgress = new Map<
    string,
    Map<string, RegistryBodyProgress>
  >();
  private readonly bodyCutObservers = new Map<
    OpenEpicStoreHandle,
    { unsubscribe: (() => void) | null }
  >();
  private readonly bodyCutOrigins = new WeakMap<
    RendererBodyCutRef,
    OpenEpicStoreHandle
  >();
  /**
   * How many owed cuts each Epic has ever added. The revision of work only a
   * cut still holds: it moves with new words and never as they are covered, so
   * an exit answer does not go stale while the work drains.
   */
  private readonly bodyCutRevisions = new Map<string, number>();
  private readonly bodyProgressFences = new Set<string>();
  private readonly bodyHandoffs = new Set<string>();
  private readonly bodyHandoffWaiters = new Map<string, Set<() => void>>();
  private readonly bodyCarryScans = new Map<
    OpenEpicStoreHandle,
    { readonly abort: AbortController; requested: boolean }
  >();
  private readonly bodyProgressObservers = new Map<
    string,
    Set<(artifactId: string, owned: boolean) => void>
  >();
  private disposingBodyProgress = false;
  private readonly heldBodyJournal: HeldBodyJournal | null;
  private readonly restoreHeldImages:
    | ((accountSubject: string, epicId: string) => void)
    | null;
  /**
   * Set while cuts are retired for a reason other than a server covering them
   * or the person discarding them (a binding fence, an identity change): their
   * device copy stays.
   */
  private keepsHeldBodiesOnRetire = false;
  private readonly heldBodyRestores = new Map<string, HeldBodyRestoreState>();
  /** Epics whose given-back records wait for the session that replaced theirs. */
  private readonly heldBodyRetakes = new Set<string>();
  private readonly retained = new Map<string, RetainedUnsyncedBuffer[]>();
  private retainedCount: number = 0;
  private retainedSoftCapLogged: boolean = false;
  private nextRetentionSeq: number = 0;
  /**
   * Bumped by `disposeAll` — the sign-out / user-switch boundary.
   *
   * A merge in flight (see {@link mergeRetainedThenDispose}) holds its source
   * in NEITHER collection: it has left `sessions`, and it is not in `retained`
   * because the whole point of the merge is that its edits went into the
   * target. So neither teardown walk can see it, and a merge that fails after
   * the walk would re-append a previous identity's handle into the registry
   * that walk just cleared. These two counters are how the async tail learns
   * that the world it was retaining into is gone.
   */
  private disposalGeneration: number = 0;
  /**
   * The per-epic twin, bumped by `disposeRetainedForEpic` — tab close and the
   * user's explicit discard.
   *
   * Separate from the global counter rather than folded into it, because the
   * two have different blast radii and collapsing them would make a discard on
   * one epic destroy an unrelated epic's in-flight edits. `disposeAll` is a
   * security boundary and fences everything; a discard is one decision about
   * one task and fences only that task.
   */
  private readonly epicDisposalGeneration = new Map<string, number>();

  constructor(options: OpenEpicSessionRegistryOptions) {
    this.heldBodyJournal = options.heldBodyJournal ?? null;
    this.restoreHeldImages = options.restoreHeldImages ?? null;
    // Another window let a task go with words still owed (a window transfer):
    // the window that has it open now takes them.
    this.heldBodyJournal?.observeHandOffs((accountSubject, epicId) => {
      this.sessions.transact(() =>
        this.retakeHeldBodies(accountSubject, epicId),
      );
    });
    this.sessions = createSessionRegistry<EpicRegistrySession>({
      environment: this.environment,
      policy: {
        // The cap grace is scheduled here; shared idle-TTL eviction stays off.
        idleTtlMs: null,
        // A getter, read on every cap walk - see `maxLive`.
        get maxWarm(): number {
          return typeof options.maxLive === "function"
            ? options.maxLive()
            : options.maxLive;
        },
        // `DEFAULT_MAX_LIVE_EPICS` bounds the RESIDENT set, so a mounted epic
        // counts against the cap even though it can never be the entry the
        // walk evicts.
        warmCapScope: "all-entries",
        // Not consulted under `"all-entries"`; every entry is counted already.
        busyCountsTowardWarmCap: true,
        maxActiveDeferMs: null,
        // `releaseMounted` decrements without touching `lastUsedAt`: the epic a
        // prune picks is the least recently USED, not the least recently
        // released.
        refreshOrderOnRelease: false,
        onWarmCapEvaluated: (evaluation) => {
          this.recordCapEvaluation(evaluation);
        },
        retainWhenIdle: () => true,
        // An agent turn always blocks. Unknown activity blocks for this
        // profile's grace only, and only in the cap walk.
        hasActiveWork: (session) =>
          this.epicCapActivityBlocker(session) !== null,
        // The same arms, named. `"none"` is unreachable: the walk reads this
        // only after `hasActiveWork` answered true.
        activeWorkReason: (session) =>
          this.epicCapActivityBlocker(session) ?? "none",
        // Never evict a session holding unsynced edits or unflushed writes.
        // The transport is NOT consulted - see `holdsNothingToLose`.
        // An idle whole-session eviction ends its takeover scope.
        isEvictable: (session) =>
          !this.bodyProgress.has(session.epicId) &&
          holdsNothingToLose(session.handle.store.getState()),
        onBeforeDispose: (session, cause) => {
          this.repointBodyProgress(session.epicId, null);
          if (cause !== "replaced") {
            this.capExemptionEpisodes.delete(session.epicId);
            this.capExemptionSeenReasons.delete(session.epicId);
          }
          const cap =
            typeof options.maxLive === "function"
              ? options.maxLive()
              : options.maxLive;
          if (this.sessions.size() <= cap) {
            this.capExemptionEpisodes.clear();
            this.capExemptionSeenReasons.clear();
            this.scheduleCapGraceRecheck(null);
          }
          // Attribute BEFORE either teardown arm. A dirty outgoing handle is
          // retained by calling detachTransport below rather than by the
          // registry's dispose callback, but both routes end the same durable
          // session transport and must carry the same cause. Provider-side
          // attribution is first-wins, so a more specific retry override
          // recorded immediately before a generic `released` discard survives
          // this fallback mapping.
          attributeEpicSessionTransportClose(
            session.handle,
            transportCloseTriggerForCause(cause),
          );
          // Same teardown for every route out of the registry, retention
          // included: the entry's subscriptions close over it and call
          // `prune()`/`emit()`, and it is no longer registered for either to be
          // about.
          unsubscribeSession(session);
          // Desktop ownership belongs to the tab/Epic, not to one transient
          // transport during that tab's lifetime, so a re-point deliberately
          // does not announce a release. Announced on the retention arm too:
          // the live SESSION is gone either way, and a retained buffer has no
          // transport and claims nothing, so holding that ownership open for it
          // would pin the epic to a window that can no longer serve it.
          //
          // A PARK is exempt for the re-point's reason rather than the
          // retention's: the tab is still open and expects to serve this epic
          // again the moment a pane of it is shown. See `pendingPark`.
          const parking = session.pendingPark;
          session.pendingPark = false;
          if (cause !== "replaced" && !parking) {
            this.releaseListener?.(session.epicId);
          }
          const successor = session.poolRecoverySuccessor;
          session.poolRecoverySuccessor = null;
          if (
            cause === "replaced" &&
            successor !== null &&
            this.peek(session.epicId) === successor
          ) {
            this.followPoolReplacementWrites(
              session.handle,
              successor,
              options.onPoolReplacementWrites,
            );
          }
          const retention = session.pendingRetention;
          session.pendingRetention = null;
          if (retention === null) return "dispose";
          this.retainDirtyHandle(session, retention);
          return "retain";
        },
        dispose: (session) => {
          this.disposeHandle(session.handle);
        },
        onParked: () => {},
        onRevived: () => {},
      },
    });
  }

  size(): number {
    return this.sessions.size();
  }

  private publishBodyProgress(epicId: string): void {
    const live = this.peek(epicId);
    if (live !== null) {
      setRetainedUnsyncedEdits(
        live,
        this.retained.has(epicId) || this.bodyProgress.has(epicId),
      );
    }
    this.sessions.notify();
  }

  private repointBodyProgress(
    epicId: string,
    handle: OpenEpicStoreHandle | null,
  ): void {
    const rooms = this.bodyProgress.get(epicId);
    if (rooms === undefined) return;
    for (const [artifactId, room] of rooms) {
      // A refusal belongs to the handle whose room made it. Once that handle
      // is no longer live, the successor's own rooms and the carry from the
      // outgoing handle own the work instead.
      if (room.refusedInstall !== null && room.refusedInstall !== handle)
        this.endRefusedInstall(epicId, artifactId, room, room.refusedInstall);
      room.driver.repoint(
        this.bodyProgressDestination(epicId, artifactId, room, handle),
      );
    }
  }

  private holdsUnreadableBody(epicId: string): boolean {
    for (const room of this.bodyProgress.get(epicId)?.values() ?? []) {
      if (room.unreadable !== null) return true;
    }
    return false;
  }

  hasBodyProgress(epicId: string, artifactId: string): boolean {
    return this.bodyProgress.get(epicId)?.has(artifactId) === true;
  }

  bodyProgressForTests(
    epicId: string,
    artifactId: string,
  ): BodyProgressStatus | null {
    return (
      this.bodyProgress
        .get(epicId)
        ?.get(artifactId)
        ?.driver.progressForTests() ?? null
    );
  }

  observeBodyProgressOwnership(
    epicId: string,
    listener: (artifactId: string, owned: boolean) => void,
  ): () => void {
    const observers = this.bodyProgressObservers.get(epicId) ?? new Set();
    observers.add(listener);
    this.bodyProgressObservers.set(epicId, observers);
    return () => {
      observers.delete(listener);
      if (
        observers.size === 0 &&
        this.bodyProgressObservers.get(epicId) === observers
      )
        this.bodyProgressObservers.delete(epicId);
    };
  }

  private publishBodyProgressOwnership(
    epicId: string,
    artifactId: string,
    owned: boolean,
  ): void {
    if (this.isBodyProgressFenced(epicId)) return;
    for (const listener of this.bodyProgressObservers.get(epicId) ?? []) {
      if (this.hasBodyProgress(epicId, artifactId) !== owned) break;
      listener(artifactId, owned);
    }
  }

  private isBodyProgressFenced(epicId: string): boolean {
    return this.disposingBodyProgress || this.bodyProgressFences.has(epicId);
  }

  private bodyProgressDestination(
    epicId: string,
    artifactId: string,
    room: RegistryBodyProgress,
    handle: OpenEpicStoreHandle | null,
  ): RegistryBodyDestination | null {
    if (
      handle?.userId !== room.userId ||
      !this.bodyCutObservers.has(handle) ||
      this.isBodyProgressFenced(epicId)
    ) {
      room.destination = null;
      return null;
    }
    if (room.destination?.handle === handle) return room.destination.port;
    const port =
      handle.bodyProgressDestination?.(artifactId, {
        work: room.work,
        getHeldBody: () => room.heldBody,
        adoptHeldBody: (held, publish, accept) => {
          const adopted = this.releaseHeldArtifactBody(
            held,
            handle,
            publish,
            accept,
          );
          if (!adopted && this.bodyHandoffs.has(epicId)) {
            // Another body's synchronous install can wake this driver before
            // the epic handoff releases its guard. Its refusal must be woken
            // when the guard ends, even if no further server frame arrives.
            this.onBodyHandoffReleased(epicId, () =>
              room.driver.notify("proof"),
            );
          }
          return adopted;
        },
        readCarrySources: () =>
          this.peek(epicId) === handle && !this.isBodyProgressFenced(epicId)
            ? [...room.carrySources].filter(
                (source) =>
                  source.epicId === epicId && source.userId === room.userId,
              )
            : [],
        retireCoveredSource: (source) => {
          if (
            !this.isBodyProgressFenced(epicId) &&
            source.epicId === epicId &&
            source.userId === room.userId
          ) {
            this.scanBodyCarrySource(source);
          }
        },
      } satisfies BodyProgressHeldContext) ?? null;
    room.destination = { handle, port };
    return port;
  }

  private ensureBodyProgress(
    epicId: string,
    artifactId: string,
    userId: string,
  ): RegistryBodyProgress | null {
    const rooms =
      this.bodyProgress.get(epicId) ?? new Map<string, RegistryBodyProgress>();
    const room = rooms.get(artifactId);
    if (room !== undefined) return room.userId === userId ? room : null;
    const coveredWork = this.retained
      .get(epicId)
      ?.find(
        (buffer) =>
          buffer.handle.userId === userId &&
          buffer.coveredBodyWork.has(artifactId),
      )
      ?.coveredBodyWork.get(artifactId);
    let ownershipAnnounced = false;
    const driver = createArtifactBodyConvergence<
      RendererBodyCutRef,
      BodyTarget,
      OpenEpicStoreHandle
    >({
      getOrigin: (owing) => this.bodyCutOrigins.get(owing),
      onDemandAcquired: () => {
        if (ownershipAnnounced) return;
        ownershipAnnounced = true;
        this.publishBodyProgressOwnership(epicId, artifactId, true);
      },
      retireCut: (covered) => {
        this.bodyCutOrigins.delete(covered);
        if (!this.disposingBodyProgress && !this.keepsHeldBodiesOnRetire)
          this.heldBodyJournal?.release(covered);
        covered.retire();
        this.updateBodyProgress(epicId, artifactId, created);
      },
      reportFailure: (cause) => {
        appLogger.error(
          "[open-epic-session-registry] body progress failed",
          { epicId, artifactId },
          cause,
        );
      },
      onUnreadableChanged: (content) => {
        created.unreadable = content;
        if (content === null) {
          appLogger.info(
            "[open-epic-session-registry] body is readable again",
            { epicId, artifactId },
          );
        } else {
          appLogger.warn(
            "[open-epic-session-registry] body holds content this app cannot read; its edits stay held until a seed without it arrives",
            { epicId, artifactId, content },
          );
        }
        if (this.bodyProgress.get(epicId)?.get(artifactId) === created)
          this.publishBodyProgress(epicId);
      },
    });
    const created: RegistryBodyProgress = {
      work: coveredWork ?? new OwedBodyWork(),
      userId,
      driver,
      heldBody: null,
      unreadable: null,
      refusedInstall: null,
      carrySources: new Set(),
      destination: null,
    };
    rooms.set(artifactId, created);
    this.bodyProgress.set(epicId, rooms);
    return created;
  }

  private updateBodyProgress(
    epicId: string,
    artifactId: string,
    room: RegistryBodyProgress,
  ): void {
    const rooms = this.bodyProgress.get(epicId);
    if (rooms?.get(artifactId) !== room) return;
    const pending =
      room.heldBody !== null ||
      room.carrySources.size > 0 ||
      room.refusedInstall !== null;
    room.driver.setTakeoverPending(pending);
    if (!pending && room.driver.cuts().length === 0) {
      // A sibling can keep the source alive after this body settles. Keep its
      // coverage with the retained source so the same cut is not rediscovered.
      if (!this.isBodyProgressFenced(epicId)) {
        for (const buffer of this.retained.get(epicId) ?? []) {
          const binding = buffer.handle.getBodyWriteBinding?.();
          if (
            buffer.keepsBodyCarrySource &&
            buffer.handle.userId === room.userId &&
            binding !== undefined &&
            room.work.hasBinding(binding)
          )
            buffer.coveredBodyWork.set(artifactId, room.work);
        }
      }
      rooms.delete(artifactId);
      if (rooms.size === 0) this.bodyProgress.delete(epicId);
      this.publishBodyProgressOwnership(epicId, artifactId, false);
    }
    this.publishBodyProgress(epicId);
  }

  private addBodyCut(
    handle: OpenEpicStoreHandle,
    cut: RendererBodyCutRef,
  ): void {
    const { epicId, userId } = handle;
    const { artifactId } = cut;
    if (userId === null || this.isBodyProgressFenced(epicId) || !cut.isOwed())
      return;
    const live = this.peek(epicId);
    if (live !== null && live.userId !== userId) return;
    const room = this.ensureBodyProgress(epicId, artifactId, userId);
    if (room === null) return;
    this.bodyCutRevisions.set(
      epicId,
      (this.bodyCutRevisions.get(epicId) ?? 0) + 1,
    );
    this.bodyCutOrigins.set(cut, handle);
    room.driver.add(cut);
    this.heldBodyJournal?.hold(userId, epicId, cut);
    this.updateBodyProgress(epicId, artifactId, room);
    room.driver.repoint(
      this.bodyProgressDestination(epicId, artifactId, room, live),
    );
  }

  private applyBodyCutEvent(
    handle: OpenEpicStoreHandle,
    event: RendererBodyCutEvent,
  ): void {
    if (this.isBodyProgressFenced(handle.epicId)) return;
    const rooms = this.bodyProgress.get(handle.epicId);
    switch (event.kind) {
      case "owed":
        this.addBodyCut(handle, event.cut);
        return;
      case "covered":
        if (this.bodyCutOrigins.get(event.cut) === handle) {
          rooms?.get(event.cut.artifactId)?.driver.retire([event.cut]);
        }
        return;
      case "archives-covered": {
        const room = rooms?.get(event.artifactId);
        if (room !== undefined)
          room.driver.retire(
            room.driver
              .cuts()
              .filter(
                (cut) =>
                  cut.archived &&
                  cut.binding === event.binding &&
                  this.bodyCutOrigins.get(cut) === handle &&
                  event.uses.some(
                    (use) =>
                      use.cutId === cut.cutId &&
                      use.throughLocalSequence >= cut.sequence,
                  ),
              ),
          );
        return;
      }
      case "capture-ready":
        this.wakeBodyCapture(handle, event);
        return;
      case "unreadable":
        this.applyUnreadableInstall(handle, event);
        return;
      case "fenced":
        this.discardBodyBinding(handle, event.binding);
    }
  }

  private discardBodyBinding(
    handle: OpenEpicStoreHandle,
    binding: WriteBinding,
  ): void {
    const { epicId } = handle;
    this.discardBodyCoverage(epicId, binding);
    for (const [artifactId, room] of this.bodyProgress.get(epicId) ?? []) {
      const { driver } = room;
      // A fence is no server's answer: an identity change or a lost access
      // ends the binding, and the access arm deletes the device copy itself.
      const keeping = this.keepsHeldBodiesOnRetire;
      this.keepsHeldBodiesOnRetire = true;
      try {
        driver.retire(
          driver
            .cuts()
            .filter(
              (cut) =>
                cut.binding === binding &&
                this.bodyCutOrigins.get(cut) === handle,
            ),
        );
      } finally {
        this.keepsHeldBodiesOnRetire = keeping;
      }
      this.endRefusedInstall(epicId, artifactId, room, handle);
      const held = room.heldBody;
      if (held?.source === handle && held.binding === binding) {
        room.heldBody = null;
        room.carrySources.delete(handle);
        held.release();
        this.updateBodyProgress(epicId, artifactId, room);
        driver.notify("proof");
        this.scanBodyCarrySource(handle);
      }
    }
  }

  private discardBodyCoverage(epicId: string, binding: WriteBinding): void {
    for (const room of this.bodyProgress.get(epicId)?.values() ?? []) {
      room.work.discard(binding);
    }
    for (const buffer of this.retained.get(epicId) ?? []) {
      const retainedBinding = buffer.handle.getBodyWriteBinding?.();
      for (const [artifactId, work] of buffer.coveredBodyWork) {
        work.discard(binding);
        if (retainedBinding === undefined || !work.hasBinding(retainedBinding))
          buffer.coveredBodyWork.delete(artifactId);
      }
    }
  }

  /**
   * A live handle's room refused an install for content this app cannot
   * read while it owed body work, or a later install succeeded. The body's
   * record owns that work while the refusal holds. Its destination is the
   * same handle, whose refusal names the verdict and whose next seed wakes it.
   */
  private applyUnreadableInstall(
    handle: OpenEpicStoreHandle,
    event: Extract<RendererBodyCutEvent, { kind: "unreadable" }>,
  ): void {
    const { epicId, userId } = handle;
    const { artifactId } = event;
    const existing = this.bodyProgress.get(epicId)?.get(artifactId);
    if (event.content === null) {
      if (existing !== undefined)
        this.endRefusedInstall(epicId, artifactId, existing, handle);
      return;
    }
    if (
      userId === null ||
      this.peek(epicId) !== handle ||
      handle.getBodyWriteBinding?.() !== event.binding ||
      this.isBodyProgressFenced(epicId)
    )
      return;
    const room = this.ensureBodyProgress(epicId, artifactId, userId);
    if (room === null) return;
    room.refusedInstall = handle;
    this.updateBodyProgress(epicId, artifactId, room);
    room.driver.repoint(
      this.bodyProgressDestination(epicId, artifactId, room, handle),
    );
  }

  private endRefusedInstall(
    epicId: string,
    artifactId: string,
    room: RegistryBodyProgress,
    handle: OpenEpicStoreHandle,
  ): void {
    if (room.refusedInstall !== handle) return;
    room.refusedInstall = null;
    this.updateBodyProgress(epicId, artifactId, room);
  }

  private wakeBodyCapture(
    handle: OpenEpicStoreHandle,
    event: Extract<RendererBodyCutEvent, { kind: "capture-ready" }>,
  ): void {
    const room = this.bodyProgress.get(handle.epicId)?.get(event.artifactId);
    if (room !== undefined) {
      const ownsCut = room.driver
        .cuts()
        .some(
          (cut) =>
            cut.binding === event.binding &&
            this.bodyCutOrigins.get(cut) === handle,
        );
      const ownsSource =
        room.carrySources.has(handle) &&
        handle.getBodyWriteBinding?.() === event.binding;
      if (ownsCut || ownsSource) {
        room.driver.notify("capture");
        if (event.proofChanged === true) room.driver.notify("proof");
      }
    }
    if (this.bodyCarrySources(handle.epicId).includes(handle))
      this.scanBodyCarrySource(handle);
  }

  private observeBodyProgress(handle: OpenEpicStoreHandle): void {
    if (
      this.bodyCutObservers.has(handle) ||
      handle.observeBodyCuts === undefined
    )
      return;
    const observer: { unsubscribe: (() => void) | null } = {
      unsubscribe: null,
    };
    this.bodyCutObservers.set(handle, observer);
    handle.bindOwedBodyWork?.((artifactId, sources, target, binding) => {
      if (
        handle.userId === null ||
        this.bodyCutObservers.get(handle) !== observer ||
        this.isBodyProgressFenced(handle.epicId)
      )
        throw new Error("The body source binding has ended");
      const existing = this.bodyProgress.get(handle.epicId)?.get(artifactId);
      const refs = (existing?.driver.cuts() ?? []).filter(
        (cut) =>
          cut.binding === binding && this.bodyCutOrigins.get(cut) === handle,
      );
      for (const source of sources) {
        const archive = archiveBodyCut(source, refs, {
          artifactId,
          binding,
          target: target.attachment,
        });
        if (archive !== null) {
          refs.push(archive);
          this.addBodyCut(handle, archive);
        }
      }
      const room = this.bodyProgress.get(handle.epicId)?.get(artifactId);
      if (room === undefined) return null;
      if (room.userId !== handle.userId)
        throw new Error("The body source belongs to a different user");
      return room.work;
    });
    const unsubscribe = handle.observeBodyCuts((event) => {
      if (this.bodyCutObservers.get(handle) !== observer) return;
      this.sessions.transact(() => this.applyBodyCutEvent(handle, event));
    });
    if (this.bodyCutObservers.get(handle) !== observer) {
      unsubscribe();
      return;
    }
    observer.unsubscribe = unsubscribe;
    for (const cut of handle.readOwedBodyCuts?.(undefined) ?? []) {
      if (this.bodyCutObservers.get(handle) !== observer) break;
      this.addBodyCut(handle, cut);
    }
    if (this.peek(handle.epicId) === handle) {
      this.repointBodyProgress(handle.epicId, handle);
    }
    this.restoreHeldBodies(handle);
  }

  /**
   * Places the edits this account left owed on the device the first time a
   * session of the epic is acquired. Every session of the epic holds its body
   * installs until the take answers, within the window's bound, so the first
   * install of each body already shows them and typing starts on top of them.
   */
  private restoreHeldBodies(handle: OpenEpicStoreHandle): void {
    const { epicId, userId } = handle;
    if (
      this.heldBodyJournal === null ||
      userId === null ||
      handle.restoreHeldBodyEdits === undefined
    )
      return;
    const current = this.heldBodyRestores.get(epicId);
    const retake = this.heldBodyRetakes.delete(epicId);
    if (current?.userId === userId) {
      if (!current.settled && current.installs !== null)
        handle.holdBodyInstallsUntil?.(current.installs.held);
      // Records given back when the session this one replaced ended.
      if (retake) this.retakeHeldBodies(userId, epicId);
      return;
    }
    const installs = Promise.withResolvers<void>();
    const state = this.heldBodyRestoreState(userId, {
      held: installs.promise,
      open: () => {
        installs.resolve();
      },
    });
    this.heldBodyRestores.set(epicId, state);
    handle.holdBodyInstallsUntil?.(installs.promise);
    this.takeHeldBodies(handle, state);
  }

  private heldBodyRestoreState(
    userId: string,
    installs: HeldBodyRestoreState["installs"],
  ): HeldBodyRestoreState {
    let bound: { cancel(): void } | null = null;
    const state: HeldBodyRestoreState = {
      userId,
      installs,
      startBound: () => {
        bound ??= this.environment.scheduler.schedule(
          HELD_BODY_RESTORE_HOLD_MS,
          () => {
            state.expired = true;
            installs?.open();
            for (const giveBack of [...state.unplaced]) giveBack();
          },
        );
      },
      endBound: () => {
        bound?.cancel();
        // A later take, after a composition gave the records back, arms its own.
        bound = null;
      },
      settled: false,
      again: false,
      expired: false,
      unplaced: new Set(),
    };
    return state;
  }

  /** Takes the epic's free records into `state`'s window and places them. */
  private takeHeldBodies(
    handle: OpenEpicStoreHandle,
    state: HeldBodyRestoreState,
  ): void {
    const journal = this.heldBodyJournal;
    if (journal === null) return;
    const { epicId } = handle;
    state.startBound();
    state.settled = false;
    void journal.take(state.userId, epicId).then(
      (restore) => {
        state.settled = true;
        this.sessions.transact(() => {
          if (restore !== null) this.placeHeldBodyRestore(state, restore);
          // Kept images of artifacts whose words are not being placed; the
          // rest follow their words' placement.
          this.restoreHeldImages?.(state.userId, epicId);
          // With no restore into a shown body left, the bound ends with the
          // read: a take for records offered meanwhile arms its own.
          this.endHeldBodyWindow(state);
          if (!state.again) return;
          state.again = false;
          // Records offered while this take ran, or given back to a
          // composition, join its window.
          if (state.expired) this.retakeHeldBodies(state.userId, epicId);
          else this.takeWhenNotComposing(this.peek(epicId) ?? handle, state);
        });
        state.installs?.open();
      },
      (cause: unknown) => {
        state.settled = true;
        appLogger.warn(
          "[open-epic-session-registry] kept edits could not be read",
          { epicId, error: describeLogError(cause) },
        );
        state.installs?.open();
        this.endHeldBodyWindow(state);
      },
    );
  }

  private endHeldBodyWindow(state: HeldBodyRestoreState): void {
    if (state.settled && state.unplaced.size === 0) state.endBound();
  }

  /**
   * Takes this task's records again for its live session, if one is open for
   * the account: another instance handed them off, or a writer whose records
   * were skipped let its lock go. A composition being typed ends first; the
   * bodies the records name then take no typing until they are placed, or
   * until the window's bound gives them back.
   */
  private retakeHeldBodies(accountSubject: string, epicId: string): void {
    const live = this.peek(epicId);
    if (live?.userId !== accountSubject || !this.bodyCutObservers.has(live))
      return;
    const current = this.heldBodyRestores.get(epicId);
    if (current?.userId === accountSubject && !current.expired) {
      if (!current.settled) {
        current.again = true;
        return;
      }
      // Its bound still runs over a shown body's restore: join it.
      if (current.unplaced.size > 0) {
        this.takeHeldBodies(live, current);
        return;
      }
    }
    this.startRetake(live, accountSubject);
  }

  private startRetake(live: OpenEpicStoreHandle, accountSubject: string) {
    const state = this.heldBodyRestoreState(accountSubject, null);
    // Its take waits for any composition to end: offers meanwhile join it.
    this.heldBodyRestores.set(live.epicId, state);
    this.takeWhenNotComposing(live, state);
  }

  /**
   * Takes into `state`'s window once no editor of the task has a composition
   * open. The wait holds no record and no lock: a person who stops mid-word
   * leaves the records takeable, here when the composition ends, or by the
   * next open.
   */
  private takeWhenNotComposing(
    live: OpenEpicStoreHandle,
    state: HeldBodyRestoreState,
  ): void {
    const take = (): void => {
      if (this.heldBodyRestores.get(live.epicId) === state)
        this.takeHeldBodies(live, state);
    };
    if (live.whenBodiesStopComposing === undefined) take();
    else live.whenBodiesStopComposing(null, take);
  }

  /**
   * The person discarded this task's unsaved words (a confirmed tab close,
   * the quit sheet, Discard and move): its device copy goes too.
   */
  discardHeldBodies(epicId: string): void {
    for (const userId of this.heldBodyAccounts(epicId))
      this.heldBodyJournal?.releaseEpic(userId, epicId);
  }

  private placeHeldBodyRestore(
    state: HeldBodyRestoreState,
    restore: HeldBodyRestore,
  ): void {
    const journal = this.heldBodyJournal;
    if (journal === null) return;
    const { epicId } = restore;
    const live = this.peek(epicId);
    if (
      state.expired ||
      this.heldBodyRestores.get(epicId) !== state ||
      live?.userId !== state.userId ||
      live.restoreHeldBodyEdits === undefined ||
      !this.bodyCutObservers.has(live) ||
      this.isBodyProgressFenced(epicId)
    ) {
      this.giveBackHeldBodies(restore, null);
      return;
    }
    // A composition begun while the take read: the records go back, and are
    // taken again once it ends.
    if (
      restore.bodies.some(
        ({ artifactId }) => live.isBodyComposing?.(artifactId) === true,
      )
    ) {
      this.giveBackHeldBodies(restore, null);
      state.again = true;
      return;
    }
    for (const body of restore.bodies)
      this.placeHeldBody(live, state, restore, body);
  }

  /**
   * Restores one body's edits: the body takes no typing until an install
   * places them. One whose session ends first is given back: its cuts are
   * withdrawn and its records stay on the device. A shown body is read-only
   * for this, so one not placed within the window's bound is given back too.
   */
  private placeHeldBody(
    live: OpenEpicStoreHandle,
    state: HeldBodyRestoreState,
    restore: HeldBodyRestore,
    body: HeldBodyRestore["bodies"][number],
  ): void {
    const journal = this.heldBodyJournal;
    if (journal === null || live.restoreHeldBodyEdits === undefined) return;
    const restored = live.restoreHeldBodyEdits(body.artifactId, body.edits);
    let done = false;
    const giveBack = (ended: OpenEpicStoreHandle | null): void => {
      if (done) return;
      done = true;
      state.unplaced.delete(atBound);
      this.withdrawHeldBodyEdits(live.epicId, body.artifactId, restored.cuts);
      this.giveBackHeldBodies({ ...restore, bodies: [body] }, ended);
      this.endHeldBodyWindow(state);
    };
    const atBound = (): void => {
      giveBack(null);
    };
    if (restored.shown) state.unplaced.add(atBound);
    void restored.placed.then((placed) => {
      if (done) return;
      if (!placed) {
        giveBack(live);
        return;
      }
      done = true;
      state.unplaced.delete(atBound);
      journal.settle(body.edits, restored.cuts);
      // The words are placed, so an image whose node is in them is too.
      this.restoreHeldImages?.(state.userId, live.epicId);
      this.endHeldBodyWindow(state);
    });
  }

  /**
   * Taken records not placed go back to the journal. `ended` is the session
   * they were restored into when it ended before placing them (a move to
   * another server): the session that replaced it, if any, takes them now. A
   * session whose worker was lost stays live until the next acquire retires
   * it, and its replacement then takes them as a first open does. If this registry no longer has the task open for the
   * account, they are handed off at once, so a window that has it open takes
   * them now rather than when this one ends. The task's other records are
   * handed off only on the terms of `release`: while this window still holds
   * its words in memory, they stay here, where a discard can still reach them.
   */
  private giveBackHeldBodies(
    restore: HeldBodyRestore,
    ended: OpenEpicStoreHandle | null,
  ): void {
    const journal = this.heldBodyJournal;
    if (journal === null) return;
    const { accountSubject, epicId } = restore;
    journal.abandon(restore);
    const live = this.peek(epicId);
    if (live?.userId === accountSubject) {
      if (ended === null || live === ended) return;
      // Taken again for the session that replaced it, once that one is
      // observed.
      if (this.bodyCutObservers.has(live))
        this.retakeHeldBodies(accountSubject, epicId);
      else this.heldBodyRetakes.add(epicId);
      return;
    }
    if (this.bodyProgress.has(epicId) || this.retained.has(epicId))
      journal.handOffGivenBack(accountSubject, epicId);
    else journal.handOff(accountSubject, epicId);
  }

  /** Withdraws restored cuts no install placed; the device copy keeps their words. */
  private withdrawHeldBodyEdits(
    epicId: string,
    artifactId: string,
    cuts: readonly (RendererBodyCutRef | null)[],
  ): void {
    const owed = cuts.filter((cut): cut is RendererBodyCutRef => cut !== null);
    const room = this.bodyProgress.get(epicId)?.get(artifactId);
    const tracked = new Set(room?.driver.cuts());
    room?.driver.retire(owed.filter((cut) => tracked.has(cut)));
    for (const cut of owed) if (!tracked.has(cut)) cut.retire();
  }

  /** Every account whose owed edits this epic's records name. */
  private heldBodyAccounts(epicId: string): Set<string> {
    const accounts = new Set<string>();
    for (const room of this.bodyProgress.get(epicId)?.values() ?? [])
      accounts.add(room.userId);
    const live = this.peek(epicId)?.userId;
    if (live !== undefined && live !== null) accounts.add(live);
    return accounts;
  }

  private discardBodyProgress(epicId: string): void {
    for (const [artifactId, room] of this.bodyProgress.get(epicId) ?? []) {
      room.driver.repoint(null);
      const held = room.heldBody;
      room.heldBody = null;
      room.refusedInstall = null;
      room.carrySources.clear();
      room.driver.retire(room.driver.cuts());
      this.updateBodyProgress(epicId, artifactId, room);
      held?.release();
    }
  }

  /**
   * `forgetsHeldBodies` is the person's discard, which deletes the device
   * copy too. An identity change discards only what is in memory: the copy
   * stays for that account's next open.
   */
  private discardEpicBodyProgress(
    epicId: string,
    fenceHandles: () => void,
    forgetsHeldBodies: boolean,
  ): void {
    if (this.isBodyProgressFenced(epicId)) return;
    const accounts = forgetsHeldBodies
      ? this.heldBodyAccounts(epicId)
      : new Set<string>();
    this.bodyProgressFences.add(epicId);
    const keeping = this.keepsHeldBodiesOnRetire;
    this.keepsHeldBodiesOnRetire = !forgetsHeldBodies;
    try {
      this.repointBodyProgress(epicId, null);
      fenceHandles();
      this.discardBodyProgress(epicId);
    } finally {
      this.keepsHeldBodiesOnRetire = keeping;
      this.bodyProgressFences.delete(epicId);
    }
    for (const userId of accounts)
      this.heldBodyJournal?.releaseEpic(userId, epicId);
  }

  private disposeHandle(handle: OpenEpicStoreHandle): void {
    this.bodyCarryScans.get(handle)?.abort.abort();
    this.bodyCarryScans.delete(handle);
    const observer = this.bodyCutObservers.get(handle);
    this.bodyCutObservers.delete(handle);
    observer?.unsubscribe?.();
    handle.dispose();
  }

  private epicCapActivityBlocker(
    session: EpicRegistrySession,
  ): "agent-working" | EpicCapUnknownReason | null {
    return epicCapActivityBlocker(session.epicId, session.handle.hostId, {
      unknownSinceMs: session.unknownActivitySinceMs,
      nowMs: this.environment.clock.monotonicNow(),
      graceMs: getRetentionProfile().unknownActivityCapGraceMs,
    });
  }

  /** Reusable eligibility verdict for byte and count eviction callers. */
  isEligibleForCapEviction(epicId: string): boolean {
    const entry = this.sessions.peekEntry(epicId);
    return (
      entry !== null &&
      entry.demand === 0 &&
      !this.bodyProgress.has(epicId) &&
      this.epicCapActivityBlocker(entry.session) === null &&
      holdsNothingToLose(entry.session.handle.store.getState())
    );
  }

  /** Byte pressure follows the count cap's data-loss and activity verdict. */
  evictOldestEligibleForByteBudget(): boolean {
    return this.sessions.evictOldestEligible((entry) =>
      this.isEligibleForCapEviction(entry.key),
    );
  }

  /** Next grace expiry that can make a clean, unmounted task byte-eligible. */
  nextByteEvictionGraceDeadlineMs(): number | null {
    const nowMs = this.environment.clock.monotonicNow();
    const graceMs = getRetentionProfile().unknownActivityCapGraceMs;
    let nextDeadlineMs: number | null = null;
    for (const entry of this.sessions.entries()) {
      if (entry.demand > 0) continue;
      if (this.bodyProgress.has(entry.key)) continue;
      if (!holdsNothingToLose(entry.session.handle.store.getState())) continue;
      const sinceMs = entry.session.unknownActivitySinceMs;
      if (sinceMs === null) continue;
      const blocker = this.epicCapActivityBlocker(entry.session);
      if (blocker !== "activity-plane-blind" && blocker !== "host-uncovered") {
        continue;
      }
      const deadlineMs = sinceMs + graceMs;
      if (deadlineMs <= nowMs) continue;
      if (nextDeadlineMs === null || deadlineMs < nextDeadlineMs) {
        nextDeadlineMs = deadlineMs;
      }
    }
    return nextDeadlineMs;
  }

  capExemptionTelemetry(): EpicCapExemptionTelemetry {
    const current = emptyCapExemptionCounts();
    for (const reason of this.capExemptionEpisodes.values()) {
      current[reason] += 1;
    }
    return {
      current,
      occurrences: { ...this.capExemptionOccurrences },
    };
  }

  private recordCapExemptionOccurrence(
    epicId: string,
    reason: EpicCapExemptionReason,
    population: number,
    cap: number,
  ): void {
    let seenReasons = this.capExemptionSeenReasons.get(epicId);
    if (seenReasons === undefined) {
      seenReasons = new Set<EpicCapExemptionReason>();
      this.capExemptionSeenReasons.set(epicId, seenReasons);
    }
    if (seenReasons.has(reason)) return;
    seenReasons.add(reason);
    this.capExemptionOccurrences[reason] += 1;
    appLogger.debug("[open-epic-session-registry] cap exemption", {
      epic: epicId,
      reason,
      resident: population,
      cap,
    });
  }

  private recordCapEvaluation(
    evaluation: WarmCapEvaluation<EpicRegistrySession>,
  ): void {
    const next = new Map<string, EpicCapExemptionReason>();
    const graceMs = getRetentionProfile().unknownActivityCapGraceMs;
    let nextDeadlineMs: number | null = null;
    let becameEligibleDuringWalk = false;
    for (const entry of evaluation.blocked) {
      const eligibleNow = this.isEligibleForCapEviction(entry.key);
      const nowMs = this.environment.clock.monotonicNow();
      const reason = eligibleNow
        ? "eligible-after-walk"
        : epicCapExemptionReason(entry.session, entry.blocker, nowMs, graceMs);
      next.set(entry.key, reason);
      // The shared cap walk and this report read activity and time separately.
      // A grace deadline can pass after candidate selection, leaving a clean
      // entry eligible here even though the walk did not evict it. Retry once
      // through the normal safety gates instead of canceling its grace timer.
      if (reason === "eligible-after-walk" || eligibleNow) {
        becameEligibleDuringWalk = true;
      }
      if (
        (reason === "activity-plane-blind" || reason === "host-uncovered") &&
        entry.session.unknownActivitySinceMs !== null
      ) {
        const deadlineMs = entry.session.unknownActivitySinceMs + graceMs;
        if (
          deadlineMs > nowMs &&
          (nextDeadlineMs === null || deadlineMs < nextDeadlineMs)
        ) {
          nextDeadlineMs = deadlineMs;
        }
      }
      this.recordCapExemptionOccurrence(
        entry.key,
        reason,
        evaluation.population,
        evaluation.cap,
      );
    }
    this.capExemptionEpisodes = next;
    if (next.size === 0) this.capExemptionSeenReasons.clear();
    if (becameEligibleDuringWalk) {
      nextDeadlineMs = this.environment.clock.monotonicNow();
    }
    // An already armed grace timer may be the only event left to trigger a
    // recheck if the clock crosses its deadline during this report. Keep it
    // until it fires while the registry is still over cap.
    if (next.size > 0 && nextDeadlineMs === null) {
      nextDeadlineMs = this.capGraceDeadlineMs;
    }
    this.scheduleCapGraceRecheck(nextDeadlineMs);
  }

  private scheduleCapGraceRecheck(deadlineMs: number | null): void {
    if (
      deadlineMs === this.capGraceDeadlineMs &&
      (deadlineMs === null ||
        deadlineMs > this.environment.clock.monotonicNow())
    ) {
      return;
    }
    this.capGraceTimer?.cancel();
    this.capGraceTimer = null;
    this.capGraceDeadlineMs = deadlineMs;
    if (deadlineMs === null) return;
    this.capGraceTimer = this.environment.scheduler.schedule(
      Math.max(0, deadlineMs - this.environment.clock.monotonicNow()),
      () => {
        this.capGraceTimer = null;
        this.capGraceDeadlineMs = null;
        // Re-read elapsed time and every safety gate. An early timer simply
        // re-arms for the remaining grace.
        this.sessions.pruneWarm();
      },
    );
  }

  /**
   * Every live session handle, in no particular order and WITHOUT touching
   * MRU ordering.
   *
   * Added for the agent-activity host fan-out (`s5-parity-gaps` gap 1): the
   * hosts whose activity a user can actually see are the hosts their open
   * epics are bound to, and that set is only knowable from here. Passive, so
   * it must not make an epic count as recently used - the same reason
   * `peek()` exists.
   */
  liveHandles(): readonly OpenEpicStoreHandle[] {
    return this.sessions.list().map((session) => session.handle);
  }

  /**
   * How many separate buffers are retained for an epic.
   *
   * A test seam, and a necessary one: the projection deliberately merges every
   * retention for an epic into ONE row, so "merged into the existing buffer"
   * and "kept as a second buffer" are indistinguishable through the public
   * read path - which is the entire question the merge rules turn on.
   */
  retainedCountForTests(epicId: string): number {
    return this.retained.get(epicId)?.length ?? 0;
  }

  /**
   * Each retained buffer's own `queueSize`, in bucket order.
   *
   * The second half of the same seam, and it exists because the COUNT alone
   * cannot see the merge's optimistic credit. `queueSize` is credited to the
   * merge target synchronously and reverted by the transfer's failure path, so
   * a merge that failed and correctly kept its source shows `[target, source]`
   * while one that kept its source and forgot the revert shows
   * `[target + source, source]` - the same count, the same public row total,
   * and the user's work counted twice.
   */
  retainedQueueSizesForTests(epicId: string): readonly number[] {
    return (this.retained.get(epicId) ?? []).map((buffer) => buffer.queueSize);
  }

  setReleaseListener(listener: ((epicId: string) => void) | null): void {
    this.releaseListener = listener;
  }

  get(epicId: string): OpenEpicStoreHandle | null {
    return this.sessions.get(epicId)?.handle ?? null;
  }

  /**
   * Read a live session handle without changing MRU ordering.
   *
   * Passive projections, such as the global header tab strip reading a live
   * generated epic title, must not make the epic count as recently used just
   * because React rendered or subscribed to the registry. Use `get()` only
   * when the caller is actively opening/interacting with the session.
   */
  peek(epicId: string): OpenEpicStoreHandle | null {
    return this.sessions.peek(epicId)?.handle ?? null;
  }

  acquire(
    epicId: string,
    factory: (epicId: string) => OpenEpicStoreHandle,
  ): OpenEpicStoreHandle {
    return this.sessions.transact(() => {
      const handle = this.sessions.materialize(epicId, EPIC_SESSION_SCOPE, () =>
        this.createSession(epicId, factory(epicId), false),
      ).handle;
      this.observeBodyProgress(handle);
      this.sessions.pruneWarm();
      this.sessions.notify();
      return handle;
    });
  }

  acquireMounted(
    epicId: string,
    factory: (epicId: string) => OpenEpicStoreHandle,
  ): OpenEpicStoreHandle {
    return this.sessions.transact(() => {
      // THE SEAM, and the reason the check is here rather than at a caller.
      // This is the one line in production that hands a mounted handle out, so
      // it is the only place that can promise the handle it returns has a
      // runtime behind it. A guard at the caller covers the path that caller
      // takes; a fresh surface with no prior session takes none of them and
      // would adopt a handle whose worker is gone - the identical defect, one
      // path over, which is exactly what a fix on ONE path to a state costs.
      this.retireIfDead(epicId);
      const handle = this.sessions.acquire(epicId, EPIC_SESSION_SCOPE, () =>
        this.createSession(epicId, factory(epicId), false),
      ).handle;
      this.observeBodyProgress(handle);
      this.sessions.pruneWarm();
      this.sessions.notify();
      return handle;
    });
  }

  /**
   * Drop the mounted handle for `epicId` when its RUNTIME is gone, so the
   * acquire that follows builds a replacement.
   *
   * Distinct from every neighbour here, and each difference is the dead
   * runtime. `releaseMounted` drops a mount reference and leaves the session
   * WARM - the worst answer for this case, since the next surface to open the
   * epic would adopt the corpse. `release(…, "keep", …)` would offer to retain
   * its unsynced edits, and there is nothing to retain: those edits live in a
   * worker that is not answering, so `encodeRootState` would hang on a bridge
   * with nothing behind it and the retention would be an empty buffer competing
   * with the replacement. `replaceMounted` needs a successor, and this path has
   * none - the caller's factory builds it a line later.
   *
   * A surviving surface's mounted REFERENCE goes with the entry, and that is
   * the established behaviour rather than a new hazard: `attach` does exactly
   * this on a scope mismatch, for the same reason (a session that must not be
   * handed out is torn down and rebuilt at demand 1), and `dropDemand` guards
   * the underflow a later stray release would otherwise cause.
   *
   * PRIVATE, and it has one caller. It was briefly public with the provider
   * calling it, which is what left the corpse window open - two owners of one
   * decision, neither covering the path the other did not.
   */
  private retireIfDead(epicId: string): void {
    const entry = this.sessions.peekEntry(epicId);
    if (entry === null) return;
    if (!isEpicSessionHandleDead(entry.session.handle)) return;
    // NO retention, stated rather than defaulted - see above for why the dirty
    // test would answer "the only copy" about a document nothing can read.
    entry.session.pendingRetention = null;
    attributeEpicSessionTransportClose(entry.session.handle, "retry-rebuild");
    // Its restores ended with the worker and gave their records back: the
    // session that replaces it takes them as a first open does.
    this.heldBodyRestores.get(epicId)?.endBound();
    this.heldBodyRestores.delete(epicId);
    this.heldBodyRetakes.delete(epicId);
    this.sessions.discard(epicId, "released");
  }

  releaseMounted(epicId: string): void {
    this.sessions.transact(() => {
      // `"warm"` because a dropped mount reference is not a decision about the
      // session - the tab is still open, and the cap is what decides whether
      // this epic stays resident.
      this.sessions.release(epicId, "warm");
      this.sessions.pruneWarm();
      this.sessions.notify();
    });
  }

  /**
   * Whether this epic's live session may be PARKED right now.
   *
   * THE CAP'S OWN TWO GATES, read through the same two predicates the prune
   * walk passes to the shared registry (`isEvictable` / `hasActiveWork`) - not
   * a third opinion about eligibility. Plan C states the rule in one line: "a
   * tab with unsynced edits or an in-progress action is not parked. The
   * renderer's own prune already skips dirty and active entries; parking uses
   * the same eligibility." Two predicates for one question is how the
   * projection and `epicHasUnsyncedEdits` drifted apart three methods down, and
   * that drift discarded work.
   *
   * An epic with no live entry answers `true`: there is nothing holding a
   * subscription, so there is nothing for a park to refuse. The caller uses
   * that to publish the parked signal anyway - the gates it feeds (the record
   * polls, the chat tiles) must go quiet whether or not a session happened to
   * be resident at the moment the window elapsed.
   *
   * Deliberately NOT consulting demand, and that is load-bearing rather than an
   * omission: parking is what happens to an OPEN TAB nobody is looking at, and
   * such a tab may hold any demand at all. A retained surface holds one; a tab
   * past `retainedTopLevelSurfaces` holds NONE and its session is sitting warm
   * with `epic.subscribe` open, which is the single largest thing parking is
   * for. A demand check would refuse the first case and a
   * demand-must-be-zero check would refuse the second.
   */
  canPark(epicId: string): boolean {
    // THE GATE THAT IS NOT ABOUT THE SESSION, and it goes first because it is
    // the cheapest and the least conditional: an editor inside the subtree this
    // park would UNMOUNT is holding text that exists nowhere else
    // (`lib/epics/epic-draft-guard.ts`). A comment composer writes nothing
    // outside its Tiptap instance until Submit, and a chat inline edit lives in
    // the tile's own reducer, so both leave the epic store perfectly clean and
    // every other gate here reads yes. Plan C's contract is that a parked tab
    // keeps its UI state, and losing typed text is the loudest way to break it.
    //
    // It protects what is MOUNTED, which is the whole of what it can protect: a
    // surface the retention cap already unmounted has lost that text before any
    // park is considered. See the boundary section in `epic-draft-guard.ts`.
    //
    // `lib/epics/epic-parking.ts` watches this signal too, so a park refused
    // for a draft re-attempts the moment the draft is submitted or cleared,
    // rather than waiting for a fresh hide edge that may never come.
    if (epicHoldsUnsavedDraft(epicId)) return false;
    if (this.bodyProgress.has(epicId)) return false;
    const entry = this.sessions.peekEntry(epicId);
    const chat = chatWorkProbe?.(epicId) ?? {
      unsettled: false,
      hostIds: [] as readonly string[],
    };
    // The chat plane is part of the ONE verdict, taken before any plane is
    // released. A park disposes every chat under the epic, so a chat still
    // holding work has to be able to refuse it here - after the release there
    // is nothing left to ask.
    if (chat.unsettled) return false;
    const hostIds = new Set<string>(chat.hostIds);
    if (entry !== null) {
      const handle = entry.session.handle;
      if (!holdsNothingToLose(handle.store.getState())) return false;
      hostIds.add(handle.hostId);
    }
    // A MISSING ENTRY IS NOT A YES, and used to be: this returned true the
    // moment the epic had no session, which skipped the busy check and the
    // coverage check wholesale. An epic pruned from the warm pool routinely
    // still has chats under their own 10-minute TTL, so the early yes let a
    // park force-dispose live chats for an epic with a working agent, and let
    // it do so while the activity plane was unanswered. With no session and no
    // chats there genuinely is nothing to lose or release, which is the only
    // case that still short-circuits.
    if (hostIds.size === 0) return !hasActiveAgentWork(epicId);
    return !epicIsBusyAcrossHosts(epicId, hostIds);
  }

  /**
   * Release this epic's session because nothing is watching it, leaving its
   * tabs open. Answers whether the epic is now subscription-free.
   *
   * MOUNTED OR WARM, and the name says only `park` for that reason. The entry
   * is read through `peekEntry`, which answers for a session at any demand, so
   * this reaches the warm session of a tab whose surface the retention pool
   * unmounted just as it reaches a mounted one. That case is not incidental -
   * it is up to `maxLiveEpics` sessions holding `epic.subscribe` for tabs with
   * no surface at all, and a version of this keyed on a mounted provider could
   * not see any of them.
   *
   * `discard` minus the tab close, which is the shape plan C names: the stream,
   * the runtime worker and everything the session owns (its artifact rooms and
   * their body leases included, since they belong to the worker) end here, and
   * the ENTRY leaves the registry so nothing hands the handle back. What a tab
   * close would additionally do - reclaim the retained unsynced buffers, and
   * announce the desktop ownership release - is exactly what a park must not
   * do; the first is unreachable because a dirty epic never gets here, and the
   * second is refused through `pendingPark`.
   *
   * `releaseMounted` is not this. It drops one mount reference and leaves the
   * session WARM, which keeps the stream open and the epic visible-leased on
   * the host - the state parking exists to end.
   *
   * Re-acquisition on show is the provider's, through `acquireMounted`, which
   * builds a fresh handle because this one is gone. Nothing here has to arrange
   * that: a park is indistinguishable from a cold open on the way back, with
   * the existing establishing presentation used after a host reconnect.
   */
  park(epicId: string): boolean {
    return this.sessions.transact(() => {
      // The verdict FIRST, unconditionally. Reading the entry first and
      // answering `true` for a missing one skipped the verdict entirely for
      // exactly the epics that still had chats to lose - see `canPark`.
      if (!this.canPark(epicId)) return false;
      const entry = this.sessions.peekEntry(epicId);
      if (entry === null) return true;
      // Stated rather than defaulted, as `retireIfDead` states it: a park only
      // ever runs on a session with nothing to lose, so there is no retention
      // question to answer and a stale answer from an earlier call must not be
      // the one that gets read.
      entry.session.pendingRetention = null;
      entry.session.pendingPark = true;
      attributeEpicSessionTransportClose(entry.session.handle, "park");
      this.sessions.discard(epicId, "released");
      this.sessions.notify();
      return true;
    });
  }

  private needsReplacementRetention(
    handle: OpenEpicStoreHandle,
    disposition: ReplacedHandleDisposition,
  ): boolean {
    return (
      disposition.keepsBodyCarrySource === true ||
      (disposition.heldBodies?.length ?? 0) > 0 ||
      (!disposition.editsTransferredToReplacement &&
        liveHandleHasUnsyncedEdits(handle.store.getState()))
    );
  }

  /**
   * Atomically replaces the mounted handle for an Epic after a safe re-point.
   *
   * The replacement inherits the existing mounted-reference count: React has
   * not unmounted its tab, it has only changed which host supplies that tab's
   * Y.Doc. Disposing the old entry deliberately skips the release listener,
   * because desktop ownership belongs to the tab/Epic, not one transient
   * transport during that tab's lifetime.
   */
  replaceMounted(
    epicId: string,
    previousHandle: OpenEpicStoreHandle,
    nextHandle: OpenEpicStoreHandle,
    previousDisposition: ReplacedHandleDisposition,
  ): boolean {
    if (this.bodyHandoffs.has(epicId)) return false;
    return this.sessions.transact(() => {
      const entry = this.sessions.peekEntry(epicId);
      if (entry === null || entry.session.handle !== previousHandle) {
        return false;
      }
      // The one disposal path that used to ignore the rule `prune()` already
      // follows: never destroy a session holding unsynced edits. Below `@1.2`
      // the cross-host merge is unreachable, so this dispose WAS the data loss
      // (F10). Only edits held by the outgoing handle require retaining it.
      // A previous retention already has its own holder, and the transport
      // being down says nothing about whether there are edits to keep.
      //
      // `editsTransferredToReplacement` is the second half of that rule and has
      // to be checked as well: a transferred handle is still dirty (its own
      // store never saw an acknowledgement and never will), so the dirty test
      // alone cannot tell "the only copy" apart from "a duplicate of what the
      // replacement now holds" - and retaining the duplicate is what pins the
      // epic as permanently unsyncable. See `ReplacedHandleDisposition`.
      const heldBodies = previousDisposition.heldBodies ?? [];
      entry.session.pendingRetention = this.needsReplacementRetention(
        previousHandle,
        previousDisposition,
      )
        ? previousDisposition
        : null;
      handOnBodiesOnChain(previousHandle, nextHandle);
      const replacementSession = this.createSession(
        epicId,
        nextHandle,
        entry.session.pendingRetention !== null,
      );
      if (
        entry.session.unknownActivitySinceMs !== null &&
        replacementSession.unknownActivitySinceMs !== null
      ) {
        // Re-pointing a live key cannot give the same unknown activity
        // episode a new grace period. A fresh answer covering the successor
        // host is the only event that clears it.
        replacementSession.unknownActivitySinceMs =
          entry.session.unknownActivitySinceMs;
      }
      entry.session.poolRecoverySuccessor =
        previousDisposition.poolRecovery === true ? nextHandle : null;
      const replaced = this.sessions.replace(
        epicId,
        entry.session,
        replacementSession,
      );
      if (!replaced) {
        entry.session.pendingRetention = null;
        entry.session.poolRecoverySuccessor = null;
        return false;
      }
      carryIntoSuccessor(
        previousDisposition.pendingChatCreations,
        previousHandle,
        nextHandle,
      );
      if (heldBodies.length > 0) {
        for (const body of heldBodies) {
          const userId = body.source.userId;
          const room =
            userId === null
              ? null
              : this.ensureBodyProgress(epicId, body.artifactId, userId);
          if (room === null || room.heldBody !== null) {
            body.release();
            continue;
          }
          room.heldBody = body;
          room.carrySources.add(body.source);
          room.driver.setTakeoverPending(true);
        }
      }
      this.observeBodyProgress(nextHandle);
      this.startBodyCarryDiscovery(nextHandle);
      this.sessions.pruneWarm();
      this.sessions.notify();
      return true;
    });
  }

  private followPoolReplacementWrites(
    outgoing: OpenEpicStoreHandle,
    successor: OpenEpicStoreHandle,
    disposition: PoolReplacementWriteDisposition | undefined,
  ): void {
    if (
      disposition === undefined ||
      outgoing.hostId !== POOL_HOST_ID ||
      successor.hostId !== POOL_HOST_ID ||
      outgoing.epicId !== successor.epicId ||
      outgoing.userId === null ||
      outgoing.userId !== successor.userId ||
      outgoing.userId !== useAuthStore.getState().profile?.userId
    ) {
      return;
    }
    const state = outgoing.store.getState();
    const evidence = state.poolReplacementWriteEvidence;
    if (
      state.poolTaskStatus !== "replace" ||
      evidence === null ||
      state.writeSessionEnded ||
      state.accessLost ||
      state.epicDeleted !== null
    ) {
      return;
    }
    const writes = collectPoolReplacementWrites(state, evidence);
    // The successor now owns the registry entry, but subscribers have not
    // seen the swap and disposal has not rejected the outgoing waiters.
    const ownsSuccessor = () =>
      this.peek(successor.epicId) === successor &&
      !successor.store.getState().writeSessionEnded &&
      successor.userId === useAuthStore.getState().profile?.userId;
    const settlements = disposition({
      outgoing,
      successor,
      writes,
      ownsSuccessor,
    });
    const claimed = new Map<
      string,
      Promise<CommandRecord<EpicWriteCommandIntent>>
    >();
    for (const { command } of writes) {
      const settlement = settlements.get(command.commandId);
      if (settlement !== undefined) claimed.set(command.commandId, settlement);
    }
    state.followReplacementWrites(claimed);
  }

  /**
   * Transfers a merged-from handle's root state into its target, and disposes
   * it ONLY once the target has affirmatively taken the update.
   *
   * ## Why an affirmative answer, and not `finally`
   *
   * `applyRootUpdate` returns a boolean that is a DATA-LOSS GUARD, and its own
   * implementation says so: "a torn-down session answers `false`: nothing was
   * applied, and the caller must not retire its source on the strength of it."
   * This chain used to `.catch(() => false).finally(dispose)`, which discarded
   * that answer and disposed in every outcome - so a `false` from a worker that
   * had begun teardown destroyed the only copy of the source's unsynced edits
   * while the target's `queueSize` had already been credited as if the transfer
   * had happened. Credited-but-not-transferred is its own lie, so the failure
   * path reverses it.
   *
   * `false` is reachable two ways and neither is exotic: a `BridgeDisposedError`
   * resolves to `null` and becomes `false`, and the worker can answer
   * `applied: false` outright. Both are teardown races, which is exactly when a
   * window is closing and unsynced edits matter most.
   *
   * ## What the old `finally` argument got right, and where it stopped
   *
   * It reasoned about REJECTION - "a rejected apply still has to dispose the
   * source, because leaving it alive is a handle with no transport that nothing
   * will ever retire" - and that is a true statement about LEAVING IT ALIVE.
   * The refusal case then rode the same branch silently, because a resolved
   * `false` and a thrown error both reach a `finally`. They are different
   * facts: one says "I could not ask", the other says "I asked and was told no".
   *
   * Retaining is not leaving it alive. The failure path hands the source to the
   * retention, which is the mechanism that owns exactly this - a detached
   * handle holding edits nothing else has - and which retires it on
   * `disposeRetainedForEpic`. So the orphan the old argument feared cannot
   * happen on either branch now, and neither branch has to trade the edits away
   * to prevent it.
   *
   * NO GUARD against a second merge for the same source, because there is no
   * second merge to guard against. `onBeforeDispose` nulls `pendingRetention`
   * BEFORE calling here, and the session has left the registry by then - so a
   * source is merged exactly once, structurally. A guard was written here and
   * removed: it read as protection while its condition was excluded, which is
   * the same defect as the `reparentArtifact` catch this change deleted.
   *
   * ## The disposal fence is NOT that guard
   *
   * `keepSourceAsItsOwnBuffer` does check two generation counters, and the
   * paragraph above is not an argument against it - the excluded condition
   * there is "the same source merges twice", which is still excluded. This one
   * is "the registry was torn down while I was awaiting", which is not
   * excluded by anything, and is reachable precisely BECAUSE of the property
   * the paragraph above relies on: the source has left `sessions` and is not
   * in `retained`, so it is invisible to both teardown walks. Being unreachable
   * by a second merge and being unreachable by `disposeAll` are different
   * claims, and only the first one was true.
   */
  private mergeRetainedThenDispose(
    source: EpicRegistrySession,
    identity: RetainedHandleIdentity,
    target: RetainedUnsyncedBuffer,
    creditedQueueSize: number,
  ): void {
    // Captured BEFORE the first await, so the comparison below is against the
    // world this merge was started in.
    const startedAtDisposal = this.disposalGeneration;
    const startedAtEpicDisposal =
      this.epicDisposalGeneration.get(source.epicId) ?? 0;
    const keepSourceAsItsOwnBuffer = (): void => {
      if (
        this.disposalGeneration !== startedAtDisposal ||
        (this.epicDisposalGeneration.get(source.epicId) ?? 0) !==
          startedAtEpicDisposal
      ) {
        // The registry we would retain into has been torn down since. Both
        // teardown walks missed this source (it was in neither collection), so
        // re-appending it now is how a previous identity's Y.Doc and its
        // unsynced row get back in AFTER a sign-out — the one thing
        // `disposeAll` exists to make impossible. Dispose instead.
        //
        // The edits are lost, and that is the policy already applied on both
        // teardown paths: `disposeAll` discards a dirty live session's edits
        // for the same reason, and a discard is the user having said so. The
        // target keeps its optimistic credit rather than having it reverted —
        // the credit is bookkeeping for a `target` that no longer exists.
        this.disposeHandle(source.handle);
        return;
      }
      // The credit named a transfer that did not happen.
      target.queueSize -= creditedQueueSize;
      this.appendRetainedBuffer(source, identity, creditedQueueSize);
    };
    void source.handle
      .encodeRootState()
      .then((update) => target.handle.applyRootUpdate(update, false))
      .then((applied) => {
        if (!applied) {
          keepSourceAsItsOwnBuffer();
          return;
        }
        this.disposeHandle(source.handle);
      })
      .catch(() => {
        // "I could not ask." The edits are still only here.
        keepSourceAsItsOwnBuffer();
      });
  }

  /**
   * Move a dirty handle out of the registry and into the retention, transport
   * first. The caller has already installed the replacement, or is closing the
   * tab, so this is only ever an outgoing handle the registry no longer tracks.
   */
  private retainDirtyHandle(
    session: EpicRegistrySession,
    identity: RetainedHandleIdentity,
  ): void {
    // Before anything else: stop it dialing. A retained handle that keeps its
    // stream client reports dial evidence for a host this window has left,
    // into the selection authority's death-detection input.
    session.handle.detachTransport();

    const queueSize = session.handle.store.getState().unsyncedQueueSize;
    const bucket = this.retained.get(session.epicId) ?? [];
    // The legacy merge moves root bytes only. A carry source keeps its body
    // replica and is retired separately after the successor covers it.
    const mergeTarget = identity.keepsBodyCarrySource
      ? null
      : findMergeTarget(bucket, identity);
    if (mergeTarget !== null) {
      // Same epic, same host, same proven owner identity - so the same room,
      // which is what makes this legal with no `roomId` and therefore legal
      // below `@1.2`. Merge rather than append; a second slot for one room
      // would show the user two rows for one task.
      // Credited OPTIMISTICALLY, and reverted by the merge's own failure path.
      // The credit has to happen here because the verdict this method serves is
      // synchronous, and it has to be reversible because the transfer is not.
      mergeTarget.queueSize += queueSize;
      // Through the PORT, and asynchronously. The verdict this method serves is
      // synchronous - its caller returns `"retain"` immediately - so the async
      // tail owns exactly one thing: deciding what becomes of the merged-from
      // handle once the transfer has settled. Nothing waits on a promise to
      // decide anything.
      //
      // The window this opens is real and named: between here and the
      // settlement, the source handle is DETACHED (line above), MERGED-FROM,
      // and NOT YET DISPOSED. Its transport is already gone, so it cannot dial
      // or claim anything; what it must not do is accept a second merge, which
      // the guard below refuses.
      this.mergeRetainedThenDispose(session, identity, mergeTarget, queueSize);
      return;
    }

    this.appendRetainedBuffer(session, identity, queueSize);
  }

  /** The retention's one growth point, so the merge's failure path reuses it. */
  private appendRetainedBuffer(
    session: EpicRegistrySession,
    identity: RetainedHandleIdentity,
    queueSize: number,
  ): void {
    const bucket = this.retained.get(session.epicId) ?? [];
    this.nextRetentionSeq += 1;
    bucket.push({
      epicId: session.epicId,
      hostStamp: identity.hostStamp,
      ownerIdentityKey: identity.ownerIdentityKey,
      seq: this.nextRetentionSeq,
      handle: session.handle,
      keepsBodyCarrySource: identity.keepsBodyCarrySource === true,
      coveredBodyWork: new Map(),
      queueSize,
    });
    this.retained.set(session.epicId, bucket);
    this.retainedCount += 1;
    const live = this.peek(session.epicId);
    if (live !== null) setRetainedUnsyncedEdits(live, true);
    this.warnOnceIfRetentionGrowthLooksWrong();
  }

  heldArtifactBody(
    epicId: string,
    artifactId: string,
  ): HeldArtifactBody | null {
    return this.bodyProgress.get(epicId)?.get(artifactId)?.heldBody ?? null;
  }

  heldArtifactBodies(epicId: string): readonly HeldArtifactBody[] {
    return Array.from(this.bodyProgress.get(epicId)?.values() ?? []).flatMap(
      ({ heldBody }) => (heldBody === null ? [] : [heldBody]),
    );
  }

  /** Subscribe only while a synchronous body handoff owns this epic. */
  onBodyHandoffReleased(
    epicId: string,
    listener: () => void,
  ): (() => void) | null {
    if (!this.bodyHandoffs.has(epicId)) return null;
    const listeners = this.bodyHandoffWaiters.get(epicId) ?? new Set();
    listeners.add(listener);
    this.bodyHandoffWaiters.set(epicId, listeners);
    return () => {
      listeners.delete(listener);
      if (
        listeners.size === 0 &&
        this.bodyHandoffWaiters.get(epicId) === listeners
      )
        this.bodyHandoffWaiters.delete(epicId);
    };
  }

  releaseHeldArtifactBody(
    body: HeldArtifactBody,
    successor: OpenEpicStoreHandle,
    publish: () => void,
    accept: (() => boolean) | undefined,
  ): boolean {
    const epicId = body.source.epicId;
    if (this.bodyHandoffs.has(epicId)) return false;
    this.bodyHandoffs.add(epicId);
    try {
      return this.sessions.transact(() => {
        const room = this.bodyProgress.get(epicId)?.get(body.artifactId);
        if (
          this.peek(epicId) !== successor ||
          room?.heldBody !== body ||
          !body.ownsBinding() ||
          this.isBodyProgressFenced(epicId)
        ) {
          return false;
        }
        if (accept !== undefined && !accept()) return false;
        room.heldBody = null;
        try {
          publish();
        } finally {
          try {
            body.release();
          } finally {
            this.updateBodyProgress(epicId, body.artifactId, room);
          }
        }
        return true;
      });
    } finally {
      this.bodyHandoffs.delete(epicId);
      const listeners = this.bodyHandoffWaiters.get(epicId);
      this.bodyHandoffWaiters.delete(epicId);
      for (const listener of listeners ?? []) {
        // Finish the entire synchronous commit before another replacement or
        // body handoff enters. A disposer can still cancel this queued wake.
        queueMicrotask(() => {
          if (listeners?.delete(listener) !== true) return;
          try {
            listener();
          } catch {
            appLogger.error(
              "[open-epic-session-registry] deferred replacement failed",
              { epicId },
              new Error("Synthetic deferred handoff fault"),
            );
          }
        });
      }
    }
  }

  bodyCarrySources(epicId: string): readonly OpenEpicStoreHandle[] {
    return (this.retained.get(epicId) ?? [])
      .filter((buffer) => buffer.keepsBodyCarrySource)
      .map((buffer) => buffer.handle);
  }

  startBodyCarryDiscovery(successor: OpenEpicStoreHandle): void {
    for (const source of this.bodyCarrySources(successor.epicId)) {
      if (source.userId !== successor.userId) continue;
      handOnBodiesOnChain(source, successor);
      this.scanBodyCarrySource(source);
    }
  }

  private scanBodyCarrySource(source: OpenEpicStoreHandle): void {
    const { epicId, userId } = source;
    const buffer = this.retained
      .get(epicId)
      ?.find((item) => item.handle === source && item.keepsBodyCarrySource);
    if (
      userId === null ||
      this.isBodyProgressFenced(epicId) ||
      buffer === undefined
    )
      return;
    const active = this.bodyCarryScans.get(source);
    if (active !== undefined) {
      active.requested = true;
      return;
    }
    const abort = new AbortController();
    const scan = { abort, requested: false };
    const exclude = new Set(
      this.heldArtifactBodies(epicId)
        .filter((body) => body.source === source)
        .map((body) => body.artifactId),
    );
    const pin = source.pinBodyCarry?.(
      abort.signal,
      exclude.size === 0 ? undefined : { exclude },
    );
    if (pin === undefined) return;
    this.bodyCarryScans.set(source, scan);
    void pin.manifest
      .then((manifest) => {
        this.sessions.transact(() => {
          const successor = this.peek(epicId);
          if (
            abort.signal.aborted ||
            this.isBodyProgressFenced(epicId) ||
            successor?.userId !== userId ||
            !pin.isCurrent() ||
            this.retained.get(epicId)?.includes(buffer) !== true
          )
            return;
          const outstanding = new Set(
            manifest.bodies
              .filter((cut) =>
                isUncoveredBodyCarry(
                  this.bodyProgress.get(epicId)?.get(cut.artifactId)?.work ??
                    buffer.coveredBodyWork.get(cut.artifactId),
                  pin.binding,
                  cut,
                ),
              )
              .map((cut) => cut.artifactId),
          );
          this.registerScannedBodyCarry(source, userId, outstanding);
          if (manifest.bodyComplete !== true) return;
          this.releaseCoveredBodyCustody(source, outstanding, exclude);
          if (manifest.complete && outstanding.size === 0 && exclude.size === 0)
            this.retireCoveredBodyCarrySource(source, successor);
        });
      })
      .catch((cause: unknown) => {
        if (!abort.signal.aborted)
          appLogger.error(
            "[open-epic-session-registry] could not discover carried bodies",
            { epicId },
            cause,
          );
      })
      .finally(() => {
        if (this.bodyCarryScans.get(source) !== scan) return;
        this.bodyCarryScans.delete(source);
        if (scan.requested) this.scanBodyCarrySource(source);
      });
  }

  private registerScannedBodyCarry(
    source: OpenEpicStoreHandle,
    userId: string,
    outstanding: ReadonlySet<string>,
  ): void {
    const { epicId } = source;
    for (const artifactId of outstanding) {
      const successor = this.peek(epicId);
      if (
        successor?.userId !== userId ||
        this.isBodyProgressFenced(epicId) ||
        !this.retained
          .get(epicId)
          ?.some((item) => item.handle === source && item.keepsBodyCarrySource)
      )
        return;
      const room = this.ensureBodyProgress(epicId, artifactId, userId);
      if (room === null) continue;
      const knownSource = room.carrySources.has(source);
      room.carrySources.add(source);
      room.driver.repoint(
        this.bodyProgressDestination(epicId, artifactId, room, successor),
      );
      this.updateBodyProgress(epicId, artifactId, room);
      // Qualification freezes source membership before reading the seed.
      room.driver.notify(knownSource ? "capture" : "proof");
    }
  }

  private releaseCoveredBodyCustody(
    source: OpenEpicStoreHandle,
    outstanding: ReadonlySet<string>,
    excluded: ReadonlySet<string>,
  ): void {
    const { epicId } = source;
    for (const [artifactId, room] of this.bodyProgress.get(epicId) ?? []) {
      if (
        !outstanding.has(artifactId) &&
        room.heldBody?.source !== source &&
        !excluded.has(artifactId) &&
        room.carrySources.delete(source)
      ) {
        this.updateBodyProgress(epicId, artifactId, room);
        if (this.bodyProgress.get(epicId)?.get(artifactId) === room)
          room.driver.notify("proof");
      }
    }
  }

  /**
   * Release one outgoing replica after the current successor has covered its
   * carry. The caller checks the individual body generations immediately
   * before calling. Another swap or explicit discard invalidates this release.
   */
  retireCoveredBodyCarrySource(
    source: OpenEpicStoreHandle,
    successor: OpenEpicStoreHandle,
  ): boolean {
    const epicId = source.epicId;
    return this.sessions.transact(() => {
      if (
        this.peek(epicId) !== successor ||
        Array.from(this.bodyProgress.get(epicId)?.values() ?? []).some(
          (room) =>
            room.heldBody?.source === source || room.carrySources.has(source),
        )
      ) {
        return false;
      }
      const bucket = this.retained.get(epicId);
      if (bucket === undefined) return false;
      const index = bucket.findIndex(
        (buffer) => buffer.handle === source && buffer.keepsBodyCarrySource,
      );
      if (index === -1) return false;

      bucket.splice(index, 1);
      this.retainedCount -= 1;
      if (bucket.length === 0) {
        this.retained.delete(epicId);
        setRetainedUnsyncedEdits(successor, this.bodyProgress.has(epicId));
      }
      const binding = source.getBodyWriteBinding?.();
      if (binding !== undefined) this.discardBodyCoverage(epicId, binding);
      this.disposeHandle(source);
      this.sessions.notify();
      return true;
    });
  }

  private warnOnceIfRetentionGrowthLooksWrong(): void {
    if (this.retainedCount <= RETAINED_UNSYNCED_SOFT_CAP) return;
    if (this.retainedSoftCapLogged) return;
    this.retainedSoftCapLogged = true;
    // Logged, never enforced. Dropping one of these would destroy unsynced
    // edits the user was never offered a decision about, which is the defect
    // the retention exists to fix.
    appLogger.error(
      "[open-epic-session-registry] retained unsynced buffers above soft cap",
      {
        retainedCount: this.retainedCount,
        softCap: RETAINED_UNSYNCED_SOFT_CAP,
      },
      new Error("retained unsynced buffers above soft cap"),
    );
  }

  private disposeRetainedForEpic(epicId: string): void {
    // Bumped BEFORE the early return: a merge can be in flight for an epic
    // whose bucket is momentarily absent, and that source is exactly the one
    // this fence is for. Returning without bumping would let it re-append
    // after the discard.
    this.epicDisposalGeneration.set(
      epicId,
      (this.epicDisposalGeneration.get(epicId) ?? 0) + 1,
    );
    for (const [artifactId, room] of this.bodyProgress.get(epicId) ?? []) {
      const held = room.heldBody;
      room.heldBody = null;
      room.carrySources.clear();
      this.updateBodyProgress(epicId, artifactId, room);
      held?.release();
    }
    const bucket = this.retained.get(epicId);
    if (bucket === undefined) return;
    this.retained.delete(epicId);
    this.retainedCount -= bucket.length;
    const live = this.peek(epicId);
    if (live !== null)
      setRetainedUnsyncedEdits(live, this.bodyProgress.has(epicId));
    for (const buffer of bucket) {
      this.disposeHandle(buffer.handle);
    }
  }

  private createSession(
    epicId: string,
    handle: OpenEpicStoreHandle,
    retainsOutgoingHandle: boolean,
  ): EpicRegistrySession {
    // Publish the verdict before a replacement becomes discoverable. The
    // outgoing handle is detached inside the same registry transaction.
    setRetainedUnsyncedEdits(
      handle,
      retainsOutgoingHandle ||
        this.retained.has(epicId) ||
        this.bodyProgress.has(epicId),
    );
    const session: EpicRegistrySession = {
      epicId,
      handle,
      unknownActivitySinceMs:
        epicCapUnknownReason(epicId, handle.hostId) === null
          ? null
          : this.environment.clock.monotonicNow(),
      unsubscribe: null,
      unsubscribeActivity: null,
      lastEligibilityKey: eligibilityKeyFor(epicId, handle),
      pendingRetention: null,
      poolRecoverySuccessor: null,
      pendingPark: false,
    };
    let heldBodiesUnplaceable = false;
    const handleEligibilityChange = (): void => {
      if (!heldBodiesUnplaceable && handle.userId !== null) {
        const { accessLost, epicDeleted } = handle.store.getState();
        // Words kept for a task that is gone, or no longer this account's,
        // can never be placed.
        if (accessLost || epicDeleted !== null) {
          heldBodiesUnplaceable = true;
          this.heldBodyJournal?.releaseEpic(handle.userId, epicId);
        }
      }
      const previousUnknownSinceMs = session.unknownActivitySinceMs;
      const unknownReason = epicCapUnknownReason(epicId, handle.hostId);
      if (unknownReason === null) {
        // A fresh covering answer ends the episode, even if it reports a turn.
        session.unknownActivitySinceMs = null;
      } else if (session.unknownActivitySinceMs === null) {
        session.unknownActivitySinceMs = this.environment.clock.monotonicNow();
      }
      const nextKey = eligibilityKeyFor(epicId, handle);
      if (
        nextKey === session.lastEligibilityKey &&
        previousUnknownSinceMs === session.unknownActivitySinceMs
      )
        return;
      session.lastEligibilityKey = nextKey;
      this.sessions.transact(() => {
        this.sessions.pruneWarm();
        this.sessions.notify();
      });
    };
    // Subscribe to the underlying store so prune-relevant changes trigger a
    // registry-level emit. Per-keystroke `projection.revision` bumps fire
    // the subscription too; gate on an "eligibility key" so the
    // steady-typing hot path doesn't re-run the MRU prune walk or re-emit
    // the unsynced-edits snapshot to every React subscriber per character.
    // Test fakes don't always hand back a full zustand store, so guard on
    // the method existing before calling.
    const maybeSubscribe = handle.store.subscribe;
    session.unsubscribe =
      typeof maybeSubscribe === "function"
        ? maybeSubscribe.call(handle.store, handleEligibilityChange)
        : null;
    // Agent activity is no longer carried by this epic's own awareness, so the
    // guard re-evaluates off the per-user room instead. Same contract as
    // before: an epic whose agents just started working must stop being
    // prunable without waiting for an unrelated store write.
    const unsubscribeWorkingSet = subscribeAgentActivity(
      handleEligibilityChange,
    );
    // The plane's HEALTH moves on different fields than its working set (a
    // re-open with an empty union keeps the same empty map), and the cap
    // reads both, so both must wake the eligibility check.
    const unsubscribePlaneHealth = subscribeAgentActivityPlaneHealth(
      handleEligibilityChange,
    );
    session.unsubscribeActivity = () => {
      unsubscribeWorkingSet();
      unsubscribePlaneHealth();
    };
    return session;
  }

  /**
   * Dispose the live session for an epic.
   *
   * `retainedBuffers` is required, and every caller must state it, because
   * this method has three callers meaning three different things and only one
   * of them is a user decision:
   *
   *   - the tab-close wrappers - the user answered the close confirmation,
   *     which reads the retained buffer too, so the answer covers it
   *     (`"discard"`);
   *   - a denied desktop ownership claim - an involuntary navigate-away when
   *     another window wins, no decision offered (`"keep"`);
   *   - the provider's rebuild arm, which is TWO conditions: a `userId`
   *     change is a security boundary and matches `disposeAll`'s policy
   *     (`"discard"`), while an owner-identity rotation is not
   *     (`"keep"` - see below).
   *
   * A rotation is only ever detected on ONE host, and the retained buffers can
   * belong to others. Destroying them here would delete a buffer for host A
   * because host B rotated - no decision, no log, and strictly more
   * destructive than the cross-identity MERGE `findMergeTarget` refuses three
   * methods up on the grounds that the result has no owner it could honestly
   * flush to.
   *
   * `dirtyLiveHandle` is the identity to RETAIN the live entry under when it
   * holds unsynced edits, or `null` to destroy it with them.
   *
   * It exists because `"keep"` used to mean only "spare the buffers already
   * retained", while the LIVE handle - the one actually holding the user's
   * unsynced edits - was disposed either way. On an involuntary path that is
   * exactly the silent loss the flag's own doc says it prevents: an
   * owner-identity rotation leaves `userId` unchanged, so a dirty session was
   * destroyed with no confirmation and no retention, and the edits were gone.
   *
   * Retention here follows the rule `replaceMounted` already follows for a
   * re-point - never destroy a session holding unsynced edits - and produces
   * the same kind of buffer: transport detached, reachable through the
   * unsynced-edits projection, merged into an existing retention only on
   * positive proof of the same epic, host and owner identity.
   *
   * `null` is a DECISION, not a default, which is why it is a required
   * argument: a caller that has shown the user a decision (`"discard"`), or
   * one whose loss is deliberate, says so at the call site rather than
   * inheriting it. `"discard"` ignores it - the user was asked about these
   * edits.
   */
  release(
    epicId: string,
    retainedBuffers: "discard" | "keep",
    dirtyLiveHandle: RetainedHandleIdentity | null,
  ): void {
    this.releaseWithTransportTrigger(
      epicId,
      retainedBuffers,
      dirtyLiveHandle,
      "tab-close",
    );
  }

  /** Rebuilds the session without mislabelling the teardown as a tab close. */
  releaseForRetryRebuild(
    epicId: string,
    retainedBuffers: "discard" | "keep",
    dirtyLiveHandle: RetainedHandleIdentity | null,
  ): void {
    this.releaseWithTransportTrigger(
      epicId,
      retainedBuffers,
      dirtyLiveHandle,
      "retry-rebuild",
    );
  }

  /** Applies the auth boundary while preserving its close attribution. */
  releaseForSignOut(
    epicId: string,
    retainedBuffers: "discard" | "keep",
    dirtyLiveHandle: RetainedHandleIdentity | null,
  ): void {
    this.releaseWithTransportTrigger(
      epicId,
      retainedBuffers,
      dirtyLiveHandle,
      "sign-out",
    );
  }

  private releaseWithTransportTrigger(
    epicId: string,
    retainedBuffers: "discard" | "keep",
    dirtyLiveHandle: RetainedHandleIdentity | null,
    trigger: EpicSessionTransportCloseTrigger,
  ): void {
    const releaseSession = () => {
      if (retainedBuffers === "discard") {
        // Ordered before the early return: a retention must not outlive the tab
        // that could have acted on it, even if the live entry is already gone.
        this.disposeRetainedForEpic(epicId);
      }
      const entry = this.sessions.peekEntry(epicId);
      if (entry === null) {
        return;
      }
      // Must precede `discard`: `onBeforeDispose` sees only the shared
      // `released` cause. The provider stores the first attribution, so its
      // generic tab-close fallback cannot overwrite this call-site verdict.
      attributeEpicSessionTransportClose(entry.session.handle, trigger);
      const retainsLiveEdits =
        retainedBuffers === "keep" &&
        dirtyLiveHandle !== null &&
        liveHandleHasUnsyncedEdits(entry.session.handle.store.getState());
      entry.session.pendingRetention = retainsLiveEdits
        ? dirtyLiveHandle
        : null;
      this.sessions.discard(epicId, "released");
    };
    const accounts = this.heldBodyAccounts(epicId);
    this.sessions.transact(() => {
      // The next open of this epic restores what is kept on the device again.
      this.heldBodyRestores.delete(epicId);
      this.heldBodyRetakes.delete(epicId);
      if (retainedBuffers === "discard") {
        this.discardEpicBodyProgress(epicId, releaseSession, false);
      } else {
        releaseSession();
      }
      this.sessions.notify();
    });
    // A release is not the person's discard (that deletes the device copy
    // first): what this window owed stays on the device, for whichever window
    // opens the task next, this one included. Work this window still holds in
    // memory (a retained session) keeps its records here, or a later open
    // would place those words twice.
    if (this.bodyProgress.has(epicId) || this.retained.has(epicId)) return;
    for (const userId of accounts)
      this.heldBodyJournal?.handOff(userId, epicId);
  }

  /**
   * Discard every unsynced edit for an epic - live session and retained
   * buffers alike.
   *
   * The action half of "merge for presentation, enumerate for action". The
   * quit sheet shows one row per epic, so Discard is one decision per epic;
   * routing it through `get(epicId)` would drain only the live session and
   * silently skip the retained buffer the row is partly about.
   *
   * Draining a retention disposes it rather than clearing its queue: its store
   * is frozen and it has no transport, so "discard these edits" and "destroy
   * this buffer" are the same operation.
   */
  drainUnsyncedEdits(epicId: string): void {
    this.sessions.transact(() => {
      this.discardEpicBodyProgress(
        epicId,
        () => {
          this.sessions
            .peek(epicId)
            ?.handle.store.getState()
            .discardUnsyncedEdits();
          this.disposeRetainedForEpic(epicId);
        },
        true,
      );
      this.sessions.notify();
    });
  }

  requestFreshSnapshot(epicId: string): void {
    this.sessions.transact(() => {
      const session = this.sessions.peek(epicId);
      if (session === null) return;
      session.handle.requestFreshSnapshot();
      this.sessions.notify();
    });
  }

  disposeAll(): void {
    if (this.disposingBodyProgress) return;
    this.scheduleCapGraceRecheck(null);
    this.sessions.transact(() => {
      this.disposingBodyProgress = true;
      try {
        for (const epicId of this.bodyProgress.keys()) {
          this.repointBodyProgress(epicId, null);
        }
        this.disposeAllSessions();
      } finally {
        this.disposingBodyProgress = false;
      }
      // The device copy outlives the identity; its next open restores it.
      this.heldBodyRestores.clear();
      this.heldBodyRetakes.clear();
      this.heldBodyJournal?.forgetHeld();
    });
  }

  private disposeAllSessions(): void {
    this.sessions.disposeAll();
    this.capExemptionEpisodes.clear();
    this.capExemptionSeenReasons.clear();
    Object.assign(this.capExemptionOccurrences, emptyCapExemptionCounts());
    // Retentions go too. This is the auth lifecycle's hook - sign-out,
    // user-switch, token expiry - and its whole contract is that no prior
    // identity's Y.Doc survives into the next session. A retention that
    // outlived it would be that leak with an unsynced buffer attached, and
    // disposing the live entries alone would not touch it. The owed document
    // edits leave memory here, as a dirty live session's do, and stay on the
    // device for the same account's next open (`heldBodyJournal`).
    for (const bucket of this.retained.values()) {
      for (const buffer of bucket) {
        this.disposeHandle(buffer.handle);
      }
    }
    for (const epicId of this.bodyProgress.keys()) {
      this.discardBodyProgress(epicId);
    }
    this.retained.clear();
    this.retainedCount = 0;
    this.retainedSoftCapLogged = false;
    // Fences every merge currently in flight. Those sources are in neither
    // collection above, so the two loops cannot reach them; without this a
    // late refusal or rejection re-appends a PREVIOUS identity's handle into
    // the registry this method just emptied.
    this.disposalGeneration += 1;
    this.sessions.notify();
  }

  /**
   * The ONE walk over both collections. `getUnsyncedEdits()` and
   * {@link hasUnsyncedEdits} are both projections of it, and nothing else may
   * traverse the entries to answer "does this epic have unsynced work".
   *
   * Two independent traversals is what let the projection and
   * `epicHasUnsyncedEdits` drift apart in the first place - one gained the
   * retained buffer and the other kept answering off the live entry alone,
   * so the quit sheet protected work that tab-close discarded without asking.
   *
   * One row per epic, merged: the row is an offer to discard, discard is one
   * decision per task, so two rows for one epic would be two buttons for one
   * decision - and "live session vs retained buffer" is a fact about session
   * machinery that means nothing to the reader.
   */
  private collectUnsyncedRows(): UnsyncedRow[] {
    const out: UnsyncedRow[] = [];
    const seen = new Set<string>();
    for (const session of this.sessions.list()) {
      const state = session.handle.store.getState();
      const liveIsDirty = liveHandleHasUnsyncedEdits(state);
      const retainedBucket = this.retained.get(session.epicId) ?? [];
      const retainedQueueSize = sumRetainedQueueSize(retainedBucket);
      const bodyIsDirty = this.bodyProgress.has(session.epicId);
      const pendingWriteCount = countPendingWriteCommands(state);
      seen.add(session.epicId);
      // The row's EXISTENCE condition, not just its content: a clean live
      // session beside a dirty retained buffer must still produce a row.
      // Skipping on the live entry alone is exactly the state a re-point
      // leaves behind - new session established and clean, retained buffer
      // holding everything unsynced - so the first moment this matters is the
      // first moment F10 does.
      if (
        !bodyIsDirty &&
        !liveIsDirty &&
        pendingWriteCount === 0 &&
        retainedBucket.length === 0
      ) {
        continue;
      }
      out.push({
        epicId: session.epicId,
        title: resolveUnsyncedTitle(
          liveTitleCandidates(session.handle, state).concat(
            retainedTitleCandidates(retainedBucket),
          ),
          session.epicId,
        ),
        queueSize:
          state.unsyncedQueueSize + retainedQueueSize + pendingWriteCount,
        isDirty: true,
        workRevision: JSON.stringify([
          liveWorkRevision(state),
          ...retainedBucket.map((buffer) =>
            liveWorkRevision(buffer.handle.store.getState()),
          ),
        ]),
        // Keyed on the RETENTION and on a held body this app cannot read,
        // never on the live session's state: the live half's dirtiness is a
        // different question and must not enter. An epic can hold both at
        // once, and the retained half is destroyed just the same while the
        // live half drains. An unreadable body is held across the same host
        // change and no attempt from this window saves it.
        unsyncable:
          retainedBucket.length > 0 || this.holdsUnreadableBody(session.epicId),
      });
    }
    // Retentions whose live session is gone. Reachable while a tab is open on
    // an epic whose live entry was pruned, and the buffer still holds work.
    for (const [epicId, bucket] of this.retained) {
      if (seen.has(epicId)) continue;
      if (bucket.length === 0) continue;
      seen.add(epicId);
      out.push({
        epicId,
        title: resolveUnsyncedTitle(retainedTitleCandidates(bucket), epicId),
        queueSize: sumRetainedQueueSize(bucket),
        isDirty: true,
        workRevision: JSON.stringify(
          bucket.map((buffer) =>
            liveWorkRevision(buffer.handle.store.getState()),
          ),
        ),
        // This loop IS the retained-only arm, so every row it emits is
        // unsyncable by construction.
        unsyncable: true,
      });
    }
    for (const epicId of this.bodyProgress.keys()) {
      if (seen.has(epicId)) continue;
      out.push({
        epicId,
        title: resolveUnsyncedTitle([], epicId),
        queueSize: 0,
        isDirty: true,
        workRevision: JSON.stringify([
          rendererWorkIdentity,
          this.bodyCutRevisions.get(epicId) ?? 0,
        ]),
        unsyncable: true,
      });
    }
    return out;
  }

  /**
   * True when this epic has unsynced edits anywhere - live session or retained
   * buffer. The predicate behind every tab-close, window-move and
   * discard-confirmation gate.
   */
  hasUnsyncedEdits(epicId: string): boolean {
    // A real projection of the shared walk, not a parallel implementation.
    // This used to do its own entries + retained lookup, which agreed with
    // `collectUnsyncedRows` only by maintenance - and the comment above that
    // method already asserted the enforcement that did not exist. Two
    // independent traversals of this fact is exactly what let the projection
    // and `epicHasUnsyncedEdits` drift apart before, and that drift discarded
    // work without asking.
    //
    // Deliberately NOT routed through `getUnsyncedEdits()`: that memoizes on a
    // cache key built by joining every row's wire fields, which is a LIST
    // identity. A per-epic boolean must not depend on a string
    // that changes when an unrelated epic's title does. The walk is bounded by
    // `maxLive` (5) plus retentions and this is a gate on a user gesture, so it
    // stays unmemoized rather than borrowing an invalidation it does not fit.
    return this.collectUnsyncedRows().some((row) => row.epicId === epicId);
  }

  /**
   * Snapshot of every epic with unsynced edits anywhere - live session or
   * retained buffer.
   * Keyed by epicId; value carries the best-available title (live Y.Doc
   * title, falling back to snapshot-meta epicLight). Empty array means
   * every tab is either fully synced or has no unresolved local dirty state.
   */
  getUnsyncedExitSnapshot(): ReadonlyArray<UnsyncedExitRow> {
    return this.collectUnsyncedRows();
  }

  getUnsyncedEdits(): ReadonlyArray<UnsyncedEditsEntry> {
    // Mapped rather than returned as-is: `UnsyncedRow` is structurally
    // assignable to `UnsyncedEditsEntry`, so handing the walk's rows straight
    // back would put `unsyncable` on the object at RUNTIME and send it over
    // IPC, which is the thing the split exists to prevent.
    const out = this.collectUnsyncedRows().map(toWireEntry);
    // EVERY wire field is in the key. `unsyncable` was missing once: a dirty
    // live session re-pointed into a retained buffer with a clean replacement
    // leaves `queueSize` / `isDirty` / `title` unchanged while `unsyncable`
    // flips to true, so the memo kept serving the row as syncable - to the
    // lifecycle push AND to the fresh cross-window snapshot - and an app-update
    // install could restart Desktop past the discard confirmation and destroy
    // the retained document.
    // JSON.stringify, not a hand-joined delimiter: `title` is user-controlled
    // (an Epic's name), so a `:`/`|`-joined template lets a crafted title
    // collide two distinct row lists onto the same string and serve one a
    // stale cached array. JSON.stringify escapes every field it serializes,
    // so two DIFFERENT row lists can never produce the same key.
    const cacheKey = JSON.stringify(out);
    if (cacheKey === this.cachedKey) {
      return this.cachedUnsynced;
    }
    this.cachedKey = cacheKey;
    this.cachedUnsynced = out;
    return out;
  }

  /**
   * The rows holding work that can NEVER reach a server, newest walk each call.
   *
   * A DURABILITY question, not a presentation one - which is why it exists
   * beside a projection that deliberately merges live and retained into one
   * row. That merge is right for the unsynced sheet: the row is an offer to
   * discard, and "live session vs retained buffer" means nothing to the reader.
   * This asks something the reader never has to: can this work still be saved
   * at all, and may we therefore destroy it without asking?
   *
   * It answers off the RETENTION, and off a held body this app version cannot
   * read (see `UnsyncedEditsEntry.unsyncable`). A dirty live session on a dead host
   * still holds a transport and resumes when the host returns; a retained
   * buffer had `detachTransport()` called on it and there is no local
   * persistence anywhere for an epic `Y.Doc`, so the transport was its only
   * route. An epic can hold both at once, and callers must not read this as
   * "and nothing else is dirty" - the live half draining does not save the
   * retained half.
   *
   * Returns wire-shaped entries so a caller can name the affected epics
   * without `unsyncable` escaping onto a type that crosses IPC.
   */
  unsyncableWork(): ReadonlyArray<UnsyncedEditsEntry> {
    return this.collectUnsyncedRows()
      .filter((row) => row.unsyncable)
      .map(toWireEntry);
  }

  subscribe(listener: () => void): () => void {
    return this.sessions.subscribe(listener);
  }

  /**
   * Evict least-recently-used clean and inactive entries until size <= maxLive.
   * If every entry above the cap is dirty or active, we stop (soft cap) - the
   * next time a dirty entry flushes or an active entry goes idle, subsequent
   * `prune()` calls will finish the job.
   */
  prune(): void {
    this.sessions.pruneWarm();
  }
}

function unsubscribeSession(session: EpicRegistrySession): void {
  if (session.unsubscribe !== null) session.unsubscribe();
  if (session.unsubscribeActivity !== null) session.unsubscribeActivity();
  session.unsubscribe = null;
  session.unsubscribeActivity = null;
}

/**
 * Strict parking guard: a recorded agent turn keeps the epic in use.
 *
 * Reads the host-selected activity view rather than the epic's own
 * collaboration awareness. Parking keeps this conservative reading, including
 * a retained turn row while the activity plane reconnects. Cap eviction uses
 * `agentActivityPlaneReportsEpicTurn` so an unattested row is unknown and can
 * expire under its separately approved grace.
 *
 * `turn`, not `working`. `working` also lists an agent whose only live work is
 * background-only - a running shell, a monitor, a scheduled wake - and that
 * can stay true for as long as a dev server runs, which pinned an otherwise
 * idle epic resident past the cap and made it unparkable for hours. Releasing
 * this renderer's session stops none of that work on the host, and nothing
 * the session holds is lost by it (`holdsNothingToLose` is the gate for
 * that), so only an in-progress turn is a reason to keep it. An agent the host
 * never classified counts as a turn there, so this cannot read an
 * unclassified agent as idle.
 */
function hasActiveAgentWork(epicId: string): boolean {
  return getEpicAgentActivity(epicId).turn.size > 0;
}

/**
 * First candidate that resolves to something real, live sources before
 * retained, `epicId` only when nothing does.
 *
 * Live-first is a preference, NOT a precedence: a freshly re-pointed session
 * has neither a populated Y.Doc title nor snapshot meta yet, so preferring the
 * live entry unconditionally would put a bare epic UUID in the quit sheet -
 * the one surface whose whole job is letting someone recognise the work they
 * are about to lose - while the retained buffer holds the real name. Falling
 * through on empty also removes a re-emit, since `title` is in the cache key.
 */
function resolveUnsyncedTitle(
  candidates: readonly string[],
  epicId: string,
): string {
  return candidates.find((candidate) => candidate.length > 0) ?? epicId;
}

function liveTitleCandidates(
  handle: OpenEpicStoreHandle,
  state: OpenEpicState,
): string[] {
  return [readLiveTitle(handle), state.snapshotMeta?.epicLight?.title ?? ""];
}

function retainedTitleCandidates(
  bucket: readonly RetainedUnsyncedBuffer[],
): string[] {
  return bucket.flatMap((buffer) => [
    readLiveTitle(buffer.handle),
    buffer.handle.store.getState().snapshotMeta?.epicLight?.title ?? "",
  ]);
}

function sumRetainedQueueSize(
  bucket: readonly RetainedUnsyncedBuffer[],
): number {
  return bucket.reduce((total, buffer) => total + buffer.queueSize, 0);
}

function readLiveTitle(handle: OpenEpicStoreHandle): string {
  // The PROJECTION, not the doc. `projectEpicHeader` performs the identical
  // read - `getEpicMap(doc)`, `readMaybeString(epic, "title")`, which is
  // `typeof value === "string" ? value : ""` - so this is the same value by
  // the same rule, one layer up.
  //
  // The `try`/`catch` that used to wrap this is gone with the doc access: it
  // existed because `getMap` throws on a DESTROYED `Y.Doc`, and reading a
  // projected slice cannot. Keeping it would have been a guard against a
  // failure mode this line no longer has.
  // Guarded, and the guard is the POINT rather than defensiveness. The doc read
  // this replaced was total over any handle - `readMaybeString` answers `""`
  // for a missing key, and `getMap("epic")` creates the map if absent - so it
  // never depended on a complete projection. Three provider fixtures build a
  // partial `OpenEpicState` with no `epic` slice, and an unguarded read threw
  // on them: the VALUE substitution was exact, the TOTALITY was not.
  const state: Partial<OpenEpicState> = handle.store.getState();
  const epic = state.epic;
  return typeof epic?.title === "string" ? epic.title : "";
}

/**
 * React-side hook that returns the current aggregated unsynced-edits map
 * from a registry. The snapshot reference is cached - if nothing has
 * changed (same entries and queue sizes), the prior reference is returned
 * so consumers subscribed via `useSyncExternalStore` do not re-render.
 */
export function useRegistryUnsyncedEdits(
  registry: OpenEpicSessionRegistry,
): ReadonlyArray<UnsyncedEditsEntry> {
  return useSyncExternalStore(
    (listener) => registry.subscribe(listener),
    () => registry.getUnsyncedEdits(),
    () => EMPTY_UNSYNCED,
  );
}

const EMPTY_UNSYNCED: ReadonlyArray<UnsyncedEditsEntry> = [];
