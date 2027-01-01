// See README.md for the attempt lock order and record ordering key.

export {
  UPDATE_ATTEMPT_LOCK_FILENAME,
  UPDATE_ATTEMPT_RECORD_FILENAME,
  updateAttemptLockPath,
  updateAttemptRecordPath,
} from "./paths";

export type {
  HostUpdateAttemptClaimBaseline,
  HostUpdateAttemptContinuation,
  HostUpdateAttemptError,
  HostUpdateAttemptExecution,
  HostUpdateAttemptVerification,
  HostUpdateAttemptIdentity,
  HostUpdateAttemptPhase,
  HostUpdateAttemptProgress,
  HostUpdateAttemptRecovery,
  HostUpdateAttemptRecord,
  HostUpdateTrigger,
} from "./record";
export {
  HOST_UPDATE_ATTEMPT_PHASES,
  HOST_UPDATE_ATTEMPT_SCHEMA_VERSION,
  HOST_UPDATE_ATTEMPT_SUPPORTED_VERSIONS,
  HOST_UPDATE_TRIGGERS,
  MAX_INCREMENTABLE_ATTEMPT_COUNTER,
  TERMINAL_ATTEMPT_RETENTION_MS,
  attemptIdentityOf,
  compareAttemptOrder,
  continuationLegalFor,
  executionForPhase,
  isActivePhase,
  isParkedPhase,
  isTerminalPhase,
  isTerminalRetentionExpired,
  nextAttemptCounter,
  parkContinuationFor,
  sameAttemptIdentity,
} from "./record";

export type {
  DurableBytes,
  FileReadResult,
  HostUpdateAttemptRead,
} from "./decode";
export { decodeHostUpdateAttempt, fileReadToDurableBytes } from "./decode";

// Keep writes and deletes behind a live lock handle. Commits and pruning
// re-read the record. Uninstall removes it regardless of contents.
export type {
  AttemptCommitOutcome,
  PublicAttemptMutationIntent,
  PublicAttemptMutationIntent as AttemptMutationIntent,
  AttemptMutationRejection,
  AttemptDiscardOutcome,
  AttemptPruneOutcome,
  AttemptPruneRejection,
  CommitAttemptMutationOptions,
  ParkSequenceAdvanceOutcome,
  PruneTerminalAttemptRecordOptions,
} from "./store";
export {
  AttemptRecordDurabilityError,
  commitAttemptMutation,
  discardAttemptRecordForUninstall,
  pruneTerminalAttemptRecord,
  readRegularFileNoFollow,
  readUpdateAttemptRecord,
  readUpdateAttemptRecordProvingAbsence,
} from "./store";
export type { RegularFileNoFollowRead } from "./store";

export type {
  AcquireUpdateAttemptLockOptions,
  AcquireUpdateAttemptLockOutcome,
  AttemptLockLivenessPublication,
  AttemptMutationLease,
  AttemptMutationLeaseOutcome,
  AttemptHolderEvidence,
  AttemptLockOwnership,
  LockMetadata,
  ProbeAttemptHolderOptions,
  UpdateAttemptLockHandle,
  WithUpdateAttemptLockOutcome,
} from "./lock";
export {
  acquireUpdateAttemptLock,
  acquireAttemptMutationLease,
  isUpdateAttemptLockHeldInProcess,
  probeAttemptHolder,
  verifyAttemptLockOwnership,
  withUpdateAttemptLock,
} from "./lock";

export type {
  ActiveHostUpdateAttemptPhase,
  AttemptAdvance,
  AttemptAdvanceOutcome,
  AttemptAdvanceRejection,
  AttemptClaimContext,
  AttemptClaimDecision,
  AttemptClaimAction,
  AttemptClaimHolderDisposition,
  AttemptClaimRefresh,
  AttemptClaimRequest,
  AttemptRecoveryArtifactEvidence,
  AttemptRecoveryContext,
  AttemptRecoveryDecision,
  AttemptRecoveryEvidence,
  AttemptRecoveryHolderDisposition,
  AttemptRecoveryRefusal,
  AttemptRecoveryRequest,
  AttemptRecoveryRunningEvidence,
  AttemptRefusalReason,
} from "./transition";
export {
  advanceAttempt,
  decideAttemptClaim,
  decideAttemptRecovery,
  isLegalPhaseTransition,
} from "./transition";

