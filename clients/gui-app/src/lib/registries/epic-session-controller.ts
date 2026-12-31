import { useMoveActivities } from "@/stores/settings/move-activity";
import { taskMoveFor } from "@/stores/epics/open-epic/task-move";
import { lanePresence } from "./return-wait-stream-artifact-presence";
import { subscribeNegotiatedManifests } from "@traycer-clients/shared/host-transport/negotiated-manifest-registry";
import { createArtifactPageReaders } from "@/stores/epics/artifact-index/artifact-page-readers";
import { discardChatMovesForTask } from "@/lib/chats/chat-live-move-state";
import { setEpicDraftHeld } from "@/lib/epics/epic-draft-guard";
import { retireNewTaskOpening } from "@/stores/epics/initial-chat-handoff-store";
import {
  createReturnPauseLifecycle,
  type ReturnPauseHost,
} from "./return-pause-lifecycle";
import { useAnchoredDraftStore } from "@/stores/comments/anchored-draft-store";
import { usePendingCommentStore } from "@/stores/comments/pending-comment-store";
import { usePendingThreadChangeStore } from "@/stores/comments/pending-thread-change-store";
import { clearThreadDrafts } from "@/components/comments/thread-drafts";
import { clearCommentIds } from "@/lib/comments/board-file-order";
import { useCommentThreadsStore } from "@/stores/comments/comment-threads-store";
/**
 * The tab-owned epic session controller: one per authenticated renderer, one
 * logical entry per epic with tab-id membership.
 *
 * ## The principle
 *
 * Tabs own session intent; residency is independently scheduled; React
 * observes. An epic tab's session follows from the tab EXISTING - it is in the
 * canvas store's `openTabOrder` - and from what that tab still needs, not from
 * a surface for it happening to be rendered. `EpicSessionProvider` subscribes to this controller's per-tab
 * snapshot and issues two commands (Retry, open on original host); it never
 * acquires, re-points, parks or releases on its own.
 *
 * Before this module, `EpicSessionProvider` was the only production creator of
 * a session, so an epic existed in the renderer only while its surface was
 * mounted or retained. A tab swapped in without activation (`replaceDraftWithEpic`
 * when the draft had lost focus) therefore had no session, nothing observed the
 * generated title, and the strip read "Untitled task" until the tab was opened.
 *
 * ## Membership vs demand
 *
 * MEMBERSHIP is intent: the set of open tab ids for an epic, derived from
 * `openTabOrder` (never `tabsById`, which retains closed records) by the same
 * open-set reconciler renderer parking uses (`lib/epics/epic-parking-open-tabs.ts`),
 * so background open, restore, duplicate, draft swap, close and window transfer
 * all flow through one place. Every open tab is a member; every way a tab
 * leaves releases the departing membership, and the last one releases the
 * session.
 *
 * A member gets a SESSION only while something DEMANDS residency, and demand
 * has exactly two sources:
 *
 *  - a SURFACE: a pane, visible or retained, is showing the tab;
 *  - UNOBSERVED METADATA: this run created the task and still waits for its
 *    generated name (`pendingEpicTitles`), and the tab record has no real one
 *    (`isRealEpicTitle`: empty, the GUI's "Untitled task" fallback and the
 *    host's "Untitled" placeholder are all absences). This is the "Untitled
 *    task" defect's case - a tab swapped in without activation - and it is a
 *    one-shot: the session is built hidden and held by the METADATA HOLD until
 *    its first real title is observed, bounded by the existing pending-title
 *    backstop (`TITLE_GENERATION_PENDING_TIMEOUT_MS`).
 *
 * Any other hidden tab has neither, named or not, and so does a pane in a
 * window that is not on screen: opening a session can convert the task, and
 * nobody asked for it yet. The entry starts SUSPENDED and builds nothing -
 * exactly what it was before tabs owned sessions, and what keeps N restored
 * tabs from building N workers at boot.
 *
 * Demand is deliberately not membership: the registry's cap counts every entry
 * but can only evict demand-free ones, so a controller that held demand for
 * every open tab would strip the cap of its only evictable population. The
 * controller holds exactly ONE mount unit on an entry while demand exists and
 * hands it back the moment it ends. The session then sits WARM (demand 0),
 * where the warm cap and five-minute parking apply exactly as before, and the
 * entry is SUSPENDED: it keeps its membership and its tab keeps its name, and
 * the controller does not re-acquire until a surface attaches or the user
 * retries. Re-acquiring on "no handle" would undo the release those policies
 * made. A SURFACED entry whose session was taken from under it (sign-out)
 * rebuilds once its inputs move, as a mounted provider's effect used to.
 *
 * Desktop ownership is claimed per TAB, and BEFORE the acquisition it gates -
 * so lazily, when a pane shows the tab or an unnamed tab's entry acquires -
 * and released when the tab leaves membership. Two windows may hold the same
 * epic under different tab ids.
 *
 * ## What moved here from the provider
 *
 * Desktop ownership claims (per TAB, before acquisition), the create-host seed
 * and effective-host selection, the session rebuild backoff ladder, the
 * `failed` presentation, retry generation, owner-key rotation (R-1), warm-handle
 * adoption and the safe re-point. They are controller state, not provider
 * callbacks: passing the provider's closures in would have preserved the mount
 * coupling this module exists to remove.
 *
 * ## Write-throughs
 *
 * A live session also owns the three things it knows that are read from
 * somewhere else: the tab record's name, the History / task-context title,
 * and the History home marker (`lib/registries/epic-session-write-throughs.ts`).
 * They were React effects - one in the mounted epic route, two in the
 * provider - so a title that landed on a never-activated tab reached the
 * strip through the registry but was persisted nowhere. One set is attached
 * per handle the entry HOLDS, for as long as it holds it, moved on a
 * re-point, and dropped with the handle and at every auth boundary.
 *
 * Attached is not the same as writing. A warm, suspended session stays
 * attached, but it WRITES only while it is live (snapshot loaded, host
 * transport open): unmounted on a host that went away it is the stale party,
 * and its title would revert a rename made from History. The gate is read at
 * write time and reopening it flushes.
 *
 * The metadata hold only OBSERVES the title; the tab-name write-through is
 * the one writer. The hold ends on a real DOCUMENT title from a live session
 * - when every writer has had something to write - and flushes them before it
 * releases demand, so no subscriber order can evict a session unwritten.
 *
 * ## Publish channels
 *
 * Two, and both are kept from the provider. An ACQUISITION publishes on a
 * microtask: consumers gated on the handle eager-read the projection the
 * instant the gate opens, so handing them the handle in the same tick that
 * acquired it runs them before any snapshot can apply. A PARK retracts
 * synchronously: it hands back a DESTROYED handle, and a deferred retraction
 * can be cancelled by the very unpark it exists for, leaving the disposed store
 * as the thing consumers read.
 *
 * ## Module placement
 *
 * Beside the registry singleton and the stamp maps, and importing them, so the
 * HMR co-lifetime holds: a warm handle the registry hands back must have its
 * construction stamp in the same module generation, or `requireConstructionHostStamp`
 * throws. This module imports the registry; the registry never imports it.
 */
import { appLogger } from "@/lib/logger";
import { createPoolSuccessors } from "./epic-session-pool-successors";
import { reserveEpicSessionBodyCarry } from "./epic-session-body-carry";
import {
  createEpicSessionReturnWait,
  createReturnPoolAway,
  disposeReturnPoolAway,
  type ReturnPoolAway,
  type ReturnWaitBlocker,
} from "./epic-session-return-wait";
import {
  createReturnWatchdog,
  type ReturnProof,
  type ReturnRetry,
  type ReturnWatchdog,
} from "./epic-session-return-watchdog";
import type {
  OpenEpicState,
  OpenEpicStoreHandle,
  PendingChatCreationsRead,
} from "@/stores/epics/open-epic/store";
import { TASK_STATE_SELECTION_SUPPORTED } from "@traycer-clients/shared/host-transport/served-stream-majors";
import type { HostClient } from "@traycer-clients/shared/host-client/host-client";
import type { HostRpcRegistry } from "@traycer/protocol/host/index";
import type { HostStreamRpcRegistry } from "@traycer/protocol/host/registry";
import type { IHostStreamClient } from "@traycer-clients/shared/host-transport/host-stream-client";
import {
  readHostDirectoryEntry,
  subscribeAnyHostRowChanged,
} from "@traycer-clients/shared/host-client/host-connection-registry";
import { SESSION_SILENCE_TIMEOUT_MS } from "@traycer-clients/shared/host-transport/remote/config";
import { POOL_HOST_ID } from "@traycer-clients/shared/host-client/host-directory";
import {
  isMachineHostDirectoryEntry,
  readProcessHostRpcTierPlan,
} from "@traycer-clients/shared/host-client/host-rpc-routing";
import type { NoPeerPresentation } from "@traycer-clients/shared/host-selection/selection-authority-contract";
import { servingPeerHostIdOf } from "@/lib/host/serving-decision";
import type { AttributableDurableStreamTransport } from "@/lib/host/durable-stream-transport";
import {
  MINIMUM_HOST_VERSION,
  hostDirectoryEntryNeedsUpdate,
} from "@traycer-clients/shared/host-client/minimum-host-version";
import { remoteAwareOwnerIdentityKey } from "@/lib/host/transport-key";
import { streamPresentsSignIn } from "@/lib/host/stream-presents-sign-in";
import { redialHostForRetry } from "@/lib/host/session-connectivity";
import {
  hasReadyRemoteSession,
  readyRemoteSessionServes,
  subscribeRemoteSessionReadiness,
} from "@traycer-clients/shared/host-transport/remote";
import { opensReleasedWay } from "@traycer-clients/shared/host-transport/released-sign-on";
import { useAuthStore } from "@/stores/auth/auth-store";
import { useEndedSandboxesStore } from "@/stores/sandboxes/listed-sandbox-states-store";
import { signedInUserId } from "@/lib/sandboxes/sandbox-account-fence";
import { useSelectionAuthorityStore } from "@/stores/host/selection-authority-store";
import { useEpicCanvasStore } from "@/stores/epics/canvas/store";
import { TITLE_GENERATION_PENDING_TIMEOUT_MS } from "@/stores/epics/canvas/canvas-title-timers";
import {
  claimDesktopEpicOwnership,
  currentOwnershipAdmission,
  getDesktopEpicOwnershipBridge,
  releaseDesktopEpicOwnership,
} from "@/lib/windows/desktop-epic-ownership";
import {
  desktopRestoredRouteRevision,
  subscribeDesktopRestoredRoute,
} from "@/stores/tabs/desktop-tabs-persistence";
import {
  attributeEpicSessionTransportClose,
  getEpicSessionHandleHostId,
  getOpenEpicRegistry,
  handleArtifactIndexAccounts,
  handleHostClients,
  handleHostIds,
  handleStreamClients,
  isEpicSessionHandleDead,
  isEpicSessionLive,
  readEpicSessionTransportCloseTrigger,
  subscribeEpicOwnershipReleased,
  type EpicSessionPresentationState,
  type EpicSessionRefusal,
  type EpicSessionTransportCloseTrigger,
  type EpicSessionUnserved,
} from "@/lib/registries/epic-session-registry";
import { EPIC_LANE_METHODS } from "@traycer-clients/shared/epic-lanes";
import type { ArtifactIndexSession } from "@/stores/epics/artifact-index/artifact-index-session";
import {
  indexCanAnswerLanding,
  type ArtifactIndexState,
} from "@/stores/epics/artifact-index/artifact-index-store";
import {
  indexLaneOn,
  openArtifactIndexSession,
  openArtifactPageReaders,
  type ArtifactIndexLaneSource,
} from "@/lib/registries/artifact-index-seam";
import { createArtifactRecordPort } from "./artifact-record-port";
import {
  decidedPresence,
  pinnedPresence,
  projectedPresence,
  type ReturnArtifactPresence,
} from "./return-wait-artifact-presence";
import { processReconnectEngine } from "@traycer-clients/shared/host-client/host-connection-reconnect-engine";
import {
  createEpicSessionHandle,
  type EpicSessionRequesterTarget,
} from "@/lib/registries/epic-session-handle-factory";
import {
  isEpicParked,
  reportEpicParkRefused,
  subscribeEpicParking,
} from "@/lib/epics/epic-parking";
import { servesOnlyTheRoom } from "@/stores/epics/open-epic/runtime/judge-successor-body";
import { showsTask } from "@/stores/epics/open-epic/task-reload";
import { ESTABLISHING_DEADLINE_MS } from "@/lib/host/bounded-load-budgets";
import {
  createSessionRebuildBackoff,
  type SessionRebuildBackoff,
} from "@/lib/host/session-rebuild-backoff";
import { openEpicKey } from "@/lib/persist";
import { adoptLegacyPersistedKey } from "@/lib/persist/zustand-persist-lifecycle";
import {
  isWindowOnScreen,
  subscribeDocumentVisibility,
} from "@/lib/dom/document-visibility";
import { sessionCreatedEpicHostId } from "@/lib/epics/session-created-epics";
import { isRealEpicTitle } from "@/lib/display-title";
import type { QueryClient } from "@tanstack/react-query";
import {
  attachEpicSessionWriteThroughs,
  type EpicSessionWriteThroughs,
} from "@/lib/registries/epic-session-write-throughs";

/**
 * The failure card's Retry forcing a re-dial on a transport that reports
 * itself silent. A DIFFERENT reason from the factory's wake on purpose: this
 * one names an escalation the session's own verdict earned, and a support
 * bundle has to be able to tell the two apart.
 */
const EPIC_RETRY_FORCE_RECONNECT_REASON = "epic-retry";

/** Joins the parts of a comparison key; keys are compared, never parsed. */
const KEY_SEPARATOR = " | ";

/**
 * Everything the controller needs from the app that is NOT a fact about a tab
 * or a session - the provider's captured hooks, made explicit as a port the
 * app installs once (`providers/epic-session-controller-bridge.tsx`) and a
 * suite installs with fakes.
 *
 * Deliberately NOT the selection authority or the signed-in identity: both are
 * Zustand stores this module reads directly, because effective-host selection
 * is controller state now and a port for it would be a second reader of the
 * same store.
 */
export interface EpicSessionControllerEnvironment {
  readonly runnerHost?: ReturnPauseHost;
  /** The session's durable transport opener, referentially stable. */
  readonly openTransport: (
    hostId: string,
  ) => AttributableDurableStreamTransport;
  /**
   * A requester for an explicit host id, MEMOIZED per host: every consumer of
   * one host must address one client object, and the stamp
   * (`handleHostClients`) is compared by identity.
   */
  readonly resolveHostClient: (
    hostId: string,
  ) => HostClient<HostRpcRegistry> | null;
  /** Whether the host directory lists this host, so a transport can open. */
  readonly hostListed: (hostId: string) => boolean;
  /**
   * The host terminated the epic stream with `UNAUTHORIZED`. Re-validate the
   * live RequestContext; single-flight and idempotent.
   */
  readonly revalidateAuth: () => void;
  /**
   * The app's Query client, for the History / task-context / home
   * write-throughs a live session owns. App-lifetime, like the rest of this
   * port. `null` makes those write-throughs a no-op; the tab name needs none.
   */
  readonly queryClient: QueryClient | null;
  /**
   * Brings the shared session to `hostId` to the end of one attach attempt
   * (`settleSharedSessionAttempt`, as `useSharedSessionAttempt` builds it).
   * `null`: nothing here dials a host on its own.
   */
  readonly attemptSharedSession:
    | ((
        hostId: string,
        signal: AbortSignal,
      ) => Promise<"settled" | "not-shared">)
    | null;
  /**
   * Where a session's artifact index lane comes from, and whether it is used
   * (`artifact-index-seam.ts`). `null`: no session opens the lane.
   */
  readonly artifactIndexLane: ArtifactIndexLaneSource | null;
}

/**
 * What one tab's provider observes. Referentially stable between changes so
 * `useSyncExternalStore` can bail out.
 */
export interface EpicSessionTabSnapshot {
  readonly desktopOwnershipClaimed: boolean;
  /**
   * The handle consumers may read, or `null`: no session yet, this tab's
   * desktop ownership not claimed, or the epic parked.
   */
  readonly handle: OpenEpicStoreHandle | null;
  /** The host the live session is served from, `null` before a session. */
  readonly sessionHostId: string | null;
  /**
   * The client the session's host resolves to - `null` while `handle` is,
   * so no consumer addresses a host the session is not on.
   */
  readonly sessionHostClient: HostClient<HostRpcRegistry> | null;
  /**
   * The session's artifact index lane session, or `null`: no `handle`, or
   * the session does not read its artifacts through the lane
   * (`artifact-index-seam.ts`).
   */
  readonly artifactIndexSession: ArtifactIndexSession | null;
  /** The selected lane is waiting for its first standing in this epoch. */
  readonly artifactIndexAcquiring: boolean;
  /** The last confirmed index lane, also available to draw through a hold. */
  readonly artifactIndexDisplaySession: ArtifactIndexSession | null;
  readonly presentation: EpicSessionPresentationState;
}

/**
 * `unclaimed` is a member that has not needed a session yet: a hidden tab with
 * a real name claims nothing until a pane shows it, which is when it claimed
 * before tabs owned sessions. The claim is per TAB and comes BEFORE the
 * acquisition it gates, never at membership.
 */
type TabOwnership = "unclaimed" | "browser" | "claiming" | "claimed" | "denied";

interface TabMembership {
  ownership: TabOwnership;
  /** A desktop claim this tab holds and must release when it leaves. */
  claimHeld: boolean;
  restoredClaimRequested: boolean;
  claimAdmission?: number | undefined;
}

interface MountedSessionState {
  readonly handle: OpenEpicStoreHandle;
  readonly hostId: string;
  readonly ownerIdentityKey: string | null;
  readonly hostOwner: string | null;
}

/**
 * What a fresh owner-identity reading means for the session being held.
 *
 * `completed` is deliberately NOT a rebuild: it carries the session forward
 * with the reading filled in.
 */
type OwnerIdentityVerdict =
  | { readonly kind: "stable" }
  | { readonly kind: "completed"; readonly session: MountedSessionState }
  | { readonly kind: "rotated" };

const OWNER_IDENTITY_STABLE: OwnerIdentityVerdict = { kind: "stable" };

/** Why a held session was discarded as belonging to another identity. */
type IdentityDiscardCause =
  | "user-changed"
  | "owner-identity-rotated"
  | "below-version-floor";

/**
 * INVARIANT (R-1): a tuple's `ownerIdentityKey` is the owner identity OF its
 * own `hostId`, and this is the only place that decides what a new reading
 * means for it.
 *
 * The discriminator exists for a same-`hostId` public-key rotation
 * (re-enrollment / corruption recovery - `registerOrAdoptHost` overwrites the
 * key under a stable `hostId`), which `hostId` alone cannot see. Two rules
 * make the comparison honest, and each closes a different failure:
 *
 *  - **Same host, or nothing.** Comparing a key recorded for host A against a
 *    key read from host B is a category error, not a rotation check - and it
 *    fires on exactly the paths where the two legitimately differ (a warm
 *    handle adopted while the window has moved), turning an ordinary re-point
 *    into a hard rebuild that discards the document.
 *  - **An absent reading is not a rotation.** A stored `null` is COMPLETED by
 *    the first real reading rather than treated as a change; a reading that
 *    vanishes (the row is deregistered) is not one either. Without the
 *    completion the stored side stays `null` for ever, "absent is not a
 *    rotation" holds for ever, and the rotation boundary silently dies.
 */
interface OwnerIdentityReading {
  readonly ownerIdentityKey: string | null;
  readonly ownerIdentityKeyHostId: string | null;
  readonly hostOwner: string | null;
  readonly ownerFloorAdmitted: boolean;
}

function readOwnerIdentityVerdict(
  current: MountedSessionState | null,
  reading: OwnerIdentityReading,
): OwnerIdentityVerdict {
  if (current === null) return OWNER_IDENTITY_STABLE;
  const {
    ownerIdentityKey,
    ownerIdentityKeyHostId,
    hostOwner,
    ownerFloorAdmitted,
  } = reading;
  if (ownerIdentityKeyHostId !== current.hostId) return OWNER_IDENTITY_STABLE;
  // An older host cannot own the session: below the version floor releases it
  // like a rotation does.
  if (!ownerFloorAdmitted) return { kind: "rotated" };
  const completedHostOwner =
    current.hostOwner === null && hostOwner !== null
      ? hostOwner
      : current.hostOwner;
  if (ownerIdentityKey === null) {
    return completedHostOwner !== current.hostOwner
      ? {
          kind: "completed",
          session: { ...current, hostOwner: completedHostOwner },
        }
      : OWNER_IDENTITY_STABLE;
  }
  if (current.ownerIdentityKey === null) {
    return {
      kind: "completed",
      session: {
        ...current,
        ownerIdentityKey,
        hostOwner: completedHostOwner,
      },
    };
  }
  if (current.ownerIdentityKey === ownerIdentityKey) {
    return completedHostOwner !== current.hostOwner
      ? {
          kind: "completed",
          session: { ...current, hostOwner: completedHostOwner },
        }
      : OWNER_IDENTITY_STABLE;
  }
  return { kind: "rotated" };
}

/**
 * The honesty rule at RECORDING time, mirroring the comparison above: a key
 * is recorded against a tuple only when it was read off that tuple's own
 * host. Any other reading is recorded as absent - never as a key belonging to
 * a different host, which is the state the invariant exists to exclude.
 *
 * APPLIED AT EVERY TUPLE WRITER that assembles from raw inputs - the acquire
 * arm, the adoption arm and the replacement commit. The same-host guard checks
 * the host a reading was TAKEN FROM, not the honesty of a record already
 * labelled with this host, so a cross-host record written at the replacement
 * passes the guard and reaches the rotation arm, which is exactly the B5
 * discard.
 */
function ownerIdentityKeyForHost(
  hostId: string,
  ownerIdentityKey: string | null,
  ownerIdentityKeyHostId: string | null,
): string | null {
  return ownerIdentityKeyHostId === hostId ? ownerIdentityKey : null;
}

function hostOwnerForHost(
  hostId: string,
  hostOwner: string | null,
  ownerIdentityKeyHostId: string | null,
): string | null {
  return ownerIdentityKeyHostId === hostId ? hostOwner : null;
}

/**
 * The handle's construction host stamp, or a throw.
 *
 * The stamp is written once, inside the session factory, and it is what routes
 * RPCs and capability answers to the host that owns the stream; substituting
 * the caller's target instead would silently mislabel the transport, so absence is a
 * thrown invariant rather than a fallback. Reachable only if the write-once
 * invariant broke - this module, the stamp map and the registry that hands
 * back warm handles share one module lifetime, so no module replacement can
 * leave a surviving warm handle whose stamp was left behind.
 */
function requireConstructionHostStamp(handle: OpenEpicStoreHandle): string {
  const stamped = handleHostIds.get(handle);
  if (stamped === undefined || stamped === null) {
    throw new Error("epic session handle carries no construction host stamp");
  }
  return stamped;
}

