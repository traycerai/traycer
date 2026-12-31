import type { EpicArtifactSync } from "@traycer/protocol/host/epic/status-subscribe";
import type {
  EpicCloudFreshness,
  EpicCloudSyncStatus,
  EpicDurabilityStatusV15,
  EpicLocalProtection,
} from "@traycer/protocol/host/epic/subscribe";
import type { StreamConnectionStatus } from "@traycer-clients/shared/host-transport/i-stream-session";
import {
  commandOutcomeUnknown,
  type CommandRecord,
} from "@traycer-clients/shared/replica-runtime";
import { isUnconfirmedWriteExpiry } from "@/stores/epics/open-epic/runtime/epic-write-command";

/**
 * What the Epic header's sync pill is allowed to claim about the LINK AND
 * DURABILITY class - inputs (i) through (iv) of wire-lane invariant 8.
 *
 * `synced` and `offlineChangesSavedLocally` are durability claims. The other
 * states deliberately claim nothing about durability: before the host has
 * confirmed an edit, or while the host-durability snapshot is unknown, this
 * window may be the only place that knows about it.
 *
 * The write-command class - input (v), plus the ambiguous arm of input (iv) -
 * is deliberately NOT a member of this union. See
 * {@link EpicWriteCommandAlert} for why the two are reported separately.
 */
export type EpicSyncPillState =
  /** Every leg of the chain has acknowledged everything we know about. */
  | "synced"
  /** Work has not yet been acknowledged by the host. */
  | "syncing"
  /** Nothing is waiting to be saved, and the task is loading again. */
  | "reloading"
  /** The host reports pending work without asserting its durability stage. */
  | "hostPending"
  /** Cloud is down while renderer-only work still awaits host acknowledgement. */
  | "offlineWithUnsavedChanges"
  /** Cloud is down and the host reports pending work with unknown durability. */
  | "offlineWithHostPending"
  /**
   * Host reachable and holding outstanding work durably, cloud link down.
   *
   * Requires both a dirty host and an armed WAL. Dirtiness alone says
   * nothing about whether the newest bytes reached durable storage.
   */
  | "offlineChangesSavedLocally"
  /**
   * The epic is not in the cloud at all, and everything known is on disk here.
   *
   * A clean, connected local room can exist without any cloud copy.
   */
  | "storedLocally"
  /**
   * This session has NO local WAL, and nothing is carrying the work durably.
   *
   * Edits in memory can disappear even on graceful exit. This risk applies
   * with the cloud down and to connected local or promoting tasks.
   */
  | "unprotected"
  /** GUI↔host is open, but cloud or host-durability state is still unknown. */
  | "connected"
  /** GUI↔host link coming up for the first time on this subscription. */
  | "connecting"
  /** GUI↔host link re-establishing after a prior successful connect. */
  | "reconnecting"
  /** GUI↔host link closed. */
  | "offline";

/**
 * The control lane's aggregate cloud-durability answer for this epic: the host
 * owns the root ∨ any-room aggregation and publishes one bit.
 *
 * `unknown` is deliberately distinct from `clean`. Pre-snapshot silence means
 * unknown, never clean (wire-lane invariant 8), and so does a legacy
 * connection whose host cannot produce the atomic snapshot at all.
 */
export type EpicHostDirtyState = "unknown" | "clean" | "dirty";

/**
 * Count projected commands by outcome so the pill can distinguish pending,
 * uncertain, refused and superseded writes. Committed records may await
 * acknowledgement but count as neither divergence nor failure.
 */
export interface EpicWriteCommandSummary {
  /**
   * Issued, unanswered, and still being delivered. A retry whose earlier
   * attempt may have run counts here and in {@link unknownOutcomeCount}.
   */
  readonly pendingCount: number;
  /**
   * Delivered into ambiguity: an attempt may have run at the host, and none
   * has been answered. This is NOT "saving" - the write may simply never have
   * been applied.
   */
  readonly unknownOutcomeCount: number;
  /** Terminal without a confirming or contrary authoritative observation. */
  readonly hasExpiredUnknownOutcome?: true;
  /** The authority refused the write. Terminal; the intent is retained. */
  readonly rejectedCount: number;
  /** Another writer's change won. Terminal; the intent is retained. */
  readonly supersededCount: number;
}

