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
import { desktopLocalAccountId } from "./desktop-state-admissions";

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
  records.landing.setAccountRetirementEvidence(ready);
  records.landing.bindDraftAccountSession(session);
  records.windows.setAccountRetirementEvidence(ready);
  let sessionChangedWhileHeld = false;
  const resume = (projection: VerifiedDesktopAuthSessionSnapshot): void => {
    if (
      !projection.verified ||
      projection.status !== "signed-in" ||
      projection.profile === null
    )
      return;
    if (!ready()) {
      sessionChangedWhileHeld = true;
      return;
    }
    const hash = credentialAccountHash(projection.profile.userId);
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
    records.landing.accountRetirementEvidenceChanged();
    records.liveWindows()?.accountRetirementEvidenceChanged();
  });
  const stop = service.onAccountRetirementCleanup(async (hash, fence) => {
    const results = await Promise.allSettled([
      Promise.resolve().then(() =>
        records.undelivered.retireAccount(hash, fence),
      ),
      Promise.resolve().then(() => records.landing.retireAccount(hash, fence)),
      Promise.resolve().then(
        () =>
          records.liveWindows()?.retireAccount(hash) ??
          records.windows.retireAccount(hash),
      ),
    ]);
    for (const result of results)
      if (result.status === "rejected") throw result.reason;
  });
  const change = (projection: VerifiedDesktopAuthSessionSnapshot): void => {
    if (ready()) resume(projection);
    else sessionChangedWhileHeld = true;
  };
  session.on("change", change);
  return () => {
    stop();
    stopEvidence();
    session.off("change", change);
  };
}

/**
 * Serves the windows the tabs of the person the session holds. A launch starts
 * signed out until the stored session is restored, so the windows are served
 * no tabs until the session names someone, and a sign-out counts only once
 * this launch has held an account; a sign-in in progress changes nothing.
 */
export function bindWindowsAccount(
  windows: Pick<PerWindowState, "switchAccount" | "holdTabsUntilAccount">,
  session: DesktopAuthSession,
): () => void {
  let heldAccount = false;
  const follow = (projection: VerifiedDesktopAuthSessionSnapshot): void => {
    if (projection.status === "signing-in") return;
    const accountId = desktopLocalAccountId(projection);
    if (accountId === null && !heldAccount) return;
    heldAccount = true;
    windows.switchAccount(accountId);
  };
  windows.holdTabsUntilAccount();
  follow(session.get());
  session.on("change", follow);
  return () => session.off("change", follow);
}