/**
 * Whether the metadata hold has nothing left to wait for: EVERY title writer
 * has had something to write.
 *
 * So it reads the DOCUMENT title, not `readEpicSessionTitle`. The tab-name
 * writer takes the workspace-context light as a fallback and may name the tab
 * early from it, but the History writer is fed by `epic.title` alone, and the
 * light can arrive first (`applyEarlyMeta`). Ending on the light let the cap
 * take the session before the document title landed: tab named, History
 * never written, and the one-shot already spent. And it reads liveness,
 * because a writer that is gated shut has written nothing either.
 *
 * `isRealEpicTitle` is the same predicate that decides whether a hidden tab
 * has metadata worth a session at all, so a host-synthesized placeholder
 * cannot end a hold the tab record still needs.
 */
function sessionTitleIsWritable(handle: OpenEpicStoreHandle): boolean {
  if (!isEpicSessionLive(handle)) return false;
  return isRealEpicTitle(handle.store.getState().epic.title);
}

interface MetadataHold {
  readonly handle: OpenEpicStoreHandle;
  readonly unsubscribe: () => void;
  readonly timer: number;
}

/** What one reconcile pass reads, taken once so its arms agree. */
interface ReconcileInputs {
  readonly userId: string | null;
  readonly targetHostId: string | null;
  readonly authorityAttached: boolean;
  /** While no server serves: whether one may still come back, or the time ran out. */
  readonly noPeerPresentation: NoPeerPresentation | null;
  readonly ownershipClaimed: boolean;
  readonly parked: boolean;
  readonly mounted: boolean;
  readonly ownerIdentityKey: string | null;
  readonly ownerIdentityKeyHostId: string | null;
  readonly hostOwner: string | null;
  readonly ownerFloorAdmitted: boolean;
  readonly awaitsHostListing: boolean;
}

/** The inputs a run was started for. */
interface RunInputs {
  readonly userId: string | null;
  readonly targetHostId: string;
  readonly ownerIdentityKey: string | null;
  readonly ownerIdentityKeyHostId: string | null;
  readonly hostOwner: string | null;
  readonly ownerFloorAdmitted: boolean;
  readonly mounted: boolean;
}

/**
 * One in-flight acquisition or re-point, with the fences the provider's
 * effect cleanup used to provide: `cancelled` for every async tail, and
 * `cleanup` for the subscriptions, the deadline and a pending candidate.
 */
interface ActiveRun {
  cancelled: boolean;
  cleanup: () => void;
  /**
   * True when this run owns handling its candidate’s runtime loss, including
   * cleanup and the resulting presentation.
   */
  outlivesCandidate: (candidate: OpenEpicStoreHandle | null) => boolean;
  hasPendingSuccessor: () => boolean;
  retryPoolMove?: () => void;
}

/**
 * How long a window whose return lost a computer's loaded session stays on the
 * pool before it builds a new one. A recovery of the computer's relay session
 * restarts it sooner.
 */
const LOST_RETURN_RETRY_MS = 15_000;

interface PoolRetry {
  readonly deadline: number;
  mayRedial: boolean;
}

interface AutomaticReturn {
  readonly targetHostId: string;
  readonly poolAway: ReturnPoolAway;
  /** Owns the ladder, the deadlines and the progress watermark. */
  readonly watchdog: ReturnWatchdog;
}

type PersonalRoute =
  | { readonly kind: "checking"; readonly retry: () => void }
  | { readonly kind: "found"; readonly computers: readonly string[] };

interface ControllerEntry {
  readonly epicId: string;
  readonly tabs: Map<string, TabMembership>;
  /**
   * The session this entry HOLDS - the synchronous truth every arm reads
   * (the provider's `sessionRef`). Updated in the same tick as the registry.
   */
  session: MountedSessionState | null;
  /**
   * The handle consumers SEE. Lags `session` by a microtask on acquisition
   * and leads it on a park - see the module doc on publish channels.
   */
  published: OpenEpicStoreHandle | null;
  /** Whether this controller holds its one mount unit on the registry entry. */
  demandHeld: boolean;
  /**
   * The session was released by a policy this controller must not undo -
   * parking, the warm cap, or sign-out - and nothing re-acquires until a
   * surface attaches or the user retries.
   */
  suspended: boolean;
  /** A `failed` presentation with no live handle, observable to a later surface. */
  constructionFailed: boolean;
  requestedHostId: string | null;
  /** Only the person-scoped pool and the viewer's own chat computers can
   * take over after the team computer refuses the task. */
  personalRoute: PersonalRoute | null;
  /**
   * Whether `requestedHostId` is still the CREATE-HOST SEED rather than a
   * host the user asked for. Only the seed is given up, and on any of the
   * three signals that the create race no longer decides placement: a
   * derivation move, a Retry, or the user naming a host.
   */
  seededCreateHost: boolean;
  /**
   * The team computer this task moved away from, while the window follows it
   * to the pool. Not a host anybody asked for: it counts only while the window
   * would otherwise go to that computer, and once the task is back there the
   * ordinary automatic return happens. Gone on restart, which asks again.
   */
  movedAwayFrom: string | null;
  /** The last peer observed for the create seed, including the pool. */
  lastServingHostId: string | null;
  lastLoggedServingHostId: string | null;
  originalHostId: string | null;
  retryGeneration: number;
  poolRetry: PoolRetry | null;
  automaticReturn: AutomaticReturn | null;
  presentation: EpicSessionPresentationState;
  /**
   * One ladder per entry, so handle replacement cannot reset its owner-level
   * backoff while construction keeps failing. Cancelled on scope change
   * (identity, target, ownership) and when the last tab leaves.
   */
  readonly backoff: SessionRebuildBackoff;
  /** The scope the ladder was last armed for; a change cancels it. */
  backoffScopeKey: string | null;
  run: ActiveRun | null;
  runKey: string | null;
  /** The selection-gap sub-run: `establishing` bounded by a deadline, then `failed`. */
  gapDeadline: (() => void) | null;
  gapKey: string | null;
  metadataHold: MetadataHold | null;
  /** The client for `session?.hostId ?? targetHostId`, stamped onto the handle. */
  sessionHostClient: HostClient<HostRpcRegistry> | null;
  unsubscribeSessionReplacement: (() => void) | null;
  /**
   * The stops of the lifts watching for this entry's unserved card to clear.
   * Ended together whenever the card goes, the entry goes, or the account the
   * card was shown for does.
   */
  readonly unservedLifts: Set<() => void>;
  /**
   * The host of the session this entry last dropped (`forgetSession`) if it
   * served the person as owner, else `null`. A park or a registry release
   * drops the outgoing session, and the next open, which has none, reads
   * this instead (`refusedOwnComputerTask`). Gone on leave.
   */
  ownComputerHold: string | null;
  tabSnapshots: Map<string, EpicSessionTabSnapshot>;
  /** The last snapshot handed out per tab, for by-value stability. */
  readonly lastTabSnapshots: Map<string, EpicSessionTabSnapshot>;
  /**
   * The run inputs at the moment the entry was suspended. A SURFACED entry
   * re-acquires once they move (a new identity after sign-out, a new target),
   * exactly as a mounted provider's effect re-ran on its deps; a hidden entry
   * never does.
   */
  suspendedInputKey: string | null;
  /**
   * Unobserved metadata is a ONE-SHOT demand: spent once a session has been
   * acquired for it. A hold that expired does not retry on its own; the next
   * surface attach acquires as usual.
   */
  metadataDemandSpent: boolean;
  /**
   * The write-throughs attached to the handle this entry HOLDS, and what they
   * were attached for. One set per live session; see `syncWriteThroughs`.
   */
  writeThroughs: AttachedWriteThroughs | null;
  /**
   * The index lane attached to the handle this entry HOLDS. One per live
   * session; see `syncArtifactIndex`.
   */
  artifactIndex: AttachedArtifactIndex | null;
}

interface AttachedArtifactIndex {
  readonly handle: OpenEpicStoreHandle;
  /** An index session with standing under the held handle's current selection. */
  session: ArtifactIndexSession | null;
  readonly isAcquiring: () => boolean;
  displaySession: ArtifactIndexSession | null;
  /** Releases the handle and connection subscriptions and any index lane. */
  stopDeciding: () => void;
}

/** A carrier cycle can end without changing the selected replica. */
function sameArtifactIndexMode(
  left: OpenEpicState["artifactRecordMode"],
  right: OpenEpicState["artifactRecordMode"],
): boolean {
  if (left === null || right === null) return left === right;
  return (
    left.pair === right.pair &&
    left.authorityEpoch === right.authorityEpoch &&
    left.replicaGeneration === right.replicaGeneration
  );
}

interface AttachedWriteThroughs {
  readonly handle: OpenEpicStoreHandle;
  readonly queryClient: QueryClient | null;
  readonly cacheUserId: string | null;
  readonly authEpoch: number;
  /**
   * `null` only for the instant between this record being set and the
   * attachment existing: attaching writes at once, and that first write has
   * to find itself current.
   */
  attachment: EpicSessionWriteThroughs | null;
}

/** Diagnostic view of one entry, for the suites that pin residency. */
export interface EpicSessionEntryStatus {
  readonly epicId: string;
  readonly tabIds: ReadonlyArray<string>;
  readonly hasSession: boolean;
  readonly demandHeld: boolean;
  readonly suspended: boolean;
  readonly constructionFailed: boolean;
  readonly metadataHold: boolean;
  readonly hasPendingSuccessor: boolean;
  readonly presentation: EpicSessionPresentationState;
}

const NO_SESSION_PRESENTATION: EpicSessionPresentationState = {
  kind: "establishing",
  targetHostId: null,
  originalHostId: null,
};

function artifactIndexTabSnapshot(
  attached: AttachedArtifactIndex | null,
  handle: OpenEpicStoreHandle | null,
): Pick<
  EpicSessionTabSnapshot,
  | "artifactIndexSession"
  | "artifactIndexAcquiring"
  | "artifactIndexDisplaySession"
> {
  const index = attached?.handle === handle ? attached : null;
  return {
    artifactIndexSession: index?.session ?? null,
    artifactIndexAcquiring: index?.isAcquiring() ?? false,
    artifactIndexDisplaySession: index?.displaySession ?? null,
  };
}

/** What a provider reads for a tab this controller has no entry for. */
function sameTabSnapshot(
  a: EpicSessionTabSnapshot,
  b: EpicSessionTabSnapshot,
): boolean {
  return (
    a.desktopOwnershipClaimed === b.desktopOwnershipClaimed &&
    a.handle === b.handle &&
    a.sessionHostId === b.sessionHostId &&
    a.sessionHostClient === b.sessionHostClient &&
    a.artifactIndexSession === b.artifactIndexSession &&
    a.artifactIndexAcquiring === b.artifactIndexAcquiring &&
    a.artifactIndexDisplaySession === b.artifactIndexDisplaySession &&
    a.presentation === b.presentation
  );
}

const NO_SESSION_SNAPSHOT: EpicSessionTabSnapshot = {
  desktopOwnershipClaimed: false,
  handle: null,
  sessionHostId: null,
  sessionHostClient: null,
  artifactIndexSession: null,
  artifactIndexAcquiring: false,
  artifactIndexDisplaySession: null,
  presentation: NO_SESSION_PRESENTATION,
};

function presentationEquals(
  left: EpicSessionPresentationState,
  right: EpicSessionPresentationState,
): boolean {
  return (
    left.kind === right.kind &&
    left.targetHostId === right.targetHostId &&
    left.originalHostId === right.originalHostId &&
    (left.kind !== "failed" ||
      right.kind !== "failed" ||
      (left.successorPending === right.successorPending &&
        left.retryAtCapacity === right.retryAtCapacity &&
        left.clientUpdate === right.clientUpdate &&
        left.unserved === right.unserved &&
        left.unservedComputers === right.unservedComputers))
  );
}

function readOwnerIdentityKey(
  client: HostClient<HostRpcRegistry> | null,
): string | null {
  return remoteAwareOwnerIdentityKey(
    client?.getActiveHost() ?? null,
    client?.getRequestContextUserId() ?? null,
  );
}

function readHostOwner(
  client: HostClient<HostRpcRegistry> | null,
): string | null {
  const owner = client?.getActiveHost()?.owner ?? null;
  return owner === null ? null : `${owner.kind}:${owner.id}`;
}

function readOwnerFloorAdmitted(
  client: HostClient<HostRpcRegistry> | null,
): boolean {
  const row = client?.getActiveHost() ?? null;
  return (
    row === null || !hostDirectoryEntryNeedsUpdate(row, MINIMUM_HOST_VERSION)
  );
}

export interface EpicSessionController {
  /**
   * Bring membership in line with the open tabs: one entry per epic, keyed by
   * epic, holding every open tab id for it. Told the set rather than reading
   * it, exactly as the parking module is, and by the same projection.
   */
  syncOpenTabs(open: ReadonlyMap<string, ReadonlyArray<string>>): void;
  /**
   * A surface (a pane, visible or retained) is showing this tab. Holds the
   * entry's residency for as long as the returned detach is not called, and
   * wakes a suspended entry.
   */
  attachSurface(epicId: string, tabId: string): () => void;
  /** Claim the selected saved tab before its local editor or host body mounts. */
  claimRestoredTab(epicId: string, tabId: string): void;
  /**
   * Work this window still owes the epic's session (an image whose bytes are
   * not committed yet) demands its residency as a pane does, for as long as
   * the returned release is not called, so the session is built, kept and
   * woken without one. An epic with no open tab in this window has no entry,
   * and the hold changes nothing for it.
   */
  holdOwedWrite(epicId: string): () => void;
  readTabSnapshot(epicId: string, tabId: string): EpicSessionTabSnapshot;
  subscribe(listener: () => void): () => void;
  /**
   * Another window owns this TAB id, so this window has discarded the tab.
   * The provider mounted for it navigates away; nothing else here can.
   */
  subscribeOwnershipDenied(
    listener: (epicId: string, tabId: string) => void,
  ): () => void;
  retry(epicId: string): void;
  openOnOriginalHost(epicId: string): void;
  /**
   * Opens the task on `hostId`, ahead of the window's own server, until its
   * last tab here closes.
   */
  openOnHost(epicId: string, hostId: string): void;
  /**
   * Shows why a task that never loaded here was refused, in place of closing
   * its tab. The refused session is dropped, and nothing opens another until
   * a Retry, `openOnHost`, a new pane, or a move of the window's server.
   */
  presentRefusal(epicId: string, refusal: EpicSessionRefusal): void;
  /** How the epic's session stands, or `null` with no open tab for it. */
  readPresentation(epicId: string): EpicSessionPresentationState | null;
  /**
   * Pause a team refusal for the viewer's cloud verdict. A fresh admission
   * on the same handle cancels that pause. A second refusal goes to cloud.
   */
  redirectTeamRefusal(
    handle: OpenEpicStoreHandle,
    route: PersonalRoute | null,
  ): "handled" | "checking" | "unhandled";
  /**
   * The task moved away from the computer `fromHostId`, which refuses it now:
   * the window goes on through the pool. `false` when it is not on its way to
   * that computer, or could not leave it.
   */
  followMovedTask(epicId: string, fromHostId: string): boolean;
  /** The task is back: the window returns as it does after an outage. */
  movedTaskIsBack(epicId: string): void;
  /** The computer the task moved away from, while the window follows it. */
  readMovedAwayFrom(epicId: string): string | null;
  /**
   * The host this window holds the epic on: its live session's host, or,
   * with none live, the host its entry targets (a create or original-host
   * request, else the effective host). `null` when no tab of this window
   * holds the epic. Every tab of an epic in a window shares this host, since
   * the window has one entry per epic.
   */
  readEpicHostId(epicId: string): string | null;
  /**
   * The index lane session of the handle this window publishes for the epic,
   * or `null`: no published handle, or its session does not read artifacts
   * through the lane. The by-epic counterpart of a tab snapshot's
   * `artifactIndexSession`, for surfaces that show an epic's artifacts
   * outside its tabs, as `registry.peek` is for the handle.
   */
  readArtifactIndexSession(epicId: string): ArtifactIndexSession | null;
  readArtifactIndexDisplaySession(epicId: string): ArtifactIndexSession | null;
  openStatusTransport(
    hostId: string,
  ): AttributableDurableStreamTransport | null;
  installEnvironment(
    environment: EpicSessionControllerEnvironment | null,
  ): void;
  uninstallEnvironment(environment: EpicSessionControllerEnvironment): void;
  readEntryStatusForTests(epicId: string): EpicSessionEntryStatus | null;
  __resetForTests(): void;
}

