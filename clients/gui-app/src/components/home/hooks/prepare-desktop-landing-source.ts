import type { SubmittedCommandWitness } from "@/lib/composer/tiptap-json-content";
import { landingImagePartition } from "@/lib/composer/landing-image-store";
import {
  holdGuardedDraftSnapshot,
  type GuardedDraftSnapshotLease,
} from "@/lib/drafts/guarded-draft-snapshot-lease";
import { jsonValuesEqual } from "@/lib/json-values-equal";
import {
  accountPreferencesServedByMainProcess,
  accountWriteLifetimeCurrent,
  type AccountWriteLifetime,
  boundAccountPreferences,
  captureAccountWriteLifetime,
  currentDesktopClearRevision,
  desktopWriteAdmission,
  installedAccountPreferences,
} from "@/lib/persist/preference-storage";
import { admitsLocalPlane, useAuthStore } from "@/stores/auth/auth-store";
import {
  draftRuntimeRegistry,
  type DraftRuntime,
} from "@/stores/home/draft-runtime-registry";
import {
  useLandingDraftStore,
  type GuardedLandingDraftWriteWitness,
  type LandingDraftTab,
} from "@/stores/home/landing-draft-store";
import { captureSentLanding } from "@/lib/persist/confirmed-landing-source";
import type { PreparedDesktopLandingSource } from "./desktop-landing-handoff";

interface AdmittedDesktopWrite {
  readonly lifetime: AccountWriteLifetime;
  readonly windowId: string;
  readonly writeAdmissionId: number;
  readonly clearRevision: number;
}

/** The account's write lifetime and admission, when both still belong to it. */
function admittedDesktopWrite(
  accountId: string,
  runtime: DraftRuntime,
  draftId: string,
): AdmittedDesktopWrite | null {
  const lifetime = captureAccountWriteLifetime();
  const admission = desktopWriteAdmission();
  const windowId = landingImagePartition();
  if (
    accountId.length === 0 ||
    lifetime.accountId !== accountId ||
    admission === null ||
    admission.accountId !== accountId ||
    runtime.draftId !== draftId
  )
    return null;
  const writeAdmissionId = admission.writeAdmissionId ?? admission.admissionId;
  const clearRevision = lifetime.clearRevision;
  if (
    !Number.isSafeInteger(writeAdmissionId) ||
    writeAdmissionId < 1 ||
    !Number.isSafeInteger(clearRevision) ||
    clearRevision < 0
  )
    return null;
  return { lifetime, windowId, writeAdmissionId, clearRevision };
}

