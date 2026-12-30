/**
 * One `artifact.subscribe@1.0` adapter per body the UI is actually showing.
 *
 * The `@1` arm has no equivalent: there, bodies ride the single epic stream and
 * a room arrives whether or not anything is looking at it. The body lane is
 * per-DOC and per-EPOCH, so somebody has to decide which ones are open, keep
 * them matched to the epoch the records lane is serving, and close them when
 * the demand goes away. That is this module and nothing else.
 *
 * ## Demand, not tiles
 *
 * What is tracked is DEMAND - the set of artifact ids someone has asked for -
 * rather than the set of live adapters. The two differ whenever an epoch is
 * unknown, which is the normal cold-open shape: a tile can mount and take its
 * lease before the status lane's first snapshot has named an epoch, and
 * `artifact.subscribe` refuses an open with no `authorityEpoch`. Holding the
 * demand means that tile's body opens by itself the moment the epoch lands,
 * with no second call from the UI and no polling.
 *
 * It is also what makes the epoch change cheap to express: the authority moved,
 * so every adapter built under the old one is void, and the demand set is
 * exactly the list to rebuild from.
 *
 * ## Why an adapter is never reused across epochs
 *
 * `ArtifactLaneAdapterSources.authorityEpoch` is fixed for the adapter's whole
 * life - it is baked into the open request. So "the epoch changed" cannot be a
 * mutation; it is a teardown and a rebuild. Anything else would leave a
 * subscription open against a generation the host has stopped serving, which
 * the host answers with `staleAuthorityEpoch` - a whole-epic replacement, not a
 * per-body error.
 */
import type {
  AdapterDetachReason,
  ReplicaReplacementReason,
  ReplicaTransitionToken,
  RuntimeEnvironment,
  SendOutcome,
} from "@traycer-clients/shared/replica-runtime";
import { authorityRefusedTransition } from "@traycer-clients/shared/replica-runtime";
import type {
  ArtifactLaneAdapter,
  ArtifactStreamClientFactory,
} from "@traycer-clients/shared/epic-lanes";
import { createArtifactLaneAdapter } from "@traycer-clients/shared/epic-lanes";
import type {
  RuntimeWorkerCallResponse,
  ArtifactArrivalRecord,
  ArtifactPublishedSeqDemand,
} from "@traycer-clients/shared/replica-runtime/worker/bridge-protocol";
import type { FatalErrorDetails } from "@traycer/protocol/framework/ws-protocol";
import type {
  ArtifactSessionRecordV110,
  ArtifactSubscribeSeedOffer,
} from "@traycer/protocol/host/epic/artifact-subscribe";
import {
  ARTIFACT_SUBSCRIBE_UNREAD_RECORDS_MINOR,
  MAX_ARTIFACT_SESSION_RECORDS,
  ARTIFACT_SUBSCRIBE_PLACED_EDITS_MINOR,
} from "@traycer/protocol/host/epic/artifact-subscribe";
import type { EpicRoomEvent } from "./epic-runtime-events";
import { isMethodIncompatibleClose } from "@traycer-clients/shared/host-transport/i-stream-session";
import type { StreamConnectionStatus } from "@traycer-clients/shared/host-transport/i-stream-session";
import { laneBodyTranslationOf } from "./lane-body-translation";
import { stillCovers, type CheckedPlacing } from "./held-deletion";
import { SESSION_RECORDS_WAIT_MS } from "./session-records";

export interface EpicArtifactBodyLanesSources {
  readonly epicId: string;
  readonly environment: RuntimeEnvironment;
  readonly streamClientFactory: ArtifactStreamClientFactory;
  /**
   * The epoch bodies attach under, read LIVE off the status lane. `null` before
   * the first status snapshot, which is a wait rather than a failure.
   */
  readonly readAuthorityEpoch: () => string | null;
  /**
   * What this client holds for one body. Wired to the tier, so "the tier holds
   * a replica" and "the host may answer with a delta" are one fact rather than
   * two that have to be kept in step.
   */
  readonly readDocSeed: (
    artifactId: string,
  ) => ArtifactSubscribeSeedOffer | null;
  readonly readBodyPosition: (
    artifactId: string,
    docGuid: string,
  ) => number | null;
  readonly isDisposed: () => boolean;
  /** One decoded body frame, already in the rooms plane's vocabulary. */
  readonly onRoomEvent: (event: EpicRoomEvent, bodyMoved: boolean) => void;
  /** The authority is not serving the epoch a body attached under. */
  readonly onReplacementRequested: (
    reason: ReplicaReplacementReason,
    transition: ReplicaTransitionToken,
  ) => void;
  /**
   * A method refusal applies to the entire task. The runtime closes the
   * lanes and publishes a typed incompatibility instead of leaving a single
   * body unavailable.
   */
  readonly onLaneUnsupported: (reason: FatalErrorDetails) => void;
}

