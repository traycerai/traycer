import { expect, onTestFinished, vi } from "vitest";
import { untilAborted } from "@traycer-clients/shared/auth/request-abort";
import type { VerifiedDesktopAuthSessionSnapshot } from "../../../../../desktop/src/electron-main/auth/desktop-auth-session";
import { nodeDesktopStateFs } from "../../../../../desktop/src/electron-main/desktop-state/desktop-state-service";
import {
  DesktopStateTestAuthSession,
  type DesktopStateTestBridge,
  DesktopStateTestMain,
} from "@/lib/persist/__tests__/desktop-state-test-bridge";
import { LandingSendsTestMain } from "@/lib/persist/__tests__/landing-sends-test-main";
import {
  ManualSendsClock,
  type TestSendDocument,
} from "@/lib/persist/__tests__/undelivered-sends-test-main";
import {
  installDesktopLandingSends,
  type LandingSendsBridge,
} from "@/lib/persist/landing-sends-port";
import {
  bindAccountPreferences,
  installedAccountPreferences,
  openDesktopPreferences,
  subscribeAccountPreferences,
} from "@/lib/persist/preference-storage";
import {
  createDesktopPerWindowProjectionBridge,
  setActiveDesktopPerWindowProjectionBridge,
} from "@/lib/windows/per-window-projection-debounce";
import { startAccountPreferenceEdge } from "@/providers/account-preference-edge";
import {
  applyLandingDraftDesktopProjection,
  setLandingDraftDesktopProjectionBridge,
} from "@/stores/home/landing-draft-store";

function landingSession(accountId: string): DesktopStateTestAuthSession {
  const session = new DesktopStateTestAuthSession();
  const snapshot: VerifiedDesktopAuthSessionSnapshot = {
    status: "signed-in",
    token: "test-token",
    profile: {
      userId: accountId,
      userName: accountId,
      email: accountId + "@example.com",
    },
    credentialVersion: 0,
    verified: true,
  };
  session.set(snapshot);
  return session;
}

/** Always run independent disposers. A failed drain must leave the files intact. */
export async function finishLandingFixture(
  ...steps: readonly (() => void | Promise<void>)[]
): Promise<void> {
  const failures: unknown[] = [];
  for (const step of steps) {
    try {
      const result = step();
      if (result !== undefined) await result;
    } catch (error) {
      failures.push(error);
    }
  }
  if (failures.length > 0)
    throw new AggregateError(failures, "Landing fixture teardown incomplete");
}

export interface BoundLandingWindow {
  readonly document: TestSendDocument;
  readonly desktop: LandingSendsTestMain;
  readonly sends: LandingSendsBridge;
  readonly preferenceBridge: DesktopStateTestBridge;
  readonly preferences: DesktopStateTestMain;
  readonly session: DesktopStateTestAuthSession;
  track(work: Promise<void>): void;
  beforeClose(release: () => void | Promise<void>): void;
  close(keepDirectory: boolean): Promise<void>;
}

interface BoundLandingWindowRequest {
  readonly accountId: string;
  readonly windowId: string;
  readonly directory: string | null;
  readonly bindSends: boolean;
}

/** The preference load and draft projection belong to the same main and window. */
export function openBoundLandingWindow(
  signal: AbortSignal,
  request: BoundLandingWindowRequest,
): Promise<BoundLandingWindow> {
  // The test owns acquisition even if a timeout wins before the caller resumes.
  let acquired: BoundLandingWindow | null = null;
  const opening = acquireBoundLandingWindow(signal, request).then((bound) => {
    acquired = bound;
    return bound;
  });
  // An acquired window closes even after the test signal aborts.
  onTestFinished(async () => {
    const bound = acquired ?? (await untilAborted(opening, signal));
    await bound.close(false);
  });
  return opening;
}

// An interrupted acquisition may finish after the next window has bound.
let preferenceOwner: symbol | null = null;
let projectionOwner: symbol | null = null;

