import type { ConfirmedLandingDraftSource } from "@traycer-clients/shared/landing-send-operations";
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
import { draftRuntimeRegistry, type DraftRuntime } from "@/stores/home/draft-runtime-registry";
import { useLandingDraftStore, type LandingDraftTab } from "@/stores/home/landing-draft-store";

/** Capture once at dispatch, while the exact original row and runtime still agree. */
export function captureConfirmedLandingSource(input: {
  readonly row: LandingDraftTab;
  readonly runtime: DraftRuntime;
  readonly accountId: string;
  readonly lifetime: AccountWriteLifetime;
  readonly current: () => boolean;
}): ConfirmedLandingDraftSource | null {
  const { row, runtime, accountId, lifetime } = input;
  if (accountId.length === 0 || lifetime.accountId !== accountId || row.id !== runtime.draftId)
    return null;
  const admission = desktopWriteAdmission();
  if (admission === null || admission.accountId !== accountId) return null;
  const writeAdmissionId = admission.writeAdmissionId ?? admission.admissionId;
  const clearRevision = lifetime.clearRevision;
  const ownershipEpoch = row.ownershipEpoch ?? null;
  if (!Number.isSafeInteger(writeAdmissionId) || writeAdmissionId <= 0 ||
      !Number.isSafeInteger(clearRevision) || clearRevision < 0 ||
      (ownershipEpoch !== null && ownershipEpoch.length === 0)) return null;
  const current = (): boolean => {
    if (!input.current()) return false;
    const auth = useAuthStore.getState();
    const observed = desktopWriteAdmission();
    const matches = useLandingDraftStore.getState().drafts.filter((draft) => draft.id === row.id);
    return accountPreferencesServedByMainProcess() && desktopLandingSends() &&
      accountWriteLifetimeCurrent(lifetime) && admitsLocalPlane(auth.status) &&
      (auth.contextMetadata?.userId ?? null) === accountId &&
      boundAccountPreferences()?.accountId === accountId && installedAccountPreferences() === accountId &&
      observed?.accountId === accountId &&
      (observed.writeAdmissionId ?? observed.admissionId) === writeAdmissionId &&
      (observed.clearRevision ?? 0) === clearRevision &&
      draftRuntimeRegistry.isCurrentRuntime(runtime) && matches.length === 1 && matches[0] === row;
  };
  try {
    if (!current() || currentDesktopClearRevision() !== clearRevision || !current()) return null;
  } catch {
    return null;
  }
  return { kind: "row", ownershipEpoch, writeAdmissionId, clearRevision };
}