export interface EpicArtifactBodyLanes {
  /**
   * Record demand for one body and open it if it can be opened now.
   *
   * Idempotent per artifact: repeated calls under the same epoch keep the one
   * subscription. Safe to call before any epoch is known - the demand is held
   * and {@link syncToAuthorityEpoch} opens it later.
   */
  ensureAttached(artifactId: string): void;
  retry(artifactId: string, refusal: string | undefined): void;
  /** Fence the stock ACK stream after discard abandoned its sent batch. */
  restartAfterDiscard(artifactId: string): void;
  retireAfterPermissionLoss(artifactId: string): void;
  reopenAfterPermissionGrant(): void;
  /**
   * Drop ONE demand for a body, closing its lane when the last one goes.
   *
   * Ref-counted, because demand is per LEASE and several tiles legitimately
   * show the same artifact at once (a canvas tile and the mobile switcher's
   * preview, a split view). Closing on the first release would take the body
   * out from under every other holder; never closing leaks a subscription per
   * tile ever opened, and rebuilds all of them on every epoch change.
   */
  release(artifactId: string, reason: AdapterDetachReason): void;
  /**
   * Reconcile every lane against the epoch the status lane now reports.
   *
   * Opens the bodies that were waiting for an epoch, and rebuilds any built
   * under a superseded one. Cheap and idempotent when nothing moved, which is
   * what lets the arm call it on every control event rather than having to
   * detect the change itself.
   */
  syncToAuthorityEpoch(): void;
  /**
   * Rebuild every demanded body lane, whatever the epoch says.
   *
   * For the one reset that discards bodies without moving the authority epoch:
   * a SECURITY-epoch replacement. {@link syncToAuthorityEpoch} cannot serve it -
   * it skips a lane already bound to the epoch it is syncing to, which is
   * exactly every lane in that case - so the destroyed bodies would never be
   * reseeded and mounted editors would sit empty for the rest of the session.
   *
   * Not a substitute for `syncToAuthorityEpoch` on the ordinary path: this one
   * closes and reopens subscriptions the host is perfectly happy with, which is
   * wasted work on every frame that did not discard anything.
   */
  rebuildDemandedBodies(): void;
  /**
   * The control lane's transport status, for the reconnect EDGE.
   *
   * A terminal refusal is honored only for the world it was issued in, and a
   * reconnect ends that world - see the `refused` set. Taken as a status rather
   * than a bare `onReconnected()` because the edge is a TRANSITION and only
   * this module knows what it did with the previous one; a caller deciding
   * "this is a reconnect" would be a second place that has to agree.
   *
   * The control lane's status and not each body's own, deliberately: the arm
   * already names it "the policy's reconnect trigger is one fact and two lanes
   * reporting the same reconnect would be two", and a refused body has no lane
   * left to report anything.
   */
  noteTransportStatus(status: StreamConnectionStatus): void;
  /** Ids with a live subscription right now - for assertions and diagnostics. */
  attachedArtifactIds(): readonly string[];
  /**
   * Push local body bytes for one artifact.
   *
   * Returns the adapter's own {@link SendOutcome} rather than a boolean,
   * because the caller's three responses are genuinely different: `sent` is
   * done, `queued` means keep holding these bytes, and `dropped` means stop.
   * Collapsing them to a boolean is what turns "not yet" into "never".
   */
  sendUpdate(
    artifactId: string,
    update: Uint8Array,
    placed: CheckedPlacing | null,
  ): SendOutcome;
  sendAwareness(artifactId: string, frame: Uint8Array): SendOutcome;
  setPublishedSeqDemand(
    artifactId: string,
    need: ArtifactPublishedSeqDemand | null,
  ): void;
  /**
   * What saved revisions hold of the documents in `sessions`, the oldest first,
   * as the host says of `docGuid`, the one it serves. Empty when it says
   * nothing in time.
   */
  readSessionRecords(
    artifactId: string,
    docGuid: string,
    sessions: readonly string[],
    heldSince: number | undefined,
  ): Promise<RuntimeWorkerCallResponse<"body/session-records">>;
  detachAll(reason: AdapterDetachReason): void;
  closeTransport(): void;
  openTransport(): void;
}

