import { awaitTestEvent } from "@/__tests__/await-test-event";
import { act } from "@testing-library/react";
import { describe, expect, it, onTestFinished, vi } from "vitest";
import { DesktopAuthSession } from "../../../../../desktop/src/electron-main/auth/desktop-auth-session";
import { DesktopStateTestMain } from "@/lib/persist/__tests__/desktop-state-test-bridge";
import * as shared from "./main-owns-retirement.fixture";

import {
  blockValidationOf,
  mainLocalRestore,
  offlineLaunchOnA,
  verifiedOnA,
} from "./main-owns-retirement-local-restore.fixture";

describe("main owns retirement: desktop local restore", () => {
  shared.setupMainRetirementSuite();

  it("a late startup answer from main does not undo a newer session main published", async () => {
    const pair = await verifiedOnA();
    const stale = pair.session.getProjection();
    const authn = blockValidationOf(pair, null);
    const startupRead = Promise.withResolvers<void>();
    let mainReads = 0;
    const joiner = await shared.openWindow(
      pair.host,
      pair.main.openWindow("window-3"),
      {
        ...pair.bus.api(),
        get: async () => {
          mainReads += 1;
          if (mainReads === 1) {
            await startupRead.promise;
            return stale;
          }
          return pair.session.getProjection();
        },
      },
    );
    try {
      await pair.file.store.signIn(
        { token: "account-b-token", refreshToken: "account-b-refresh" },
        shared.ACCOUNT_B,
      );
      const b = shared.signedInSnapshot("account-b-token", shared.PROFILE_B);
      await expect(pair.bus.api().set(b)).resolves.toMatchObject({
        outcome: "accepted",
      });
      await vi.waitFor(() => {
        expect(shared.windowFace(joiner).userId).toBe("user-2");
      });

      // Main's answer from before B arrives last.
      startupRead.resolve();
      await act(async () => {
        await startupRead.promise;
      });
      const refused = authn.refused();
      await pair.file.store.signIn(
        { token: "account-b2-token", refreshToken: "account-b2-refresh" },
        shared.ACCOUNT_B,
      );
      await vi.waitFor(() => {
        expect(authn.refused()).toBeGreaterThan(refused + 2);
      });
      expect(shared.windowFace(joiner).userId).toBe("user-2");
    } finally {
      startupRead.resolve();
      joiner.unmount();
    }
  });

  it("a window whose first read failed shows the file's account once a main that holds nothing answers", async () => {
    const host = shared.makeHost();
    blockValidationOf({ host }, null);
    const file = await shared.bindFile(host, true);
    await host.tokenStore.signIn(
      { token: "account-a-token", refreshToken: "account-a-refresh" },
      shared.ACCOUNT_A,
    );
    const session = new DesktopAuthSession();
    expect(session.getProjection().established).toBe(false);
    const main = await DesktopStateTestMain.createWithSession(session);
    const bus = shared.createBus(session);
    let mainReads = 0;
    const window = await shared.openWindow(host, main.bridge, {
      ...bus.api(),
      // Only the bridge's own read, the second, reaches main.
      get: () => {
        mainReads += 1;
        if (mainReads !== 2)
          return Promise.reject(new Error("main's session read failed"));
        return Promise.resolve(session.getProjection());
      },
      restoreLocal: mainLocalRestore({ file, session }),
    });
    try {
      await vi.waitFor(() => {
        expect(shared.windowFace(window)).toEqual({
          status: "unverified",
          userId: "user-1",
        });
        expect(session.get()).toMatchObject({
          status: "unverified",
          profile: { userId: "user-1" },
        });
      });
    } finally {
      window.unmount();
      await main.close();
    }
  });

  it("a window keeps rereading main while every read fails, then shows main's account", async () => {
    const pair = await verifiedOnA();
    const authn = blockValidationOf(pair, null);
    await pair.file.store.signIn(
      { token: "account-b-token", refreshToken: "account-b-refresh" },
      shared.ACCOUNT_B,
    );
    let reachable = false;
    let mainReads = 0;
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    onTestFinished(() => {
      vi.useRealTimers();
    });
    const joiner = await shared.openWindow(
      pair.host,
      pair.main.openWindow("window-3"),
      {
        ...pair.bus.api(),
        get: () => {
          mainReads += 1;
          if (!reachable)
            return Promise.reject(new Error("main is not answering"));
          return Promise.resolve(pair.session.getProjection());
        },
      },
    );
    const restored = Promise.withResolvers<void>();
    const stop = joiner.auth.useAuthStore.subscribe((state) => {
      if (state.status === "unverified" && state.profile?.userId === "user-1") {
        restored.resolve();
      }
    });
    try {
      await awaitTestEvent(
        authn.firstRefusal,
        "the local restore validation did not receive the simulated refusal",
      );
      await act(() => vi.advanceTimersByTimeAsync(1_500));
      expect(mainReads).toBeGreaterThanOrEqual(3);
      expect(authn.refused()).toBeGreaterThan(0);
      expect(shared.windowFace(joiner).userId).toBeNull();

      reachable = true;
      await act(() => vi.advanceTimersByTimeAsync(2_000));
      await awaitTestEvent(
        restored.promise,
        "the window did not adopt main’s restored account after the retry",
      );
      expect(shared.windowFace(joiner)).toEqual({
        status: "unverified",
        userId: "user-1",
      });
    } finally {
      stop();
      joiner.unmount();
    }
  });

  it("main ending the credential a window holds back never shows it", async () => {
    const pair = await verifiedOnA();
    const authn = blockValidationOf(pair, null);
    const mainRead = Promise.withResolvers<void>();
    const joiner = await shared.openWindow(
      pair.host,
      pair.main.openWindow("window-3"),
      {
        ...pair.bus.api(),
        get: async () => {
          await mainRead.promise;
          return pair.session.getProjection();
        },
      },
    );
    const shown: (string | null)[] = [];
    const stop = joiner.auth.useAuthStore.subscribe((state) => {
      shown.push(state.profile?.userId ?? null);
    });
    try {
      await vi.waitFor(() => {
        expect(authn.refused()).toBeGreaterThan(0);
      });
      expect(shared.windowFace(joiner).userId).toBeNull();
      expect(
        pair.session.recordCredentialEnd({
          accountId: "user-1",
          token: "account-a-token",
          committedToken: "account-a-token",
          retired: true,
        }),
      ).toBe(true);
      await act(async () => {
        await Promise.resolve();
      });
      expect(shared.windowFace(joiner).userId).toBeNull();
      expect(shown).not.toContain("user-1");
    } finally {
      stop();
      mainRead.resolve();
      joiner.unmount();
    }
  });

  it("main withdrawing B's verification while windows validate B keeps them on their account", async () => {
    const pair = await offlineLaunchOnA();
    pair.authn.lift();
    const validate = pair.host.validateAuthTokenIdentity.bind(pair.host);
    const checked = Promise.withResolvers<void>();
    let bChecks = 0;
    pair.host.validateAuthTokenIdentity = async (token) => {
      if (token !== "account-b-token") return { kind: "network-error" };
      bChecks += 1;
      await checked.promise;
      return validate(token);
    };
    try {
      const b = shared.signedInSnapshot("account-b-token", shared.PROFILE_B);
      await expect(pair.bus.api().set(b)).resolves.toMatchObject({
        outcome: "accepted",
      });
      await vi.waitFor(() => {
        expect(bChecks).toBeGreaterThanOrEqual(2);
      });
      pair.session.revokeVerification("account-b-token");
      expect(pair.session.get().verified).toBe(false);
      checked.resolve();
      await act(async () => {
        await checked.promise;
      });
      for (const window of [pair.first, pair.second]) {
        expect(shared.windowFace(window)).toEqual({
          status: "unverified",
          userId: "user-1",
        });
      }
    } finally {
      checked.resolve();
    }
  });

  it("with no verified session in main, an outside switch moves every window to the file's account, then to it verified", async () => {
    const pair = await offlineLaunchOnA();
    await pair.file.store.signIn(
      { token: "account-b-token", refreshToken: "account-b-refresh" },
      shared.ACCOUNT_B,
    );
    await vi.waitFor(() => {
      expect(pair.session.get()).toMatchObject({
        status: "unverified",
        profile: { userId: "user-2" },
      });
      for (const window of [pair.first, pair.second]) {
        expect(shared.windowFace(window)).toEqual({
          status: "unverified",
          userId: "user-2",
        });
      }
    });

    pair.authn.lift();
    await vi.waitFor(
      () => {
        for (const window of [pair.first, pair.second]) {
          expect(shared.windowFace(window)).toEqual({
            status: "signed-in",
            userId: "user-2",
          });
        }
      },
      { timeout: 20_000 },
    );
    expect(await shared.accountPresent(pair.main, "user-1")).toBe(true);
  });
});
