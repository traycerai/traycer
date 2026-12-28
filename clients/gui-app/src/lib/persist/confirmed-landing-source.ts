import { canonicalJsonSha256 } from "@traycer/protocol/environment/canonical-sha256";
import { getNegotiatedHostMethodVersion } from "@traycer-clients/shared/host-transport/negotiated-manifest-registry";
import { CLOUD_DRAFT_STORE_ID } from "@/lib/drafts/draft-place";
import { captureLandingSave } from "@/lib/drafts/landing-save-evidence";
import { landingPlacementHostId } from "@/lib/drafts/draft-local-edits";
import {
  landingSiblingFingerprint,
  landingDraftContentFingerprint,
  type SentLanding,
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

function cloudRevision(row: LandingDraftTab, numbered: boolean) {
  const submitted =
    numbered && row.generation === row.syncedGeneration && row.hostRevision > 0;
  return {
    storeId: CLOUD_DRAFT_STORE_ID,
    expectedRevision: submitted ? row.hostRevision : null,
  };
}

/** No listing or save on Send. Freeze the only revision cleanup may ever address. */
export function captureSentLanding(
  row: LandingDraftTab,
  accountId: string,
): SentLanding | undefined {
  const hostId =
    row.ownerHostId ??
    (row.adoption.state === "adopted"
      ? row.adoption.hostId
      : landingPlacementHostId());
  if (!hostId) return undefined;
  const numbered = row.numberedBy === "cloud";
  const foreign = !numbered && row.origin === "replica";
  const version = getNegotiatedHostMethodVersion(
    hostId,
    "drafts.deleteChecked",
  );
  const legacy = version?.major === 1 && version.minor === 0;
  let route: SentLanding["landing"]["route"];
  if (numbered) route = "cloud";
  else if (foreign) route = "foreign";
  else if (legacy) route = "legacy";
  const evidence =
    numbered || foreign
      ? cloudRevision(row, numbered)
      : captureLandingSave(row);
  return {
    hostId,
    accountId,
    landing: {
      operationId: crypto.randomUUID(),
      route,
      ...(foreign || legacy
        ? { contentDigest: canonicalJsonSha256(row.content) }
        : {}),
      contentFingerprint: landingDraftContentFingerprint(row.content),
      ...(evidence ?? { storeId: null, expectedRevision: null }),
    },
  };
}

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
  const sentLanding = captureSentLanding(row, accountId);
  return {
    kind: "row",
    ownershipEpoch,
    writeAdmissionId,
    clearRevision,
    submittedFingerprint: landingSiblingFingerprint(
      projectLandingDraftForDesktop(row),
    ),
    ...(sentLanding ? { sentLanding } : {}),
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