interface OpenBodyLane {
  readonly adapter: ArtifactLaneAdapter;
  transport: "unobserved" | "open" | "down";
  /** The epoch this adapter was built under. Fixed for its life. */
  readonly authorityEpoch: string;
  /** Report the next open as a reconnect: an editor may still hold this body. */
  notifyOnOpen: boolean;
  offerHeldRetry: boolean;
  /**
   * The guid the outbound path stamps on updates, learned from the snapshot
   * that seeded this body.
   *
   * `null` until then, and an update pushed before it is known cannot be sent:
   * `applyUpdate` names the document the bytes belong to, and inventing that
   * name is how one body's edit gets applied to another's history.
   */
  docGuid: string | null;
  readOnly: boolean;
  servedMinor: number | null;
  /** Shared by simultaneous questions only until this copy changes. */
  recordsStamp?: string | undefined;
  sentMinPublishedSeq: number | null;
}

function invalidateRecords(lane: OpenBodyLane, kind: string): void {
  if (
    kind === "doc-snapshot" ||
    kind === "doc-update" ||
    kind === "doc-coverage-ack" ||
    kind === "doc-placed-refused" ||
    kind === "doc-unavailable"
  )
    lane.recordsStamp = undefined;
}

function decodeRecords(
  lane: OpenBodyLane,
  asked: readonly string[],
  answer: readonly (ArtifactSessionRecordV110 | null)[],
) {
  const askedSet = new Set(asked);
  const records: ArtifactArrivalRecord[] = [];
  const named = new Set<string>();
  let askAgain = false;
  let unreadableEntry = false;
  for (const entry of answer) {
    if (entry === null) {
      unreadableEntry = true;
      continue;
    }
    named.add(entry.docGuid);
    if (entry.result === "nothing" && askedSet.has(entry.docGuid)) {
      records.push(entry);
    } else if (entry.result === "record") {
      records.push({
        docGuid: entry.docGuid,
        snapshotBase64: entry.snapshotBase64,
      });
    } else if (
      entry.result === "unread" &&
      entry.askAgain &&
      askedSet.has(entry.docGuid)
    ) {
      askAgain = true;
    }
  }
  const missingAsked =
    lane.servedMinor !== null &&
    lane.servedMinor >= ARTIFACT_SUBSCRIBE_UNREAD_RECORDS_MINOR &&
    answer.length > 0 &&
    asked.some((session) => !named.has(session));
  return {
    records,
    ...(askAgain ? { askAgain: true as const } : {}),
    ...(unreadableEntry ? { unreadableEntry: true as const } : {}),
    ...(missingAsked ? { missingAsked: true as const } : {}),
  };
}

function hasLiveBody(lane: OpenBodyLane): boolean {
  return lane.docGuid !== null && lane.transport !== "down";
}

function bindBodySeed(
  lane: OpenBodyLane,
  docGuid: string,
  readOnly: boolean,
  servedMinor: number | undefined,
): void {
  if (lane.docGuid !== docGuid || lane.readOnly !== readOnly) {
    lane.sentMinPublishedSeq = null;
  }
  lane.docGuid = docGuid;
  lane.readOnly = readOnly;
  lane.servedMinor = servedMinor ?? null;
}