function createEpicSessionController(): EpicSessionController {
  const registry = getOpenEpicRegistry();
  const entries = new Map<string, ControllerEntry>();
  const replacingPendingRuns = new Set<ControllerEntry>();
  /**
   * Surfaces are tracked apart from entries: a surface can attach a tick
   * before membership lands (a test harness opening the tab in a layout
   * effect) and must not be lost, and an entry that leaves and returns keeps
   * the panes that never unmounted.
   */
  const surfaces = new Map<string, Set<string>>();
  const listeners = new Set<() => void>();
  const deniedListeners = new Set<(epicId: string, tabId: string) => void>();
  /** Tab ids whose release main refused for want of an admission. */
  const refusedReleases = new Set<string>();
  const returnPauseLifecycle = createReturnPauseLifecycle();
  let environment: EpicSessionControllerEnvironment | null = null;
  /**
   * Bumped at every auth boundary; captured before an await and re-checked
   * after it, so a continuation issued under one identity cannot act under
   * the next (or under none).
   */
  let authEpoch = 0;
  /**
   * Set by the TRANSITION into signed-out and cleared by the next identity.
   * Deliberately not `status === "signed-out"`: a fresh renderer starts there
   * with no identity, before hydration, and sessions have always been allowed
   * to open in that state. What is fenced is acting after a sign-out.
   */
  let signedOutFence = false;
  /**
   * Re-entrancy: the registry notifies from inside its own transaction, and an
   * acquisition inside `reconcile` notifies too. A nested reconcile request is
   * queued and drained once the outer one returns, so no entry is reconciled
   * while an arm of its own run is still on the stack.
   */
  let reconciling = false;
  const pendingReconcile = new Set<string>();
  let reconcileAllPending = false;

  function emit(): void {
    for (const listener of Array.from(listeners)) listener();
  }

  function surfaceCount(epicId: string): number {
    return surfaces.get(epicId)?.size ?? 0;
  }

  /** A pane in a window that is not on screen is seen only once it is shown. */
  function surfaceIsSeen(epicId: string): boolean {
    return surfaceCount(epicId) > 0 && isWindowOnScreen();
  }

  // ── Snapshots ─────────────────────────────────────────────────────────────

  function publishSnapshots(entry: ControllerEntry): void {
    // Every change to an entry ends here, so this is where the write-throughs
    // are brought back in line with the handle it holds.
    if (entry.session !== null && entry.unsubscribeSessionReplacement === null)
      watchSessionReplacement(entry, entry.session);
    syncWriteThroughs(entry);
    syncArtifactIndex(entry);
    entry.tabSnapshots = new Map();
    emit();
  }

  // ── Artifact index lane ───────────────────────────────────────────────────

  function detachArtifactIndex(entry: ControllerEntry): void {
    const attached = entry.artifactIndex;
    if (attached === null) return;
    entry.artifactIndex = null;
    attached.stopDeciding();
  }

  /**
   * ONE index lane per live session, kept with the handle the entry HOLDS
   * under the write-throughs' identity fences, so every path that drops or
   * replaces the handle closes the lane, and a re-point opens the
   * replacement's own.
   *
   * It starts only once that handle is published. Replacing the worker's
   * selection retires the old lane before the new source is published.
   */
  function syncArtifactIndex(entry: ControllerEntry): void {
    const held = writeThroughHandleFor(entry);
    const attached = entry.artifactIndex;
    if (attached !== null) {
      if (attached.handle === held) return;
      detachArtifactIndex(entry);
    }
    if (held === null || entry.published !== held) return;
    const source = environment?.artifactIndexLane ?? null;
    if (source === null) return;
    const client = handleStreamClients.get(held);
    if (client === undefined) return;
    let lane: ArtifactIndexSession | null = null;
    let mode: OpenEpicState["artifactRecordMode"] = null;
    let serving = false;
    let stood = false;
    const acquiring = (state: ArtifactIndexState): boolean =>
      serving &&
      mode?.pair !== "state1" &&
      mode !== null &&
      !stood &&
      indexCanAnswerLanding(state) &&
      state.authorityEpoch === null;
    const next: AttachedArtifactIndex = {
      handle: held,
      session: null,
      displaySession: null,
      isAcquiring: () => lane !== null && acquiring(lane.store.getState()),
      stopDeciding: () => undefined,
    };
    entry.artifactIndex = next;
    let stopStanding: (() => void) | null = null;
    const releaseLane = (): void => {
      stopStanding?.();
      stopStanding = null;
      lane?.dispose();
      lane = null;
      stood = false;
    };
    const syncStanding = (): boolean => {
      const standing = lane?.store.getState();
      const sameEpoch =
        mode === null || standing?.authorityEpoch === mode.authorityEpoch;
      const session =
        serving && sameEpoch && (mode === null || standing?.indexConfirmed)
          ? lane
          : null;
      stood ||= session !== null;
      const displaySession = stood && sameEpoch ? lane : null;
      if (session === next.session && displaySession === next.displaySession)
        return false;
      next.session = session;
      next.displaySession = displaySession;
      return true;
    };
    const notify = (): void => {
      entry.tabSnapshots = new Map();
      emit();
    };
    const attachLane = (readPages: boolean): void => {
      const account = handleArtifactIndexAccounts.get(held) ?? null;
      const pages = held.artifactPages ?? null;
      lane =
        readPages && pages !== null
          ? openArtifactPageReaders(entry.epicId, pages, account)
          : openArtifactIndexSession(
              entry.epicId,
              source.streamClientFor(client),
              account,
              pages,
            );
      stopStanding = lane.store.subscribe((state, previous) => {
        if (entry.artifactIndex !== next) return;
        const acquisitionChanged = acquiring(state) !== acquiring(previous);
        if (syncStanding() || acquisitionChanged) notify();
      });
    };
    const selectsPages = (
      current: OpenEpicState["artifactRecordMode"],
    ): boolean => current?.pair === "state2Read1";

    const preservesDisplay = (
      current: OpenEpicState["artifactRecordMode"],
      sameSelection: boolean,
      revoked: boolean,
      changeReader: boolean,
    ): boolean =>
      TASK_STATE_SELECTION_SUPPORTED &&
      stood &&
      !revoked &&
      !changeReader &&
      (current === null || sameSelection);

    const decide = (): boolean | null => {
      const state = held.store.getState();
      const current = state.artifactRecordMode;
      const sameSelection = sameArtifactIndexMode(current, mode);
      const readPages = selectsPages(current);
      const served = readPages ? true : source.serves(client, state);
      const revoked =
        TASK_STATE_SELECTION_SUPPORTED &&
        (state.accessLost || state.epicDeleted !== null);
      const changeReader =
        current !== null &&
        lane !== null &&
        readPages !== (lane.pages !== undefined);
      const keepDisplayedLane = preservesDisplay(
        current,
        sameSelection,
        revoked,
        changeReader,
      );
      serving = served === true && !revoked;
      if (keepDisplayedLane) {
        mode = current ?? mode;
        lane?.setTaskSelectionHeld(!serving);
      } else {
        if (!serving || !sameSelection || changeReader) releaseLane();
        mode = current;
      }
      if (serving && lane === null) attachLane(readPages);
      return served;
    };
    const initial = decide();
    let decision = initial;
    syncStanding();
    const refresh = (): boolean | null => {
      if (entry.artifactIndex !== next) return null;
      const served = decide();
      const decisionChanged = decision !== served;
      decision = served;
      if (syncStanding() || decisionChanged) notify();
      return served;
    };
    const stopMode = TASK_STATE_SELECTION_SUPPORTED
      ? held.store.subscribe((state, previous) => {
          if (
            state.artifactRecordMode !== previous.artifactRecordMode ||
            state.installedArm !== previous.installedArm ||
            state.accessLost !== previous.accessLost ||
            state.epicDeleted !== previous.epicDeleted
          )
            refresh();
        })
      : null;
    const stopSupport: (() => void) | null =
      TASK_STATE_SELECTION_SUPPORTED || initial === null
        ? client.subscribeMethodSupport(() => {
            if (refresh() !== null && !TASK_STATE_SELECTION_SUPPORTED)
              stopSupport?.();
          })
        : null;
    const stopManifest =
      held.artifactPages === undefined
        ? null
        : subscribeNegotiatedManifests(refresh);
    next.stopDeciding = () => {
      stopManifest?.();
      stopMode?.();
      stopSupport?.();
      releaseLane();
    };
  }

  /**
   * Whether `handle`'s session reads its artifacts through the index lane, as
   * the seam decides it: `null` while its transport cannot say. A handle with
   * no stream client of its own reads its projection.
   */
  function canReadArtifactPages(handle: OpenEpicStoreHandle): boolean {
    return (
      handle.artifactPages !== undefined &&
      handle.store.getState().artifactRecordMode?.pair === "state2Read1"
    );
  }

  function readsThroughLane(handle: OpenEpicStoreHandle): boolean | null {
    if (canReadArtifactPages(handle)) return true;
    const client = handleStreamClients.get(handle);
    return client === undefined
      ? false
      : clientReadsThroughLane(client, handle.store.getState());
  }

  /** The same decision for the session on `client`. */
  function clientReadsThroughLane(
    client: IHostStreamClient<HostStreamRpcRegistry>,
    state: OpenEpicState | null,
  ): boolean | null {
    if (environment === null) return null;
    const source = environment.artifactIndexLane;
    return source === null ? false : source.serves(client, state);
  }

  /**
   * What `handle`'s session says of the artifacts a return wait holds, read
   * the way the seam decides that session reads them. The entry's index
   * session answers for the handle it is attached to. Any other handle on the
   * lane, the computer's candidate, is asked on a pin-only lane of the wait's
   * own: the candidate opens no index session until it is published, after
   * the move, and the wait has to know first what that computer holds. Until
   * the seam can decide, every answer is `pending`.
   */
  function returnPresenceFor(
    entry: ControllerEntry,
    handle: OpenEpicStoreHandle,
    onChange: () => void,
  ): ReturnArtifactPresence {
    const client = handleStreamClients.get(handle);
    if (client === undefined) return projectedPresence(handle);
    const decide = (): ReturnArtifactPresence | null => {
      const served = readsThroughLane(handle);
      if (served === null) return null;
      const source = environment?.artifactIndexLane ?? null;
      if (source === null || !served) return projectedPresence(handle);
      const attached = entry.artifactIndex;
      if (attached?.handle !== handle) {
        if (
          handle.artifactPages !== undefined &&
          canReadArtifactPages(handle)
        ) {
          const readers = createArtifactPageReaders(
            entry.epicId,
            handle.artifactPages,
          );
          const presence = pinnedPresence(readers, onChange);
          return {
            ...presence,
            close() {
              presence.close();
              readers.dispose();
            },
          };
        }
        return lanePresence(
          entry.epicId,
          indexLaneOn(source.streamClientFor(client)),
          onChange,
          TASK_STATE_SELECTION_SUPPORTED
            ? () => {
                const mode = handle.store.getState().artifactRecordMode;
                return mode?.pair === "state2Index1" &&
                  readsThroughLane(handle) === true
                  ? mode.authorityEpoch
                  : null;
              }
            : undefined,
        );
      }
      return attached.session === null
        ? null
        : pinnedPresence(attached.session, onChange);
    };
    return decidedPresence(
      decide,
      (listener) => {
        const stop = client.subscribeMethodSupport(listener);
        if (!TASK_STATE_SELECTION_SUPPORTED) return stop;
        const stopManifest =
          handle.artifactPages === undefined
            ? null
            : subscribeNegotiatedManifests(listener);
        const stopMode = handle.store.subscribe((state, previous) => {
          if (
            state.artifactRecordMode !== previous.artifactRecordMode ||
            state.installedArm !== previous.installedArm
          )
            listener();
        });
        listeners.add(listener);
        return () => {
          stop();
          stopMode();
          stopManifest?.();
          listeners.delete(listener);
        };
      },
      onChange,
      TASK_STATE_SELECTION_SUPPORTED
        ? () => {
            const attached = entry.artifactIndex;
            if (attached?.handle === handle && attached.session !== null)
              return attached.session;
            if (canReadArtifactPages(handle)) return handle.artifactPages;
            const state = handle.store.getState();
            return state.artifactRecordMode ?? state.installedArm;
          }
        : undefined,
    );
  }

  // ── Write-throughs ────────────────────────────────────────────────────────

  /** The handle this entry's write-throughs belong on right now, if any. */
  function writeThroughHandleFor(
    entry: ControllerEntry,
  ): OpenEpicStoreHandle | null {
    if (entries.get(entry.epicId) !== entry || signedOutFence) return null;
    const handle = entry.session?.handle ?? null;
    // A session built under another identity is on its way out (the run's
    // identity arm discards it); it writes nothing into this one's caches.
    if (handle === null || handle.userId !== readUserId()) return null;
    return handle;
  }

  function detachWriteThroughs(entry: ControllerEntry): void {
    const attached = entry.writeThroughs;
    if (attached === null) return;
    entry.writeThroughs = null;
    attached.attachment?.detach();
  }

  /**
   * ONE set of write-throughs per live session, for as long as the entry
   * holds it - not only while a pane shows it, and not only during the
   * metadata hold.
   *
   * Reconciled rather than attached-and-detached at each site: the target is
   * a pure function of the entry (the handle it holds, the Query client, the
   * cache user, the auth epoch), so every path that drops or replaces the
   * handle - suspend, park, cap eviction, a re-point's replacement, sign-out,
   * a failed construction, the last tab closing - tears them down by making
   * the target change, and none can forget to. A re-point MOVES them: the
   * replacement is a different handle.
   *
   * Keyed on the handle the entry HOLDS (`session`), which leads the
   * published one by a microtask. That lead is load-bearing: a warm handle
   * that already carries its title ends the metadata hold in the same tick it
   * is acquired, and the tab record has to be written before that hold lets
   * the session go.
   */
  function syncWriteThroughs(entry: ControllerEntry): void {
    const wanted = writeThroughHandleFor(entry);
    const queryClient = environment?.queryClient ?? null;
    const cacheUserId = useAuthStore.getState().contextMetadata?.userId ?? null;
    const attached = entry.writeThroughs;
    if (
      attached !== null &&
      attached.handle === wanted &&
      attached.queryClient === queryClient &&
      attached.cacheUserId === cacheUserId &&
      attached.authEpoch === authEpoch
    ) {
      // Same session: membership may have grown (a duplicate, a tab opened in
      // this window for an epic already live), so seed the newcomers.
      attached.attachment?.refreshTabNames();
      return;
    }
    detachWriteThroughs(entry);
    if (wanted === null) return;
    const record: AttachedWriteThroughs = {
      handle: wanted,
      queryClient,
      cacheUserId,
      authEpoch,
      attachment: null,
    };
    // Set BEFORE attaching: attaching writes at once, and `isCurrent` has to
    // find this record installed for that first write.
    entry.writeThroughs = record;
    record.attachment = attachEpicSessionWriteThroughs({
      epicId: entry.epicId,
      handle: wanted,
      readTabIds: () => Array.from(entry.tabs.keys()),
      queryClient,
      cacheUserId,
      // Re-checked at WRITE time: a notification already in flight when the
      // handle is dropped or the identity ends must not write.
      isCurrent: () =>
        entry.writeThroughs === record &&
        record.authEpoch === authEpoch &&
        !signedOutFence &&
        entry.session?.handle === wanted,
    });
  }

  function visiblePublishedHandle(
    entry: ControllerEntry,
  ): OpenEpicStoreHandle | null {
    const { published } = entry;
    if (published === null || entry.personalRoute === null) return published;
    // A cold refusal has no canvas to preserve. Keep its handle in the
    // registry for the swap, but show the ordinary opening or Retry surface
    // instead of its stale snapshot error underneath the new presentation.
    const state = published.store.getState();
    if (
      !state.snapshotLoaded &&
      (state.accessLost || state.aheadTakenBack === "refused")
    )
      return null;
    return published;
  }

  function tabSnapshotFor(
    entry: ControllerEntry,
    tabId: string,
  ): EpicSessionTabSnapshot {
    const cached = entry.tabSnapshots.get(tabId);
    if (cached !== undefined) return cached;
    const ownership = entry.tabs.get(tabId)?.ownership;
    const desktopOwnershipClaimed = ownership === "claimed";
    const ownershipClaimed = desktopOwnershipClaimed || ownership === "browser";
    const published = visiblePublishedHandle(entry);
    const handle =
      ownershipClaimed && !isEpicParked(entry.epicId) ? published : null;
    const next: EpicSessionTabSnapshot = {
      desktopOwnershipClaimed,
      handle,
      // Follows the PUBLISHED session, as the provider's state did: `null`
      // in the microtask between an acquisition and its publish.
      sessionHostId:
        published === null ? null : (entry.session?.hostId ?? null),
      sessionHostClient: handle === null ? null : entry.sessionHostClient,
      // Follows the PUBLISHED handle: the lane is attached to the held one,
      // which leads it by a microtask.
      ...artifactIndexTabSnapshot(entry.artifactIndex, handle),
      presentation: entry.presentation,
    };
    // Stable BY VALUE across invalidations: every reconcile pass invalidates
    // the cache, and a fresh object per pass would re-render every provider
    // of this epic on each selection or host-row notification.
    const previous = entry.lastTabSnapshots.get(tabId);
    const snapshot =
      previous !== undefined && sameTabSnapshot(previous, next)
        ? previous
        : next;
    entry.tabSnapshots.set(tabId, snapshot);
    entry.lastTabSnapshots.set(tabId, snapshot);
    return snapshot;
  }

  function presentUnserved(
    entry: ControllerEntry,
    targetHostId: string,
    unserved: EpicSessionUnserved,
  ): void {
    publishPresentation(entry, {
      kind: "failed",
      targetHostId,
      originalHostId: entry.originalHostId,
      unserved,
    });
  }

  /**
   * What opens a pool task whose session is `unserved`, or `null` when that
   * cannot be read - which keeps today's card, Retry included. A `lanes`
   * cause is resolved here, on the transport that refused them: the worker
   * reads method support as three values and cannot tell which side is
   * behind.
   */
  function readUnserved(
    handle: OpenEpicStoreHandle,
  ): EpicSessionUnserved | null {
    const { poolTaskStatus, poolTaskUnserved } = handle.store.getState();
    if (poolTaskStatus !== "unserved") return null;
    if (poolTaskUnserved === "task") return "computer";
    const client = handleStreamClients.get(handle);
    const guidance = EPIC_LANE_METHODS.map(
      (method) => client?.getMethodUpgradeGuidance?.(method) ?? null,
    );
    if (guidance.some((entry) => entry?.clientShouldUpgrade === true))
      return "update-app";
    if (guidance.some((entry) => entry?.hostShouldUpgrade === true))
      return "computer";
    return null;
  }

  function showsUnserved(presentation: EpicSessionPresentationState): boolean {
    return (
      presentation.kind === "failed" && presentation.unserved !== undefined
    );
  }

  /** Ends every lift this entry holds; see `ControllerEntry.unservedLifts`. */
  function stopUnservedLifts(entry: ControllerEntry): void {
    for (const stop of Array.from(entry.unservedLifts)) stop();
  }

  /**
   * The lifts holding the controller's one paced pool dial, each with the
   * entry it waits for. One dial for every waiting card, so N cards cost one
   * dial per rung rather than N.
   */
  const poolDialHolders = new Map<() => void, ControllerEntry>();
  let stopPoolDial: (() => void) | null = null;

  /**
   * Holds the pool dial for `lift` until the returned release: started by the
   * first holder and stopped with the last.
   */
  function holdPoolDial(lift: () => void, entry: ControllerEntry): () => void {
    poolDialHolders.set(lift, entry);
    stopPoolDial ??= dialPoolUntilStopped();
    return () => {
      if (!poolDialHolders.delete(lift) || poolDialHolders.size > 0) return;
      stopPoolDial?.();
      stopPoolDial = null;
    };
  }

  /**
   * Dials the pool on a widening schedule until stopped: 1 s, doubling to
   * 30 s, on a process rebuild pacer. Each attempt brings the shared pool
   * session to the end of one attach, so `readyRemoteSessionServes` answers
   * off that session's `openAck`. A pool still refusing the session ends each
   * attempt terminally and changes nothing on screen. Before each attempt a
   * holder whose card or entry is gone is let go, so a dial never outlives
   * every card it serves.
   */
  function dialPoolUntilStopped(): () => void {
    const pacer = processReconnectEngine().createRebuildPacer();
    // The refusing session's own close is the streak's first quick close, so
    // the first attempt waits the first rung rather than none.
    pacer.markBuilt(Date.now(), POOL_HOST_ID);
    pacer.nextRebuildDelayMs(Date.now());
    let stopped = false;
    let timer: number | null = null;
    let inFlight: AbortController | null = null;
    const schedule = (): void => {
      if (stopped) return;
      timer = window.setTimeout(run, pacer.nextRebuildDelayMs(Date.now()));
    };
    const run = (): void => {
      timer = null;
      for (const [lift, owner] of Array.from(poolDialHolders)) {
        if (
          entries.get(owner.epicId) !== owner ||
          !showsUnserved(owner.presentation)
        )
          lift();
      }
      if (stopped) return;
      const attempt = environment?.attemptSharedSession ?? null;
      if (attempt === null) {
        schedule();
        return;
      }
      const controller = new AbortController();
      inFlight = controller;
      pacer.markBuilt(Date.now(), POOL_HOST_ID);
      void attempt(POOL_HOST_ID, controller.signal)
        .catch(() => undefined)
        .finally(() => {
          if (inFlight === controller) inFlight = null;
          schedule();
        });
    };
    schedule();
    return () => {
      stopped = true;
      if (timer !== null) window.clearTimeout(timer);
      inFlight?.abort();
    };
  }

  /**
   * An unserved task clears by itself. Once the pool serves the task lanes
   * again - the reconnect a redeploy produces - the entry rebuilds exactly as
   * Retry does. Read off the refused handle's own transport, which stays open
   * for as long as the caller keeps the handle. A transport that ended on its
   * own fatal (a pool missing this app's RPC floor) reports nothing again and
   * nothing else on a window a computer serves dials the pool, so while it is
   * closed the lift holds the controller's pool dial and reads the next ready
   * session of the handle's own account.
   *
   * Registered in `entry.unservedLifts`; the returned stop is idempotent.
   */
  function watchUnservedLift(
    entry: ControllerEntry,
    handle: OpenEpicStoreHandle,
  ): () => void {
    const client = handleStreamClients.get(handle);
    if (client === undefined) return () => undefined;
    const userId = handle.userId;
    const lanesServed = (): boolean =>
      client.isClosed()
        ? userId !== null &&
          readyRemoteSessionServes(POOL_HOST_ID, userId, EPIC_LANE_METHODS)
        : EPIC_LANE_METHODS.every(
            (method) => client.getMethodSupport(method) === "supported",
          );
    // A transport that already ended served nothing this entry saw, so the
    // first ready session that serves the lanes is the change.
    let served = !client.isClosed() && lanesServed();
    let stopped = false;
    let releaseDial: (() => void) | null = null;
    const unsubscribes: (() => void)[] = [];
    const stop = (): void => {
      if (stopped) return;
      stopped = true;
      entry.unservedLifts.delete(stop);
      for (const unsubscribe of unsubscribes) unsubscribe();
      releaseDial?.();
    };
    const check = (): void => {
      if (stopped) return;
      if (entries.get(entry.epicId) !== entry) {
        stop();
        return;
      }
      const wasServed = served;
      served = lanesServed();
      if (wasServed || !served) return;
      if (showsUnserved(entry.presentation)) retry(entry.epicId);
    };
    const dialWhileClosed = (): void => {
      if (!stopped) releaseDial ??= holdPoolDial(stop, entry);
    };
    entry.unservedLifts.add(stop);
    unsubscribes.push(
      client.subscribeMethodSupport(check),
      subscribeRemoteSessionReadiness(check),
    );
    if (client.isClosed()) dialWhileClosed();
    else unsubscribes.push(client.onClosed(dialWhileClosed));
    return stop;
  }

  function present(
    entry: ControllerEntry,
    kind: EpicSessionPresentationState["kind"],
    targetHostId: string | null,
  ): void {
    publishPresentation(entry, {
      kind,
      targetHostId,
      originalHostId: entry.originalHostId,
    });
  }

  function publishPresentation(
    entry: ControllerEntry,
    next: EpicSessionPresentationState,
  ): void {
    // A gap names no server, so nothing behind it is pending: the run it
    // replaces ends in the same pass.
    if (
      next.kind === "failed" &&
      next.targetHostId !== null &&
      next.unserved === undefined &&
      // A cold refusal has no prior canvas to keep showing. Let the
      // shell offer Retry at the deadline even while the new lane opens.
      !(
        entry.personalRoute?.kind === "found" &&
        visiblePublishedHandle(entry) === null
      ) &&
      entry.run?.hasPendingSuccessor() === true
    )
      next = { ...next, successorPending: true };
    if (
      next.kind === "failed" &&
      next.targetHostId === POOL_HOST_ID &&
      isFollowingMovedTask(entry)
    ) {
      stopFollowingMovedTask(entry);
      return;
    }
    if (!showsUnserved(next)) stopUnservedLifts(entry);
    // Idempotent by value: a run re-presents on every pass, and a fresh object
    // per pass would wake every subscriber for nothing.
    if (presentationEquals(entry.presentation, next)) return;
    entry.presentation = next;
    publishSnapshots(entry);
  }

  // ── A task that moved away from its computer ──────────────────────────────

  /** The registry keeps the words of a task that is being followed. */
  function setMovedAwayFrom(
    entry: ControllerEntry,
    hostId: string | null,
  ): void {
    entry.movedAwayFrom = hostId;
    if (hostId === null) registry.followedEpics.delete(entry.epicId);
    else registry.followedEpics.add(entry.epicId);
  }

  /** The window still shows the old computer's session, words included. */
  function isFollowingMovedTask(entry: ControllerEntry): boolean {
    return (
      entry.movedAwayFrom !== null &&
      entry.session?.hostId === entry.movedAwayFrom
    );
  }

  /**
   * The pool did not take the window over. It stays as it was, on the old
   * computer's session, without a failure card: the next question about the
   * move tries again.
   */
  function stopFollowingMovedTask(entry: ControllerEntry): void {
    setMovedAwayFrom(entry, null);
    entry.poolRetry = null;
    emit();
    requestReconcile(entry.epicId);
  }

  function followMovedTask(epicId: string, fromHostId: string): boolean {
    const entry = entries.get(epicId);
    if (entry === undefined || readChosenHostId(entry) !== fromHostId)
      return false;
    setMovedAwayFrom(entry, fromHostId);
    emit();
    requestReconcile(epicId);
    return entries.get(epicId)?.movedAwayFrom === fromHostId;
  }

  function movedTaskIsBack(epicId: string): void {
    const entry = entries.get(epicId);
    if (entry === undefined || entry.movedAwayFrom === null) return;
    setMovedAwayFrom(entry, null);
    // The seed named the create race's host; a return is the ordinary one.
    if (entry.seededCreateHost) {
      entry.seededCreateHost = false;
      entry.requestedHostId = null;
    }
    emit();
    requestReconcile(epicId);
  }

  // ── Environment, selection and identity ───────────────────────────────────

  function resolveClient(
    hostId: string | null,
  ): HostClient<HostRpcRegistry> | null {
    if (hostId === null || environment === null) return null;
    return environment.resolveHostClient(hostId);
  }

  function readUserId(): string | null {
    return useAuthStore.getState().profile?.userId ?? null;
  }

  function adoptLegacyOpenEpicKey(epicId: string, userId: string): void {
    // Both non-null, explicitly: `openEpicKey(null, …)` is the ANONYMOUS
    // bucket, and adopting that into an account's bucket would be its own
    // leak. Consulted once, at handle creation.
    const legacyEmail = useAuthStore.getState().profile?.email ?? null;
    if (legacyEmail === null) return;
    adoptLegacyPersistedKey(
      openEpicKey(userId, epicId),
      openEpicKey(legacyEmail, epicId),
    );
  }

  /**
   * The create-host seed answers ONE question - which host can serve this epic
   * while its cloud record is still being written - and must not outrank a
   * later derivation move. Given up on the MOVE, not on a timer: `null` is
   * the authority's DETACHED default rather than a move, so the first non-null
   * answer is adopted as the baseline instead of acted on.
   */
  function observeServingPeerMove(
    entry: ControllerEntry,
    servingHostId: string | null,
  ): void {
    if (entry.lastLoggedServingHostId !== servingHostId) {
      const category = (hostId: string | null): string => {
        if (hostId === null) return "none";
        if (hostId === POOL_HOST_ID) return "pool";
        return hostId === entry.originalHostId
          ? "original-computer"
          : "computer";
      };
      appLogger.info("[epic-return] serving peer changed", {
        epic: entry.epicId,
        from: category(entry.lastLoggedServingHostId),
        to: category(servingHostId),
      });
      entry.lastLoggedServingHostId = servingHostId;
    }
    if (servingHostId === null) return;
    const previous = entry.lastServingHostId;
    entry.lastServingHostId = servingHostId;
    if (previous === null || previous === servingHostId) return;
    if (!entry.seededCreateHost) return;
    entry.seededCreateHost = false;
    entry.requestedHostId = null;
  }

  // ── Desktop ownership, per tab ────────────────────────────────────────────

  /**
   * Claim the tabs that are about to need a session: one a pane is showing,
   * or an unnamed one whose entry is acquiring for its metadata. Everything
   * else stays `unclaimed`, as a hidden tab always was.
   */
  function claimTabsInDemand(entry: ControllerEntry): void {
    const surfaced = surfaces.get(entry.epicId);
    const canClaimRestored = !signedOutFence && readUserId() !== null;
    for (const [tabId, membership] of entry.tabs) {
      if (membership.ownership !== "unclaimed") continue;
      const shown = surfaced?.has(tabId) === true;
      const holdsMetadataDemand = !entry.suspended && !tabHasRealName(tabId);
      const holdsOwedDemand =
        !entry.suspended && registry.owedWrites.has(entry.epicId);
      const holdsRestoredRequest =
        canClaimRestored && membership.restoredClaimRequested;
      if (
        shown ||
        holdsMetadataDemand ||
        holdsOwedDemand ||
        holdsRestoredRequest
      )
        claimTab(entry, tabId);
    }
  }

  function claimRestoredTab(epicId: string, tabId: string): void {
    const entry = entries.get(epicId);
    const membership = entry?.tabs.get(tabId);
    if (
      signedOutFence ||
      readUserId() === null ||
      entry === undefined ||
      membership === undefined ||
      membership.ownership !== "unclaimed" ||
      getDesktopEpicOwnershipBridge() === null
    )
      return;
    membership.restoredClaimRequested = true;
    claimTab(entry, tabId);
  }

  function claimTab(entry: ControllerEntry, tabId: string): void {
    const membership = entry.tabs.get(tabId);
    if (membership === undefined) return;
    if (getDesktopEpicOwnershipBridge() === null) {
      membership.restoredClaimRequested = false;
      membership.ownership = "browser";
      return;
    }
    membership.ownership = "claiming";
    // Captured BEFORE the await, both of them. The membership OBJECT, not the
    // tab id: a tab closed and reopened under the same id is a new membership
    // with its own claim, and an old reply - a denial above all, which
    // discards the tab - must not land on it. The auth epoch, because a
    // long-lived controller has no effect cleanup to cancel this continuation
    // when the identity it was issued under ends.
    const issuedEpoch = authEpoch;
    const issuedRoute = desktopRestoredRouteRevision();
    void claimDesktopEpicOwnership(tabId, entry.epicId).then((claim) => {
      const live = entries.get(entry.epicId);
      const current = live?.tabs.get(tabId);
      if (
        live !== entry ||
        current !== membership ||
        issuedEpoch !== authEpoch
      ) {
        // A grant nobody holds is handed back - unless a NEWER membership of
        // the same tab id is already holding or seeking the claim, in which
        // case it is that membership's to keep or release.
        const heldByNewer =
          live === entry &&
          current !== undefined &&
          (current.ownership === "claiming" || current.ownership === "claimed");
        if (claim.ok && !heldByNewer) sendRelease(tabId, claim.admission);
        return;
      }
      if (claim.ok) {
        membership.restoredClaimRequested = false;
        membership.claimHeld = true;
        membership.claimAdmission = claim.admission;
        membership.ownership = "claimed";
        requestReconcile(entry.epicId);
        return;
      }
      if ("unadmitted" in claim) {
        // Main had no admission for it yet: claimed again once one is applied.
        membership.ownership = "unclaimed";
        if (issuedRoute !== desktopRestoredRouteRevision())
          requestReconcile(entry.epicId);
        return;
      }
      membership.restoredClaimRequested = false;
      membership.ownership = "denied";
      denyTab(entry, tabId, claim.currentOwner);
    });
  }

  /**
   * Another window owns this TAB, so this one gives the tab up. Not "another
   * window has this epic open": `EpicWindowOwnership.claim` keys on `tabId`
   * and never compares `epicId`, so a denial means the same tab id exists in
   * two windows (a move/restore race). Two windows CAN hold the same epic live
   * at once with different tab ids.
   *
   * Involuntary either way - no confirmation was shown - so retained buffers
   * stay: the departing membership releases with `"keep"`.
   */
  function denyTab(
    entry: ControllerEntry,
    tabId: string,
    currentOwner: string,
  ): void {
    const bridge = getDesktopEpicOwnershipBridge();
    // Told BEFORE the tab record goes, so a provider mounted for it can still
    // find its own tab in the event.
    for (const listener of Array.from(deniedListeners)) {
      listener(entry.epicId, tabId);
    }
    const cleanupPatch = useEpicCanvasStore.getState().discardTabState(tabId);
    void (async () => {
      if (bridge !== null && cleanupPatch !== null) {
        await bridge.perWindowState.update(cleanupPatch);
      }
      if (bridge !== null) await bridge.requestFocus(currentOwner);
    })();
  }

  /**
   * Put every desktop membership of `entry` back to `unclaimed`, as a FRESH
   * membership object so a claim still in flight for the old one is dropped
   * by `claimTab`'s identity fence. `browser`/`denied` are left alone: there
   * is nothing to claim, or the tab is already on its way out.
   *
   * `releaseHeld` says whether the claims still have to be handed back here
   * (an auth boundary) or already were by whoever told us (the registry's
   * release listener).
   */
  function resetDesktopMemberships(
    entry: ControllerEntry,
    releaseHeld: boolean,
  ): void {
    for (const [tabId, membership] of Array.from(entry.tabs)) {
      if (
        membership.ownership !== "claimed" &&
        membership.ownership !== "claiming"
      ) {
        if (releaseHeld) membership.restoredClaimRequested = false;
        continue;
      }
      if (releaseHeld) releaseTabClaim(tabId, membership);
      entry.tabs.set(tabId, {
        ownership: "unclaimed",
        claimHeld: false,
        restoredClaimRequested: false,
      });
    }
  }

  /**
   * The registry released this epic's desktop ownership: a cap eviction, a
   * dead retirement, an identity discard - every route out of the registry
   * except a re-point and a park (`pendingPark`), which keep it on purpose.
   *
   * ONE owner for the claimed flag, reconciled to what actually happened: the
   * memberships go back to `unclaimed`, so the next demand RE-CLAIMS before it
   * acquires and another window's denial is seen. Left `claimed`, a re-shown
   * tab would skip the claim and publish a session for a tab that now belongs
   * to someone else.
   */
  function onOwnershipReleased(epicId: string): void {
    const entry = entries.get(epicId);
    if (entry === undefined) return;
    resetDesktopMemberships(entry, false);
    publishSnapshots(entry);
    requestReconcile(epicId);
  }

  /**
   * The identity these entries were built under has ended (sign-out, or a
   * different user). The provider got this boundary from being unmounted with
   * the auth-gated surface; the controller outlives that surface - its bridge
   * is mounted above it - so it is stated:
   *
   *  - every pending continuation is invalidated (`authEpoch`, and each run);
   *  - the ladder is disarmed, so nothing retries into the next identity;
   *  - the create-host seed is dropped - it was a fact about the last user's
   *    create race;
   *  - desktop claims are handed back and re-issued on the next demand;
   *  - a hidden entry suspends. A surfaced one resumes when its inputs move,
   *    which for a user switch is this same notification.
   *
   * Sessions themselves are not touched here: `disposeAll` (sign-out) and the
   * run's identity arm (user switch) own that, as before.
   */
  function onAuthBoundary(): void {
    authEpoch += 1;
    // These in-memory drafts and comments can outlive their composing views.
    useCommentThreadsStore.setState({ draftByEpicId: {} });
    useAnchoredDraftStore.getState().clearDrafts();
    usePendingCommentStore.getState().clear();
    usePendingThreadChangeStore.getState().clear();
    clearThreadDrafts();
    clearCommentIds();
    for (const entry of Array.from(entries.values())) {
      cancelRun(entry);
      cancelGapDeadline(entry);
      // A card shown for the account that ended waits for nothing now, and
      // must not dial the pool as the next one.
      stopUnservedLifts(entry);
      // Nothing writes after the identity ends - the Query-cache subscription
      // above all, which would otherwise outlive the sign-out.
      detachWriteThroughs(entry);
      detachArtifactIndex(entry);
      entry.backoff.cancel();
      clearAutomaticReturn(entry);
      entry.requestedHostId = null;
      entry.seededCreateHost = false;
      entry.personalRoute = null;
      setMovedAwayFrom(entry, null);
      entry.poolRetry = null;
      resetDesktopMemberships(entry, true);
      if (!surfaceIsSeen(entry.epicId)) suspend(entry);
      publishSnapshots(entry);
    }
  }

  function releaseTabClaim(tabId: string, membership: TabMembership): void {
    if (membership.claimHeld) {
      membership.claimHeld = false;
      sendRelease(tabId, membership.claimAdmission);
    }
  }

  /**
   * A release main refused for want of an admission leaves this window the
   * tab's owner there, so it is kept and sent again once one is applied.
   */
  function sendRelease(tabId: string, admission: number | undefined): void {
    const issuedRoute = desktopRestoredRouteRevision();
    void releaseDesktopEpicOwnership(tabId, admission).then((result) => {
      if (result === undefined || result.released) return;
      refusedReleases.add(tabId);
      const latest = currentOwnershipAdmission();
      // Refused after an admission was already applied: no later one comes.
      if (
        issuedRoute !== desktopRestoredRouteRevision() ||
        (latest !== undefined && latest !== admission)
      )
        resendRefusedReleases();
    });
  }

  /** A tab this window holds again keeps its claim: its old release goes. */
  function resendRefusedReleases(): void {
    for (const tabId of Array.from(refusedReleases)) {
      refusedReleases.delete(tabId);
      const heldAgain = Array.from(entries.values()).some((entry) => {
        const ownership = entry.tabs.get(tabId)?.ownership;
        return ownership === "claiming" || ownership === "claimed";
      });
      if (!heldAgain) sendRelease(tabId, currentOwnershipAdmission());
    }
  }

  // ── Membership ────────────────────────────────────────────────────────────

  function createEntry(epicId: string): ControllerEntry {
    const requestedHostId = sessionCreatedEpicHostId(epicId);
    const servingHostId = servingPeerHostIdOf(
      useSelectionAuthorityStore.getState().servingPeer,
    );
    return {
      epicId,
      tabs: new Map(),
      session: null,
      published: null,
      demandHeld: false,
      suspended: false,
      constructionFailed: false,
      requestedHostId,
      personalRoute: null,
      seededCreateHost: requestedHostId !== null,
      movedAwayFrom: null,
      lastServingHostId: servingHostId,
      lastLoggedServingHostId: servingHostId,
      originalHostId: null,
      retryGeneration: 0,
      poolRetry: null,
      automaticReturn: null,
      presentation: {
        kind: "establishing",
        targetHostId: requestedHostId ?? servingHostId,
        originalHostId: null,
      },
      backoff: createSessionRebuildBackoff(),
      backoffScopeKey: null,
      run: null,
      runKey: null,
      gapDeadline: null,
      gapKey: null,
      metadataHold: null,
      sessionHostClient: null,
      unsubscribeSessionReplacement: null,
      unservedLifts: new Set(),
      ownComputerHold: null,
      tabSnapshots: new Map(),
      lastTabSnapshots: new Map(),
      suspendedInputKey: null,
      metadataDemandSpent: false,
      writeThroughs: null,
      artifactIndex: null,
    };
  }

  function syncOpenTabs(
    open: ReadonlyMap<string, ReadonlyArray<string>>,
  ): void {
    const touched: string[] = [];
    for (const [epicId, tabIds] of open) {
      let entry = entries.get(epicId);
      const created = entry === undefined;
      if (entry === undefined) {
        entry = createEntry(epicId);
        entries.set(epicId, entry);
      }
      const joined = joinTabs(entry, tabIds);
      decideJoinDemand(entry, created, joined);
      if (joined.length > 0 && !created) restartRunIfSessionless(entry);
      const departed = departTabs(entry, tabIds);
      if (joined.length > 0 || departed) touched.push(epicId);
    }
    for (const [epicId, entry] of Array.from(entries)) {
      if (open.has(epicId)) continue;
      leave(entry);
    }
    for (const epicId of touched) requestReconcile(epicId);
  }

  /**
   * A FRESH demand - a new pane, a new tab - on an entry with no live session
   * acquires, whatever the run key says. This is the corpse window: a runtime
   * fatal leaves the entry `failed` under an unchanged key until Retry, and a
   * surface that arrives meanwhile must get a rebuilt handle from the seam
   * rather than inherit the wait.
   */
  function restartRunIfSessionless(entry: ControllerEntry): void {
    const session = entry.session;
    if (session !== null && !isEpicSessionHandleDead(session.handle)) return;
    if (
      entry.run !== null &&
      entry.presentation.kind === "establishing" &&
      entry.presentation.targetHostId === POOL_HOST_ID
    )
      return;
    cancelRun(entry);
  }

  /** Add the tabs new to this entry; returns the ids added. */
  function joinTabs(
    entry: ControllerEntry,
    tabIds: ReadonlyArray<string>,
  ): ReadonlyArray<string> {
    const joined: string[] = [];
    for (const tabId of tabIds) {
      if (entry.tabs.has(tabId)) continue;
      entry.tabs.set(tabId, {
        // No desktop bridge means nothing to claim, now or later.
        ownership:
          getDesktopEpicOwnershipBridge() === null ? "browser" : "unclaimed",
        claimHeld: false,
        restoredClaimRequested: false,
      });
      joined.push(tabId);
    }
    return joined;
  }

  /**
   * MEMBERSHIP is unconditional; a SESSION needs demand, and demand has two
   * sources: a pane showing the tab, or unobserved metadata (a task created in
   * this run still waits for its name). Any other hidden tab has neither, so its
   * entry starts suspended - exactly what it was before tabs owned sessions,
   * and what keeps N restored tabs from building N workers at boot.
   */
  function decideJoinDemand(
    entry: ControllerEntry,
    created: boolean,
    joined: ReadonlyArray<string>,
  ): void {
    const awaitsTitle =
      Object.hasOwn(
        useEpicCanvasStore.getState().pendingEpicTitles,
        entry.epicId,
      ) && joined.some((tabId) => !tabHasRealName(tabId));
    if (created) {
      if (!surfaceIsSeen(entry.epicId) && !awaitsTitle) suspend(entry);
      return;
    }
    // An unnamed tab joining an entry that never had a session is the same
    // demand arriving late. One that was parked or evicted stays released.
    if (!awaitsTitle || !entry.suspended) return;
    if (entry.metadataDemandSpent || isEpicParked(entry.epicId)) return;
    entry.suspended = false;
  }

  /** Drop the tabs no longer open; returns whether any left. */
  function departTabs(
    entry: ControllerEntry,
    tabIds: ReadonlyArray<string>,
  ): boolean {
    let departed = false;
    for (const [tabId, membership] of Array.from(entry.tabs)) {
      if (tabIds.includes(tabId)) continue;
      // A departing membership releases only ITS claim; the session stays
      // for the tabs that remain.
      membership.restoredClaimRequested = false;
      entry.tabs.delete(tabId);
      entry.lastTabSnapshots.delete(tabId);
      releaseTabClaim(tabId, membership);
      departed = true;
    }
    return departed;
  }

  function tabHasRealName(tabId: string): boolean {
    return isRealEpicTitle(useEpicCanvasStore.getState().tabsById[tabId]?.name);
  }

  // A missing directory row or a booting row with no owner cannot prove
  // that this computer acted on the viewer's behalf.
  function belongsToViewer(hostId: string): boolean {
    const owner = readHostDirectoryEntry(hostId)?.owner;
    return owner?.kind === "user" && owner.id === readUserId();
  }

  function redirectTeamRefusal(
    handle: OpenEpicStoreHandle,
    route: PersonalRoute | null,
  ): "handled" | "checking" | "unhandled" {
    const entry = entries.get(handle.epicId);
    if (
      entry?.session?.handle !== handle ||
      handle.userId !== readUserId() ||
      handle.hostId === POOL_HOST_ID
    )
      return "unhandled";
    const previous = entry.personalRoute;
    if (route?.kind === "checking") {
      if (previous?.kind === "found") {
        // The personal computer also refused. Only the person's pool can
        // settle this, and no computer gets a second try.
        route = { kind: "found", computers: [] };
      } else if (previous === null && belongsToViewer(handle.hostId)) {
        return "unhandled";
      }
    } else if (previous?.kind !== "checking") return "unhandled";
    entry.personalRoute = route;
    entry.originalHostId = null;
    requestReconcile(entry.epicId);
    return route?.kind === "checking" ? "checking" : "handled";
  }

  // A task's own computer can return without the app-wide selection moving.
  // The authority and directory both wake reconciliation. A later change of
  // ownership must never send the task to another team's computer.
  function personalTarget(
    entry: ControllerEntry,
    route: PersonalRoute,
  ): string | null {
    if (route.kind === "checking") return null;
    // Don't move an open task simply because a chat computer came online.
    if (
      entry.session?.hostId === POOL_HOST_ID &&
      entry.session.handle.store.getState().poolTaskStatus !== "unserved"
    )
      return POOL_HOST_ID;
    if (route.computers.length === 0) return POOL_HOST_ID;
    const { leases } = useSelectionAuthorityStore.getState();
    for (const id of route.computers) {
      if (id === POOL_HOST_ID) continue;
      const row = readHostDirectoryEntry(id);
      if (
        row === null ||
        !isMachineHostDirectoryEntry(row) ||
        row.owner?.kind !== "user" ||
        row.owner.id !== readUserId()
      )
        continue;
      if (
        entry.session?.hostId === id ||
        leases.some((lease) => lease.hostId === id && lease.status === "ready")
      )
        return id;
    }
    return POOL_HOST_ID;
  }

  function readTargetHostId(entry: ControllerEntry): string | null {
    if (entry.personalRoute !== null)
      return personalTarget(entry, entry.personalRoute);
    const chosen = readChosenHostId(entry);
    return chosen !== null && chosen === entry.movedAwayFrom
      ? POOL_HOST_ID
      : chosen;
  }

  /** The host the window goes to by request or selection, moved task or not. */
  function readChosenHostId(entry: ControllerEntry): string | null {
    const selection = useSelectionAuthorityStore.getState();
    return (
      entry.requestedHostId ??
      servingPeerHostIdOf(selection.servingPeer) ??
      // T2 temporarily publishes no serving peer while the pool reconnects.
      // A task already establishing on it owns the remainder of its deadline.
      (selection.attached &&
      (entry.session?.hostId === POOL_HOST_ID ||
        (entry.presentation.targetHostId === POOL_HOST_ID &&
          (entry.presentation.kind === "failed" ||
            (entry.presentation.kind === "establishing" &&
              entry.run !== null))))
        ? POOL_HOST_ID
        : null)
    );
  }

  /** The inputs a SURFACED suspended entry watches to know it may rebuild. */
  function readInputKey(entry: ControllerEntry): string {
    return [
      readUserId() ?? "",
      readTargetHostId(entry) ?? "",
      String(entry.retryGeneration),
    ].join(KEY_SEPARATOR);
  }

  function suspend(entry: ControllerEntry): void {
    if (entry.session?.hostId !== POOL_HOST_ID) {
      entry.unsubscribeSessionReplacement?.();
      entry.unsubscribeSessionReplacement = null;
    }
    entry.suspended = true;
    entry.suspendedInputKey = readInputKey(entry);
  }

  /** The last tab left: release the session and forget the entry. */
  function leave(entry: ControllerEntry): void {
    retireNewTaskOpening(entry.epicId);
    entries.delete(entry.epicId);
    discardChatMovesForTask(entry.epicId);
    setMovedAwayFrom(entry, null);
    detachWriteThroughs(entry);
    detachArtifactIndex(entry);
    stopUnservedLifts(entry);
    const departing = Array.from(entry.tabs.values());
    const involuntary =
      departing.length > 0 &&
      departing.every((tab) => tab.ownership === "denied");
    cancelRun(entry);
    cancelGapDeadline(entry);
    cancelMetadataHold(entry);
    entry.backoff.cancel();
    clearAutomaticReturn(entry);
    for (const [tabId, membership] of entry.tabs) {
      releaseTabClaim(tabId, membership);
    }
    entry.tabs.clear();
    const session = entry.session;
    const mounted = entry.demandHeld;
    entry.unsubscribeSessionReplacement?.();
    entry.session = null;
    entry.published = null;
    entry.demandHeld = false;
    if (involuntary) {
      registry.release(entry.epicId, "keep", null);
    } else {
      registry.releaseAfterTabClose(
        entry.epicId,
        session !== null && registry.peek(entry.epicId) === session.handle
          ? {
              hostStamp: session.hostId,
              ownerIdentityKey: session.ownerIdentityKey,
            }
          : null,
        mounted,
      );
    }
    publishSnapshots(entry);
  }

  // ── Demand ────────────────────────────────────────────────────────────────

  function wantsDemand(entry: ControllerEntry): boolean {
    return (
      surfaceCount(entry.epicId) > 0 ||
      entry.metadataHold !== null ||
      registry.owedWrites.has(entry.epicId)
    );
  }

  /**
   * Drop the mount unit once nothing wants residency. Taking one is the
   * acquire arm's job, because taking demand IS an acquisition
   * (`acquireMounted`, with its `retireIfDead`).
   */
  function settleDemand(entry: ControllerEntry): void {
    if (wantsDemand(entry)) return;
    if (!entry.demandHeld) {
      // A hidden session held at no demand (a Retry that adopted a warm
      // handle): the same rule, there is just no unit to hand back.
      if (entry.session !== null && !entry.suspended) suspend(entry);
      return;
    }
    entry.demandHeld = false;
    // Nothing demands residency any more, so the controller stops owning the
    // question: the session sits warm for the cap and parking to decide, and
    // if either takes it, nothing here brings it back until a pane looks.
    suspend(entry);
    cancelRun(entry);
    // May prune THIS entry: it is now demand-free, and the cap decides.
    registry.releaseMounted(entry.epicId);
  }

  function needsMetadataHold(entry: ControllerEntry): boolean {
    if (entry.metadataDemandSpent) return false;
    return Array.from(entry.tabs.keys()).some(
      (tabId) => !tabHasRealName(tabId),
    );
  }

  function cancelMetadataHold(entry: ControllerEntry): void {
    const hold = entry.metadataHold;
    if (hold === null) return;
    entry.metadataHold = null;
    hold.unsubscribe();
    window.clearTimeout(hold.timer);
  }

  /**
   * Keep a freshly built HIDDEN session resident until its first real title
   * can be written everywhere it belongs (`sessionTitleIsWritable`), bounded
   * by the pending-title backstop.
   */
  function startMetadataHold(
    entry: ControllerEntry,
    handle: OpenEpicStoreHandle,
  ): void {
    cancelMetadataHold(entry);
    const end = (): void => {
      if (entry.metadataHold?.handle !== handle) return;
      // Ran to its end - a real title, or the backstop. A hold that was
      // cancelled (a park, an eviction, sign-out) spends nothing.
      entry.metadataDemandSpent = true;
      cancelMetadataHold(entry);
      // BEFORE the demand goes. This hold and the write-throughs subscribe to
      // one store, and releasing demand can evict the session - detaching
      // them - inside this very notification. Whichever subscribed first
      // runs first, so without this a hold that happens to lead them lets the
      // session go with its title unwritten. Flushing makes the order moot.
      if (entry.writeThroughs?.handle === handle) {
        entry.writeThroughs.attachment?.flush();
      }
      settleDemand(entry);
      publishSnapshots(entry);
    };
    const observe = (): void => {
      // `end` flushes the live session's title before releasing the hold.
      if (!sessionTitleIsWritable(handle)) return;
      end();
    };
    const unsubscribe = handle.store.subscribe(observe);
    const timer = window.setTimeout(end, TITLE_GENERATION_PENDING_TIMEOUT_MS);
    entry.metadataHold = { handle, unsubscribe, timer };
    observe();
  }

  // ── Surfaces ──────────────────────────────────────────────────────────────

  function attachSurface(epicId: string, tabId: string): () => void {
    let set = surfaces.get(epicId);
    if (set === undefined) {
      set = new Set();
      surfaces.set(epicId, set);
    }
    set.add(tabId);
    const entry = entries.get(epicId);
    if (entry !== undefined && isWindowOnScreen()) {
      // A pane is looking: a parked or evicted session is rebuilt, cold.
      entry.suspended = false;
      restartRunIfSessionless(entry);
    }
    requestReconcile(epicId);
    let detached = false;
    return () => {
      if (detached) return;
      detached = true;
      const current = surfaces.get(epicId);
      if (current === undefined) return;
      current.delete(tabId);
      if (current.size === 0) surfaces.delete(epicId);
      requestReconcile(epicId);
    };
  }

  function holdOwedWrite(epicId: string): () => void {
    // The node may already be synced while the paste alone holds the bytes.
    // Keep the task out of the hidden-tab park for the life of its write.
    const holdId = crypto.randomUUID();
    setEpicDraftHeld(epicId, holdId, true);
    registry.changeOwedWriteCount(epicId, 1);
    const entry = entries.get(epicId);
    if (entry !== undefined && !isEpicParked(epicId)) {
      entry.suspended = false;
      restartRunIfSessionless(entry);
    }
    requestReconcile(epicId);
    let released = false;
    return () => {
      if (released) return;
      released = true;
      registry.changeOwedWriteCount(epicId, -1);
      setEpicDraftHeld(epicId, holdId, false);
      requestReconcile(epicId);
    };
  }

  // ── Reconciliation ────────────────────────────────────────────────────────

  function requestReconcile(epicId: string): void {
    pendingReconcile.add(epicId);
    drainReconcile();
  }

  function requestReconcileAll(): void {
    reconcileAllPending = true;
    drainReconcile();
  }

  function drainReconcile(): void {
    if (reconciling) return;
    reconciling = true;
    try {
      // Bounded: each pass clears what it drains, and an arm that requests a
      // reconcile of its own entry converges (a stable run key is a no-op).
      for (let guard = 0; guard < 64; guard += 1) {
        if (reconcileAllPending) {
          reconcileAllPending = false;
          pendingReconcile.clear();
          for (const entry of Array.from(entries.values())) reconcile(entry);
          continue;
        }
        if (pendingReconcile.size === 0) break;
        const epicIds = Array.from(pendingReconcile);
        pendingReconcile.clear();
        for (const epicId of epicIds) {
          const entry = entries.get(epicId);
          if (entry !== undefined) reconcile(entry);
        }
      }
    } finally {
      reconciling = false;
    }
  }

  function cancelRun(entry: ControllerEntry): void {
    const run = entry.run;
    entry.run = null;
    entry.runKey = null;
    if (run === null) return;
    run.cancelled = true;
    run.cleanup();
    entry.session?.handle.refreshDisplayedWriterAuthority?.();
  }

  // A refusal answers the task even if the host directory still has a gap.
  // Cancel an armed deadline too, whichever of status or chat answered first.
  function armTaskDeadline(
    handle: OpenEpicStoreHandle | null,
    elapsed: () => void,
    delay: number,
  ) {
    const task = handle && taskMoveFor(handle);
    if (task?.read()?.answer === "refused") return null;
    const timer = window.setTimeout(() => {
      unsubscribe?.();
      elapsed();
    }, delay);
    const unsubscribe = task?.subscribe(() => {
      if (task.read()?.answer === "refused") window.clearTimeout(timer);
    });
    return () => {
      unsubscribe?.();
      window.clearTimeout(timer);
    };
  }

  function cancelGapDeadline(entry: ControllerEntry): void {
    entry.gapDeadline?.();
    entry.gapDeadline = null;
    entry.gapKey = null;
  }

  /**
   * On a cloud build, the authority attaches before it has picked a server.
   * It can publish neither a peer nor a verdict during discovery, then
   * `connecting` while the first connection opens. Keep one deadline across
   * those phases and fail immediately on an explicit offline verdict.
   *
   * With an existing session the window owns recovery while the authority
   * reports connecting or offline. A second failure card would make the
   * canvas inert and take the keys away from the focused editor.
   */
  function selectionGap(
    entry: ControllerEntry,
    inputs: ReconcileInputs,
  ): "waiting" | "window" | "failed" {
    if (!inputs.authorityAttached) return "waiting";
    const verdict = inputs.noPeerPresentation;
    if (entry.session !== null) return verdict === null ? "failed" : "window";
    if (verdict === "offline") return "failed";
    if (verdict === "connecting" || readProcessHostRpcTierPlan().pool !== null)
      return "waiting";
    return "failed";
  }

  function syncGapPresentation(
    entry: ControllerEntry,
    inputs: ReconcileInputs,
  ): void {
    // Only for an entry that would otherwise be acquiring: a suspended hidden
    // tab has nobody to show a gap to, and N restored tabs must not arm N
    // deadlines at boot.
    const wantsSession = inputs.mounted || !entry.suspended;
    if (
      !wantsSession ||
      (entry.published &&
        taskMoveFor(entry.published).read()?.answer === "refused") ||
      !inputs.ownershipClaimed ||
      inputs.targetHostId !== null
    ) {
      cancelGapDeadline(entry);
      return;
    }
    const gap =
      entry.personalRoute?.kind === "checking"
        ? "waiting"
        : selectionGap(entry, inputs);
    const key = `${gap}:${entry.retryGeneration}`;
    if (key === entry.gapKey) return;
    cancelGapDeadline(entry);
    entry.gapKey = key;
    if (gap === "failed") {
      present(entry, "failed", null);
      return;
    }
    present(entry, "establishing", null);
    if (gap === "window") return;
    entry.gapDeadline = armTaskDeadline(
      entry.published,
      () => {
        entry.gapDeadline = null;
        present(entry, "failed", null);
      },
      ESTABLISHING_DEADLINE_MS,
    );
  }

  // A sandbox can serve a new task while another computer serves the window.
  // Losing that sandbox need never change the window's serving peer.
  function retireDestroyedSeed(
    entry: ControllerEntry,
    peer: string | null,
  ): void {
    const session = entry.session;
    if (
      !entry.seededCreateHost ||
      session === null ||
      session.hostId !== entry.requestedHostId ||
      peer === null ||
      peer === session.hostId ||
      !surfaceIsSeen(entry.epicId) ||
      !useEndedSandboxesStore.getState().hostIds.has(session.hostId)
    )
      return;
    const { handle } = session;
    const auth = useAuthStore.getState();
    const state = handle.store.getState();
    if (
      registry.peek(entry.epicId) !== handle ||
      auth.status !== "signed-in" ||
      handle.userId !== signedInUserId() ||
      handle.userId !== readUserId() ||
      !state.snapshotFetchError?.hostAccessRevoked ||
      state.accessLost ||
      state.epicDeleted !== null
    )
      return;
    entry.seededCreateHost = false;
    entry.requestedHostId = null;
  }

  /** Everything one reconcile pass reads, taken once so its arms agree. */
  function readReconcileInputs(entry: ControllerEntry): ReconcileInputs {
    const selection = useSelectionAuthorityStore.getState();
    const servingHostId = servingPeerHostIdOf(selection.servingPeer);
    retireDestroyedSeed(entry, servingHostId);
    observeServingPeerMove(entry, servingHostId);
    const targetHostId = readTargetHostId(entry);
    const sessionOrTargetHostId = entry.session?.hostId ?? targetHostId;
    entry.sessionHostClient = resolveClient(sessionOrTargetHostId);
    return {
      userId: readUserId(),
      targetHostId,
      authorityAttached: selection.attached,
      noPeerPresentation: selection.noPeerPresentation,
      ownershipClaimed: Array.from(entry.tabs.values()).some(
        (tab) => tab.ownership === "claimed" || tab.ownership === "browser",
      ),
      parked: isEpicParked(entry.epicId),
      mounted: surfaceCount(entry.epicId) > 0,
      // Owner-identity discriminator (R-1), read off THE SESSION'S host - the
      // same client the stream runs on, not the app-wide one - and paired
      // with the host the reading DESCRIBES, so the two cannot drift.
      ownerIdentityKey: readOwnerIdentityKey(entry.sessionHostClient),
      ownerIdentityKeyHostId: sessionOrTargetHostId,
      hostOwner: readHostOwner(entry.sessionHostClient),
      ownerFloorAdmitted: readOwnerFloorAdmitted(entry.sessionHostClient),
      awaitsHostListing:
        entry.session === null && awaitsHostListing(targetHostId),
    };
  }

  /**
   * A computer still starting or being installed is the window's host before
   * the directory lists it. No session can open on it yet, and that is no
   * failure to load the task: the page stays loading until the authority
   * settles the lease, which reconciles every entry.
   */
  function awaitsHostListing(targetHostId: string | null): boolean {
    return (
      targetHostId !== null &&
      targetHostId !== POOL_HOST_ID &&
      environment !== null &&
      useSelectionAuthorityStore
        .getState()
        .leases.some(
          (lease) =>
            lease.hostId === targetHostId && lease.status === "connecting",
        ) &&
      !environment.hostListed(targetHostId)
    );
  }

  /**
   * The ladder is cancelled when the scope it was armed for changes - the
   * provider's reset effect, keyed the same way.
   */
  function syncBackoffScope(
    entry: ControllerEntry,
    inputs: ReconcileInputs,
  ): void {
    const scopeKey = [
      inputs.ownershipClaimed ? "1" : "0",
      inputs.userId ?? "",
      inputs.targetHostId ?? "",
    ].join(KEY_SEPARATOR);
    const previous = entry.backoffScopeKey;
    entry.backoffScopeKey = scopeKey;
    if (previous !== null && previous !== scopeKey) {
      entry.backoff.cancel();
      // A move to the pool and back to the same computer keeps the return's
      // ladder and deadlines; the task going home or another computer ends it.
      const automatic = entry.automaticReturn;
      const sameOwner =
        previous.split(KEY_SEPARATOR).slice(0, 2).join(KEY_SEPARATOR) ===
        scopeKey.split(KEY_SEPARATOR).slice(0, 2).join(KEY_SEPARATOR);
      const keeps =
        automatic !== null &&
        sameOwner &&
        (inputs.targetHostId === POOL_HOST_ID ||
          inputs.targetHostId === automatic.targetHostId);
      if (!keeps) clearAutomaticReturn(entry);
    }
  }

  function clearAutomaticReturn(entry: ControllerEntry): void {
    if (entry.automaticReturn === null) return;
    disposeReturnPoolAway(entry.automaticReturn.poolAway);
    entry.automaticReturn.watchdog.dispose();
    entry.automaticReturn = null;
  }

  /**
   * A SURFACED entry whose session was taken from underneath it (sign-out's
   * `disposeAll`) rebuilds once its inputs move - a new identity, a new
   * target - which is when a mounted provider's effect used to re-run. A
   * hidden entry never does: only a pane or the user brings it back.
   */
  function resumeSurfacedIfInputsMoved(
    entry: ControllerEntry,
    inputs: ReconcileInputs,
  ): void {
    if (!entry.suspended || !inputs.mounted || inputs.parked) return;
    if (!isWindowOnScreen()) return;
    if (entry.suspendedInputKey === readInputKey(entry)) return;
    entry.suspended = false;
  }

  /**
   * The identity of the run these inputs call for, or `null` for none. A
   * change cancels the run in flight - what the provider's effect deps did.
   */
  function computeRunKey(
    entry: ControllerEntry,
    inputs: ReconcileInputs,
  ): string | null {
    if (!inputs.ownershipClaimed || inputs.parked || entry.suspended) {
      return null;
    }
    if (inputs.targetHostId === null || environment === null) return null;
    // No acquisition, and so no construction failure to arm a ladder with,
    // after a sign-out and before the next identity.
    if (signedOutFence) return null;
    if (inputs.awaitsHostListing) return null;
    return [
      inputs.userId ?? "",
      inputs.targetHostId,
      String(entry.retryGeneration),
      inputs.ownerIdentityKey ?? "",
      inputs.ownerIdentityKeyHostId ?? "",
      inputs.ownerFloorAdmitted ? "" : "below-floor",
      needsSessionReplacement(entry) ? "replace-handle" : "",
      ...runResidencyKey(entry, inputs),
    ].join(KEY_SEPARATOR);
  }

  function needsSessionReplacement(entry: ControllerEntry): boolean {
    return entry.session?.handle.store.getState().poolTaskStatus === "replace";
  }

  function runResidencyKey(
    entry: ControllerEntry,
    inputs: ReconcileInputs,
  ): readonly string[] {
    // A pane attaching to the same pool open must not restart its clock.
    if (
      inputs.targetHostId === POOL_HOST_ID &&
      (entry.session === null ||
        (entry.presentation.targetHostId === POOL_HOST_ID &&
          entry.presentation.kind === "establishing"))
    ) {
      return ["mounted", ""];
    }
    return [
      inputs.mounted ? "mounted" : "hidden",
      // Taking demand is an acquisition, so a newly surfaced warm session
      // must run even when its host and user have stayed the same.
      wantsDemand(entry) && !entry.demandHeld ? "wants" : "",
    ];
  }

  function reconcileInputsForSession(entry: ControllerEntry): ReconcileInputs {
    if (
      entry.session === null ||
      !isEpicSessionHandleDead(entry.session.handle)
    )
      return readReconcileInputs(entry);

    // A move, to any server, still owns the displayed handle until a successor
    // installs: the canvas stays, and so do the words typed into it. Dropping
    // it before comparing scopes would read owner identity from the target
    // instead, making an unchanged notification cancel the move.
    const inputs = readReconcileInputs(entry);
    if (
      entry.run?.hasPendingSuccessor() === true &&
      computeRunKey(entry, inputs) === entry.runKey
    )
      return inputs;
    // A dead pool can still be the displayed source of a local return. Keep
    // it across redials so a cold acquisition cannot bypass the install gate.
    if (
      entry.demandHeld &&
      inputs.targetHostId !== null &&
      isLocalAutomaticPoolReturn(entry, entry.session, inputs.targetHostId)
    )
      return inputs;
    forgetSession(entry);
    return readReconcileInputs(entry);
  }

  function reconcile(entry: ControllerEntry): void {
    if (entries.get(entry.epicId) !== entry) return;
    claimTabsInDemand(entry);
    const inputs = reconcileInputsForSession(entry);
    if (inputs.targetHostId !== POOL_HOST_ID) entry.poolRetry = null;
    syncBackoffScope(entry, inputs);
    syncGapPresentation(entry, inputs);
    if (inputs.awaitsHostListing)
      present(entry, "establishing", inputs.targetHostId);
    resumeSurfacedIfInputsMoved(entry, inputs);

    const runKey = computeRunKey(entry, inputs);
    if (runKey !== entry.runKey) {
      const wasPending = entry.run?.hasPendingSuccessor() === true;
      if (wasPending) replacingPendingRuns.add(entry);
      try {
        cancelRun(entry);
        entry.runKey = runKey;
        if (runKey !== null && inputs.targetHostId !== null) {
          startRun(entry, {
            userId: inputs.userId,
            targetHostId: inputs.targetHostId,
            ownerIdentityKey: inputs.ownerIdentityKey,
            ownerIdentityKeyHostId: inputs.ownerIdentityKeyHostId,
            hostOwner: inputs.hostOwner,
            ownerFloorAdmitted: inputs.ownerFloorAdmitted,
            mounted: inputs.mounted,
          });
        }
      } finally {
        if (wasPending) {
          replacingPendingRuns.delete(entry);
          entry.session?.handle.refreshDisplayedWriterAuthority?.();
        }
      }
    } else {
      const verdict = readOwnerIdentityVerdict(entry.session, inputs);
      // Filled in on the same object: a move that is running knows the session
      // it leaves by reference, and would throw its successor away.
      if (verdict.kind === "completed" && entry.session !== null)
        Object.assign(entry.session, verdict.session);
    }
    settleDemand(entry);
    restampHostClient(entry);
    publishSnapshots(entry);
  }

  function ownerHostOf(session: MountedSessionState): string | null {
    const { permissionRole } = session.handle.store.getState();
    return permissionRole === "owner" ? session.hostId : null;
  }

  /** Clear THIS controller's reference; the registry decides the retirement. */
  function forgetSession(entry: ControllerEntry): void {
    // The access check and its Retry callback belong to the released handle.
    // Reopen cold after parking or eviction, but keep any completed route.
    if (entry.personalRoute?.kind === "checking") entry.personalRoute = null;
    entry.unsubscribeSessionReplacement?.();
    entry.unsubscribeSessionReplacement = null;
    if (entry.session !== null)
      entry.ownComputerHold = ownerHostOf(entry.session);
    entry.session = null;
    entry.published = null;
    entry.demandHeld = false;
    clearAutomaticReturn(entry);
    cancelMetadataHold(entry);
    // At once, not at the next publish: the handle is no longer this entry's.
    detachWriteThroughs(entry);
    detachArtifactIndex(entry);
  }

  /**
   * Stamp the SAME client the snapshot provides onto the handle, for the
   * imperative callers outside any subtree (the DnD reparent commit) that
   * must address the host the session's records live on. Re-stamped on every
   * change, unlike `handleHostIds`: the host id is the handle's transport
   * binding and must not drift, the client is a requester for that binding
   * and legitimately rotates.
   */
  function restampHostClient(entry: ControllerEntry): void {
    if (entry.published === null) return;
    handleHostClients.set(entry.published, entry.sessionHostClient);
  }

  function rememberOriginalComputer(
    entry: ControllerEntry,
    hostId: string,
  ): void {
    if (hostId !== POOL_HOST_ID) entry.originalHostId ??= hostId;
  }

  function setMountedSession(
    entry: ControllerEntry,
    session: MountedSessionState,
  ): void {
    const previous = entry.session;
    entry.session = session;
    const automatic = entry.automaticReturn;
    if (automatic === null) return;
    // A new pool has its own delivery history. Only installing a computer
    // ends the target's retry ladder, whoever requested the move.
    if (session.hostId !== POOL_HOST_ID) clearAutomaticReturn(entry);
    else if (previous?.handle !== session.handle)
      disposeReturnPoolAway(automatic.poolAway);
  }

  // The mounted pool can fail between attempts, when no candidate is
  // listening. The Retry action still belongs to the selected computer.
  function retryingComputer(entry: ControllerEntry): string | null {
    const automatic = entry.automaticReturn;
    return automatic !== null &&
      automatic.watchdog.attempts() > 0 &&
      readTargetHostId(entry) === automatic.targetHostId
      ? automatic.targetHostId
      : null;
  }

  function watchSessionReplacement(
    entry: ControllerEntry,
    session: MountedSessionState,
  ): void {
    entry.unsubscribeSessionReplacement?.();
    entry.unsubscribeSessionReplacement = null;
    if (session.hostId !== POOL_HOST_ID && surfaceCount(entry.epicId) === 0)
      return;
    const canLeaveUnservedPool = () =>
      entry.personalRoute !== null &&
      session.hostId === POOL_HOST_ID &&
      readTargetHostId(entry) !== POOL_HOST_ID;
    let stopUnservedLift: (() => void) | null = null;
    let stopWatchingSeed: (() => void) | null = null;
    if (entry.seededCreateHost) {
      const checkEnd = () => {
        if (
          entry.seededCreateHost &&
          session.handle.store.getState().snapshotFetchError
            ?.hostAccessRevoked &&
          useEndedSandboxesStore.getState().hostIds.has(session.hostId)
        )
          requestReconcile(entry.epicId);
      };
      const stopEnds = useEndedSandboxesStore.subscribe(checkEnd);
      const stopClose = session.handle.store.subscribe((state, previous) => {
        if (state.snapshotFetchError !== previous.snapshotFetchError)
          checkEnd();
      });
      stopWatchingSeed = () => {
        stopEnds();
        stopClose();
      };
    }
    const unsubscribe = session.handle.store.subscribe((state, previous) => {
      if (state.poolTaskStatus === previous.poolTaskStatus) return;
      if (state.poolTaskStatus === "unserved" && canLeaveUnservedPool()) {
        requestReconcile(entry.epicId);
        return;
      }
      if (state.poolTaskStatus === "replace") {
        requestReconcile(entry.epicId);
      } else if (
        session.hostId === POOL_HOST_ID &&
        (state.poolTaskStatus === "failed" ||
          state.poolTaskStatus === "refused" ||
          state.poolTaskStatus === "unserved") &&
        // A session that lost the task is closed by the access coordinator.
        !state.accessLost &&
        state.epicDeleted === null &&
        entry.presentation.targetHostId === session.hostId &&
        entry.presentation.kind === "ready"
      ) {
        const computer = retryingComputer(entry);
        if (computer !== null) {
          present(entry, "failed", computer);
          return;
        }
        const unserved = readUnserved(session.handle);
        if (unserved === null) {
          present(entry, "failed", session.hostId);
          return;
        }
        presentUnserved(entry, session.hostId, unserved);
        stopUnservedLift?.();
        stopUnservedLift = watchUnservedLift(entry, session.handle);
      }
    });
    entry.unsubscribeSessionReplacement = () => {
      stopWatchingSeed?.();
      unsubscribe();
      stopUnservedLift?.();
    };
  }

  /** PUBLISHED ON A MICROTASK - see the module doc on publish channels. */
  function publishHandle(
    entry: ControllerEntry,
    run: ActiveRun,
    handle: OpenEpicStoreHandle,
  ): void {
    // `session` is already the synchronous truth; this only moves what
    // consumers see.
    queueMicrotask(() => {
      if (run.cancelled) return;
      if (entries.get(entry.epicId) !== entry) return;
      if (entry.session?.handle !== handle) return;
      entry.published = handle;
      restampHostClient(entry);
      publishSnapshots(entry);
    });
  }

  /** The factory a run hands `acquireMounted`, and the re-point calls itself. */
  function handleFactoryFor(
    entry: ControllerEntry,
    env: EpicSessionControllerEnvironment,
    inputs: RunInputs,
  ): () => OpenEpicStoreHandle {
    const { epicId } = entry;
    const { targetHostId, userId } = inputs;
    return () => {
      let built: OpenEpicStoreHandle | null = null;
      built = createEpicSessionHandle({
        epicId,
        // The host THIS handle is constructed against, passed as the
        // handle's own host so its requester keeps meaning that host after
        // the entry has re-pointed away from it.
        hostId: targetHostId,
        userId,
        isDisplayedMovePending: (artifactId) =>
          built !== null &&
          ((entry.session?.handle === built &&
            (replacingPendingRuns.has(entry) ||
              entry.run?.hasPendingSuccessor() === true)) ||
            registry.heldArtifactBody(epicId, artifactId)?.source === built),
        readHeldDisplayedWriters: () =>
          built !== null && entry.session?.handle === built
            ? registry
                .heldArtifactBodies(epicId)
                .map(({ artifactId, source, sourceRecord }) => ({
                  artifactId,
                  source,
                  sourceRecord,
                }))
            : [],
        artifactRecordsFor: (client) =>
          createArtifactRecordPort({
            readsThroughLane: () =>
              built !== null &&
              (canReadArtifactPages(built) ||
                (entry.artifactIndex?.handle === built &&
                  entry.artifactIndex.session?.pages !== undefined))
                ? true
                : clientReadsThroughLane(
                    client,
                    built?.store.getState() ?? null,
                  ),
            session: () =>
              built !== null && entry.artifactIndex?.handle === built
                ? entry.artifactIndex.session
                : null,
            // Every change to the entry's index session is published, and the
            // lane's decision lands with the client's method support.
            subscribe: (listener) => {
              listeners.add(listener);
              const stopSupport = client.subscribeMethodSupport(listener);
              return () => {
                listeners.delete(listener);
                stopSupport();
              };
            },
          }),
        openTransport: env.openTransport,
        // READ AT CALL TIME, never captured: the cross-host refusal depends
        // on seeing the entry's target and session as they are when asked.
        readRequesterTarget: (): EpicSessionRequesterTarget => {
          const liveTargetHostId = readTargetHostId(entry);
          const sessionHostId = entry.session?.hostId ?? null;
          return {
            targetHostId: liveTargetHostId,
            targetHostClient: resolveClient(liveTargetHostId),
            sessionHostId,
            sessionHostClient: resolveClient(sessionHostId),
          };
        },
        onAuthError: () => {
          if (streamPresentsSignIn(targetHostId)) environment?.revalidateAuth();
        },
        adoptLegacyPersistKey: (adoptForUserId) => {
          adoptLegacyOpenEpicKey(epicId, adoptForUserId);
        },
        // A pool that serves while the window returns to a computer proves
        // nothing about that computer's session, which the ladder is for.
        markHealthy: () => {
          if (readTargetHostId(entry) === targetHostId)
            entry.backoff.markHealthy();
        },
        // `failed` is the presentation that carries the Retry affordance; the
        // factory has already marked the handle so the next acquisition pass
        // retires it rather than re-presenting the corpse as `ready`.
        onRuntimeFatal: () => {
          // A session that has ended no longer speaks for the tab: the
          // registry can retain a replaced one as a buffer, worker and all.
          if (built?.store.getState().writeSessionEnded === true) return;
          if (entry.run?.outlivesCandidate(built) === true) return;
          const computer =
            entry.session?.handle === built ? retryingComputer(entry) : null;
          present(entry, "failed", computer ?? targetHostId);
        },
      });
      return built;
    };
  }

  /**
   * Identity changes are security boundaries, not re-points: discard the old
   * user/owner session before opening another stream. The two arms differ on
   * RETAINED buffers: a different `userId` is another person at the keyboard
   * (`disposeAll`'s policy); an owner-identity rotation is detected on ONE
   * host while retained buffers can belong to others.
   */
  function discardForIdentityChange(
    entry: ControllerEntry,
    current: MountedSessionState,
    cause: IdentityDiscardCause,
    nextHostOwner: string | null,
  ): void {
    appLogger.info("[epic-session] session discarded for an identity change", {
      epicId: entry.epicId,
      cause,
    });
    forgetSession(entry);
    if (cause === "user-changed") {
      registry.releaseForSignOut(entry.epicId, "discard", null);
      return;
    }
    const sameHostOwner = current.hostOwner === nextHostOwner;
    registry.releaseForRetryRebuild(entry.epicId, "keep", {
      hostStamp: current.hostId,
      ownerIdentityKey: current.ownerIdentityKey,
      ...(sameHostOwner ? { keepsBodyCarrySource: true as const } : {}),
    });
  }

  /**
   * Construction threw. The entry stays observable as `failed` with no live
   * handle, so a surface mounting later shows Retry, and the retry schedule
   * is the entry's own ladder - no React, and not on every notification.
   *
   * The attempt that just failed IS the ladder's immediate rung (a Worker
   * constructor that threw will not succeed a microtask later), so it is
   * claimed with a no-op and the rebuild rides the first delayed rung.
   */
  function failConstruction(
    entry: ControllerEntry,
    targetHostId: string,
    error: unknown,
  ): void {
    appLogger.error(
      "epic session worker failed to start",
      { epicId: entry.epicId },
      error instanceof Error ? error : new Error(String(error)),
    );
    const floorAdmitted = readOwnerFloorAdmitted(entry.sessionHostClient);
    forgetSession(entry);
    entry.constructionFailed = true;
    present(entry, "failed", targetHostId);
    // No ladder, and none left pending: rising above the floor moves the run key, and that run acquires.
    if (!floorAdmitted) {
      entry.backoff.cancel();
      return;
    }
    entry.backoff.request({}, () => undefined);
    entry.backoff.request({}, () => {
      bumpRetry(entry);
    });
  }

  /**
   * Take the entry's mount unit through THE SEAM (`acquireMounted`, with its
   * `retireIfDead`), adopting a warm handle or building a fresh one.
   */
  function acquireForRun(args: {
    readonly entry: ControllerEntry;
    readonly run: ActiveRun;
    readonly inputs: RunInputs;
    readonly createHandle: () => OpenEpicStoreHandle;
  }): void {
    const { entry, run, inputs, createHandle } = args;
    const { epicId } = entry;
    const { targetHostId } = inputs;
    // GUARDED, because `createHandle` runs synchronously inside this call
    // and the very first thing it does is construct a Worker, which throws
    // outright where the runtime has none or a CSP refuses the script URL.
    let nextHandle: OpenEpicStoreHandle;
    try {
      nextHandle = registry.acquireMounted(epicId, createHandle);
    } catch (error: unknown) {
      failConstruction(entry, targetHostId, error);
      return;
    }
    entry.demandHeld = true;
    entry.constructionFailed = false;
    // The stamp is written once, at construction. When the registry returns
    // a WARM handle the factory never ran and the stamp names the host the
    // handle's transport was built for - not necessarily `targetHostId`.
    // Recording the stamp rather than the target is the fix: a warm
    // handle bound elsewhere takes the safe re-point arm on the next pass
    // instead of streaming from one host while labelled with another.
    const stampedHostId = requireConstructionHostStamp(nextHandle);
    const nextSession: MountedSessionState = {
      handle: nextHandle,
      hostId: stampedHostId,
      ownerIdentityKey: ownerIdentityKeyForHost(
        stampedHostId,
        inputs.ownerIdentityKey,
        inputs.ownerIdentityKeyHostId,
      ),
      hostOwner: hostOwnerForHost(
        stampedHostId,
        inputs.hostOwner,
        inputs.ownerIdentityKeyHostId,
      ),
    };
    setMountedSession(entry, nextSession);
    watchSessionReplacement(entry, nextSession);
    // The recovery affordance ("Open on original host") must name a host
    // this session actually served - for a warm adoption, the handle's
    // bound host rather than wherever the window moved meanwhile.
    rememberOriginalComputer(entry, nextSession.hostId);
    // BEFORE the hold: a warm handle that already carries its title ends the
    // hold in its first observation, and the hold flushes what is attached.
    syncWriteThroughs(entry);
    // Unobserved metadata is its OWN demand source, not a property of being
    // hidden: a session acquired while a pane happens to be showing an unnamed
    // tab still has a title to observe, and the pane can leave first. So the
    // bounded hold starts whatever the surface count, and the one-shot is
    // spent only by a hold that ran to its end.
    if (needsMetadataHold(entry) && entry.metadataHold?.handle !== nextHandle) {
      startMetadataHold(entry, nextHandle);
      // The hold can end inside its own first observation (a title already
      // real), which drops the demand and lets the cap take the session.
      if (entry.session !== nextSession) return;
    }
    entry.sessionHostClient = resolveClient(nextSession.hostId);
    if (entry.published !== nextHandle) publishHandle(entry, run, nextHandle);
    present(entry, "ready", targetHostId);
    // A warm handle bound elsewhere re-points on the NEXT pass, which the
    // stamp forces: re-run now rather than wait for an unrelated input. A
    // hidden one does not re-point, but its tuple was recorded honest-absent
    // (the reading described the target, not the handle's host) and still has
    // to be completed.
    if (nextSession.hostId === targetHostId) return;
    if (inputs.mounted) requestReconcileRun(entry);
    else scheduleOwnerIdentityCompletion(entry);
  }

  /**
   * A tuple recorded honest-ABSENT (B5) has to be COMPLETED from its own
   * host's reading before any rotation of that host can be seen - otherwise
   * the first rotation is read as the initial completion, and the old worker
   * and document are carried across an identity boundary.
   *
   * The provider got this for free: `setSession(next)` re-rendered, the render
   * read the new host's key, and the effect re-ran. Nothing re-renders a
   * controller, and the registry's own notification lands inside
   * `replaceMounted`, BEFORE `entry.session` moves, so it cannot be the
   * trigger. Stated instead: one reconcile, which reads the key off the
   * session's new host and takes the `completed` arm.
   */
  function scheduleOwnerIdentityCompletion(entry: ControllerEntry): void {
    requestReconcile(entry.epicId);
  }

  /**
   * See `readOwnerIdentityVerdict` for the invariant this enforces.
   * Returns the session the run continues with - `null` when an identity
   * change discarded it.
   */
  function settleSessionIdentity(
    entry: ControllerEntry,
    inputs: RunInputs,
  ): MountedSessionState | null {
    const verdict = readOwnerIdentityVerdict(entry.session, inputs);
    if (verdict.kind === "completed") {
      // A write, not a terminal arm: control continues to the host
      // comparison in this same run. Honest by construction - the verdict is
      // only reachable after the same-host check, so the key provably
      // describes the session's own host already.
      entry.session = verdict.session;
    }
    const current = entry.session;
    if (current === null) return null;
    const userChanged = current.handle.userId !== inputs.userId;
    if (!userChanged && verdict.kind !== "rotated") return current;
    // A host below the floor arrives as `rotated` too; only the log tells
    // the two apart.
    let cause: IdentityDiscardCause = "owner-identity-rotated";
    if (userChanged) {
      cause = "user-changed";
    } else if (!inputs.ownerFloorAdmitted) {
      cause = "below-version-floor";
    }
    const nextHostOwner = hostOwnerForHost(
      current.hostId,
      inputs.hostOwner,
      inputs.ownerIdentityKeyHostId,
    );
    discardForIdentityChange(entry, current, cause, nextHostOwner);
    return null;
  }

  function needsPoolCandidate(
    entry: ControllerEntry,
    current: MountedSessionState | null,
  ): boolean {
    return (
      current === null ||
      (current.hostId === POOL_HOST_ID &&
        (entry.presentation.kind === "failed" || entry.poolRetry !== null))
    );
  }

  function startRun(entry: ControllerEntry, inputs: RunInputs): void {
    const env = environment;
    if (env === null) return;
    const { targetHostId } = inputs;
    const run: ActiveRun = {
      cancelled: false,
      cleanup: () => undefined,
      outlivesCandidate: () => false,
      hasPendingSuccessor: () => false,
    };
    entry.run = run;
    const createHandle = handleFactoryFor(entry, env, inputs);
    const current = settleSessionIdentity(entry, inputs);
    const replacing =
      current?.hostId === targetHostId && needsSessionReplacement(entry);
    if (
      replacing ||
      (targetHostId === POOL_HOST_ID && needsPoolCandidate(entry, current))
    ) {
      startRepoint({
        entry,
        run,
        current,
        inputs,
        createHandle,
        replacingHost: replacing ? targetHostId : null,
      });
      return;
    }
    if (current === null || (wantsDemand(entry) && !entry.demandHeld)) {
      acquireForRun({ entry, run, inputs, createHandle });
      return;
    }
    // Held but not yet shown: the run that acquired it was superseded before
    // its publish microtask ran (a surface attached in the same tick).
    if (entry.published !== current.handle) {
      publishHandle(entry, run, current.handle);
    }
    if (current.hostId === targetHostId) {
      present(entry, "ready", targetHostId);
      return;
    }
    // An inserted picture can still need its successor after the last pane
    // closes. Other hidden sessions keep their warm handle until shown.
    if (!inputs.mounted && !registry.owedWrites.has(entry.epicId)) return;
    startRepoint({
      entry,
      run,
      current,
      inputs,
      createHandle,
      replacingHost: null,
    });
  }

  /**
   * Restart the run for an entry whose acquisition adopted a warm handle bound
   * to another host: the same inputs, one pass later, take the re-point arm.
   */
  function requestReconcileRun(entry: ControllerEntry): void {
    cancelRun(entry);
    requestReconcile(entry.epicId);
  }

  function bumpRetry(entry: ControllerEntry): void {
    entry.retryGeneration += 1;
    requestReconcile(entry.epicId);
  }

  function isPoolReturn(
    current: MountedSessionState | null,
    targetHostId: string,
  ): current is MountedSessionState {
    return current?.hostId === POOL_HOST_ID && targetHostId !== POOL_HOST_ID;
  }

  /**
   * Whether a re-point is an AUTOMATIC return from a pool session: the
   * serving peer moved back to a computer and nobody asked for a host. An
   * explicit host (Open on original host, a named host) is a request a person
   * made: it is followed to a computer that has no cloud, and it keeps the
   * deadline's failure when no pool serves.
   */
  function isAutomaticPoolReturn(
    entry: ControllerEntry,
    current: MountedSessionState | null,
    targetHostId: string,
  ): current is MountedSessionState {
    return (
      isPoolReturn(current, targetHostId) && entry.requestedHostId === null
    );
  }

  function isLocalAutomaticPoolReturn(
    entry: ControllerEntry,
    current: MountedSessionState | null,
    targetHostId: string,
  ): current is MountedSessionState {
    return (
      isAutomaticPoolReturn(entry, current, targetHostId) &&
      resolveClient(targetHostId)?.getActiveHost()?.kind === "local"
    );
  }

  /**
   * The mounted pool session has failed: its worker died, or its task failed.
   * A failed pool shows the deadline's failure card.
   */
  function poolSessionFailed(current: MountedSessionState): boolean {
    const { poolTaskStatus } = current.handle.store.getState();
    return (
      isEpicSessionHandleDead(current.handle) ||
      poolTaskStatus === "failed" ||
      poolTaskStatus === "refused" ||
      poolTaskStatus === "unserved"
    );
  }

  /**
   * The mounted pool session still serves its task's writes. A pool fenced for
   * a replacement (`replace`) keeps its worker but no longer serves them, so a
   * window on it is not typeable and is not presented as ready.
   */
  function poolSessionServes(current: MountedSessionState): boolean {
    return (
      !poolSessionFailed(current) &&
      current.handle.store.getState().poolTaskStatus !== "replace"
    );
  }

  /**
   * The candidate's task is being converted, or that failed. Its content comes
   * only after the conversion, whose progress and Retry only an installed
   * session shows. An outgoing session that shows content is not given up.
   */
  function showsConversion(
    candidate: OpenEpicStoreHandle,
    outgoing: MountedSessionState | null,
  ): boolean {
    const { migration, poolTaskStatus } = candidate.store.getState();
    return (
      migration.status !== "idle" &&
      poolTaskStatus === null &&
      !isEpicSessionHandleDead(candidate) &&
      (outgoing === null || !showsTask(outgoing.handle.store.getState()))
    );
  }

  interface RepointOptions {
    readonly entry: ControllerEntry;
    readonly run: ActiveRun;
    readonly current: MountedSessionState | null;
    readonly inputs: RunInputs;
    readonly replacingHost: string | null;
    readonly createHandle: () => OpenEpicStoreHandle;
  }
  function startRepoint(args: RepointOptions): void {
    const { current, entry, inputs, run } = args;
    const poolDeadline =
      entry.poolRetry?.deadline ?? Date.now() + ESTABLISHING_DEADLINE_MS;
    if (
      inputs.targetHostId !== POOL_HOST_ID ||
      current === null ||
      (args.replacingHost !== POOL_HOST_ID && current.hostId === POOL_HOST_ID)
    ) {
      watchRepoint(args, undefined, poolDeadline);
      return;
    }
    const pool = createPoolSuccessors({
      deadline: poolDeadline,
      backoff: entry.backoff,
      showsConversion: (handle) => showsConversion(handle, current),
      open: () => {
        const handle = args.createHandle();
        carryProvisional(current, handle);
        return handle;
      },
      onBuildError: (error) =>
        appLogger.error(
          "epic session worker failed to start",
          { epicId: entry.epicId },
          error instanceof Error ? error : new Error(String(error)),
        ),
      onDelay: (retryAtCapacity) => {
        entry.poolRetry = null;
        publishPresentation(entry, {
          kind: "failed",
          targetHostId: POOL_HOST_ID,
          originalHostId: entry.originalHostId,
          retryAtCapacity,
        });
      },
      onExhausted: () => {
        delete run.retryPoolMove;
        entry.poolRetry = null;
        present(entry, "failed", POOL_HOST_ID);
      },
      onDecision: (winner) => {
        delete run.retryPoolMove;
        watchRepoint(args, winner, poolDeadline);
      },
    });
    run.cleanup = pool.stop;
    run.hasPendingSuccessor = () => entry.session === current && pool.pending();
    run.outlivesCandidate = (handle) => {
      if (handle !== current.handle) return pool.runtimeFailed(handle);
      pool.outgoingFailed();
      return true;
    };
    run.retryPoolMove = pool.retry;
    present(entry, "establishing", POOL_HOST_ID);
    pool.start();
  }

  function carryProvisional(
    current: MountedSessionState,
    handle: OpenEpicStoreHandle,
  ): void {
    const shown = current.handle.store.getState();
    handle.store
      .getState()
      .carryProvisionalRecords(shown.chats, shown.recordStandIns);
  }

  function takeRepointHandle(
    { current, createHandle, entry, inputs }: RepointOptions,
    poolWinner: OpenEpicStoreHandle | undefined,
  ): OpenEpicStoreHandle | null {
    const { epicId } = entry;
    const { targetHostId } = inputs;
    // The previous handle remains registered and published while its
    // successor establishes. The successor is deliberately outside the
    // registry until a complete snapshot makes an atomic replacement possible.
    let nextHandle: OpenEpicStoreHandle;
    try {
      nextHandle = poolWinner ?? createHandle();
    } catch (error: unknown) {
      appLogger.error(
        "epic session worker failed to start",
        { epicId },
        error instanceof Error ? error : new Error(String(error)),
      );
      if (
        isLocalAutomaticPoolReturn(entry, current, targetHostId) &&
        poolSessionServes(current)
      )
        present(entry, "ready", POOL_HOST_ID);
      else present(entry, "failed", targetHostId);
      return null;
    }
    if (current !== null && poolWinner === undefined) {
      // Sent now, so the candidate's worker holds them before the swap; the
      // registry refreshes them at the swap itself.
      carryProvisional(current, nextHandle);
    }
    return nextHandle;
  }

  function automaticReturnFor(
    entry: ControllerEntry,
    current: MountedSessionState | null,
    targetHostId: string,
  ): AutomaticReturn | null {
    if (!isLocalAutomaticPoolReturn(entry, current, targetHostId)) return null;
    const existing = entry.automaticReturn;
    if (existing?.targetHostId === targetHostId) return existing;
    clearAutomaticReturn(entry);
    const next: AutomaticReturn = {
      targetHostId,
      poolAway: createReturnPoolAway(),
      watchdog: createReturnWatchdog({
        timers: {
          now: () => Date.now(),
          setTimer: (action, delayMs) => window.setTimeout(action, delayMs),
          clearTimer: (timer) => window.clearTimeout(timer),
        },
        wake: () => {
          // The delay may have expired while a replacement pool is opening.
          // Selecting this computer again will start the next attempt itself.
          if (
            entry.automaticReturn === next &&
            readTargetHostId(entry) === targetHostId
          )
            bumpRetry(entry);
        },
      }),
    };
    entry.automaticReturn = next;
    return next;
  }

  function logAutomaticRetry(
    entry: ControllerEntry,
    reason: "lost" | "stalled" | "recovered" | "construction",
    retry: ReturnRetry,
  ): void {
    appLogger.info("[epic-return] retrying", {
      epic: entry.epicId,
      attempt: retry.attempt,
      reason,
      delayMs: retry.delayMs,
    });
  }

  function watchRepoint(
    args: RepointOptions,
    poolWinner: OpenEpicStoreHandle | undefined,
    poolDeadline: number,
  ): void {
    const { entry, run, current, inputs } = args;
    const { epicId } = entry;
    const {
      targetHostId,
      ownerIdentityKey,
      ownerIdentityKeyHostId,
      hostOwner,
    } = inputs;
    const restartingComputer =
      args.replacingHost !== null && args.replacingHost !== POOL_HOST_ID;
    const poolRetry = targetHostId === POOL_HOST_ID ? entry.poolRetry : null;
    const deadlineAt = targetHostId === POOL_HOST_ID ? poolDeadline : null;
    const automaticPoolReturn = isAutomaticPoolReturn(
      entry,
      current,
      targetHostId,
    );
    const automatic = automaticReturnFor(entry, current, targetHostId);
    const ownsRestart = () =>
      restartingComputer && entry.session === current && !run.cancelled;
    const retryConstruction = () => {
      if (ownsRestart())
        entry.backoff.request(run, () => {
          if (ownsRestart()) bumpRetry(entry);
        });
    };
    run.hasPendingSuccessor = ownsRestart;
    // A pending redial delay outlives selection flaps: no candidate is built
    // before the watchdog's wake.
    if (automatic?.watchdog.holdsRedial()) {
      presentPendingMove();
      return;
    }
    const candidate = takeRepointHandle(args, poolWinner);
    if (!candidate) {
      if (automatic !== null)
        logAutomaticRetry(entry, "construction", automatic.watchdog.retry());
      else retryConstruction();
      return;
    }
    const nextHandle = candidate;
    function startReturnWait() {
      if (!isPoolReturn(current, targetHostId)) return null;
      return createEpicSessionReturnWait({
        lifecycle: returnPauseLifecycle,
        outgoing: current.handle,
        successor: nextHandle,
        needsCloud: automaticPoolReturn,
        poolServes: staysOnPool,
        computerTooOld: leavesChainBodyBehind,
        onChange: () => {
          commitReplacement();
          observeAutomaticReturn();
        },
        poolAwayState: automatic?.poolAway,
        presenceOf: (handle, onChange) =>
          returnPresenceFor(entry, handle, onChange),
      });
    }

    let returnWait = startReturnWait();
    function endReturnWait(): void {
      const wait = returnWait;
      returnWait = null;
      wait?.end();
    }
    const disposeRepointCandidate = (): void => {
      endReturnWait();
      attributeEpicSessionTransportClose(nextHandle, "repoint");
      nextHandle.dispose();
    };
    let settled = false;
    let deadlineMissed = false;
    let installPhase: "reading" | "installing" | null = null;
    let pendingChatRead: symbol | null = null;
    let lostReturn = false;
    // An attempt that is still running, whether or not a session is displayed:
    // a first open has none.
    run.hasPendingSuccessor = () =>
      entry.session === current &&
      !run.cancelled &&
      !computerRefusedLanes() &&
      ((lostReturn &&
        (restartingComputer ||
          nextHandle.store.getState().poolTaskStatus === "replace")) ||
        ((!settled || installPhase !== null) &&
          !isEpicSessionHandleDead(nextHandle)));
    // A failed presentation reads hasPendingSuccessor synchronously.
    if (poolWinner === undefined) presentPendingMove();
    let cancelHandoffWait: (() => void) | null = null;
    let handoffWaitOwnsCandidate = false;
    function deferUntilHandoffEnds(
      action: () => void,
      ownsCandidate: boolean,
    ): boolean {
      if (cancelHandoffWait !== null) return true;
      const cancel = registry.onBodyHandoffReleased(epicId, () => {
        cancelHandoffWait = null;
        handoffWaitOwnsCandidate = false;
        installPhase = null;
        action();
      });
      if (cancel === null) return false;
      cancelHandoffWait = cancel;
      handoffWaitOwnsCandidate = ownsCandidate;
      if (ownsCandidate) installPhase = "installing";
      return true;
    }
    /** The deadline has passed, and the return goes on behind the pool. */
    let returnHeld = false;
    let lostReturnTimer: number | null = null;
    let detachWatchdog: (() => void) | null = null;
    const returnStartedAt = Date.now();
    const returnAttempt =
      automatic === null ? 0 : automatic.watchdog.attempts() + 1;
    let returnBlocker: ReturnWaitBlocker | "handoff" = "snapshot";
    let loggedBlocker: ReturnWaitBlocker | "handoff" | null = null;
    let returnEnded = false;
    function startReturnLog(): void {
      if (automatic === null) return;
      appLogger.info("[epic-return] started", {
        epic: epicId,
        attempt: returnAttempt,
        mode: "automatic",
      });
    }
    startReturnLog();

    function finishReturnLog(outcome: "retry" | "moved" | "cancelled"): void {
      if (automatic === null || returnEnded) return;
      returnEnded = true;
      appLogger.info("[epic-return] ended", {
        epic: epicId,
        attempt: returnAttempt,
        outcome,
        blocker: returnBlocker,
        elapsedMs: Date.now() - returnStartedAt,
      });
    }

    // Before the first status frame the store's display default is connected.
    function observedCloud(
      state: OpenEpicState,
    ): "unknown" | "connected" | "away" {
      if (!state.hasFreshCloudSyncStatus) return "unknown";
      return state.cloudSyncStatus === "connected" ? "connected" : "away";
    }

    /** What the candidate has proven; the watchdog keeps the watermark. */
    function readReturnProof(): ReturnProof {
      const state = nextHandle.store.getState();
      const documents = returnWait?.inspect().documents ?? [];
      return {
        snapshot: state.snapshotLoaded,
        transportOpen: state.hostTransportStatus === "open",
        cloudConnected: observedCloud(state) === "connected",
        served: documents
          .filter((document) => document.served)
          .map((document) => document.artifactId),
        documents,
      };
    }

    function observeAutomaticReturn(): void {
      if (automatic === null || returnWait === null || run.cancelled || settled)
        return;
      // The stall verdict is the watchdog's, decided from the candidate's own
      // proof; the blocker below only says what the log line reports.
      automatic.watchdog.observe();
      // A held verdict can retire this candidate synchronously.
      if (returnEnded) return;
      const state = nextHandle.store.getState();
      const inspection = returnWait.inspect();
      if (leavesChainBodyBehind()) returnBlocker = "too-old";
      else if (!state.snapshotLoaded) returnBlocker = "snapshot";
      else returnBlocker = inspection.blocker;
      if (returnBlocker !== loggedBlocker) {
        loggedBlocker = returnBlocker;
        appLogger.info("[epic-return] waiting", {
          epic: epicId,
          attempt: returnAttempt,
          phase: state.snapshotLoaded ? "delivery" : "snapshot",
          blocker: returnBlocker,
          transport: state.hostTransportStatus === "open" ? "open" : "away",
          cloud: observedCloud(state),
          snapshot: state.snapshotLoaded,
          poolAwayMs: inspection.poolAwayMs,
        });
      }
    }

    function beginReturnHandoff(): void {
      if (automatic === null) return;
      returnBlocker = "handoff";
      if (loggedBlocker === returnBlocker) return;
      loggedBlocker = returnBlocker;
      const state = nextHandle.store.getState();
      appLogger.info("[epic-return] waiting", {
        epic: epicId,
        attempt: returnAttempt,
        phase: "handoff",
        blocker: returnBlocker,
        transport: state.hostTransportStatus === "open" ? "open" : "away",
        cloud: observedCloud(state),
        snapshot: state.snapshotLoaded,
        poolAwayMs: returnWait?.inspect().poolAwayMs ?? 0,
      });
    }

    /** Whether the window can stay on the pool while the return goes on. */
    function staysOnPool(): boolean {
      return isPoolReturn(current, targetHostId) && poolSessionServes(current);
    }

    // Keep Retry available after a failed attempt, including while a new
    // candidate is connecting. A serving pool can still take edits instead.
    function presentPendingMove(): void {
      if (presentOnPool()) return;
      const failed =
        automatic !== null &&
        (automatic.watchdog.attempts() > 0 ||
          (entry.presentation.kind === "failed" &&
            entry.presentation.targetHostId === targetHostId));
      present(entry, failed ? "failed" : "establishing", targetHostId);
    }

    /** False when there is no pool that serves to stay on. */
    function presentOnPool(): boolean {
      if (!staysOnPool()) return false;
      present(entry, "ready", POOL_HOST_ID);
      return true;
    }

    /** A manual move continues without the pool once it stops serving. */
    function presentWithoutPool(): void {
      if (returnWait === null || automaticPoolReturn || staysOnPool()) return;
      present(entry, returnHeld ? "failed" : "establishing", targetHostId);
    }

    /** Whether the window must stay on the pool for now, taking the wait on. */
    function waitsOnPool(): boolean {
      // A terminal verdict must reach the access coordinator even after the
      // computer closes its transport.
      if (automatic !== null && candidateRevoked()) return false;
      return returnWait !== null && !returnWait.advance();
    }

    /** A replaced computer can no longer serve, even if the outgoing pool has also closed. */
    function lostComputer(): boolean {
      if (targetHostId === POOL_HOST_ID) return false;
      if (candidateRevoked()) return !restartingComputer && staysOnPool();
      const state = nextHandle.store.getState();
      return (
        state.poolTaskStatus === "replace" ||
        ((automatic !== null || restartingComputer || staysOnPool()) &&
          (isEpicSessionHandleDead(nextHandle) ||
            state.hostTransportStatus === "closed"))
      );
    }

    function retireAutomaticCandidate(
      reason: "lost" | "recovered" | "stalled",
      retry: ReturnRetry,
    ): void {
      logAutomaticRetry(entry, reason, retry);
      finishReturnLog("retry");
      // The record owns the wake. Retire the entire run now, including its
      // registry listener and the closures over the discarded candidate.
      cancelRun(entry);
      presentPendingMove();
    }

    function attachReturnWatchdog(): (() => void) | null {
      if (automatic === null || returnWait === null) return null;
      return automatic.watchdog.attach({
        readProof: readReturnProof,
        eligible: canJudgeReturn,
        discard: discardStalledCandidate,
      });
    }

    function canJudgeReturn(): boolean {
      // Retiring a stalled candidate is safe even if the pool is fenced.
      return (
        !run.cancelled &&
        !settled &&
        !computerRefusedLanes() &&
        !leavesChainBodyBehind()
      );
    }

    function discardStalledCandidate(retry: ReturnRetry): void {
      appLogger.info("[epic-return] held", {
        epic: epicId,
        attempt: returnAttempt,
        elapsedMs: Date.now() - returnStartedAt,
      });
      retireAutomaticCandidate("stalled", retry);
    }

    function beginReturnAgain(reason: "lost" | "recovered"): void {
      if (computerRefusedLanes()) return;
      if (automatic !== null) {
        retireAutomaticCandidate(reason, automatic.watchdog.retry());
        return;
      }
      const { snapshotLoaded, poolTaskStatus } = nextHandle.store.getState();
      settled = true;
      lostReturn = true;
      disposeRepointCandidate();
      current?.handle.refreshDisplayedWriterAuthority?.();
      presentOnPool();
      const again = (): void => {
        if (!run.cancelled) bumpRetry(entry);
      };
      if (poolTaskStatus === "replace") queueMicrotask(again);
      else if (snapshotLoaded)
        lostReturnTimer = window.setTimeout(again, LOST_RETURN_RETRY_MS);
      else entry.backoff.request(nextHandle, again);
    }

    run.outlivesCandidate = (candidate) => {
      // A computer's runtime that ends under a move to another server is no
      // failure of the move: the move keeps its display, and the words typed
      // into it, until the successor installs.
      if (
        current !== null &&
        candidate === current.handle &&
        current.hostId !== POOL_HOST_ID &&
        current.hostId !== targetHostId &&
        run.hasPendingSuccessor()
      )
        return true;
      if (
        candidate !== nextHandle ||
        entry.session !== current ||
        (poolWinner === undefined && !computerRefusedLanes() && !lostComputer())
      )
        return false;
      // The fatal event is still being handled inside the candidate.
      queueMicrotask(commitReplacement);
      return true;
    };
    const disposePending = (): void => {
      if (settled) return;
      settled = true;
      disposeRepointCandidate();
      current?.handle.refreshDisplayedWriterAuthority?.();
    };
    function failPending(refused: boolean): void {
      if (run.cancelled || settled) return;
      const streamClient = handleStreamClients.get(nextHandle);
      if (
        refused &&
        poolRetry?.mayRedial === true &&
        streamClient !== undefined &&
        deadlineAt !== null &&
        Date.now() < deadlineAt
      ) {
        poolRetry.mayRedial = false;
        streamClient.reconnectAll(EPIC_RETRY_FORCE_RECONNECT_REASON, {
          probeFirst: false,
          wakeProbe: null,
        });
        run.cleanup();
        bumpRetry(entry);
        return;
      }
      entry.poolRetry = null;
      run.cleanup();
      present(entry, "failed", targetHostId);
    }
    /**
     * The candidate was refused in a way no Retry clears. The run ends as a
     * failure does, except that the candidate is kept: its transport is the
     * one whose method support says when the task can open, so it is released
     * - with that watch - only when the run is.
     */
    function holdUnserved(unserved: EpicSessionUnserved): void {
      if (run.cancelled || settled) return;
      settled = true;
      entry.poolRetry = null;
      run.cleanup();
      current?.handle.refreshDisplayedWriterAuthority?.();
      const stopLift = watchUnservedLift(entry, nextHandle);
      run.cleanup = () => {
        stopLift();
        disposeRepointCandidate();
      };
      presentUnserved(entry, targetHostId, unserved);
    }
    /**
     * The registry's mounted handle changed underneath this run to something
     * that is neither the outgoing handle nor this candidate. One controller
     * per renderer means no sibling races a re-point any more, but the arm is
     * kept: it is the same "handle gone underneath us" observation the
     * registry listener makes, and adopting is strictly safer than presenting
     * `establishing` forever on a handle the registry no longer holds.
     */
    const adoptWinner = (winner: OpenEpicStoreHandle): void => {
      settled = true;
      disposeRepointCandidate();
      if (isEpicSessionHandleDead(winner)) {
        current?.handle.refreshDisplayedWriterAuthority?.();
        present(entry, "failed", targetHostId);
        return;
      }
      const stampedHostId = requireConstructionHostStamp(winner);
      const nextSession: MountedSessionState = {
        handle: winner,
        hostId: stampedHostId,
        ownerIdentityKey: ownerIdentityKeyForHost(
          stampedHostId,
          ownerIdentityKey,
          ownerIdentityKeyHostId,
        ),
        hostOwner: hostOwnerForHost(
          stampedHostId,
          hostOwner,
          ownerIdentityKeyHostId,
        ),
      };
      setMountedSession(entry, nextSession);
      entry.published = winner;
      winner.refreshDisplayedWriterAuthority?.();
      current?.handle.refreshDisplayedWriterAuthority?.();
      watchSessionReplacement(entry, nextSession);
      if (winner.store.getState().snapshotLoaded) {
        rememberOriginalComputer(entry, stampedHostId);
      }
      entry.sessionHostClient = resolveClient(stampedHostId);
      restampHostClient(entry);
      if (stampedHostId === targetHostId) {
        present(entry, "ready", targetHostId);
      }
      publishSnapshots(entry);
      scheduleOwnerIdentityCompletion(entry);
    };
    const commitReplacement = (): void => {
      if (run.cancelled) return;
      if (replaceUnreadyLivePoolWinner()) return;
      if (
        installPhase === "reading" &&
        (computerRefusedLanes() || returnCandidateLostProof())
      ) {
        pendingChatRead = null;
        installPhase = null;
        settled = false;
      }
      if (settled) {
        if (
          installPhase === "reading" &&
          targetHostId !== POOL_HOST_ID &&
          candidateRevoked()
        ) {
          pendingChatRead = null;
          installPhase = null;
          completeReplacement(current, null);
        }
        return;
      }
      if (entry.session !== current) {
        disposePending();
        return;
      }
      const mounted = mountedWinner();
      if (mounted !== null) {
        adoptWinner(mounted);
        return;
      }
      if (!canInstallCandidate()) {
        resumeDeadlineAfterRead();
        return;
      }
      if (deferUntilHandoffEnds(commitReplacement, false)) return;
      beginReturnHandoff();
      settled = true;
      if (targetHostId !== POOL_HOST_ID && candidateRevoked())
        completeReplacement(current, null);
      else transferOutgoingBeforeReplacement();
    };

    function computerRefusedLanes(): boolean {
      const state = nextHandle.store.getState();
      return (
        targetHostId !== POOL_HOST_ID &&
        !isEpicSessionHandleDead(nextHandle) &&
        !state.accessLost &&
        state.epicDeleted === null &&
        state.snapshotFetchError?.code === "INCOMPATIBLE"
      );
    }

    function returnCandidateLostProof(): boolean {
      if (returnWait === null || candidateRevoked()) return false;
      const state = nextHandle.store.getState();
      return (
        state.permissionRole === null ||
        (automatic !== null && state.hostTransportStatus !== "open")
      );
    }

    function canInstallCandidate(): boolean {
      // The failed candidate can hear fresh capability evidence on its own
      // transport. Keep the serving session and pause retries on this verdict.
      if (computerRefusedLanes()) {
        endReturnWait();
        current?.handle.refreshDisplayedWriterAuthority?.();
        if (!presentOnPool()) {
          // The displayed session still belongs to the previous computer.
          // Only the candidate can say which app update would unblock it.
          const refusal = nextHandle.store.getState().snapshotFetchError;
          const guidance = refusal?.upgradeGuidance;
          const clientUpdate =
            refusal?.clientCompatibilityRequirement ??
            (guidance?.clientShouldUpgrade && !guidance.hostShouldUpgrade
              ? "no-floor"
              : undefined);
          publishPresentation(entry, {
            kind: "failed",
            targetHostId,
            originalHostId: entry.originalHostId,
            ...(clientUpdate === undefined ? {} : { clientUpdate }),
          });
        }
        return false;
      }
      if (lostComputer()) {
        beginReturnAgain("lost");
        return false;
      }
      returnWait ??= startReturnWait();
      presentWithoutPool();
      if (!candidateReady()) {
        returnWait?.waitForCandidate();
        return false;
      }
      return !waitsOnPool();
    }

    function transferOutgoingBeforeReplacement(): void {
      if (
        current === null ||
        !current.handle.store.getState().holdsPendingChatCreations
      ) {
        completeReplacement(current, null);
        return;
      }
      installPhase = "reading";
      const readToken = Symbol();
      pendingChatRead = readToken;
      void readPendingChatCreations(current.handle).then((read) => {
        if (pendingChatRead !== readToken) return;
        pendingChatRead = null;
        installPhase = null;
        completeReplacement(current, read);
      });
    }

    function mountedWinner(): OpenEpicStoreHandle | null {
      const mounted = registry.peek(epicId);
      if (
        mounted === null ||
        mounted === current?.handle ||
        mounted === nextHandle
      )
        return null;
      if (current === null && isEpicSessionHandleDead(mounted)) return null;
      return mounted;
    }

    /**
     * A computer whose document stream is too old for a document this window
     * knows to be on the revision chain serves that document's old room: old
     * text, and typing that is acknowledged and never reaches the document.
     * While the pool serves, the window stays on it, typeable and saving. The
     * candidate keeps establishing, so a computer that comes back on a newer
     * build is moved to then. A document that is not open counts too: opened
     * after the move, it would be opened from that room.
     *
     * A pool that no longer serves cannot keep the window. The move then goes
     * on, and the open documents stay held (`bodyProgressDestination`).
     */
    function leavesChainBodyBehind(): boolean {
      if (
        current === null ||
        current.hostId !== POOL_HOST_ID ||
        targetHostId === POOL_HOST_ID ||
        !poolSessionServes(current)
      )
        return false;
      for (const artifactId of current.handle.bodiesOnChain?.() ?? []) {
        const minor = nextHandle.documentStreamMinor?.(artifactId);
        if (minor !== undefined && servesOnlyTheRoom(minor)) return true;
      }
      return false;
    }

    function candidateRevoked(): boolean {
      const state = nextHandle.store.getState();
      return state.accessLost || state.epicDeleted !== null;
    }

    /**
     * The pool refused a task this tab had open as its owner on the person's
     * own computer. The cloud holds no row for a task that computer has not
     * synced, and its owner is refused as anyone is, so the refusal waits for
     * the computer as a task not yet in the cloud does. With no outgoing
     * session (parked or released), the one the entry last dropped.
     */
    function refusedOwnComputerTask(): boolean {
      if (
        targetHostId !== POOL_HOST_ID ||
        nextHandle.store.getState().epicDeleted !== null
      )
        return false;
      const hostId =
        current === null ? entry.ownComputerHold : ownerHostOf(current);
      const row = resolveClient(hostId)?.getActiveHost() ?? null;
      const { userId } = nextHandle;
      return row !== null && userId !== null && opensReleasedWay(row, userId);
    }

    function replaceLostPoolWinner(): boolean {
      if (poolWinner === undefined) return false;
      const state = poolWinner.store.getState();
      if (
        state.accessLost ||
        state.epicDeleted !== null ||
        state.poolTaskStatus === "refused" ||
        state.poolTaskStatus === "unserved"
      )
        return false;
      if (
        state.poolTaskStatus !== "failed" &&
        !isEpicSessionHandleDead(poolWinner) &&
        state.hostTransportStatus !== "closed"
      )
        return false;
      // A selected candidate may lose a required subscription while the
      // outgoing session is still reading its pending writes.
      settled = false;
      run.cleanup();
      bumpRetry(entry);
      return true;
    }

    function replaceUnreadyLivePoolWinner(): boolean {
      if (
        poolWinner === undefined ||
        entry.session !== current ||
        isEpicSessionHandleDead(poolWinner)
      )
        return false;
      const state = poolWinner.store.getState();
      if (
        candidateRevoked() ||
        state.poolTaskStatus === "failed" ||
        state.poolTaskStatus === "refused" ||
        state.poolTaskStatus === "unserved" ||
        state.poolTaskStatus === "replace" ||
        state.hostTransportStatus === "closed" ||
        showsConversion(poolWinner, current) ||
        (state.poolTaskStatus === "status-ready" && state.snapshotLoaded)
      )
        return false;
      settled = false;
      entry.poolRetry = {
        deadline: deadlineAt ?? Date.now(),
        mayRedial: poolRetry?.mayRedial ?? false,
      };
      bumpRetry(entry);
      return true;
    }

    function installRevokedCandidate(): boolean {
      // The rights can lag right after a move, so a refusal is no verdict on
      // the words the old computer's session still holds.
      if (
        targetHostId === POOL_HOST_ID &&
        nextHandle.store.getState().epicDeleted === null &&
        isFollowingMovedTask(entry)
      ) {
        stopFollowingMovedTask(entry);
        return false;
      }
      if (!refusedOwnComputerTask()) return true;
      holdUnserved("computer");
      return false;
    }

    function candidateReady(): boolean {
      const state = nextHandle.store.getState();
      // A session that proves the task gone is installed, first open or
      // replacement, so the mounted session carries the verdict and the access
      // coordinator closes the tab. Presenting it "failed" offered a Retry
      // that meets the same verdict. A refusal of the owner's own computer's
      // task is held instead (`refusedOwnComputerTask`).
      if (candidateRevoked()) return installRevokedCandidate();
      if (replaceLostPoolWinner()) return false;
      if (showsConversion(nextHandle, current)) return true;
      if (targetHostId !== POOL_HOST_ID && !restartingComputer) {
        // The effective role is published only after status and records
        // agree. Keep the outgoing task while either proof is outstanding.
        return (
          state.snapshotLoaded &&
          (current === null || state.permissionRole !== null)
        );
      }
      if (
        state.poolTaskStatus === "replace" &&
        !isEpicSessionHandleDead(nextHandle)
      ) {
        // This authority detached before installation. Start its successor
        // against the same mounted handle, which still owns the pending edits.
        bumpRetry(entry);
        return false;
      }
      if (endFailedCandidate()) return false;
      return (
        state.snapshotLoaded &&
        state.poolTaskStatus === "status-ready" &&
        (!restartingComputer ||
          (state.hostTransportStatus === "open" &&
            state.permissionRole !== null))
      );
    }

    /** Ends the run when its candidate failed or was refused. */
    function endFailedCandidate(): boolean {
      const { poolTaskStatus } = nextHandle.store.getState();
      if (poolTaskStatus === "unserved") {
        const unserved = readUnserved(nextHandle);
        if (unserved === null) failPending(false);
        else holdUnserved(unserved);
        return true;
      }
      if (
        poolTaskStatus !== "failed" &&
        poolTaskStatus !== "refused" &&
        !isEpicSessionHandleDead(nextHandle)
      )
        return false;
      failPending(poolTaskStatus === "refused");
      return true;
    }

    /**
     * The outgoing session's pending chat creations, read from its worker so
     * the successor can carry them. Asked for only while the outgoing session
     * projects that it holds one, so a swap with nothing pending waits for
     * nothing. A read that fails carries nothing: a lost row, never a ghost.
     */
    async function readPendingChatCreations(
      outgoing: OpenEpicStoreHandle,
    ): Promise<PendingChatCreationsRead | null> {
      try {
        return await outgoing.store.getState().readPendingChatCreations();
      } catch {
        return null;
      }
    }

    function failReplacement(outgoing: MountedSessionState | null): void {
      disposeRepointCandidate();
      outgoing?.handle.refreshDisplayedWriterAuthority?.();
      present(entry, "failed", targetHostId);
    }

    function completeReplacement(
      outgoing: MountedSessionState | null,
      pendingChatCreations: PendingChatCreationsRead | null,
    ): void {
      const hostId = targetHostId;
      if (run.cancelled || entries.get(epicId) !== entry) {
        // OWNERSHIP changed hands when `settled` was set: from then on THIS
        // function owns `nextHandle` on every exit, and the cleanup's
        // `disposePending()` is a no-op it cannot rely on.
        disposeRepointCandidate();
        return;
      }
      if (
        deferUntilHandoffEnds(
          () => completeReplacement(outgoing, pendingChatCreations),
          true,
        )
      )
        return;
      // The outgoing read and handoff wait can both outlive the candidate's proof.
      settled = false;
      if (!canInstallCandidate()) {
        observeAutomaticReturn();
        resumeDeadlineAfterRead();
        return;
      }
      settled = true;
      // A SECOND liveness question: not whether this re-point is still
      // wanted, but whether the thing it is about to install still exists.
      if (isEpicSessionHandleDead(nextHandle)) {
        failReplacement(outgoing);
        return;
      }
      let installed: boolean;
      installPhase = "installing";
      try {
        installed = installCandidate(outgoing, pendingChatCreations);
      } finally {
        installPhase = null;
      }
      if (!installed) {
        const winner = registry.peek(epicId);
        if (winner !== null && winner !== outgoing?.handle) {
          adoptWinner(winner);
          return;
        }
        failReplacement(outgoing);
        return;
      }
      const nextSession: MountedSessionState = {
        handle: nextHandle,
        hostId,
        // The captured reading describes the host this session was on when
        // the re-point STARTED, so recording it pairs the replacement with
        // the previous host's key and the next pass discards the handle that
        // is holding the merged document (B5). Honest-absent instead: the
        // completion fills the tuple from the new host's own reading on the
        // next pass, same handle, no rebuild.
        ownerIdentityKey: ownerIdentityKeyForHost(
          hostId,
          ownerIdentityKey,
          ownerIdentityKeyHostId,
        ),
        hostOwner: hostOwnerForHost(hostId, hostOwner, ownerIdentityKeyHostId),
      };
      setMountedSession(entry, nextSession);
      entry.published = nextHandle;
      nextHandle.refreshDisplayedWriterAuthority?.();
      outgoing?.handle.refreshDisplayedWriterAuthority?.();
      entry.poolRetry = null;
      watchSessionReplacement(entry, nextSession);
      rememberOriginalComputer(entry, hostId);
      entry.sessionHostClient = resolveClient(hostId);
      restampHostClient(entry);
      // BEFORE the hold, as on first acquisition: the replacement's
      // write-throughs attach first, so they lead the hold on its store.
      syncWriteThroughs(entry);
      // Re-point during a residency hold: the hold restarts on the replacement.
      if (
        entry.metadataHold !== null ||
        (outgoing === null && needsMetadataHold(entry))
      ) {
        startMetadataHold(entry, nextHandle);
      }
      present(entry, "ready", hostId);
      publishSnapshots(entry);
      scheduleOwnerIdentityCompletion(entry);
    }

    function installCandidate(
      outgoing: MountedSessionState | null,
      pendingChatCreations: PendingChatCreationsRead | null,
    ): boolean {
      const carry = reserveEpicSessionBodyCarry(
        registry,
        outgoing?.handle ?? null,
        nextHandle,
      );
      if (outgoing === null) {
        const acquired = registry.acquireMounted(epicId, () => nextHandle);
        entry.demandHeld = true;
        if (acquired !== nextHandle) {
          carry?.cancel();
          return false;
        }
        carry?.start();
        return true;
      }
      const installed = registry.replaceMounted(
        epicId,
        outgoing.handle,
        nextHandle,
        {
          hostStamp: getEpicSessionHandleHostId(outgoing.handle),
          ownerIdentityKey: outgoing.ownerIdentityKey,
          ...(carry?.keepsOutgoing ? { keepsBodyCarrySource: true } : {}),
          ...(carry === null ? {} : { heldBodies: carry.heldBodies }),
          ...(args.replacingHost === POOL_HOST_ID
            ? { poolRecovery: true }
            : {}),
          ...(pendingChatCreations === null ? {} : { pendingChatCreations }),
        },
      );
      if (installed) {
        returnWait?.moved();
        finishReturnLog("moved");
        carry?.start();
      } else carry?.cancel();
      return installed;
    }

    const unsubscribe = nextHandle.store.subscribe((state, previous) => {
      const recovered =
        automatic !== null &&
        state.hostTransportStatus === "open" &&
        previous.hostTransportStatus === "reconnecting" &&
        !state.snapshotLoaded;
      commitReplacement();
      observeAutomaticReturn();
      if (recovered) {
        queueMicrotask(() => {
          if (
            run.cancelled ||
            settled ||
            !staysOnPool() ||
            leavesChainBodyBehind()
          )
            return;
          if (nextHandle.store.getState().hostTransportStatus !== "open")
            return;
          if (nextHandle.store.getState().snapshotLoaded) return;
          beginReturnAgain("recovered");
        });
      }
    });
    // Woken by the registry as well, so a change underneath is seen the
    // moment it lands - not only once the candidate loads its snapshot.
    const unsubscribeRegistry = registry.subscribe(commitReplacement);
    // A serving pool keeps the editor while its computer returns. A relay recovery
    // can precede the deadline; only restart early when that recovery still stands.
    let targetReady =
      returnWait !== null && hasReadyRemoteSession(targetHostId);
    let recoveredBeforeDeadline = false;
    const restartHeldReturn = (): void => {
      // A candidate that has its snapshot was established. Its lanes reconnect
      // by themselves, and a new one would start the wait over.
      if (!settled && nextHandle.store.getState().snapshotLoaded) return;
      bumpRetry(entry);
    };
    const stopReadinessWatch =
      returnWait !== null && automatic === null
        ? subscribeRemoteSessionReadiness(() => {
            if (
              run.cancelled ||
              computerRefusedLanes() ||
              (settled && !lostReturn)
            )
              return;
            if (!settled && returnHeld && isEpicSessionHandleDead(nextHandle)) {
              failPending(false);
              return;
            }
            const ready = hasReadyRemoteSession(targetHostId);
            const recovered = ready && !targetReady;
            targetReady = ready;
            if (!recovered) return;
            if (returnHeld || lostReturn) restartHeldReturn();
            else recoveredBeforeDeadline = true;
          })
        : null;
    function holdPoolReturn(): boolean {
      if (run.cancelled || settled) return true;
      if (
        current === null ||
        entry.session !== current ||
        poolSessionFailed(current) ||
        isEpicSessionHandleDead(nextHandle)
      )
        return false;
      returnHeld = true;
      // A serving pool stays presented as ready. A pool fenced for a
      // replacement no longer takes writes, so past the deadline nothing
      // serves the task: the card says so, and the return to the computer
      // still goes on - its candidate and the readiness watch are kept, and
      // the swap replaces the card when the computer serves.
      const serves = poolSessionServes(current);
      present(
        entry,
        serves ? "ready" : "failed",
        serves ? current.hostId : targetHostId,
      );
      // Only a recovery that still stands: a flap back down before the
      // deadline is not a recovery.
      if (recoveredBeforeDeadline && targetReady) restartHeldReturn();
      return true;
    }

    /**
     * Fired while the move is settled, a read or handoff wait in flight owns
     * it: the deadline then runs once that returns without an install.
     */
    function onDeadline(): void {
      if (run.cancelled || computerRefusedLanes()) return;
      if (settled) {
        deadlineMissed = true;
        return;
      }
      if (restartingComputer) {
        beginReturnAgain("lost");
        return;
      }
      if ((automaticPoolReturn || staysOnPool()) && holdPoolReturn()) return;
      // A candidate that is only slow keeps going: the presentation says it is
      // still connecting (`successorPending`), and it installs when it answers.
      // Only a definite outcome ends the attempt.
      if (candidateStillTrying()) {
        present(entry, "failed", targetHostId);
        return;
      }
      failPending(false);
    }

    function candidateStillTrying(): boolean {
      const { poolTaskStatus } = nextHandle.store.getState();
      return (
        !isEpicSessionHandleDead(nextHandle) &&
        !candidateRevoked() &&
        poolTaskStatus !== "failed" &&
        poolTaskStatus !== "refused"
      );
    }
    function resumeDeadlineAfterRead(): void {
      if (!deadlineMissed || settled || run.cancelled) return;
      deadlineMissed = false;
      onDeadline();
    }
    function startDeadline() {
      if (poolWinner !== undefined || automatic !== null) return undefined;
      return armTaskDeadline(
        entry.published ?? nextHandle,
        onDeadline,
        deadlineAt === null
          ? ESTABLISHING_DEADLINE_MS
          : Math.max(0, deadlineAt - Date.now()),
      );
    }
    const stopDeadline = startDeadline();
    run.cleanup = () => {
      stopDeadline?.();
      detachWatchdog?.();
      if (lostReturnTimer !== null) window.clearTimeout(lostReturnTimer);
      stopReadinessWatch?.();
      unsubscribe();
      unsubscribeRegistry();
      cancelHandoffWait?.();
      cancelHandoffWait = null;
      if (handoffWaitOwnsCandidate || installPhase === "reading")
        settled = false;
      handoffWaitOwnsCandidate = false;
      pendingChatRead = null;
      installPhase = null;
      disposePending();
      finishReturnLog("cancelled");
    };
    detachWatchdog = attachReturnWatchdog();
    commitReplacement();
    observeAutomaticReturn();
  }

  // ── Commands ──────────────────────────────────────────────────────────────

  function retry(epicId: string): void {
    const entry = entries.get(epicId);
    if (entry === undefined) return;
    if (entry.personalRoute?.kind === "checking") {
      entry.personalRoute.retry();
      bumpRetry(entry);
      return;
    }
    if (entry.run?.retryPoolMove !== undefined) {
      entry.run.retryPoolMove();
      return;
    }
    // A user-authored Retry supersedes an automatic backed-off retry.
    entry.backoff.cancel();
    // Reaching Retry means the seeded open FAILED at the one job the seed
    // has, so give it up here too; a host the user named stays.
    if (entry.seededCreateHost) {
      entry.seededCreateHost = false;
      entry.requestedHostId = null;
    }
    // A retry after a park or an eviction rebuilds: the user asked.
    entry.suspended = false;
    if (readTargetHostId(entry) === POOL_HOST_ID) {
      entry.poolRetry = {
        deadline: Date.now() + ESTABLISHING_DEADLINE_MS,
        mayRedial: true,
      };
      bumpRetry(entry);
      return;
    }
    // Retry starts a fresh automatic attempt now. A selection flap alone
    // preserves the old attempt and its pending wake.
    clearAutomaticReturn(entry);
    // The re-acquire pass reuses a WARM handle on the same host, which is
    // the right answer for every failure the card reports except one: a
    // transport whose host has stopped answering. Ask the socket first and
    // force a re-dial when it says it is silent. Read off the HELD handle,
    // which a warm adoption and a replacement both reach.
    const heldHandle = entry.session?.handle;
    if (heldHandle) taskMoveFor(heldHandle).ask();
    const streamClient =
      heldHandle === undefined
        ? undefined
        : handleStreamClients.get(heldHandle);
    // The computer the failure card names. Its remote sessions that are not
    // ready redial now, which also covers a failed first open with no handle.
    const failedHostId = entry.presentation.targetHostId;
    if (failedHostId !== null) redialHostForRetry(failedHostId);
    if (streamClient?.isSilentFor?.(SESSION_SILENCE_TIMEOUT_MS) === true) {
      streamClient.reconnectAll(EPIC_RETRY_FORCE_RECONNECT_REASON, {
        probeFirst: false,
        wakeProbe: null,
      });
    }
    bumpRetry(entry);
  }

  function openOnOriginalHost(epicId: string): void {
    const originalHostId = entries.get(epicId)?.originalHostId ?? null;
    if (originalHostId !== null) openOnHost(epicId, originalHostId);
  }

  function openOnHost(epicId: string, hostId: string): void {
    const entry = entries.get(epicId);
    if (entry === undefined) return;
    entry.backoff.cancel();
    // An explicit request replaces the seed and stops being one.
    entry.seededCreateHost = false;
    entry.requestedHostId = hostId;
    // An explicit takeover ends the automatic return and its pending wake.
    clearAutomaticReturn(entry);
    entry.suspended = false;
    bumpRetry(entry);
  }

  function presentRefusal(epicId: string, refusal: EpicSessionRefusal): void {
    const entry = entries.get(epicId);
    if (entry === undefined) return;
    // The cloud's "computer" card keeps its candidate: that one's transport
    // says when the cloud can open the task.
    if (entry.session !== null && !showsUnserved(entry.presentation)) {
      cancelRun(entry);
      entry.backoff.cancel();
      forgetSession(entry);
      // The host that refused is not one to open the task on again.
      entry.originalHostId = null;
      entry.requestedHostId = null;
      entry.seededCreateHost = false;
      suspend(entry);
      registry.releaseForRetryRebuild(epicId, "keep", null);
    }
    publishPresentation(entry, {
      kind: "failed",
      targetHostId: entry.presentation.targetHostId,
      originalHostId: entry.originalHostId,
      unserved: refusal.unserved,
      unservedComputers: refusal.computers,
    });
    // The target is read off the presentation too, so the inputs that wake
    // the entry are the ones that stand behind this one.
    if (entry.suspended) entry.suspendedInputKey = readInputKey(entry);
  }

  // ── Parking ───────────────────────────────────────────────────────────────

  /**
   * PARKED: no pane of this epic has been visible in any window for the park
   * window, so the parking module has released the session. This drops THIS
   * controller's reference and retracts the published handle SYNCHRONOUSLY;
   * nothing is re-acquired here. Showing the tab attaches a surface, which
   * clears `suspended`, and the next run builds a fresh handle - a cold open,
   * which is what a shown parked tab is meant to look like.
   *
   * The release is RE-ASSERTED rather than assumed, for the one order where
   * it is not already a no-op: a session acquired AFTER the parking release
   * (a host that only answered once the epic had already sat unwatched for
   * the whole window). A refusal means the epic became dirty or busy in that
   * gap; the signal is taken back down and the parking module retries on the
   * registry's own eligibility edge.
   */
  function onParkingChanged(epicId: string): void {
    const entry = entries.get(epicId);
    if (entry === undefined) return;
    if (isEpicParked(epicId)) {
      if (!registry.park(epicId)) {
        reportEpicParkRefused(epicId);
        return;
      }
      cancelRun(entry);
      forgetSession(entry);
      suspend(entry);
      present(entry, "establishing", readTargetHostId(entry));
      publishSnapshots(entry);
      return;
    }
    // Unparked: a surface is looking somewhere. This window rebuilds only if
    // one of ITS panes is attached; otherwise the tab stays released, as it
    // did when nothing was mounted for it.
    if (surfaceIsSeen(epicId)) entry.suspended = false;
    requestReconcile(epicId);
  }

  /** The window came on screen: its panes get the sessions that waited for it. */
  function onWindowVisibilityChanged(): void {
    if (!isWindowOnScreen()) return;
    for (const entry of Array.from(entries.values())) {
      // A sandbox can end while the pane is still attached, before parking.
      if (!entry.suspended && !entry.seededCreateHost) continue;
      if (surfaceCount(entry.epicId) === 0) continue;
      if (isEpicParked(entry.epicId) || showsUnserved(entry.presentation))
        continue;
      entry.suspended = false;
      requestReconcile(entry.epicId);
    }
  }

  // ── The registry underneath ───────────────────────────────────────────────

  /**
   * The registry closes every session with `sign-out` at any auth boundary, an
   * account switch included. Only the signed-in user tells the two apart.
   */
  function registryReleaseCause(
    handle: OpenEpicStoreHandle,
  ): EpicSessionTransportCloseTrigger | "user-changed" | "unknown" {
    const trigger = readEpicSessionTransportCloseTrigger(handle);
    if (trigger !== "sign-out") return trigger ?? "unknown";
    const userId = readUserId();
    return userId !== null && userId !== handle.userId
      ? "user-changed"
      : "sign-out";
  }

  /**
   * The registry moved without this controller asking: the cap pruned a warm
   * session, sign-out disposed everything, or a park landed. The entry keeps
   * its membership and becomes SUSPENDED: no re-acquisition until a surface
   * attaches or the user retries, so the release those policies made stands.
   */
  function onRegistryChanged(): void {
    for (const entry of Array.from(entries.values())) {
      const session = entry.session;
      if (session === null) continue;
      const mounted = registry.peek(entry.epicId);
      if (mounted === session.handle) continue;
      if (mounted !== null) {
        // A replacement landing through this controller's own re-point tail
        // updates `session` before it notifies; anything else is that tail's
        // adoption arm's to observe.
        continue;
      }
      appLogger.info("[epic-session] registry released the session", {
        epicId: entry.epicId,
        cause: registryReleaseCause(session.handle),
      });
      cancelRun(entry);
      forgetSession(entry);
      suspend(entry);
      present(entry, "establishing", readTargetHostId(entry));
      publishSnapshots(entry);
    }
  }

  // ── Wiring ────────────────────────────────────────────────────────────────

  registry.subscribe(onRegistryChanged);
  subscribeEpicParking(onParkingChanged);
  subscribeDocumentVisibility(onWindowVisibilityChanged);
  useSelectionAuthorityStore.subscribe(requestReconcileAll);
  // A restored tab can fail before it acquires a handle. In that case
  // there is no task subscription to refresh, so retry the acquisition.
  useMoveActivities.subscribe((active, previous) => {
    const viewer = useAuthStore.getState().contextMetadata?.userId;
    for (const move of previous.values()) {
      if (
        !move.committed ||
        move.stopped ||
        active.has(move.attemptId) ||
        move.userId !== viewer
      )
        continue;
      for (const entry of entries.values()) {
        if (
          !entry.session &&
          !entry.suspended &&
          surfaceCount(entry.epicId) > 0 &&
          readTargetHostId(entry) === move.hostId
        )
          bumpRetry(entry);
      }
    }
  });
  useAuthStore.subscribe((state, previous) => {
    const userId = state.profile?.userId ?? null;
    const previousUserId = previous.profile?.userId ?? null;
    const signedOutNow =
      state.status === "signed-out" && previous.status !== "signed-out";
    const identityEnded = previousUserId !== null && previousUserId !== userId;
    const boundary = signedOutNow || identityEnded;
    // The fence FIRST: the boundary republishes every entry, and that must
    // not re-attach a write-through under a sign-out.
    signedOutFence =
      state.status === "signed-out" && (signedOutFence || boundary);
    if (boundary) onAuthBoundary();
    const emailMoved = state.profile?.email !== previous.profile?.email;
    if (boundary || userId !== previousUserId || emailMoved) {
      requestReconcileAll();
    }
  });
  subscribeEpicOwnershipReleased(onOwnershipReleased);
  // Releases first, so a stale owner is gone before this window claims again.
  subscribeDesktopRestoredRoute(() => {
    resendRefusedReleases();
    requestReconcileAll();
  });
  // A same-host public-key rotation is a ROW change (R-1), observed the same
  // way a host move is.
  subscribeAnyHostRowChanged(requestReconcileAll);

  return {
    syncOpenTabs,
    attachSurface,
    claimRestoredTab,
    holdOwedWrite,
    readTabSnapshot: (epicId, tabId) => {
      const entry = entries.get(epicId);
      if (entry === undefined) return NO_SESSION_SNAPSHOT;
      return tabSnapshotFor(entry, tabId);
    },
    subscribe: (listener) => {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
    subscribeOwnershipDenied: (listener) => {
      deniedListeners.add(listener);
      return () => {
        deniedListeners.delete(listener);
      };
    },
    retry,
    openOnOriginalHost,
    openOnHost,
    presentRefusal,
    readPresentation: (epicId) => entries.get(epicId)?.presentation ?? null,
    redirectTeamRefusal,
    followMovedTask,
    movedTaskIsBack,
    readMovedAwayFrom: (epicId) => entries.get(epicId)?.movedAwayFrom ?? null,
    openStatusTransport: (hostId) => environment?.openTransport(hostId) ?? null,
    readEpicHostId: (epicId) => {
      const entry = entries.get(epicId);
      if (entry === undefined) return null;
      return registry.peek(epicId)?.hostId ?? readTargetHostId(entry);
    },
    readArtifactIndexSession: (epicId) => {
      const entry = entries.get(epicId);
      const attached = entry?.artifactIndex ?? null;
      if (entry === undefined || attached === null) return null;
      return attached.handle === entry.published ? attached.session : null;
    },
    readArtifactIndexDisplaySession: (epicId) => {
      const entry = entries.get(epicId);
      const attached = entry?.artifactIndex;
      return attached?.handle === entry?.published
        ? (attached?.displaySession ?? null)
        : null;
    },
    installEnvironment: (next) => {
      if (next === null) returnPauseLifecycle.dispose();
      else returnPauseLifecycle.install(next.runnerHost);
      environment = next;
      // Idempotent (one function, a Set underneath), and repeated here so the
      // subscription is tied to having an environment rather than to module
      // load: a registry reset that clears its listeners is healed by the
      // next install instead of silently ending R-1's rotation detection.
      subscribeAnyHostRowChanged(requestReconcileAll);
      requestReconcileAll();
    },
    uninstallEnvironment: (installed) => {
      if (environment !== installed) return;
      returnPauseLifecycle.dispose();
      environment = null;
      requestReconcileAll();
    },
    readEntryStatusForTests: (epicId) => {
      const entry = entries.get(epicId);
      if (entry === undefined) return null;
      return {
        epicId,
        tabIds: Array.from(entry.tabs.keys()),
        hasSession: entry.session !== null,
        demandHeld: entry.demandHeld,
        suspended: entry.suspended,
        constructionFailed: entry.constructionFailed,
        metadataHold: entry.metadataHold !== null,
        hasPendingSuccessor: entry.run?.hasPendingSuccessor() === true,
        presentation: entry.presentation,
      };
    },
    __resetForTests: () => {
      for (const entry of Array.from(entries.values())) {
        cancelRun(entry);
        entry.unsubscribeSessionReplacement?.();
        stopUnservedLifts(entry);
        cancelGapDeadline(entry);
        cancelMetadataHold(entry);
        detachWriteThroughs(entry);
        detachArtifactIndex(entry);
        entry.backoff.cancel();
        clearAutomaticReturn(entry);
      }
      entries.clear();
      surfaces.clear();
      refusedReleases.clear();
      registry.owedWrites.clear();
      registry.followedEpics.clear();
      pendingReconcile.clear();
      reconcileAllPending = false;
      authEpoch += 1;
      signedOutFence = false;
      emit();
    },
  };
}

/**
 * The renderer's one controller. Module-scoped like the registry it drives,
 * for the same reason: membership outlives every route transition, and the
 * HMR co-lifetime with the stamp maps is what makes a warm handle's stamp
 * readable.
 */
export const epicSessionController: EpicSessionController =
  createEpicSessionController();

export function getEpicSessionController(): EpicSessionController {
  return epicSessionController;
}

export function installEpicSessionControllerEnvironment(
  environment: EpicSessionControllerEnvironment | null,
): void {
  epicSessionController.installEnvironment(environment);
}

/** Remove `environment` if it is still the installed one. */
export function uninstallEpicSessionControllerEnvironment(
  environment: EpicSessionControllerEnvironment,
): void {
  epicSessionController.uninstallEnvironment(environment);
}

export function __resetEpicSessionControllerForTests(): void {
  epicSessionController.__resetForTests();
}
