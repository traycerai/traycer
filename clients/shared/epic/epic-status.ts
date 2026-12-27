import type { EpicMigrationLesson } from "@traycer/protocol/host/epic/migration-lesson";
import type { RefusedChange } from "@traycer/protocol/host/epic/refused-changes";
import type {
  EpicArtifactSync,
  EpicConversionLoss,
} from "@traycer/protocol/host/epic/status-subscribe";
import type {
  EpicCloudFreshness,
  EpicDurabilityPauseReasonV15,
  EpicDurabilityStatusV15,
  EpicLocalProtection,
  EpicPromotionState,
} from "@traycer/protocol/host/epic/subscribe";

/**
 * Attribution carried by an `epicDeleted` server frame: who deleted the epic.
 * Both fields are null for a `system`/local delete the host does not attribute
 * to a specific user.
 */
export interface EpicDeletedAttribution {
  readonly deletedByDisplayName: string | null;
  readonly deletedByTraycerUserId: string | null;
}

/** The host's cloud durability report as projected by the client. */
export type EpicCloudSyncDurability = {
  readonly durability: EpicDurabilityStatusV15 | undefined;
  readonly pauseReason: EpicDurabilityPauseReasonV15 | undefined;
  readonly promotionState: EpicPromotionState | undefined;
  /** Whether this session has local WAL protection. */
  readonly localProtection: EpicLocalProtection | undefined;
  readonly freshness: EpicCloudFreshness | undefined;
  /** The negotiated minor states whether omitted durability legs mean unknown. */
  readonly peerSpeaksDurabilityLegs: boolean;
  /**
   * Whether this task's artifacts are reaching the cloud
   * (`epic.status.subscribe@1.2`). `undefined` is a host that did not say, and
   * a surface keeps what it showed before that minor.
   */
  readonly artifactSync: EpicArtifactSync | undefined;
  /**
   * Whether live invalidations for this task are currently delayed
   * (`epic.status.subscribe@1.3`). `undefined` or `false` when not delayed or
   * not reported.
   */
  readonly liveUpdatesDelayed: boolean | undefined;
  /**
   * Whether the task's outbound sync batch is blocked by a refusal
   * (`epic.status.subscribe@1.3`). `undefined` or `false` when not blocked or
   * not reported.
   */
  readonly outboundSyncBlocked: boolean | undefined;
  /**
   * The reader's own changes that were accepted at first and refused later
   * (`epic.status.subscribe@1.3`): always the whole list, until each is
   * dismissed on the host. `undefined` is a host that does not report them.
   */
  readonly refusedChanges: readonly RefusedChange[] | undefined;
  /** Items whose conversion used an earlier version or could not recover (`epic.status.subscribe@1.5`). */
  readonly conversionLoss?: EpicConversionLoss | undefined;
  /** What the host says about the migration lesson (`epic.status.subscribe@1.6`). `undefined` takes back the word before it. */
  readonly lesson?: EpicMigrationLesson | undefined;
};

/**
 * "The host told us nothing about durability." Exported so a test fixture
 * states that intent once instead of spelling five `undefined`s, which is
 * indistinguishable from having forgotten one.
 *
 * `peerSpeaksDurabilityLegs: false` belongs to that same statement: a peer we
 * heard nothing from is a peer we cannot hold to the absence rule.
 */
export const NO_CLOUD_SYNC_DURABILITY: EpicCloudSyncDurability = {
  durability: undefined,
  pauseReason: undefined,
  promotionState: undefined,
  localProtection: undefined,
  freshness: undefined,
  peerSpeaksDurabilityLegs: false,
  artifactSync: undefined,
  liveUpdatesDelayed: undefined,
  outboundSyncBlocked: undefined,
  refusedChanges: undefined,
  conversionLoss: undefined,
  lesson: undefined,
};