export function createEpicArtifactBodyLanes(
  sources: EpicArtifactBodyLanesSources,
): EpicArtifactBodyLanes {
  const {
    epicId,
    environment,
    streamClientFactory,
    readAuthorityEpoch,
    readDocSeed,
    readBodyPosition,
    isDisposed,
    onRoomEvent,
    onReplacementRequested,
    onLaneUnsupported,
  } = sources;

  /**
   * How many live leases want each body open, whether or not one currently is.
   *
   * A COUNT rather than a set: `ensureAttached` is called once per lease and
   * `release` once per release, and those pair up only if the second is as
   * granular as the first.
   */
  const demand = new Map<string, number>();
  const publishedSeqDemands = new Map<string, ArtifactPublishedSeqDemand>();
  // A replacement adapter can inherit an editor that still holds its body.
  // Keep this history until the final reader releases demand.
  const servedBodies = new Set<string>();
  const open = new Map<string, OpenBodyLane>();
  /**
   * Bodies the host refused TERMINALLY, in the world the refusal was issued in.
   *
   * `terminal` means "no further frames on THIS subscription" - a fact about
   * one subscription, in one transport session, at one authority epoch. It is
   * not a verdict about the body for all time, and treating it as one is how a
   * tile stayed `"unavailable"` for the life of a session that would have
   * served it.
   *
   * So the refusal is honored exactly that far. While an id is in here nothing
   * re-dials it - not a projection push, not a control frame, not an
   * availability flap, because none of those is new information ABOUT THE
   * REFUSAL and re-asking on one turns a steady no into a dial per push. The
   * mounted held editor may consume its named refusal once. The map
   * is cleared by the events that genuinely end the world it describes: a
   * transport reconnect, an authority-epoch change, and a detach. A NEW DEMAND
   * clears its own id, because a fresh mount is a person asking.
   *
   * Disjoint from {@link open} by construction: the terminal frame forgets the
   * lane in the same step as it records the refusal. That eager forget is the
   * other half of the fix - a finished adapter left in `open` makes every later
   * `ensureAttached` a no-op at an unchanged epoch, so even a permitted
   * stimulus could not reattach.
   */
  const refused = new Map<string, string | null>();
  /**
   * The epoch the last reconcile ran under, for change detection.
   *
   * `syncToAuthorityEpoch` is called on EVERY control frame - that is what its
   * doc means by "cheap and idempotent when nothing moved" - so the epoch
   * having changed cannot be read off the fact that it ran.
   */
  let lastSyncedEpoch: string | null = null;
  /**
   * The control lane's last reported transport status, for the reconnect EDGE.
   *
   * `null` until the first report, which makes a first `"open"` deliberately
   * NOT an edge: nothing has been refused yet, and counting it would be the
   * initial attach happening twice.
   */
  let lastTransportStatus: StreamConnectionStatus | null = null;
  /** How often the status stream lost its connection. */
  let lostConnections = 0;

  const permissionBlocked = new Set<string>();

  function closeLane(artifactId: string, reason: AdapterDetachReason): void {
    const lane = open.get(artifactId);
    if (lane === undefined) return;
    open.delete(artifactId);
    lane.adapter.detach(reason);
    reportAttachment(artifactId, demand.has(artifactId) ? "reset" : "released");
  }

  /** Attaches a body anew, on a subscription of its own. */
  function reopenLane(artifactId: string): void {
    closeLane(artifactId, "superseded");
    const authorityEpoch = readAuthorityEpoch();
    if (!isDisposed() && authorityEpoch !== null && demand.has(artifactId)) {
      openLane(artifactId, authorityEpoch, true);
    }
  }

  function reportAttachment(
    artifactId: string,
    state: "pending" | "reset" | "live" | "released",
  ): void {
    onRoomEvent(
      { kind: "room-body-attachment", artifactRoomId: artifactId, state },
      false,
    );
  }

  function finishUnavailable(
    artifactId: string,
    moved: boolean,
    offerRetry: boolean,
  ): void {
    const refusal = !moved && offerRetry ? crypto.randomUUID() : null;
    if (!moved) refused.set(artifactId, refusal);
    closeLane(artifactId, "superseded");
    if (!moved) {
      if (refused.get(artifactId) === refusal) {
        onRoomEvent(
          {
            kind: "room-body-attachment",
            artifactRoomId: artifactId,
            state: "released",
            ...(refusal === null ? {} : { heldRetry: refusal }),
          },
          false,
        );
      }
      return;
    }
    // A move is a fresh attachment under this authority. Refusals wait for
    // new demand or a reconnect instead of immediately retrying.
    const authorityEpoch = readAuthorityEpoch();
    if (demand.has(artifactId) && authorityEpoch !== null) {
      openLane(artifactId, authorityEpoch, true);
    }
  }

  function statePublishedSeqNeed(artifactId: string, lane: OpenBodyLane): void {
    const need = publishedSeqDemands.get(artifactId);
    if (
      need === undefined ||
      open.get(artifactId) !== lane ||
      lane.transport !== "open" ||
      lane.readOnly ||
      lane.docGuid !== need.docGuid ||
      (lane.sentMinPublishedSeq !== null &&
        lane.sentMinPublishedSeq >= need.minPublishedSeq)
    ) {
      return;
    }
    const current = readBodyPosition(artifactId, need.docGuid);
    if (
      current !== null &&
      current < need.minPublishedSeq &&
      lane.adapter.needPublishedSeq(need.docGuid, need.minPublishedSeq)
    ) {
      lane.sentMinPublishedSeq = need.minPublishedSeq;
    }
  }

  /**
   * Not a per-body state: this client's whole epic view is void. The runtime
   * rebuilds and the records lane reports the epoch to attach under next, at
   * which point `syncToAuthorityEpoch` reopens every body still in demand.
   */
  function replaceForRefusedAuthority(
    artifactId: string,
    lane: OpenBodyLane,
  ): void {
    onReplacementRequested(
      "authority-epoch-changed",
      authorityRefusedTransition(lane.authorityEpoch, lostConnections),
    );
    // Still open when a refusal on this connection was already answered. The
    // host keeps refusing this one body, so it alone ends.
    if (open.get(artifactId) === lane && !isDisposed())
      finishUnavailable(artifactId, false, false);
  }

  function openLane(
    artifactId: string,
    authorityEpoch: string,
    offerHeldRetry: boolean,
  ): void {
    if (permissionBlocked.has(artifactId)) return;
    const adapter = createArtifactLaneAdapter({
      epicId,
      artifactId,
      authorityEpoch,
      streamClientFactory,
      readDocSeed: () => readDocSeed(artifactId),
      isDisposed,
    });
    const lane: OpenBodyLane = {
      adapter,
      authorityEpoch,
      offerHeldRetry,
      docGuid: null,
      readOnly: false,
      servedMinor: null,
      sentMinPublishedSeq: null,
      transport: "unobserved",
      notifyOnOpen: servedBodies.has(artifactId),
    };
    open.set(artifactId, lane);
    reportAttachment(artifactId, "pending");
    adapter.attach({
      environment,
      emit: (event) => {
        if (open.get(artifactId) !== lane) return;
        if (event.kind === "doc-ready") return;
        if (
          event.kind === "doc-coverage-ack" &&
          event.docGuid !== lane.docGuid
        ) {
          return;
        }
        // Learn the guid from the seed, before translating: the outbound path
        // needs it to name the document it is writing to, and the snapshot is
        // the only frame that carries it.
        invalidateRecords(lane, event.kind);
        if (event.kind === "doc-snapshot") {
          bindBodySeed(
            lane,
            event.docGuid,
            event.readOnly === true,
            event.servedMinor,
          );
          servedBodies.add(artifactId);
        }
        if (event.kind === "doc-unavailable") {
          lane.docGuid = null;
          lane.sentMinPublishedSeq = null;
        }
        const translated = laneBodyTranslationOf(event);
        if (translated.kind === "replace-replica") {
          replaceForRefusedAuthority(artifactId, lane);
          return;
        }
        const bodyMoved =
          event.kind === "doc-unavailable" &&
          event.terminal &&
          event.code === "body-moved";
        onRoomEvent(translated.event, bodyMoved);
        if (open.get(artifactId) !== lane) return;
        if (event.kind === "doc-placed-refused") {
          reopenLane(artifactId);
          return;
        }
        if (event.kind === "doc-snapshot" && hasLiveBody(lane)) {
          reportAttachment(artifactId, "live");
          statePublishedSeqNeed(artifactId, lane);
        }
        if (event.kind === "doc-unavailable") {
          if (event.terminal)
            finishUnavailable(artifactId, bodyMoved, lane.offerHeldRetry);
          else reportAttachment(artifactId, "pending");
        }
      },
      // A body has no cursor - its resume state is "which document, and how
      // much of it do I hold", which rides `readDocSeed` on the open request
      // rather than a lane position.
      reportResume: () => {},
      // Transport status is deliberately NOT routed to the control replica: a
      // body lane's socket is one of many, and letting each publish epic-wide
      // status would make the epic read as disconnected because a single
      // tile's stream blipped. The records and status lanes own that signal.
      //
      // A method-incompatible close is different in kind. It is not this
      // body's connection failing, it is the host saying it does not serve
      // this METHOD - a statement about the arm, not the tile - and on a
      // forever-unknown remote connection nothing else will ever say it.
      reportStatus: (status) => {
        if (open.get(artifactId) !== lane) return;
        const wasOpen = lane.transport === "open";
        lane.transport = status.connection === "open" ? "open" : "down";
        lane.recordsStamp = undefined;
        if (wasOpen && lane.transport === "down") {
          // The previous socket may have dropped the statement before delivery.
          lane.sentMinPublishedSeq = null;
        }
        if (status.connection !== "open" && status.continuity !== "held") {
          lane.docGuid = null;
          reportAttachment(artifactId, "reset");
        } else {
          reportAttachment(artifactId, hasLiveBody(lane) ? "live" : "pending");
        }
        if (status.connection !== "open") {
          lane.notifyOnOpen = servedBodies.has(artifactId);
        } else if (!wasOpen) {
          servedBodies.add(artifactId);
          if (lane.notifyOnOpen) {
            onRoomEvent(
              { kind: "room-reconnected", artifactRoomId: artifactId },
              false,
            );
          }
        }
        if (lane.transport === "open") statePublishedSeqNeed(artifactId, lane);
        const reason = status.closeReason;
        if (
          reason?.kind === "fatalError" &&
          isMethodIncompatibleClose(reason)
        ) {
          onLaneUnsupported(reason.details);
        }
      },
      requestReplacement: onReplacementRequested,
    });
  }

  /**
   * Open every demanded body that is not already open at this epoch.
   *
   * The one reconcile, shared by the two edges that may re-drive a refusal, so
   * "which bodies should be open" is answered once. Refused ids are skipped
   * here rather than at each call site: an edge clears the set FIRST and then
   * reconciles, which is what makes "one re-drive per edge" a property of the
   * structure instead of a rule each caller has to remember.
   */
  function reopenDemandedBodies(
    authorityEpoch: string,
    reconnected: boolean,
  ): void {
    for (const artifactId of demand.keys()) {
      if (refused.has(artifactId)) continue;
      const existing = open.get(artifactId);
      if (existing !== undefined) {
        if (existing.authorityEpoch === authorityEpoch) {
          if (reconnected) existing.offerHeldRetry = true;
          continue;
        }
        closeLane(artifactId, "superseded");
      }
      openLane(artifactId, authorityEpoch, true);
    }
  }

  return {
    ensureAttached(artifactId): void {
      demand.set(artifactId, (demand.get(artifactId) ?? 0) + 1);
      // Each lease owns demand even while refusal prevents opening a socket.
      if (isDisposed()) return;
      // A NEW DEMAND is a person asking, which is the one stimulus that beats a
      // standing refusal without waiting for an edge: it is the adapter's
      // "reattaches ... if it still wants the body" being exercised by an
      // actual consumer, and it is rate-limited by mounts rather than by
      // frames. Only this id - a mount says nothing about the other bodies.
      refused.delete(artifactId);
      const authorityEpoch = readAuthorityEpoch();
      // No epoch yet: the demand is recorded and `syncToAuthorityEpoch` opens
      // this body when the first status snapshot names one.
      if (authorityEpoch === null) return;
      const existing = open.get(artifactId);
      if (existing !== undefined) {
        if (existing.authorityEpoch === authorityEpoch) return;
        closeLane(artifactId, "superseded");
      }
      openLane(artifactId, authorityEpoch, true);
    },

    retry(artifactId, refusal): void {
      if (refusal !== undefined && refused.get(artifactId) !== refusal) return;
      if (isDisposed() || !demand.has(artifactId)) return;
      const authorityEpoch = readAuthorityEpoch();
      if (authorityEpoch === null) return;
      const held = open.get(artifactId);
      if (
        held !== undefined &&
        held.authorityEpoch === authorityEpoch &&
        hasLiveBody(held)
      )
        return;
      refused.delete(artifactId);
      closeLane(artifactId, "superseded");
      openLane(artifactId, authorityEpoch, refusal === undefined);
    },

    restartAfterDiscard(artifactId): void {
      if (!open.has(artifactId)) return;
      // The stock ACK has no batch identifier. Retire the old callbacks
      // before serving another named batch while preserving holder counts.
      reopenLane(artifactId);
    },

    retireAfterPermissionLoss(artifactId): void {
      // This fence also protects reentrant demand before the control plane
      // finishes publishing the revoked role.
      permissionBlocked.add(artifactId);
      closeLane(artifactId, "superseded");
    },

    reopenAfterPermissionGrant(): void {
      const authorityEpoch = readAuthorityEpoch();
      for (const artifactId of [...permissionBlocked]) {
        permissionBlocked.delete(artifactId);
        refused.delete(artifactId);
        if (
          !isDisposed() &&
          authorityEpoch !== null &&
          demand.has(artifactId)
        ) {
          openLane(artifactId, authorityEpoch, true);
        }
      }
    },

    release(artifactId, reason): void {
      const held = demand.get(artifactId);
      // A release with nothing held is a no-op, not an error: a lease taken
      // before the arm was replaced is released after it, and the replacement
      // already tore every lane down. Throwing there would turn an ordinary
      // unmount into a crash.
      if (held === undefined) return;
      if (held > 1) {
        demand.set(artifactId, held - 1);
        return;
      }
      demand.delete(artifactId);
      refused.delete(artifactId);
      publishedSeqDemands.delete(artifactId);
      servedBodies.delete(artifactId);
      if (open.has(artifactId)) closeLane(artifactId, reason);
      else reportAttachment(artifactId, "released");
    },

    rebuildDemandedBodies(): void {
      if (isDisposed()) return;
      const authorityEpoch = readAuthorityEpoch();
      // Nothing to attach under yet, and nothing open either - the first
      // status snapshot to name an epoch runs `syncToAuthorityEpoch` and
      // opens every demanded body from scratch.
      if (authorityEpoch === null) return;
      // UNCONDITIONAL, which is the entire difference from
      // `syncToAuthorityEpoch`. That method skips a lane already bound to the
      // epoch it is syncing to, and that skip encodes "an open lane under this
      // epoch has had, or is owed, its seed". A whole-plane reset falsifies
      // exactly that: the bodies are gone and the subscription that would have
      // reseeded them owes nothing, because from its side nothing happened.
      //
      // A refusal is cleared too. It was issued against the authorization this
      // reset exists because the host changed, so it says nothing about the
      // new one - the same argument `syncToAuthorityEpoch` makes for an epoch
      // change, applied to the one kind of new world that does not move the
      // epoch.
      refused.clear();
      for (const artifactId of demand.keys()) {
        if (open.has(artifactId)) closeLane(artifactId, "superseded");
        openLane(artifactId, authorityEpoch, true);
      }
    },

    syncToAuthorityEpoch(): void {
      if (isDisposed()) return;
      const authorityEpoch = readAuthorityEpoch();
      if (authorityEpoch === null) return;
      if (authorityEpoch !== lastSyncedEpoch) {
        lastSyncedEpoch = authorityEpoch;
        // NEW WORLD. Every standing refusal was issued against a subscription
        // built under an epoch the authority has moved off, so none of them
        // says anything about this one.
        //
        // The change has to be DETECTED rather than assumed from the call: the
        // arm runs this on every control frame, and a permission or migration
        // frame at an unchanged epoch is the same world - clearing there would
        // re-dial a refusing host once per frame, which is the storm the
        // refused set exists to prevent.
        refused.clear();
      }
      reopenDemandedBodies(authorityEpoch, false);
    },

    noteTransportStatus(status): void {
      const previous = lastTransportStatus;
      lastTransportStatus = status;
      if (status === "reconnecting" || status === "closed")
        lostConnections += 1;
      if (status !== "open") return;
      // A RECONNECT, not a first connect: only a transition from a known
      // not-open counts. The first `"open"` of a session has no refusals
      // behind it and no lanes to rebuild.
      if (previous === null || previous === "open") return;
      // NEW WORLD. The transport session those subscriptions lived in is gone,
      // so a `terminal` that promised "no further frames on THIS subscription"
      // has been kept in full - there is no such subscription any more.
      refused.clear();
      if (isDisposed()) return;
      const authorityEpoch = readAuthorityEpoch();
      // No epoch to attach under yet. The refusals are already cleared, so the
      // status snapshot that names one reconciles them in.
      if (authorityEpoch === null) return;
      reopenDemandedBodies(authorityEpoch, true);
    },

    attachedArtifactIds: () => Array.from(open.keys()),

    sendUpdate(artifactId, update, placed): SendOutcome {
      const lane = open.get(artifactId);
      if (lane === undefined) {
        return { kind: "queued", reason: "no-body-lane-for-artifact" };
      }
      if (lane.readOnly) {
        return { kind: "queued", reason: "read-only-artifact-body" };
      }
      // No guid means no snapshot has seeded this body yet. `queued`, not
      // `dropped`: the bytes are a user's edit and the seed is coming, so the
      // caller must keep them. Sending them under a guessed name is the one
      // outcome that is worse than waiting - `docGuid` is the host's write-path
      // generation guard, and a wrong one either drops the edit silently or
      // applies it to a document it did not come from.
      if (lane.docGuid === null || !hasLiveBody(lane)) {
        return { kind: "queued", reason: "body-not-seeded" };
      }
      if (placed?.required) {
        const { required, ...statement } = placed;
        if (
          lane.recordsStamp === required.stamp &&
          lane.docGuid === required.docGuid &&
          lane.servedMinor !== null &&
          lane.servedMinor >= ARTIFACT_SUBSCRIBE_PLACED_EDITS_MINOR &&
          environment.clock.now() < required.expires &&
          required.publishedSeq === placed.onPublishedSeq &&
          readBodyPosition(artifactId, lane.docGuid) ===
            required.publishedSeq &&
          stillCovers(placed)
        ) {
          const outcome = lane.adapter.send({
            kind: "apply-update",
            docGuid: lane.docGuid,
            update,
            placed: statement,
            placingExpires: required.expires,
          });
          if (outcome.kind === "sent") return outcome;
        }
        // Run after the send unwinds, like a refusal received on the wire.
        // Keep the edits owed and re-place them on a fresh copy.
        lane.recordsStamp = undefined;
        queueMicrotask(() => {
          if (open.get(artifactId) !== lane) return;
          onRoomEvent(
            {
              kind: "room-placed-refused",
              artifactRoomId: artifactId,
              docGuid: required.docGuid,
              placedId: placed.placedId,
            },
            false,
          );
          reopenLane(artifactId);
        });
        return { kind: "queued", reason: "stale-placing" };
      }
      return lane.adapter.send({
        kind: "apply-update",
        docGuid: lane.docGuid,
        update,
        placed,
      });
    },

    setPublishedSeqDemand(artifactId, need): void {
      const lane = open.get(artifactId);
      if (need === null) {
        publishedSeqDemands.delete(artifactId);
        if (lane !== undefined) lane.sentMinPublishedSeq = null;
        return;
      }
      publishedSeqDemands.set(artifactId, need);
      if (lane !== undefined) statePublishedSeqNeed(artifactId, lane);
    },

    async readSessionRecords(artifactId, docGuid, sessions, heldSince) {
      const lane = open.get(artifactId);
      if (lane?.docGuid !== docGuid || sessions.length === 0) {
        return { records: [] };
      }
      const asked = sessions.slice(-MAX_ARTIFACT_SESSION_RECORDS);
      const stamp =
        heldSince === undefined
          ? undefined
          : (lane.recordsStamp ??= crypto.randomUUID());
      const expires = environment.clock.now() + SESSION_RECORDS_WAIT_MS;
      const answer = await lane.adapter.readSessionRecords({
        docGuid,
        sessions: asked,
        heldSince,
        waitMs: SESSION_RECORDS_WAIT_MS,
      });
      const decoded = decodeRecords(lane, asked, answer);
      return {
        ...decoded,
        ...(stamp !== undefined &&
        lane.servedMinor !== null &&
        lane.servedMinor >= ARTIFACT_SUBSCRIBE_PLACED_EDITS_MINOR &&
        lane.recordsStamp === stamp &&
        open.get(artifactId) === lane &&
        lane.docGuid === docGuid &&
        environment.clock.now() < expires &&
        readBodyPosition(artifactId, docGuid) === heldSince &&
        decoded.records.some((record) => "result" in record)
          ? { opening: { stamp, docGuid, expires } }
          : {}),
      };
    },

    sendAwareness(artifactId, frame): SendOutcome {
      const lane = open.get(artifactId);
      // Presence is fire-and-forget by class: a replayed caret asserts someone
      // is somewhere they left, so a frame with nowhere to go is DROPPED rather
      // than queued. The doc-update path above queues for the opposite reason.
      if (lane === undefined) {
        return { kind: "dropped", reason: "no-body-lane-for-artifact" };
      }
      return lane.adapter.send({ kind: "awareness", frame });
    },

    detachAll(reason): void {
      for (const artifactId of Array.from(open.keys())) {
        closeLane(artifactId, reason);
      }
      // Demand deliberately SURVIVES: `detachAll` is how a transport-only
      // detach and a replacement both tear the sockets down, and both are
      // followed by a reopen that must restore the same bodies. Only
      // `release` - the lease actually going away - forgets one.
      //
      // REFUSALS do not survive, for the same reason and read the other way:
      // the reopen is supposed to restore the same bodies, and a refusal held
      // across it would silently exclude some of them from that promise. Both
      // callers are a world ending - a socket teardown or a replacement - which
      // is exactly the condition a terminal refusal was scoped to.
      refused.clear();
      // ...and the next `"open"` is a first connect again rather than an edge.
      // Not a detail: the refusals it would clear are already gone, so leaving
      // a stale status here would only buy a redundant reconcile.
      lastTransportStatus = null;
    },

    closeTransport(): void {
      for (const [artifactId, lane] of open) {
        // The adapter invalidates the old socket callbacks before closing it.
        lane.recordsStamp = undefined;
        lane.transport = "down";
        lane.notifyOnOpen = servedBodies.has(artifactId);
        lane.docGuid = null;
        lane.sentMinPublishedSeq = null;
        reportAttachment(artifactId, "reset");
        lane.adapter.closeTransport();
      }
    },

    openTransport(): void {
      for (const lane of open.values()) lane.adapter.openTransport();
    },
  };
}