export type { AttemptLiveness, AttemptLivenessInput } from "./liveness";
export {
  RECOMMENDED_ATTEMPT_STALENESS_MS,
  deriveAttemptLiveness,
} from "./liveness";

export type {
  ActiveAttemptDisposition,
  UpdateContenderExecutionContext,
  UpdateContenderAdmission,
  UpdateRecoveryAction,
  UpdateContenderOutcome,
  UpdateMaintenanceExemption,
  UpdateMutationCapability,
  UpdateMutationCapabilityAdoption,
  UpdateMutationCapabilityVerdict,
  SupervisorRelaunchIdentityReader,
  SupervisorRelaunchInstalledIdentity,
  WithUpdateContenderOptions,
} from "./contender";
export {
  activeSinceAnotherBoot,
  verifyUpdateMutationCapability,
  createUpdateMutationCapabilityAdoption,
  validateUpdateMutationCapabilityAdoption,
  rebindUpdateMutationCapabilityLiveness,
  withUpdateContender,
  withSupervisorRelaunchContender,
  withLifecycleTeardownContender,
  supervisorRelaunchAdmitsStandingRecord,
  supervisorRelaunchInstalledIdentityOf,
  readSupervisorRelaunchInstalledIdentityAt,
  parkedActivationMatchesInstall,
  hostActionOverParkDisposition,
  commitAttemptMutationWithCapability,
  advanceParkSequenceWithCapability,
  discardAttemptRecordWithCapability,
  withUpdateContenderAdoption,
} from "./contender";
export type { DesktopAppRecord } from "./desktop-app-record";
export {
  desktopAppRecordPath,
  parseDesktopAppRecord,
  serializeDesktopAppRecord,
} from "./desktop-app-record";
export {
  HOST_UPDATE_INITIATOR_DESKTOP,
  HOST_UPDATE_INITIATOR_ENV_VAR,
} from "./initiator";
export type {
  HostUpdateAttemptInitiator,
  HostUpdateAttemptOutcome,
  HostUpdateLastAttempt,
} from "./last-attempt";
export {
  readHostDownloadFailure,
  readHostUpdateLastAttempt,
  removeHostUpdateLastAttempt,
  clearHostDownloadFailure,
  writeHostUpdateLastAttempt,
} from "./last-attempt";

export {
  UPDATE_ADOPTION_MAX_AGE_MS,
  writeAdoptionProof,
  consumeUpdateAttemptAdoption,
  resolveAttemptAdoptionFromNonce,
} from "./adoption-transport";
export type {
  PublishedUpdateAdoption,
  ConsumedUpdateAdoption,
} from "./adoption-transport";

// Keep CLI and Desktop version floors together. Pure decisions let tests
// exercise the compatibility matrix without filesystem or clock reads.
export {
  COMPATIBILITY_FLOOR_UNPINNED,
  FIRST_LOCK_AWARE_RELEASE,
  HOST_START_STAMP_FLOOR,
  HOST_START_STAMP_PROVEN_FLOOR,
  HOST_START_STAMP_WRITER_FLOOR,
  LOCK_AWARE_CLI_FLOOR,
  LOCK_AWARE_DESKTOP_FLOOR,
  SHIPPED_COMPATIBILITY_FLOORS,
  decideCompatibilityFence,
  decideHostStampPolicy,
  decideLegacyMarkerConcurrency,
  resolveCohortPolicy,
} from "./compatibility-fence";
export type {
  CompatibilityFenceInput,
  NonReleaseAdmission,
  CompatibilityFloors,
  CompatibilityFenceVerdict,
  CompatibilityRefusalReason,
  CohortPolicyResolution,
  CohortPolicySource,
  HostStampPolicy,
  LegacyMarkerAbortDisposition,
  LegacyMarkerConcurrencyInput,
  LegacyMarkerConcurrencyVerdict,
  SignedCohortPolicy,
} from "./compatibility-fence";

export {
  evaluateGate,
  gateClears,
  isBackfillObservationHealthy,
  isJournalObservationHealthy,
  isLegacyMarkerObservationHealthy,
  isAdoptionObservationHealthy,
  isTerminalizationObservationHealthy,
} from "./cutover-telemetry";
export type {
  CutoverGateId,
  GateReading,
  GateSample,
  GateSampleDefect,
} from "./cutover-telemetry";