export const NO_OUTSTANDING_WRITE_COMMANDS: EpicWriteCommandSummary =
  Object.freeze({
    pendingCount: 0,
    unknownOutcomeCount: 0,
    rejectedCount: 0,
    supersededCount: 0,
  });

/**
 * Counts a projected command list into {@link EpicWriteCommandSummary}.
 *
 * Generic in the intent so this module stays free of the epic write-path's
 * types: the pill weighs a command's OUTCOME, never what it was trying to do.
 */
export function summarizeEpicWriteCommands<TIntent>(
  commands: readonly CommandRecord<TIntent>[],
): EpicWriteCommandSummary {
  let pendingCount = 0;
  let unknownOutcomeCount = 0;
  let hasExpiredUnknownOutcome = false;
  let rejectedCount = 0;
  let supersededCount = 0;
  for (const command of commands) {
    if (commandOutcomeUnknown(command)) unknownOutcomeCount += 1;
    if (command.delivery === "unknown-outcome") continue;
    switch (command.state) {
      case "pending":
        pendingCount += 1;
        break;
      case "rejected":
        rejectedCount += 1;
        break;
      case "superseded":
        if (isUnconfirmedWriteExpiry(command.resolution)) {
          hasExpiredUnknownOutcome = true;
        } else {
          supersededCount += 1;
        }
        break;
      case "committed":
      case "abandoned":
        break;
    }
  }
  return {
    pendingCount,
    unknownOutcomeCount,
    ...(hasExpiredUnknownOutcome ? { hasExpiredUnknownOutcome: true } : {}),
    rejectedCount,
    supersededCount,
  };
}

/**
 * Input (v), and the ambiguous arm of input (iv), as their own verdict.
 *
 * Keep alerts independent as `replica-runtime/freshness.ts` requires.
 * Neither a green pill nor a down link should hide a refused write.
 */
export type EpicWriteCommandAlert =
  /** A write was refused. Terminal, and no reconnect will resolve it. */
  | "rejected"
  /** A remote host's concurrent write replaced ours. Terminal. */
  | "superseded"
  /** A write was delivered into ambiguity and may never have been applied. */
  | "outcomeUnknown"
  | "expiredOutcomeUnknown";

/**
 * The most severe outstanding write-command outcome, or `null` when the write
 * path has nothing to report.
 *
 * A refused write outranks a replaced one (the user has to correct it, not
 * just reapply it), and both outrank an ambiguous delivery, which may still
 * resolve itself.
 */
export function deriveEpicWriteCommandAlert(
  summary: EpicWriteCommandSummary,
): EpicWriteCommandAlert | null {
  if (summary.rejectedCount > 0) return "rejected";
  if (summary.supersededCount > 0) return "superseded";
  if (summary.unknownOutcomeCount > 0) return "outcomeUnknown";
  if (summary.hasExpiredUnknownOutcome) return "expiredOutcomeUnknown";
  return null;
}

/**
 * The five inputs of wire-lane invariant 8, unblended.
 *
 * Each field names the lane it comes from, and none of them is a display
 * blend. In particular this is deliberately NOT `OpenEpicState`'s
 * `connectionStatus`: that field is a lossy blend of
 * {@link hostTransportStatus} and {@link cloudSyncStatus} (see
 * `deriveConnectionStatus` in the open-epic store), and collapsing the two
 * legs is exactly what makes it useless here - "host unreachable" and "host
 * reachable, cloud down" both read `reconnecting`, yet only the second one may
 * claim the work is saved anywhere.
 */
