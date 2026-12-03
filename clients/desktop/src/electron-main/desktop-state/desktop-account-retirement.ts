import { credentialAccountHash } from "@traycer/protocol/config/credentials-wal";
import type {
  DesktopAuthSession,
  VerifiedDesktopAuthSessionSnapshot,
} from "../auth/desktop-auth-session";
import type { DesktopStateStore } from "../windows/desktop-state-store";
import type { PerWindowState } from "../windows/per-window-state";
import type { DesktopStateService } from "./desktop-state-service";
import type { LandingSendStore } from "./landing-send-store";
import type { UndeliveredSendsStore } from "./undelivered-sends-store";

export function bindDesktopAccountRetirement(
  service: DesktopStateService,
  session: DesktopAuthSession,
  records: {
    readonly undelivered: UndeliveredSendsStore;
    readonly landing: LandingSendStore;
    readonly windows: DesktopStateStore;
    readonly liveWindows: () => PerWindowState | null;
  },
): () => void {
  const ready = (): boolean => service.sharedAccountRecordsReady();
  records.undelivered.setAccountRetirementEvidence(ready, (entries) =>
    service.legacySendAccountsToRetire(entries),
  );
  const stopOwners = service.onAccountOwnerDiscovery((cutoff) => {
    const sends = records.undelivered.accountOwnerHashes(cutoff);
    const landing = records.landing.accountOwnerHashes(cutoff);
    const windows = records.windows.accountOwnerHashes();
    if (sends === null || landing === null || windows === null) return null;
    return new Set([...sends, ...landing, ...windows]);
  });
  records.landing.setAccountRetirementEvidence(ready);
  records.landing.setDraftAccountAdmission((accountId) => {
    const projection = session.get();
    return (
      projection.status === "signed-in" &&
      projection.profile?.userId === accountId
    );
  });
  records.windows.setAccountRetirementEvidence(ready);
  let sessionChangedWhileHeld = false;
  const resume = (projection: VerifiedDesktopAuthSessionSnapshot): void => {
    if (
      !projection.verified ||
      projection.status !== "signed-in" ||
      projection.profile === null
    )
      return;
    const hash = credentialAccountHash(projection.profile.userId);
    service.noteCachedAccount(hash);
    if (!ready()) {
      sessionChangedWhileHeld = true;
      return;
    }
    records.undelivered.resumeAccount(hash);
    records.landing.resumeAccount(hash);
    records.windows.resumeAccount(hash);
  };
  let wasReady = ready();
  const stopEvidence = service.onRetirementLifetimeChanged(() => {
    const next = ready();
    if (next === wasReady) return;
    wasReady = next;
    if (next && sessionChangedWhileHeld) {
      sessionChangedWhileHeld = false;
      resume(session.get());
    }
    records.undelivered.accountRetirementEvidenceChanged();
    records.landing.accountRetirementEvidenceChanged();
    records.liveWindows()?.accountRetirementEvidenceChanged();
  });
  const stop = service.onAccountRetirementCleanup(
    async (hash, fence, stagedSends) => {
      const results = await Promise.allSettled([
        Promise.resolve().then(() =>
          records.undelivered.retireAccount(hash, fence, stagedSends),
        ),
        Promise.resolve().then(() =>
          records.landing.retireAccount(hash, fence),
        ),
        Promise.resolve().then(
          () =>
            records.liveWindows()?.retireAccount(hash) ??
            records.windows.retireAccount(hash),
        ),
      ]);
      for (const result of results)
        if (result.status === "rejected") throw result.reason;
    },
  );
  const change = (projection: VerifiedDesktopAuthSessionSnapshot): void => {
    if (ready()) resume(projection);
    else sessionChangedWhileHeld = true;
  };
  session.on("change", change);
  return () => {
    stop();
    stopEvidence();
    stopOwners();
    session.off("change", change);
  };
}
