import {
  landingSiblingFingerprint,
  type ConfirmedLandingDraftSource,
} from "@traycer-clients/shared/landing-send-operations";
import {
  accountPreferencesServedByMainProcess,
  accountWriteLifetimeCurrent,
  boundAccountPreferences,
  currentDesktopClearRevision,
  desktopWriteAdmission,
  installedAccountPreferences,
  type AccountWriteLifetime,
} from "@/lib/persist/preference-storage";
import { desktopLandingSends } from "@/lib/persist/landing-sends-port";
import { admitsLocalPlane, useAuthStore } from "@/stores/auth/auth-store";
import {
  draftRuntimeRegistry,
  type DraftRuntime,
} from "@/stores/home/draft-runtime-registry";
import {
  projectLandingDraftForDesktop,
  useLandingDraftStore,
  type LandingDraftTab,
} from "@/stores/home/landing-draft-store";

/** Capture once at dispatch, while the exact original row and runtime still agree. */
export function captureConfirmedLandingSource(input: {
  readonly row: LandingDraftTab;
  readonly runtime: DraftRuntime;
  readonly accountId: string;
  readonly lifetime: AccountWriteLifetime;
  readonly current: () => boolean;
}): ConfirmedLandingDraftSource | null {
  const { row, runtime, accountId, lifetime } = input;
  if (
    accountId.length === 0 ||
    lifetime.accountId !== accountId ||
    row.id !== runtime.draftId
  )
    return null;
  const admission = desktopWriteAdmission();
  if (admission === null || admission.accountId !== accountId) return null;
  const writeAdmissionId = admission.writeAdmissionId ?? admission.admissionId;
  const clearRevision = lifetime.clearRevision;
  const ownershipEpoch = row.ownershipEpoch ?? null;
  if (!validSourceStamp(writeAdmissionId, clearRevision, ownershipEpoch))
    return null;
  const current = (): boolean => {
    if (!input.current()) return false;
    const matches = useLandingDraftStore
      .getState()
      .drafts.filter((draft) => draft.id === row.id);
    return (
      landingAccountCurrent(accountId, lifetime) &&
      writeAdmissionCurrent(accountId, writeAdmissionId, clearRevision) &&
      draftRuntimeRegistry.isCurrentRuntime(runtime) &&
      matches.length === 1 &&
      matches[0] === row
    );
  };
  try {
    if (
      !current() ||
      currentDesktopClearRevision() !== clearRevision ||
      !current()
    )
      return null;
  } catch {
    return null;
  }
  return {
    kind: "row",
    ownershipEpoch,
    writeAdmissionId,
    clearRevision,
    submittedFingerprint: landingSiblingFingerprint(
      projectLandingDraftForDesktop(row),
    ),
  };
}

function validSourceStamp(
  writeAdmissionId: number,
  clearRevision: number,
  ownershipEpoch: string | null,
): boolean {
  return (
    Number.isSafeInteger(writeAdmissionId) &&
    writeAdmissionId > 0 &&
    Number.isSafeInteger(clearRevision) &&
    clearRevision >= 0 &&
    (ownershipEpoch === null || ownershipEpoch.length > 0)
  );
}

/** The signed-in account still owns this window's desktop preferences and landing sends. */
function landingAccountCurrent(
  accountId: string,
  lifetime: AccountWriteLifetime,
): boolean {
  const auth = useAuthStore.getState();
  return (
    accountPreferencesServedByMainProcess() &&
    desktopLandingSends() &&
    accountWriteLifetimeCurrent(lifetime) &&
    admitsLocalPlane(auth.status) &&
    (auth.contextMetadata?.userId ?? null) === accountId &&
    boundAccountPreferences()?.accountId === accountId &&
    installedAccountPreferences() === accountId
  );
}

/** Main's write admission is still the one the source was stamped with. */
function writeAdmissionCurrent(
  accountId: string,
  writeAdmissionId: number,
  clearRevision: number,
): boolean {
  const observed = desktopWriteAdmission();
  return (
    observed?.accountId === accountId &&
    (observed.writeAdmissionId ?? observed.admissionId) === writeAdmissionId &&
    (observed.clearRevision ?? 0) === clearRevision
  );
}