export interface EpicSyncPillInputs {
  readonly servedByPool: boolean;
  readonly hasPendingPoolCommentWrite: boolean;
  /**
   * Input (i) - the GUI↔host transport. Raw, not the display blend. When this
   * is anything but `open`, unsent local edits sit in the renderer's in-memory
   * queue and nothing durable holds them.
   */
  readonly hostTransportStatus: StreamConnectionStatus;
  /**
   * Input (ii) - the control lane's `cloudSyncStatus`: the host↔cloud link for
   * this Epic, as the host observes it.
   */
  readonly cloudSyncStatus: EpicCloudSyncStatus;
  /**
   * Input (ii), freshness half - `true` only after a genuine control-lane
   * cloud-status frame in this open cycle. The projection's `connected`
   * default is a DISPLAY default that keeps functional connection gates open;
   * it is never sync proof, and this bit is what keeps the two apart.
   */
  readonly hasFreshCloudSyncStatus: boolean;
  /**
   * Input (iii) - the control lane's aggregate dirty bit. Pre-snapshot silence
   * and a legacy connection both remain `unknown`; neither may be read as
   * clean.
   */
  readonly hostDirtyState: EpicHostDirtyState;
  /**
   * Input (iv), doc-class arm - this replica holds root or body bytes the host
   * has not acknowledged.
   */
  readonly hasUnsyncedDocClassChanges: boolean;
  /**
   * Input (iv), command arm, and input (v).
   *
   * Invariant 8 defines leg (iv) as "unacked commands PLUS doc-class unsynced
   * edits", so the pending and ambiguous counts join
   * {@link hasUnsyncedDocClassChanges} as one divergence question - that is
   * aggregation WITHIN the runtime-divergence class, which the freshness
   * contract explicitly permits. The terminal counts are input (v) and are
   * never folded in; they gate the green claim here and are reported on their
   * own through {@link deriveEpicWriteCommandAlert}.
   */
  readonly writeCommands: EpicWriteCommandSummary;
  /**
   * Presentation qualifier on input (i), not a sixth leg: latched by the first
   * genuine cloud `connected` frame so a first-time bootstrap reads
   * "Connecting…" while a drop after a real connect reads "Reconnecting…".
   */
  readonly hasConnectedOnce: boolean;
  /**
   * Input 7 - where the host says the epic is durable (`epic.subscribe@1.6`).
   *
   * `undefined` is NOT "fine". At `@1.6` an absent key means unknown, and the
   * pill's calm claim has to be licensed by a positive statement - see
   * {@link syncedClaimIsHonest}.
   */
  readonly durability: EpicDurabilityStatusV15 | undefined;
  /**
   * Input 8 - whether this session has local WAL protection (`@1.6`).
   *
   * Presence identifies a peer that sent the key. For an absent key, check
   * `durabilityLegsNegotiated` before assuming legacy behavior.
   */
  readonly localProtection: EpicLocalProtection | undefined;
  /**
   * Whether the session's negotiated `epic.subscribe` minor speaks the
   * `@1.6` durability legs. The probe-by-presence above identifies a peer
   * that SENT the key; this identifies one that COULD have. The schema marks
   * every `@1.6` leg optional and an absent one means UNKNOWN, so an omission
   * from a negotiated-`@1.6` peer must stay indeterminate rather than taking
   * the legacy calm arm - the same handshake-over-frame-shape rule
   * `deriveEpicDurabilityView` applies.
   */
  readonly durabilityLegsNegotiated: boolean;
  /**
   * Input 9 - how the served document stands relative to the cloud (`@1.6`,
   * `s5-mirror-first-serving`).
   *
   * The pill's other eight legs are all about where WORK is going. This one is
   * about what the reader is LOOKING at, and mirror-first serving is what made
   * the two separable: the host now paints a WAL-backed document before it has
   * reconciled, so an epic can have a live cloud link and nothing outstanding
   * while what is on screen is still a local copy.
   *
   * `undefined` keeps today's behaviour exactly. The host omits this key where
   * the question does not apply - a local-homed epic, a cloud row it has no
   * record of - and a pre-`@1.6` peer cannot send it at all.
   */
  readonly cloudFreshness: EpicCloudFreshness | undefined;
  /**
   * Input 10 - whether this task's artifacts are reaching the cloud
   * (`epic.status.subscribe@1.2`). `undefined` is a host that did not say, and
   * keeps today's behaviour.
   */
  readonly artifactSync: EpicArtifactSync | undefined;
  /**
   * Whether the task's outbound sync batch is blocked by a refusal
   * (`epic.status.subscribe@1.3`). Drops the green `synced` claim to neutral
   * `connected` so a refused batch is never masked behind "All changes synced".
   */
  readonly outboundSyncBlocked?: boolean;
  /**
   * Whether changes of the reader were refused after they had been accepted
   * and are not dismissed yet. Drops the green `synced` claim in the same way.
   */
  readonly hasRefusedChanges?: boolean;
  /**
   * Whether the task shows its last known records while it loads again. The
   * other legs can all be calm then, also when the new records never come.
   */
  readonly reloading?: boolean;
}