async function acquireBoundLandingWindow(
  signal: AbortSignal,
  { accountId, windowId, directory, bindSends }: BoundLandingWindowRequest,
): Promise<BoundLandingWindow> {
  signal.throwIfAborted();
  const token = Symbol();
  const session = landingSession(accountId);
  const preferences =
    directory === null
      ? await DesktopStateTestMain.createWithSession(session)
      : await DesktopStateTestMain.createIn(
          directory,
          session,
          nodeDesktopStateFs,
        );
  let attached: LandingSendsTestMain | null = null;
  let stopEdge: (() => void) | null = null;
  let disposeProjection: (() => void) | null = null;
  const issued: Promise<void>[] = [];
  const releases: (() => void | Promise<void>)[] = [];
  const clearProjection = (): void => {
    if (projectionOwner !== token) return;
    projectionOwner = null;
    setLandingDraftDesktopProjectionBridge(null);
    setActiveDesktopPerWindowProjectionBridge(null);
  };
  const unbind = (): void => {
    if (preferenceOwner !== token) return;
    preferenceOwner = null;
    bindAccountPreferences(null);
  };
  const stopPreferences = (): void => {
    const stop = stopEdge;
    stopEdge = null;
    stop?.();
  };
  const interrupted: unknown[] = [];
  const revoke = (): void => {
    for (const release of [clearProjection, stopPreferences, unbind]) {
      try {
        release();
      } catch (error) {
        interrupted.push(error);
      }
    }
  };
  signal.addEventListener("abort", revoke, { once: true });
  const drain = async (keepDirectory: boolean): Promise<void> => {
    const owner = attached;
    const dispose = disposeProjection;
    attached = null;
    disposeProjection = null;
    const owned = releases.splice(0);
    let drained = false;
    await finishLandingFixture(
      async () => {
        await finishLandingFixture(
          ...owned,
          async () => {
            const settled = Promise.allSettled(issued);
            const results = await untilAborted(settled, signal);
            for (const result of results)
              if (result.status === "rejected") throw result.reason;
          },
          () => signal.removeEventListener("abort", revoke),
          clearProjection,
          () => dispose?.(),
          stopPreferences,
          unbind,
          () => {
            if (interrupted.length > 0)
              throw new AggregateError(
                interrupted,
                "Landing window release failed",
              );
          },
          () => owner?.close(),
        );
        drained = true;
      },
      () =>
        keepDirectory || !drained || signal.aborted
          ? preferences.quit()
          : preferences.close(),
    );
    if (signal.aborted)
      throw new Error("Landing fixture interrupted before verified cleanup");
  };
  let closing: Promise<void> | null = null;
  const close = (keepDirectory: boolean): Promise<void> => {
    closing ??= Promise.resolve().then(() => drain(keepDirectory));
    return closing;
  };
  try {
    signal.throwIfAborted();
    const desktop = await LandingSendsTestMain.attachWithDraftAccountAndWindows(
      [
        preferences.service,
        preferences.directory,
        new ManualSendsClock(),
        bindSends ? session : null,
      ],
      (windows) => windows.followAccounts(preferences.admissions),
    );
    attached = desktop;
    signal.throwIfAborted();
    const preload = desktop.openWindow(windowId);
    installDesktopLandingSends(preload.landingSends);
    const projection = createDesktopPerWindowProjectionBridge({
      update: (patch) => {
        const save = preload.updateWindowState(patch);
        // The Send deadline clock must not strand a real disk batch.
        return vi.isFakeTimers()
          ? Promise.all([save, desktop.disk.flush()]).then(([ack]) => ack)
          : save;
      },
    });
    disposeProjection = () => projection.dispose();
    projection.setLandingAdmission(null);
    const preferenceBridge = preferences.openWindow(windowId);
    signal.throwIfAborted();
    preferenceOwner = token;
    await openDesktopPreferences(preferenceBridge);
    signal.throwIfAborted();
    if (preferenceOwner !== token)
      throw new Error("Preference window replaced during load");
    const installed = Promise.withResolvers<void>();
    const observe = (): void => {
      if (installedAccountPreferences() === accountId) installed.resolve();
    };
    const unsubscribe = subscribeAccountPreferences(observe);
    try {
      stopEdge = startAccountPreferenceEdge({ onLaterEdge: () => undefined });
      observe();
      await untilAborted(installed.promise, signal);
    } finally {
      unsubscribe();
    }
    signal.throwIfAborted();
    if (preferenceOwner !== token)
      throw new Error("Preference window replaced before admission");
    const admission = preferences.admissions.current();
    expect(preferences.admissions.isVerified(accountId)).toBe(true);
    expect(
      await desktop.windows.bindLandingAccount(
        windowId,
        accountId,
        admission.admissionId,
      ),
    ).toBe(true);
    signal.throwIfAborted();
    const snapshot = preload.firstSnapshot();
    const writeId = admission.writeAdmissionId ?? admission.admissionId;
    expect(snapshot.landingAdmissionId).toBe(writeId);
    if (preferenceOwner !== token)
      throw new Error("Preference window replaced before projection");
    projectionOwner = token;
    // One bridge carries the drafts and answers the window's flush barrier,
    // as the windows bridge provider installs it.
    setLandingDraftDesktopProjectionBridge(projection);
    setActiveDesktopPerWindowProjectionBridge(projection);
    applyLandingDraftDesktopProjection(snapshot);
    preload.onSnapshot((next) => {
      if (projectionOwner === token) applyLandingDraftDesktopProjection(next);
    });
    projection.setLandingAdmission(writeId);
    return {
      document: preload.document,
      desktop,
      sends: preload.landingSends,
      preferenceBridge,
      preferences,
      session,
      track: (work) => {
        // Observe a rejected producer immediately. Report the original failure on close.
        void work.catch(() => undefined);
        issued.push(work);
      },
      beforeClose: (release) => {
        releases.push(release);
      },
      close,
    };
  } catch (error) {
    await close(directory !== null);
    throw error;
  }
}
