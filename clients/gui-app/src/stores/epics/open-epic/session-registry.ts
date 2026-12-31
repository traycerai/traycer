import {
  HELD_BODY_LATE_PLACING_MS,
  HELD_BODY_LEAST_WAIT_MS,
  HELD_BODY_RESTORE_HOLD_MS,
} from "./held-body-restore-hold";
import type { ArtifactRecord } from "./artifact-record";
import { OwedBodyWork } from "./runtime/worker/owed-body-work";
import { OwnBodyEdits } from "./runtime/worker/own-body-edits";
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
  ClaimedBody,
} from "@/lib/persist/held-body-journal";
import { useAuthStore } from "@/stores/auth/auth-store";
import type {
  AdoptedCommand,
  CommandRecord,
} from "@traycer-clients/shared/replica-runtime";
import {
  epicWriteCommandOwesWork,
  type EpicWriteCommandIntent,
} from "./runtime/epic-write-command";
import {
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

export interface PoolReplacementWrite {
  readonly command: AdoptedCommand<EpicWriteCommandIntent>;
  readonly dispatch: PoolReplacementWriteEvidence["dispatch"];
  readonly baseline: PoolReplacementWriteEvidence["baseline"];
  /**
   * See `PoolReplacementWriteEvidence.ended`. An ended write keeps its waiter
   * here: only what its end tells the writes behind it moves.
   */
  readonly ended: PoolReplacementWriteEvidence["ended"];
  /** See `PoolReplacementWriteEvidence.confirmed`. */
  readonly confirmed: PoolReplacementWriteEvidence["confirmed"];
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
  // Each write the fence listed, from its evidence: the person may have
  // dismissed one that ended since.
  for (const entry of evidence) {
    const { commandId } = entry.command;
    preparing.delete(commandId);
    writes.push({
      ...entry,
      command: commands.get(commandId) ?? entry.command,
    });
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
      ended: null,
      confirmed: [],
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
}

/** Claims outlive the session that first observes them. */
interface HeldBodyRestoreState {
  readonly userId: string;
  readonly pending: Set<HeldBodyClaim>;
  read: {
    readonly gate: Promise<void>;
    failed: boolean;
  } | null;
  again: boolean;
}

/**
 * Edits of one body that an earlier run kept. What they may still keep the
 * body closed to typing is counted here and not per session, so sessions that
 * replace each other cannot close it again and again.
 */
interface HeldBodyClaim {
  readonly body: ClaimedBody;
  /** What is left for waiting on the server with the body closed. */
  waitingMs: number;
  /** What is left for putting the edits in after a late answer. */
  placingMs: number;
  /** The next install follows a late answer. */
  answered: boolean;
  /** When the install that runs now ends unplaced. */
  deadline: number | null;
  deferred: boolean;
  handle: OpenEpicStoreHandle | null;
  stop: () => void;
}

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

function liveUnsyncedWork(handle: OpenEpicStoreHandle | null) {
  if (!handle) return { dirty: false, queueSize: 0 };
  const state = handle.store.getState();
  const pending = state.writeCommands.filter(
    (command) => command.state === "pending",
  ).length;
  return {
    dirty: liveHandleHasUnsyncedEdits(state) || pending > 0,
    queueSize: state.unsyncedQueueSize + pending,
  };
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
  return `${holdsNothingToLose(state) ? 1 : 0}:${agentActivityPlaneAnswers() ? 1 : 0}:${agentActivityPlaneCoversHost(handle.hostId) ? 1 : 0}:${agentActivityPlaneReportsEpicTurn(epicId) ? 1 : 0}:${state.isDirty ? 1 : 0}:${state.unsyncedQueueSize}:${state.writeCommands.length}:${JSON.stringify(state.locallyDivergentRoomIds)}:${liveWorkRevision(state)}:${metaTitle}:${liveTitle}`;
}

/**
 * THE cap's data-loss gate: nothing this session holds would be lost by
 * disposing it. `isDirty` is latched on every local doc update before the
 * transport branch runs and clears only when the host's state vector covers
 * the local watermark, so it covers edits queued while offline AND edits sent
 * but never acknowledged; of `writeCommands` it counts only those that still
 * owe something: pending, rejected, superseded or a paged move refused
 * before it reached the host. A refusal remains owed until dismissal.
 * `unsyncedQueueSize` is redundant with `isDirty` but is the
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
    !state.writeCommands.some(epicWriteCommandOwesWork) &&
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
  if (state.writeCommands.some(epicWriteCommandOwesWork))
    return "unflushed-writes";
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
   * Restarting now can lose work. A detached retained buffer has no transport
   * to drain through. An unreadable body needs a compatible seed. An owed
   * paste holds the picture bytes in memory until the host commits them.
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

function liveWorkRevision(state: OpenEpicState): string {
  return JSON.stringify([
    state.ingestFenceIdentity,
    state.localRootEditRevision,
    state.localBodyEditRevision,
    state.writeCommands.flatMap((command) =>
      command.state === "pending" ? [command.commandId] : [],
    ),
  ]);
}

/** A detached handle that still owns work the person may recover or discard. */
interface RetainedUnsyncedBuffer {
  readonly epicId: string;
  /**
   * The construction stamp of the handle that was retained - the host it was
   * built for. An unknown stamp stays unknown.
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
  readonly queueSize: number;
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

export interface HeldArtifactBody {
  readonly artifactId: string;
  readonly source: OpenEpicStoreHandle;
  /**
   * What the held bytes are, from a source that reads its index lane, in
   * order of evidence: the live record their writer was granted on; else the
   * kind a tile showed the body as, the kind the words were typed in; else
   * the source's pin answer. The two first can differ only for a tab opened
   * as one kind whose artifact became another before its writer was
   * granted; the grant is then what the words were written to. It is never
   * the artifact's current state and never authority over it: adoption
   * still needs a current live answer on the destination, of this kind. The
   * source's lane closes with the move, so nothing else says what the bytes
   * are. `null` for a source that reads its projection, read there as now.
   */
  readonly sourceRecord: ArtifactRecord | null;
  readonly binding: WriteBinding | undefined;
  readonly ownsBinding: () => boolean;
  readonly release: () => void;
}

export interface ReplacedHandleDisposition extends RetainedHandleIdentity {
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
 * so the agents list is not empty until the successor hears of each chat.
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

/** A canvas whose edits its peer may still have to answer. The task's own store does not know them. */
export interface CanvasEditsOwner {
  readonly subscribe: (notify: () => void) => () => void;
  /** Its peer has not answered them, so the canvas has to stay. */
  readonly hasUnsentEdits: () => boolean;
  /** Its peer has not even saved them, so closing now would lose them. */
  readonly hasUnsavedEdits: () => boolean;
  readonly discardUnsentEdits: () => void;
}

export class OpenEpicSessionRegistry {
  private readonly environment: RendererRuntimeEnvironment =
    createRendererRuntimeEnvironment();
  private readonly sessions: SessionRegistry<EpicRegistrySession>;
  /** Outstanding writes that hold a session, including uncommitted image bytes. */
  readonly owedWrites = new Map<string, number>();
  /**
   * The epics whose window follows a move away from its computer. The pool's
   * rights can lag right after a move, so its refusal deletes no kept words.
   */
  readonly followedEpics = new Set<string>();
  private readonly canvases = new Map<string, Set<CanvasEditsOwner>>();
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
  /**
   * This window's edits by task, then user and artifact. They outlive the
   * custody record: what was placed on the way to one server is stated on the
   * way back from it.
   */
  private readonly ownBodyEdits = new Map<string, Map<string, OwnBodyEdits>>();
  private readonly bodyCutObservers = new Map<
    OpenEpicStoreHandle,
    { unsubscribe: (() => void) | null }
  >();
  private readonly bodyCutOrigins = new WeakMap<
    RendererBodyCutRef,
    OpenEpicStoreHandle
  >();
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
  /** Body cuts still unstored after a bounded exit-review flush. */
  private readonly stalledBodyCuts = new Set<RendererBodyCutRef>();
  /**
   * Set while cuts are retired for a reason other than a server covering them
   * or the person discarding them (a binding fence, an identity change): their
   * device copy stays.
   */
  private keepsHeldBodiesOnRetire = false;
  private readonly heldBodyRestores = new Map<string, HeldBodyRestoreState>();
  private readonly retained = new Map<string, RetainedUnsyncedBuffer[]>();
  private readonly closing = new Map<string, () => void>();
  private retainedCount: number = 0;
  private retainedSoftCapLogged: boolean = false;
  private nextRetentionSeq: number = 0;
  /** The sign-out or viewer-change boundary. */
  private disposalGeneration: number = 0;

  /** Moves each time `disposeAll` ends the world its caller was reading. */
  getDisposalGeneration(): number {
    return this.disposalGeneration;
  }

  constructor(options: OpenEpicSessionRegistryOptions) {
    this.heldBodyJournal = options.heldBodyJournal ?? null;
    // Another window let a task go with words still owed (a window transfer):
    // the window that has it open now takes them.
    this.heldBodyJournal?.observe({
      writerReleased: (account, epic) =>
        this.sessions.transact(() => this.retakeHeldBodies(account, epic)),
      stored: () => {
        this.clearStoredStalledBodyCuts();
        this.sessions.notify();
      },
      faulted: () => this.sessions.notify(),
      cleared: () => {
        this.stalledBodyCuts.clear();
        for (const state of this.heldBodyRestores.values()) {
          for (const claim of state.pending) claim.stop();
          state.pending.clear();
        }
        this.sessions.notify();
      },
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
          this.unsentCanvases(session.epicId).length === 0 &&
          holdsNothingToLose(session.handle.store.getState()),
        onBeforeDispose: (session, cause) => {
          this.closing.get(session.epicId)?.();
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

  changeOwedWriteCount(epicId: string, delta: 1 | -1): void {
    const count = (this.owedWrites.get(epicId) ?? 0) + delta;
    if (count > 0) this.owedWrites.set(epicId, count);
    else this.owedWrites.delete(epicId);
    this.sessions.notify();
  }

  /** Keep the canvas registered while its peer still owes an answer. */
  holdCanvasEdits(epicId: string, canvas: CanvasEditsOwner): () => void {
    const canvases = this.canvases.get(epicId) ?? new Set<CanvasEditsOwner>();
    this.canvases.set(epicId, canvases.add(canvas));
    let unsent = canvas.hasUnsentEdits();
    let unsaved = canvas.hasUnsavedEdits();
    const unsubscribe = canvas.subscribe(() => {
      const wasUnsent = unsent;
      const wasUnsaved = unsaved;
      unsent = canvas.hasUnsentEdits();
      unsaved = canvas.hasUnsavedEdits();
      if (unsent !== wasUnsent || unsaved !== wasUnsaved)
        this.sessions.notify();
    });
    return () => {
      unsubscribe();
      if (!canvases.delete(canvas)) return;
      if (canvases.size === 0) this.canvases.delete(epicId);
      if (unsent) this.sessions.notify();
    };
  }

  private unsentCanvases(epicId: string): readonly CanvasEditsOwner[] {
    return [...(this.canvases.get(epicId) ?? [])].filter((canvas) =>
      canvas.hasUnsentEdits(),
    );
  }

  /** The canvases to ask about: a computer that saved an edit sends it on by itself. */
  private unsavedCanvases(epicId: string): readonly CanvasEditsOwner[] {
    return this.unsentCanvases(epicId).filter((canvas) =>
      canvas.hasUnsavedEdits(),
    );
  }

  /** A write that no session of the task's own store holds. */
  private owesWork(epicId: string, forExit: boolean): boolean {
    return (
      this.unsavedCanvases(epicId).length > 0 ||
      (forExit && this.owedWrites.has(epicId))
    );
  }

  discardCanvasEdits(epicId: string): void {
    for (const canvas of this.unsentCanvases(epicId))
      canvas.discardUnsentEdits();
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

  /** Whether edits kept on the device still wait to be put back in this body. */
  hasWaitingHeldEdits(epicId: string, artifactId: string): boolean {
    for (const claim of this.heldBodyRestores.get(epicId)?.pending ?? []) {
      if (claim.body.artifactId === artifactId) return true;
    }
    return false;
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

  private ownBodyEditsOf(
    epicId: string,
    artifactId: string,
    userId: string,
  ): OwnBodyEdits {
    const key = JSON.stringify([userId, artifactId]);
    const ofTask =
      this.ownBodyEdits.get(epicId) ?? new Map<string, OwnBodyEdits>();
    const own = ofTask.get(key) ?? new OwnBodyEdits();
    ofTask.set(key, own);
    this.ownBodyEdits.set(epicId, ofTask);
    return own;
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
        this.stalledBodyCuts.delete(covered);
        if (!this.disposingBodyProgress) {
          if (this.keepsHeldBodiesOnRetire) {
            this.heldBodyJournal?.abandonCut(covered);
          } else {
            this.heldBodyJournal?.release(covered);
          }
        }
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
      work:
        coveredWork ??
        OwedBodyWork.on(this.ownBodyEditsOf(epicId, artifactId, userId)),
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
    this.bodyCutOrigins.set(cut, handle);
    room.driver.add(cut);
    if (this.heldBodyJournal !== null) {
      this.heldBodyJournal.hold(userId, epicId, cut);
      room.work.follow(cut, this.heldBodyJournal.placements(cut));
    }
    this.updateBodyProgress(epicId, artifactId, room);
    room.driver.repoint(
      this.bodyProgressDestination(epicId, artifactId, room, live),
    );
  }

  /** Bounded: a device that does not answer does not keep edits from arriving. */
  private notePlacing(
    { epicId, userId }: OpenEpicStoreHandle,
    artifactId: string,
    docGuid: string,
    waitMs: number,
  ): Promise<void> | null {
    if (userId === null || this.isBodyProgressFenced(epicId)) return null;
    const noted = this.heldBodyJournal?.beginPlacing(
      userId,
      { epicId, artifactId },
      docGuid,
    );
    if (!noted) return null;
    const { promise, resolve } = Promise.withResolvers<void>();
    const bound = this.environment.scheduler.schedule(waitMs, () => {
      this.heldBodyJournal?.distrustPlaces(userId, epicId);
      resolve();
    });
    void noted.finally(() => {
      bound.cancel();
      resolve();
    });
    return promise;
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
    handle.bindPlacingNotes?.((artifactId, docGuid, waitMs) =>
      this.notePlacing(handle, artifactId, docGuid, waitMs),
    );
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

  private restoreHeldBodies(handle: OpenEpicStoreHandle): void {
    const { epicId, userId } = handle;
    if (!this.heldBodyJournal || !userId || !handle.restoreHeldBodyEdits)
      return;
    handle.onHeldBodyReopen?.((artifactId) => {
      const state = this.heldBodyRestores.get(epicId);
      if (state?.userId !== userId) return;
      for (const claim of state.pending) {
        if (claim.body.artifactId !== artifactId || !claim.deferred) continue;
        // This session still asks which of the claim's edits arrived.
        if (claim.handle === handle) continue;
        claim.deferred = false;
        this.installClaim(state, claim, handle);
      }
    });
    const current = this.heldBodyRestores.get(epicId);
    if (current?.userId === userId) {
      for (const claim of current.pending)
        this.installClaim(current, claim, handle);
      if (current.read?.failed) this.readHeldBodies(handle, current, true);
      else if (current.read) handle.holdBodyInstallsUntil?.(current.read.gate);
      return;
    }
    const state: HeldBodyRestoreState = {
      userId,
      pending: new Set(),
      read: null,
      again: false,
    };
    this.heldBodyRestores.set(epicId, state);
    this.readHeldBodies(handle, state, true);
  }

  private retakeHeldBodies(userId: string, epicId: string): void {
    const handle = this.peek(epicId);
    const state = this.heldBodyRestores.get(epicId);
    if (state?.userId !== userId || handle?.userId !== userId) return;
    if (state.read && !state.read.failed) state.again = true;
    else this.readHeldBodies(handle, state, false);
  }

  private readHeldBodies(
    handle: OpenEpicStoreHandle,
    state: HeldBodyRestoreState,
    opening: boolean,
  ): void {
    const journal = this.heldBodyJournal;
    if (!journal) return;
    const { epicId } = handle;
    const gate = Promise.withResolvers<void>();
    const read = { gate: gate.promise, failed: false };
    const deadline = opening
      ? this.environment.clock.monotonicNow() + HELD_BODY_RESTORE_HOLD_MS
      : null;
    let expired = false;
    const bound = this.environment.scheduler.schedule(
      HELD_BODY_RESTORE_HOLD_MS,
      () => {
        expired = true;
        gate.resolve();
      },
    );
    if (opening) handle.holdBodyInstallsUntil?.(gate.promise);
    state.read = read;
    void journal
      .take(state.userId, epicId)
      .then((bodies) => {
        if (!bodies.length) return;
        const live = this.peek(epicId);
        if (
          !live ||
          this.heldBodyRestores.get(epicId) !== state ||
          live.userId !== state.userId ||
          this.isBodyProgressFenced(epicId)
        ) {
          for (const body of bodies) journal.abandon(body);
          journal.closeTask(state.userId, epicId, true);
          return;
        }
        const waitingMs =
          expired || deadline === null
            ? HELD_BODY_RESTORE_HOLD_MS
            : Math.max(0, deadline - this.environment.clock.monotonicNow());
        for (const body of bodies) {
          const claim: HeldBodyClaim = {
            body,
            waitingMs,
            placingMs: HELD_BODY_LATE_PLACING_MS,
            answered: false,
            deadline: null,
            deferred: false,
            handle: null,
            stop: () => undefined,
          };
          state.pending.add(claim);
          this.installClaim(state, claim, live);
        }
        this.sessions.notify();
      })
      .catch((cause: unknown) => {
        read.failed = true;
        appLogger.warn(
          "[open-epic-session-registry] kept edits could not be read",
          { epicId, error: describeLogError(cause) },
        );
      })
      .finally(() => {
        bound.cancel();
        gate.resolve();
        if (!read.failed && state.read === read) state.read = null;
        if (state.again && this.heldBodyRestores.get(epicId) === state) {
          state.again = false;
          state.read = null;
          this.retakeHeldBodies(state.userId, epicId);
        }
        this.sessions.notify();
      });
  }

  private installClaim(
    state: HeldBodyRestoreState,
    claim: HeldBodyClaim,
    live: OpenEpicStoreHandle,
  ): void {
    const journal = this.heldBodyJournal;
    if (!journal || claim.deferred || claim.handle === live) return;
    claim.stop();
    claim.handle = live;
    const { answered, waitingMs, placingMs } = claim;
    // The answer was this session's: one that replaces it asks again.
    claim.answered = false;
    if (!answered && waitingMs < HELD_BODY_LEAST_WAIT_MS) {
      claim.deferred = true;
      this.installClaimLate(state, claim, live, "not-asked");
      return;
    }
    const { artifactId, edits } = claim.body;
    const install = () => {
      const now = this.environment.clock.monotonicNow();
      let deadline = now + (answered ? placingMs : waitingMs);
      for (const other of state.pending)
        if (
          other.handle === live &&
          other.body.artifactId === artifactId &&
          other.deadline !== null
        )
          deadline = Math.min(deadline, other.deadline);
      const limitMs = Math.max(0, Math.round(deadline - now));
      const restored = live.restoreHeldBodyEdits?.(artifactId, edits, limitMs);
      if (!restored) return;
      claim.deadline = deadline;
      let active = true;
      const bound = this.environment.scheduler.schedule(limitMs, () => {
        claim.stop();
        if (answered) claim.placingMs = 0;
        else claim.waitingMs = 0;
        // No document came to place them in: they are placed when it does.
        // Nothing was closed to typing meanwhile, so this used no time.
        const waiting = restored.waitForDocument(() => {
          if (this.peek(live.epicId) !== live) return;
          claim.handle = null;
          this.installClaim(state, claim, live);
        });
        if (waiting !== null) {
          claim.waitingMs = waitingMs;
          claim.placingMs = placingMs;
          claim.stop = waiting;
          return;
        }
        claim.deferred = true;
        this.installClaimLate(state, claim, live, "asked");
      });
      claim.stop = () => {
        active = false;
        bound.cancel();
        const used = this.environment.clock.monotonicNow() - now;
        if (answered) claim.placingMs = Math.max(0, claim.placingMs - used);
        else claim.waitingMs = Math.max(0, claim.waitingMs - used);
        claim.deadline = null;
        this.withdrawHeldBodyEdits(live.epicId, artifactId, restored.cuts);
      };
      void restored.placed.then((placed) => {
        if (!active) return;
        bound.cancel();
        if (placed) {
          state.pending.delete(claim);
          journal.settle(edits, restored.cuts);
          this.sessions.notify();
        } else {
          claim.stop();
          claim.stop = () => undefined;
          // Unplaced, the claim is open to any editor again, for what is left
          // of its time.
          claim.handle = null;
          const next = this.peek(live.epicId);
          if (next && next !== live && next.userId === state.userId)
            this.installClaim(state, claim, next);
        }
      });
    };
    const pause = live.waitForBodyInput?.(artifactId, install);
    if (pause) claim.stop = pause;
    else install();
  }

  /**
   * The body opens without the claim's edits because the server had not said
   * in time which of them arrived. They are placed in it when it has. Once the
   * time for that is used up too, they stay on the device.
   */
  private installClaimLate(
    state: HeldBodyRestoreState,
    claim: HeldBodyClaim,
    live: OpenEpicStoreHandle,
    session: "asked" | "not-asked",
  ): void {
    if (claim.placingMs <= 0) {
      claim.stop = () => undefined;
      claim.handle = null;
      return;
    }
    let active = true;
    claim.stop = () => {
      active = false;
    };
    const { artifactId, edits } = claim.body;
    const asked =
      live.readLateBodyRecords?.(artifactId, edits, session) ??
      Promise.resolve(false);
    void asked.then((ready) => {
      if (!active) return;
      claim.handle = null;
      if (!ready || this.peek(live.epicId) !== live) return;
      claim.deferred = false;
      claim.answered = true;
      this.installClaim(state, claim, live);
    });
  }

  private closeHeldBodies(epicId: string): void {
    const state = this.heldBodyRestores.get(epicId);
    this.heldBodyRestores.delete(epicId);
    if (!state) return;
    this.giveBackClaims(state);
    this.heldBodyJournal?.closeTask(state.userId, epicId, true);
    this.sessions.notify();
  }

  /** Leaves the edits not placed yet to the device copy, for the next take. */
  private giveBackClaims(state: HeldBodyRestoreState): void {
    for (const claim of state.pending) {
      claim.stop();
      this.heldBodyJournal?.abandon(claim.body);
    }
    state.pending.clear();
  }

  discardHeldBodies(epicId: string): void {
    for (const userId of this.heldBodyAccounts(epicId))
      this.heldBodyJournal?.releaseEpic(userId, epicId);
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

  private discardEpicBodyProgress(
    epicId: string,
    fenceHandles: () => void,
  ): void {
    if (this.isBodyProgressFenced(epicId)) return;
    this.bodyProgressFences.add(epicId);
    const keeping = this.keepsHeldBodiesOnRetire;
    this.keepsHeldBodiesOnRetire = true;
    try {
      this.repointBodyProgress(epicId, null);
      fenceHandles();
      this.discardBodyProgress(epicId);
    } finally {
      this.keepsHeldBodiesOnRetire = keeping;
      this.bodyProgressFences.delete(epicId);
    }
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
      this.unsentCanvases(epicId).length === 0 &&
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
      if (this.unsentCanvases(entry.key).length > 0) continue;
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
      this.closing.get(epicId)?.();
      this.retireIfDead(epicId);
      const handle = this.sessions.acquire(epicId, EPIC_SESSION_SCOPE, () =>
        this.createSession(epicId, factory(epicId), false),
      ).handle;
      const fresh = !this.bodyCutObservers.has(handle);
      this.observeBodyProgress(handle);
      if (fresh) this.startBodyCarryDiscovery(handle);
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
   * worker that is no longer answering. `replaceMounted` needs a successor, and this path has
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
    this.sessions.discard(epicId, "released");
  }

  /**
   * Give body edits a grace period before detaching. Commands live only on
   * the original handle, so keep that handle warm until they settle or the
   * person dismisses their failure. Closing never initiates a retry.
   */
  releaseAfterTabClose(
    epicId: string,
    identity: RetainedHandleIdentity | null,
    mounted: boolean,
  ): void {
    // A second tab may close before acquiring its own handle. Preserve the
    // first close's timer and retention identity in that case.
    if (this.closing.has(epicId)) return;
    const handle = this.peek(epicId);
    if (
      handle === null ||
      identity === null ||
      holdsNothingToLose(handle.store.getState())
    ) {
      this.release(epicId, "keep", identity);
      return;
    }
    if (mounted) this.releaseMounted(epicId);
    const entry = this.sessions.peekEntry(epicId);
    if (entry?.session.handle !== handle || entry.demand > 0) return;

    let graceExpired = false;
    const canRelease = () => {
      const state = handle.store.getState();
      return graceExpired
        ? !state.writeCommands.some(epicWriteCommandOwesWork)
        : holdsNothingToLose(state);
    };
    const finish = () => {
      if (this.closing.get(epicId) !== cancel || !canRelease()) return;
      cancel();
      const current = this.sessions.peekEntry(epicId);
      if (current?.session.handle === handle && current.demand === 0)
        this.release(epicId, "keep", {
          ...identity,
          keepsBodyCarrySource: true,
        });
    };
    const timer = window.setTimeout(() => {
      graceExpired = true;
      finish();
    }, 30_000);
    const unsubscribe = handle.store.subscribe(() => {
      if (canRelease()) queueMicrotask(finish);
    });
    const cancel = () => {
      window.clearTimeout(timer);
      unsubscribe();
      this.closing.delete(epicId);
    };
    this.closing.set(epicId, cancel);
    finish();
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
    if (this.unsentCanvases(epicId).length > 0) return false;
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
      liveHandleHasUnsyncedEdits(handle.store.getState())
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
      // An outgoing dirty handle stays available until its work is covered
      // or explicitly discarded.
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
    this.appendRetainedBuffer(session, identity, queueSize);
  }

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
    const heldEligibility = {
      unplaceable: false,
      previousAccessLost: handle.store.getState().accessLost,
    };
    const handleEligibilityChange = (): void => {
      this.reconcileHeldBodyEligibility(epicId, handle, heldEligibility);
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
   *   - ordinary tab closure keeps outstanding work for the next open;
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
        this.discardCanvasEdits(epicId);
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
      this.closeHeldBodies(epicId);
      if (retainedBuffers === "discard") {
        this.discardEpicBodyProgress(epicId, releaseSession);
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
    this.ownBodyEdits.delete(epicId);
    for (const userId of accounts)
      this.heldBodyJournal?.closeTask(userId, epicId, false);
  }

  /**
   * Words kept for a deleted task, or a task denied by the person-scoped pool
   * session, can never be placed. Computer-side access loss keeps the device
   * copy intact until a person-scoped denial confirms removal. `true` once the
   * task is such a one.
   */
  private dropUnplaceableHeldBodies(
    epicId: string,
    handle: OpenEpicStoreHandle,
  ): boolean {
    const { accessLost, epicDeleted, aheadTakenBack } = handle.store.getState();
    const { userId } = handle;
    const isDeleted = epicDeleted !== null || aheadTakenBack === "deleted";
    const confirmedPoolLoss = accessLost && handle.hostId === POOL_HOST_ID;
    if (userId === null || (!confirmedPoolLoss && !isDeleted)) return false;
    // A refusal while the window follows a moved task keeps the words.
    if (isDeleted || !this.followedEpics.has(epicId))
      this.heldBodyJournal?.purgeEpic(userId, epicId);
    if (this.heldBodyRestores.get(epicId)?.userId === userId)
      this.closeHeldBodies(epicId);
    return true;
  }

  private reconcileHeldBodyEligibility(
    epicId: string,
    handle: OpenEpicStoreHandle,
    eligibility: { unplaceable: boolean; previousAccessLost: boolean },
  ): void {
    const state = handle.store.getState();
    const { accessLost, epicDeleted } = state;
    const { userId } = handle;
    // Once Traycer cloud has proved the role and the carried words are saved
    // the move has been followed, and a later refusal is a real one.
    if (
      handle.hostId === POOL_HOST_ID &&
      !accessLost &&
      state.hostTransportStatus === "open" &&
      state.permissionRole !== null &&
      !state.retainedUnsyncedEdits
    )
      this.followedEpics.delete(epicId);
    eligibility.unplaceable =
      eligibility.unplaceable || this.dropUnplaceableHeldBodies(epicId, handle);
    if (
      eligibility.previousAccessLost &&
      !accessLost &&
      epicDeleted === null &&
      userId !== null &&
      this.peek(epicId) === handle
    ) {
      const restores = this.heldBodyRestores.get(epicId);
      if (restores?.userId === userId) {
        // The loss put them back on the device: a claim kept beside the new
        // take would place the same edits again in the next session.
        this.giveBackClaims(restores);
        this.retakeHeldBodies(userId, epicId);
      } else {
        this.restoreHeldBodies(handle);
      }
    }
    eligibility.previousAccessLost = accessLost;
  }

  /**
   * Whether `epicId` has any local drafts for `userId` in memory (retained
   * buffers, body progress, pending restores, unsent canvas edits) or in the
   * IndexedDB held-body journal.
   */
  hasEpicDrafts(userId: string, epicId: string): Promise<boolean> {
    const restore = this.heldBodyRestores.get(epicId);
    const hasInMemory =
      (this.retained
        .get(epicId)
        ?.some((buffer) => buffer.handle.userId === userId) ??
        false) ||
      [...(this.bodyProgress.get(epicId)?.values() ?? [])].some(
        (room) =>
          room.userId === userId &&
          (room.driver.cuts().length > 0 || room.heldBody !== null),
      ) ||
      (restore?.userId === userId && restore.pending.size > 0) ||
      this.unsentCanvases(epicId).length > 0;
    if (hasInMemory) return Promise.resolve(true);
    return (
      this.heldBodyJournal?.hasStoredTask(userId, epicId) ??
      Promise.resolve(false)
    );
  }

  /**
   * Whether `userId` lost `epicId` is asked: kept on the device until it is
   * answered, so an app that ends first asks again after its next start.
   */
  openAccessQuestion(userId: string, epicId: string): void {
    this.heldBodyJournal?.openAccessQuestion(userId, epicId);
  }

  /** `userId` can open `epicId`: its drafts stay. A purge closes it otherwise. */
  closeAccessQuestion(userId: string, epicId: string): void {
    this.heldBodyJournal?.closeAccessQuestion(userId, epicId);
  }

  /** The tasks of `userId` with drafts on the device and a question open. */
  tasksWithOpenAccessQuestion(userId: string): Promise<readonly string[]> {
    return (
      this.heldBodyJournal?.tasksWithOpenAccessQuestion(userId) ??
      Promise.resolve([])
    );
  }

  /**
   * Purge all device and in-memory drafts for `(userId, epicId)` after a
   * person-scoped denial confirms removal. Guarded against sign-out / account
   * switches (`expectedDisposalGeneration` + signed-in `userId` + per-entry
   * ownership) and against a newer live session that has already reopened.
   */
  purgeEpicDrafts(
    userId: string,
    epicId: string,
    expectedDisposalGeneration: number,
  ): void {
    if (this.disposalGeneration !== expectedDisposalGeneration) return;
    if ((useAuthStore.getState().profile?.userId ?? null) !== userId) return;
    const live = this.peek(epicId);
    if (
      live !== null &&
      live.userId === userId &&
      !live.store.getState().accessLost &&
      live.store.getState().epicDeleted === null
    ) {
      return;
    }
    this.sessions.transact(() => {
      this.heldBodyJournal?.purgeEpic(userId, epicId);
      if (this.heldBodyRestores.get(epicId)?.userId === userId) {
        this.closeHeldBodies(epicId);
      }
      this.discardBodyProgressForUser(epicId, userId);
      this.disposeRetainedForEpicAndUser(epicId, userId);
      this.discardCanvasEdits(epicId);
      this.clearOwnBodyEditsForUser(epicId, userId);
      this.sessions.notify();
    });
  }

  private discardBodyProgressForUser(epicId: string, userId: string): void {
    const rooms = this.bodyProgress.get(epicId);
    if (rooms === undefined || this.isBodyProgressFenced(epicId)) return;
    this.bodyProgressFences.add(epicId);
    const keeping = this.keepsHeldBodiesOnRetire;
    this.keepsHeldBodiesOnRetire = true;
    try {
      for (const [artifactId, room] of [...rooms.entries()]) {
        if (room.userId !== userId) continue;
        room.driver.repoint(null);
        const held = room.heldBody;
        room.heldBody = null;
        room.refusedInstall = null;
        room.carrySources.clear();
        room.driver.retire(room.driver.cuts());
        this.updateBodyProgress(epicId, artifactId, room);
        held?.release();
      }
    } finally {
      this.keepsHeldBodiesOnRetire = keeping;
      this.bodyProgressFences.delete(epicId);
    }
  }

  private disposeRetainedForEpicAndUser(epicId: string, userId: string): void {
    for (const [artifactId, room] of this.bodyProgress.get(epicId) ?? []) {
      if (room.userId !== userId) continue;
      const held = room.heldBody;
      room.heldBody = null;
      room.carrySources.clear();
      this.updateBodyProgress(epicId, artifactId, room);
      held?.release();
    }
    const bucket = this.retained.get(epicId);
    if (bucket === undefined) return;
    const removed: RetainedUnsyncedBuffer[] = [];
    const kept: RetainedUnsyncedBuffer[] = [];
    for (const buffer of bucket) {
      if (buffer.handle.userId === userId) {
        removed.push(buffer);
      } else {
        kept.push(buffer);
      }
    }
    if (removed.length === 0) return;
    if (kept.length === 0) {
      this.retained.delete(epicId);
    } else {
      this.retained.set(epicId, kept);
    }
    this.retainedCount -= removed.length;
    const live = this.peek(epicId);
    if (live !== null) {
      setRetainedUnsyncedEdits(
        live,
        this.retained.has(epicId) || this.bodyProgress.has(epicId),
      );
    }
    for (const buffer of removed) {
      this.disposeHandle(buffer.handle);
    }
  }

  private clearOwnBodyEditsForUser(epicId: string, userId: string): void {
    const ofTask = this.ownBodyEdits.get(epicId);
    if (ofTask === undefined) return;
    const prefix = `${JSON.stringify(userId)},`;
    for (const key of [...ofTask.keys()]) {
      if (key.startsWith(`[${prefix}`)) {
        ofTask.delete(key);
      }
    }
    if (ofTask.size === 0) {
      this.ownBodyEdits.delete(epicId);
    }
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
      this.discardEpicBodyProgress(epicId, () => {
        this.sessions
          .peek(epicId)
          ?.handle.store.getState()
          .discardUnsyncedEdits();
        this.disposeRetainedForEpic(epicId);
        this.discardCanvasEdits(epicId);
      });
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
      for (const epicId of this.heldBodyRestores.keys())
        this.closeHeldBodies(epicId);
      this.stalledBodyCuts.clear();
      this.heldBodyJournal?.forgetHeld();
    });
  }

  private disposeAllSessions(): void {
    this.sessions.disposeAll();
    for (const epicId of [...this.canvases.keys()])
      this.discardCanvasEdits(epicId);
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
    // What was placed where holds document text too. The words still owed do
    // not depend on it: the same account's next open reads them, and where
    // they were placed, from the device, as after a restart.
    this.ownBodyEdits.clear();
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

  /** One row per task across its live handle, retained replicas and held documents. */
  private collectUnsyncedRows(forExit: boolean): UnsyncedEditsEntry[] {
    const epics = new Set([
      ...this.sessions.list().map((session) => session.epicId),
      ...this.retained.keys(),
      ...this.bodyProgress.keys(),
      ...this.canvases.keys(),
      ...(forExit ? this.owedWrites.keys() : []),
    ]);
    return Array.from(epics).flatMap((epicId) => {
      const live = this.peek(epicId);
      const work = liveUnsyncedWork(live);
      const retained = this.retained.get(epicId) ?? [];
      const handles = retained.map((buffer) => buffer.handle);
      if (live) handles.unshift(live);
      const queueSize = sumRetainedQueueSize(retained) + work.queueSize;
      const owesWrite = this.owesWork(epicId, forExit);
      if (!owesWrite) {
        if (!this.bodyProgress.has(epicId) && !retained.length && !work.dirty)
          return [];
        if (forExit && !queueSize && this.onlyKeptBodyWork(epicId, handles))
          return [];
      }
      return [
        {
          epicId,
          isDirty: true,
          queueSize,
          title: resolveUnsyncedTitle(
            handles.flatMap((handle) =>
              liveTitleCandidates(handle, handle.store.getState()),
            ),
            epicId,
          ),
          unsyncable: this.isUnsyncableWork({
            epicId,
            live,
            retained,
            handles,
            unresolvedLocalWork: owesWrite,
          }),
        },
      ];
    });
  }

  private hasBodyCutMatching(
    epicId: string,
    handles: readonly OpenEpicStoreHandle[],
    predicate: (cut: RendererBodyCutRef) => boolean,
  ): boolean {
    const rooms = this.bodyProgress.get(epicId);
    if (rooms !== undefined) {
      for (const room of rooms.values()) {
        if (room.driver.cuts().some(predicate)) return true;
      }
    }
    return handles.some((handle) =>
      handle.store.getState().locallyDivergentRoomIds?.some((id) => {
        const cuts = handle.readOwedBodyCuts?.(id);
        return cuts !== undefined && cuts.some(predicate);
      }),
    );
  }

  private isUnsyncableWork(input: {
    readonly epicId: string;
    readonly live: OpenEpicStoreHandle | null;
    readonly retained: readonly RetainedUnsyncedBuffer[];
    readonly handles: readonly OpenEpicStoreHandle[];
    readonly unresolvedLocalWork: boolean;
  }): boolean {
    const { epicId, live, retained, handles, unresolvedLocalWork } = input;
    const journal = this.heldBodyJournal;
    const unstoredJournalFault =
      journal !== null &&
      this.hasBodyCutMatching(
        epicId,
        handles,
        (cut) =>
          journal.isWriteFailed(cut) ||
          (this.stalledBodyCuts.has(cut) && !journal.isStored(cut)),
      );
    const uncapturedLiveBodyWork = handles.some(
      (handle) => handle.hasUnsyncableBodyWork?.() === true,
    );
    const unjournaledRendererBodyWork = this.hasUnjournaledRendererBodyCut(
      handles,
      journal,
    );
    return (
      unresolvedLocalWork ||
      live === null ||
      retained.length > 0 ||
      this.holdsUnreadableBody(epicId) ||
      unstoredJournalFault ||
      uncapturedLiveBodyWork ||
      unjournaledRendererBodyWork
    );
  }

  private hasUnjournaledRendererBodyCut(
    handles: readonly OpenEpicStoreHandle[],
    journal: HeldBodyJournal | null,
  ): boolean {
    return handles.some((handle) =>
      (handle.readOwedBodyCuts?.(undefined) ?? []).some((cut) => {
        const state = cut.state();
        return (
          (state === "pending" || state === "recoverable") &&
          (journal === null || !this.bodyCutOrigins.has(cut))
        );
      }),
    );
  }

  private onlyKeptBodyWork(
    epicId: string,
    handles: readonly OpenEpicStoreHandle[],
  ): boolean {
    const journal = this.heldBodyJournal;
    const rooms = this.bodyProgress.get(epicId);
    if (!journal || !rooms?.size) return false;
    for (const room of rooms.values()) {
      const cuts = room.driver.cuts();
      if (
        !cuts.length ||
        room.carrySources.size ||
        room.refusedInstall ||
        cuts.some((cut) => !journal.isStored(cut))
      )
        return false;
    }
    return handles.every((handle) => {
      const state = handle.store.getState();
      return (
        !state.dirtyWatermarkStateVectorBase64 &&
        !state.writeCommands.some(epicWriteCommandOwesWork) &&
        handle.hasUnattributedWork?.() === false &&
        state.locallyDivergentRoomIds?.every((id) => {
          const cuts = handle.readOwedBodyCuts?.(id);
          return (
            cuts &&
            cuts.length > 0 &&
            cuts.every((cut) => journal.isStored(cut))
          );
        })
      );
    });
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
    return this.collectUnsyncedRows(false).some((row) => row.epicId === epicId);
  }

  flushHeldBodyJournal(): Promise<void> {
    return this.heldBodyJournal?.flush() ?? Promise.resolve();
  }

  getUnsyncedEdits(): ReadonlyArray<UnsyncedEditsEntry> {
    const out = this.collectUnsyncedRows(true);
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
   * Exit snapshot read right after a bounded `heldBodyJournal` flush: marks
   * any body cut still unstored as stalled so it stays `unsyncable: true`
   * across both the reply and any ambient push until stored or retired.
   */
  getUnsyncedEditsAfterFlush(): ReadonlyArray<UnsyncedEditsEntry> {
    const journal = this.heldBodyJournal;
    if (journal !== null) {
      this.markUnstoredCutsStalled(journal);
    }
    return this.getUnsyncedEdits();
  }

  private clearStoredStalledBodyCuts(): void {
    const journal = this.heldBodyJournal;
    if (journal === null) {
      this.stalledBodyCuts.clear();
      return;
    }
    for (const cut of this.stalledBodyCuts) {
      if (!cut.isOwed() || journal.isStored(cut)) {
        this.stalledBodyCuts.delete(cut);
      }
    }
  }

  private markUnstoredCutsStalled(journal: HeldBodyJournal): void {
    for (const rooms of this.bodyProgress.values()) {
      for (const room of rooms.values()) {
        for (const cut of room.driver.cuts()) {
          if (this.bodyCutOrigins.has(cut) && !journal.isStored(cut)) {
            this.stalledBodyCuts.add(cut);
          }
        }
      }
    }
  }

  /**
   * Tasks whose work needs confirmation before restarting to install an update.
   */
  unsyncableWork(): ReadonlyArray<UnsyncedEditsEntry> {
    return this.collectUnsyncedRows(true).filter((row) => row.unsyncable);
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

function sumRetainedQueueSize(
  bucket: readonly RetainedUnsyncedBuffer[],
): number {
  return bucket.reduce((total, buffer) => total + buffer.queueSize, 0);
}

function readLiveTitle(handle: OpenEpicStoreHandle): string {
  // Guarded: a provider fixture may build a partial `OpenEpicState` with no
  // `epic` slice.
  const state: Partial<OpenEpicState> = handle.store.getState();
  const epic = state.epic;
  return typeof epic?.title === "string" ? epic.title : "";
}