/**
 * The pill's link/durability claim.
 *
 * 1. The host link takes precedence. Write alerts remain independent.
 * 2. An open link proves neither delivery nor persistence. Renderer changes
 *    take precedence over host work. Unknown outcomes count as divergence
 *    on a computer. On the pool they block sync without implying delivery.
 * 3. Require a fresh status. Only a connected, cloud-durable pool session
 *    can decide from its own writes when aggregate dirtiness is unknown.
 * 4. With cloud up, check local risk before pending work. Outstanding writes
 *    or refusals prevent a synced claim. During reload, `synced` and
 *    `storedLocally` read `reloading` until records are current.
 * 5. With cloud down, report the link if neither risk nor pending work wins.
 */
export function deriveEpicSyncPillState(
  inputs: EpicSyncPillInputs,
): EpicSyncPillState {
  if (inputs.hostTransportStatus === "closed") return "offline";
  if (inputs.hostTransportStatus !== "open") {
    return linkComingUpState(inputs.hasConnectedOnce);
  }
  if (hasRuntimeDivergence(inputs)) {
    if (
      inputs.hasFreshCloudSyncStatus &&
      inputs.cloudSyncStatus !== "connected"
    ) {
      return "offlineWithUnsavedChanges";
    }
    return "syncing";
  }
  if (!canReadCloudSync(inputs)) return "connected";
  if (inputs.cloudSyncStatus !== "connected") return cloudDownState(inputs);
  const state = cloudUpState(inputs);
  const atRest = state === "synced" || state === "storedLocally";
  return atRest && inputs.reloading === true ? "reloading" : state;
}

function canReadCloudSync(inputs: EpicSyncPillInputs): boolean {
  if (!inputs.hasFreshCloudSyncStatus) return false;
  if (inputs.hostDirtyState !== "unknown") return true;
  return (
    inputs.servedByPool &&
    inputs.durability === "cloud" &&
    inputs.cloudSyncStatus === "connected"
  );
}

/** Rule 4 follows the transport, divergence and freshness checks. */
function cloudUpState(inputs: EpicSyncPillInputs): EpicSyncPillState {
  // A connected local room can lose edits even on graceful exit. Pending
  // work has no assured cloud destination, so warn before showing progress.
  if (
    (inputs.durability === "local" || inputs.durability === "promoting") &&
    inputs.localProtection === "unavailable"
  ) {
    return "unprotected";
  }
  if (inputs.hostDirtyState === "dirty") return "hostPending";
  if (syncedClaimIsHonest(inputs)) {
    // Gate only the synced claim. An independent alert must not hide risk.
    return deriveEpicWriteCommandAlert(inputs.writeCommands) === null &&
      inputs.outboundSyncBlocked !== true &&
      inputs.hasRefusedChanges !== true
      ? "synced"
      : "connected";
  }
  // The quiet state a held-back artifact warning sits in. Past its grace the
  // warning takes the light as its own plane; this only stops the ladder
  // claiming `connected` or `storedLocally` over rooms it knows are behind.
  if (artifactSyncOutstanding(inputs.artifactSync)) return "hostPending";
  // Not synced anywhere in the cloud. Say which, when the host said which,
  // and otherwise claim nothing - `connected` is the neutral state that
  // exists for exactly this.
  if (inputs.durability !== "local" && inputs.durability !== "promoting") {
    return "connected";
  }
  // Only `armed` proves disk persistence. `unavailable` was handled first.
  if (inputs.localProtection === "unknown") return "connected";
  // An OMITTED key claims nothing, whichever peer omitted it. A negotiated
  // `@1.6` peer that omitted it is stating UNKNOWN per the schema's own
  // absence rule. A `@1.4` / `@1.5` peer - which CAN send the `local` /
  // `promoting` durability this arm requires, and did - has no protection
  // leg to send at all, so its silence is not even a statement. Either way
  // `storedLocally` is every bit as positive a claim as `synced` - it tells
  // the reader the bytes are on this disk - and only `armed` licenses it.
  if (inputs.localProtection === undefined) return "connected";
  return "storedLocally";
}

/**
 * Rule 5's tail. The pill may not imply the work is being kept anywhere
 * unless something is keeping it - and an unarmed session is keeping it
 * nowhere.
 */