/** Prepare the exact row and runtime before the staged desktop handoff publishes. */
export function prepareDesktopLandingSource(input: {
  readonly draftId: string;
  readonly runtime: DraftRuntime;
  readonly accountId: string;
  readonly command: SubmittedCommandWitness | null;
  /** Before handoff, includes the original from-surface stage. */
  readonly prepareCurrent: () => boolean;
  /** Callback-free after transfer and before consumption; excludes the transferred stage. */
  readonly consumeCurrent: () => boolean;
  /** Callback-free after source removal; excludes its draft, stage and mount. */
  readonly postCurrent: () => boolean;
  /** Callback-free identity of this originating operation. */
  readonly operationCurrent: () => boolean;
  /** Register before the old runtime is unmapped, then release at operation end. */
  readonly ownLease: (lease: GuardedDraftSnapshotLease) => void;
}): PreparedDesktopLandingSource | null {
  const { draftId, runtime, accountId } = input;
  const admitted = admittedDesktopWrite(accountId, runtime, draftId);
  if (admitted === null) return null;
  const { lifetime, windowId, writeAdmissionId, clearRevision } = admitted;
  const accountCurrent = (): boolean => {
    const auth = useAuthStore.getState();
    const now = desktopWriteAdmission();
    return (
      accountPreferencesServedByMainProcess() &&
      accountWriteLifetimeCurrent(lifetime) &&
      admitsLocalPlane(auth.status) &&
      (auth.contextMetadata?.userId ?? null) === accountId &&
      boundAccountPreferences()?.accountId === accountId &&
      installedAccountPreferences() === accountId &&
      now?.accountId === accountId &&
      (now.writeAdmissionId ?? now.admissionId) === writeAdmissionId &&
      (now.clearRevision ?? 0) === clearRevision &&
      landingImagePartition() === windowId
    );
  };
  const uniqueRow = (): LandingDraftTab | null => {
    const matches = useLandingDraftStore
      .getState()
      .drafts.filter((row) => row.id === draftId);
    return matches.length === 1 ? matches[0] : null;
  };
  const preparable = (): boolean =>
    accountCurrent() &&
    input.prepareCurrent() &&
    draftRuntimeRegistry.isCurrentRuntime(runtime);
  const row = uniqueRow();
  if (row === null || row.closed || !preparable()) return null;
  const snapshot = runtime.store.getState();
  const witness: GuardedLandingDraftWriteWitness = { row: null };
  const sourceCurrent = (): boolean =>
    accountCurrent() &&
    draftRuntimeRegistry.isCurrentRuntime(runtime) &&
    uniqueRow() === (witness.row ?? row);
  const preserveDisplaced = (): void => {
    if (!runtime.isWriterDisarmed()) return;
    const lastRow = witness.row ?? row;
    const latest = runtime.store.getState();
    if (
      runtime.workInFlight() ||
      !jsonValuesEqual(latest.content, lastRow.content) ||
      !jsonValuesEqual(latest.selection, lastRow.selection)
    ) {
      const lease = holdGuardedDraftSnapshot({
        runtime,
        lifetime,
        scopeCurrent: accountCurrent,
        operationCurrent: input.operationCurrent,
      });
      if (lease === null) return;
      try {
        input.ownLease(lease);
      } catch (error) {
        lease.release();
        throw error;
      }
    }
    draftRuntimeRegistry.forgetDisarmedRuntime(runtime, { unmapped: false });
  };
  // Re-reads the source after the prepare check: that callback may move it.
  const flushHeld = (): boolean =>
    sourceCurrent() &&
    input.prepareCurrent() &&
    currentDesktopClearRevision() === clearRevision &&
    sourceCurrent();
  const claimedRowHeld = (exactRow: LandingDraftTab): boolean =>
    uniqueRow() === exactRow && input.prepareCurrent() && sourceCurrent();
  const preserveDisplacedOrHold = (): void => {
    try {
      preserveDisplaced();
    } catch {
      /* The displaced instance remains held if exact cleanup cannot finish. */
    }
  };
  try {
    if (
      currentDesktopClearRevision() !== clearRevision ||
      !accountCurrent() ||
      !input.prepareCurrent()
    )
      return null;
    const flushed = runtime.flushForGuardedConsume(
      (pending) =>
        useLandingDraftStore.getState().writeDraftForConsume(
          row,
          pending ?? {
            kind: "check",
            content: snapshot.content,
            selection: snapshot.selection,
          },
          sourceCurrent,
          witness,
        ),
      sourceCurrent,
    );
    if (flushed !== "ready" || witness.row === null || !flushHeld()) {
      preserveDisplaced();
      return null;
    }
    const exactRow = witness.row;
    const claim = draftRuntimeRegistry.captureIdleConsume(
      runtime,
      snapshot.contentRevision,
      snapshot.selection,
    );
    if (claim === null || !claimedRowHeld(exactRow)) return null;
    const sentLanding = captureSentLanding(exactRow, accountId);
    return {
      row: exactRow,
      runtime,
      claim,
      source: {
        draftId,
        windowId,
        ownershipEpoch: exactRow.ownershipEpoch ?? null,
        ...(sentLanding ? { sentLanding } : {}),
        clearRevision,
      },
      accountId,
      writeAdmissionId,
      command: input.command,
      current: () =>
        accountCurrent() &&
        input.consumeCurrent() &&
        uniqueRow() === exactRow &&
        claim.current(),
      postConsumeCurrent: () => accountCurrent() && input.postCurrent(),
    };
  } catch {
    preserveDisplacedOrHold();
    return null;
  }
}