function cloudDownState(inputs: EpicSyncPillInputs): EpicSyncPillState {
  if (inputs.localProtection === "unavailable") return "unprotected";
  if (inputs.hostDirtyState === "dirty") {
    // An armed WAL holds the outstanding bytes for replay.
    return inputs.localProtection === "armed"
      ? "offlineChangesSavedLocally"
      : "offlineWithHostPending";
  }
  return linkComingUpState(inputs.hasConnectedOnce);
}

/** What the artifact sync surfaces read for an epic. */
export interface ArtifactSyncReading {
  readonly rooms: EpicArtifactSync["rooms"] | null;
  readonly waitingNewArtifacts: number;
  readonly pillState: EpicSyncPillState;
}

/** Whether the host stated an artifact that has not reached the cloud. */
export function artifactSyncOutstanding(
  artifactSync: EpicArtifactSync | undefined,
): boolean {
  return (
    artifactSync !== undefined &&
    (artifactSync.rooms !== "current" || artifactSync.waitingNewArtifacts > 0)
  );
}

/**
 * Whether "All changes synced" is a true statement right now.
 *
 * A connected local room alone cannot establish cloud durability.
 *
 * - Outside the pool, keep legacy rendering for absent `durability`
 *   when both the protection key and negotiated legs are absent.
 * - `durability: "cloud"` is the POSITIVE cloud-durable statement the `@1.6`
 *   enum now carries, and it is the ONLY durability value that licenses calm.
 *   An absent `durability` from a `@1.6` peer means UNKNOWN - the frame's own
 *   absence rule - and the earlier reading here (absence beside
 *   `armed` as the calm arm) resolving a schema-permitted omission into
 *   exactly the silence-as-reassurance this minor exists to break.
 * - Every OTHER stated durability value says the epic is not simply sitting
 *   durable in the cloud, `unknown` included.
 * - A STATED freshness other than `current` says the DOCUMENT is not known to
 *   match the cloud's, whatever the durability legs say about the bytes going
 *   the other way. "All changes synced" over a document the host is still
 *   revalidating is the same false calm as the original defect, arriving
 *   through the axis `s5-mirror-first-serving` opened up.
 * - A stated `artifactSync` other than current rooms and nothing waiting says
 *   an artifact has not reached the cloud. Unstated keeps the older reading.
 * - A pool session needs an explicit cloud statement. Its writes have no
 *   local protection leg.
 */
function syncedClaimIsHonest(inputs: EpicSyncPillInputs): boolean {
  if (
    inputs.cloudFreshness !== undefined &&
    inputs.cloudFreshness.state !== "current"
  ) {
    return false;
  }
  if (artifactSyncOutstanding(inputs.artifactSync)) return false;
  if (inputs.servedByPool) {
    return inputs.durability === "cloud";
  }
  if (
    inputs.localProtection === undefined &&
    !inputs.durabilityLegsNegotiated
  ) {
    // A genuinely pre-`@1.6` peer keeps its legacy rendering - for the frame
    // it could always send. A `@1.4` / `@1.5` peer cannot express the
    // protection leg, but it CAN state `durability` (`local`, `promoting`,
    // `paused`, `offline`), and a stated value is the peer saying the epic
    // is not sitting durable in the cloud; through `@1.5` the enum has no
    // `cloud` member, so the cloud answer from such a peer is the ABSENT
    // key. Legacy calm is therefore licensed by absence alone, exactly as
    // it was before the leg existed - never over a stated value.
    // A negotiated `@1.6` peer omitting the optional key falls through:
    // absence is the wire contract's UNKNOWN and cannot license the claim.
    return inputs.durability === undefined;
  }
  return inputs.durability === "cloud";
}

/** Leg (iv) of invariant 8: unacked commands ∨ doc-class unsynced edits. */
function hasRuntimeDivergence(inputs: EpicSyncPillInputs): boolean {
  return (
    inputs.hasUnsyncedDocClassChanges ||
    inputs.writeCommands.pendingCount > 0 ||
    (inputs.servedByPool
      ? inputs.hasPendingPoolCommentWrite
      : inputs.writeCommands.unknownOutcomeCount > 0)
  );
}

function linkComingUpState(
  hasConnectedOnce: boolean,
): Extract<EpicSyncPillState, "connecting" | "reconnecting"> {
  return hasConnectedOnce ? "reconnecting" : "connecting";
}
