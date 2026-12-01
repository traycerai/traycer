import { act } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import type {
  DesktopLocalAuthSessionExpected,
  DesktopLocalAuthSessionRestoreResult,
} from "@/lib/windows/types";
import { DesktopAuthSession } from "../../../../../desktop/src/electron-main/auth/desktop-auth-session";
import { registerLocalAuthSessionRestore } from "../../../../../desktop/src/electron-main/ipc/local-auth-session";
import { RunnerHostInvoke } from "../../../../../desktop/src/ipc-contracts/ipc-channels";
import { DesktopStateTestMain } from "@/lib/persist/__tests__/desktop-state-test-bridge";
import * as shared from "./main-owns-retirement.fixture";

describe("main owns retirement: desktop local restore", () => {
  shared.setupMainRetirementSuite();

  it("keeps B's saved placement pending when restore is superseded before admission delivery", async () => {
    const pair = await shared.bootPair(
      "account-b-token",
      shared.ACCOUNT_B,
      shared.PROFILE_B,
      { realWatcher: false },
    );
    const mainIpc = shared.registerMainAuthIpc(pair, false);
    const validate = vi
      .spyOn(pair.host, "validateAuthTokenIdentity")
      .mockResolvedValue({ kind: "network-error" });
    const bridge = pair.main.openWindow("window-3");
    const release = Promise.withResolvers<void>();
    const readAdmission = bridge.admission.bind(bridge);
    bridge.admission = () => release.promise.then(readAdmission);
    const reply = Promise.withResolvers<DesktopLocalAuthSessionRestoreResult>();
    const joiner = await shared.openWindow(pair.host, bridge, {
      ...pair.bus.api(),
      restoreLocal: async (input: DesktopLocalAuthSessionExpected) => {
        const result = await mainIpc.restoreLocal(input);
        reply.resolve(result);
        return result;
      },
    });
    try {
      const storage = await import("@/lib/persist/preference-storage");
      await act(async () => {
        expect(await reply.promise).toBe("superseded");
      });
      expect(shared.windowFace(joiner).userId).toBe("user-2");
      expect(storage.accountPlacementReady("user-2")).toBe(false);

      release.resolve();
      await vi.waitFor(
        () => {
          expect(storage.accountPlacementReady("user-2")).toBe(true);
          expect(
            joiner.surface.useSurfaceHostSelectionStore.getState().selections
              .surface,
          ).toBe("saved-b");
        },
        { timeout: 350 },
      );
    } finally {
      release.resolve();
      joiner.unmount();
      validate.mockRestore();
      mainIpc.dispose();
    }
  });

  it("a startup rejection withdraws a cached avatar for the retained file pair", async () => {
    const pair = await shared.bootPair(null, null, null, {
      realWatcher: false,
    });
    const mainIpc = shared.registerMainAuthIpc(pair, false);
    pair.file.gate.open = false;
    await pair.file.store.signIn(
      { token: "account-a-token", refreshToken: "account-a-refresh" },
      shared.ACCOUNT_A,
    );
    shared.seedProvisional(pair.host, "user-1");
    const verdict = Promise.withResolvers<void>();
    shared.mutableHarness.restoreFetch();
    shared.mutableHarness.restoreFetch = shared.installFetch((input) => {
      const url = shared.requestUrl(input);
      if (url === shared.VALIDATION_URL) {
        return verdict.promise.then(() => new Response("{}", { status: 401 }));
      }
      return Promise.resolve(new Response("{}", { status: 401 }));
    });
    const api = {
      ...pair.bus.api(),
      restoreLocal: (input: DesktopLocalAuthSessionExpected) =>
        mainIpc.restoreLocal(input),
    };
    const owner = await shared.openWindow(
      pair.host,
      pair.main.openWindow("window-3"),
      api,
    );
    let joiner: shared.OpenedWindow | null = null;
    try {
      await vi.waitFor(
        () =>
          expect(pair.session.get().profile?.provisionalAvatar).toBeDefined(),
        { timeout: 350 },
      );
      expect(
        owner.auth.showsAccountMenu(owner.auth.useAuthStore.getState()),
      ).toBe(true);

      verdict.resolve();
      await vi.waitFor(
        () => {
          expect(shared.windowFace(owner)).toEqual({
            status: "unverified",
            userId: "user-1",
          });
        },
        { timeout: 350 },
      );
      expect(
        owner.auth.showsAccountMenu(owner.auth.useAuthStore.getState()),
      ).toBe(false);
      expect(await pair.file.store.get()).toMatchObject({
        token: "account-a-token",
        refreshToken: "account-a-refresh",
      });

      shared.mutableHarness.restoreFetch();
      shared.mutableHarness.restoreFetch = shared.installFetch(() =>
        Promise.reject(new Error("offline")),
      );
      pair.host.secureStorageEntries.delete(shared.SNAPSHOT_KEY);
      joiner = await shared.openWindow(
        pair.host,
        pair.main.openWindow("window-4"),
        api,
      );
      expect(shared.windowFace(joiner)).toEqual({
        status: "unverified",
        userId: "user-1",
      });
      expect(
        joiner.auth.showsAccountMenu(joiner.auth.useAuthStore.getState()),
      ).toBe(false);
    } finally {
      verdict.resolve();
      joiner?.unmount();
      owner.unmount();
      mainIpc.dispose();
    }
  });

  it("switch during blocked verification: main publishes nothing until B verifies, then every window moves", async () => {
    const pair = await verifiedOnA();
    const published = mainPublications(pair);
    const authn = blockValidationOf(pair, "account-b-token");
    await pair.file.store.signIn(
      { token: "account-b-token", refreshToken: "account-b-refresh" },
      shared.ACCOUNT_B,
    );
    await vi.waitFor(() => {
      expect(authn.refused()).toBeGreaterThanOrEqual(2);
    });
    expect(published).toEqual([]);
    for (const window of [pair.first, pair.second]) {
      expect(shared.windowFace(window)).toEqual({
        status: "signed-in",
        userId: "user-1",
      });
    }

    authn.lift();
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
    expect(published).toEqual(["signed-in:user-2"]);
    expect(await shared.accountPresent(pair.main, "user-1")).toBe(true);
  });

  it("a window opened during the blocked verification shows A like the others, never B first, and moves with them", async () => {
    const pair = await verifiedOnA();
    const restoreLocal = mainLocalRestore(pair);
    const published = mainPublications(pair);
    const authn = blockValidationOf(pair, null);
    await pair.file.store.signIn(
      { token: "account-b-token", refreshToken: "account-b-refresh" },
      shared.ACCOUNT_B,
    );
    await vi.waitFor(() => {
      expect(authn.refused()).toBeGreaterThanOrEqual(2);
    });
    // B's cached session would otherwise paint before any validation.
    shared.seedProvisional(pair.host, "user-2");
    const mainRead = Promise.withResolvers<void>();
    let mainReads = 0;
    const restored: string[] = [];
    const sets = pair.bus.sets.length;
    const refused = authn.refused();
    const joiner = await shared.openWindow(
      pair.host,
      pair.main.openWindow("window-3"),
      {
        ...pair.bus.api(),
        get: async () => {
          mainReads += 1;
          await mainRead.promise;
          return pair.session.getProjection();
        },
        restoreLocal: async (input: DesktopLocalAuthSessionExpected) => {
          restored.push(input.userId);
          return restoreLocal(input);
        },
      },
    );
    try {
      // Startup and the bridge both wait on main, and the window's own check
      // of B could not reach authn.
      await vi.waitFor(() => {
        expect(mainReads).toBe(2);
        expect(authn.refused()).toBeGreaterThan(refused);
      });
      // Nothing of B shows in the new window or leaves it.
      expect(shared.windowFace(joiner).userId).toBeNull();
      expect(restored).toEqual([]);
      expect(pair.bus.sets.slice(sets)).toEqual([]);
      mainRead.resolve();
      await vi.waitFor(() => {
        expect(shared.windowFace(joiner)).toEqual({
          status: "unverified",
          userId: "user-1",
        });
      });
      expect(restored).not.toContain("user-2");
      expect(
        pair.bus.sets.slice(sets).map(({ profile }) => profile?.userId),
      ).not.toContain("user-2");
      expect(published).toEqual([]);
      for (const window of [pair.first, pair.second]) {
        expect(shared.windowFace(window)).toEqual({
          status: "signed-in",
          userId: "user-1",
        });
      }

      authn.lift();
      await vi.waitFor(
        () => {
          for (const window of [pair.first, pair.second, joiner]) {
            expect(shared.windowFace(window)).toEqual({
              status: "signed-in",
              userId: "user-2",
            });
          }
        },
        { timeout: 20_000 },
      );
      expect(published).toEqual(["signed-in:user-2"]);
    } finally {
      joiner.unmount();
    }
  });

  it("a window opened while main's signed-in session has lost its verification shows the file's account", async () => {
    const pair = await verifiedOnA();
    pair.session.revokeVerification("account-a-token");
    expect(pair.session.get()).toMatchObject({
      status: "signed-in",
      verified: false,
    });
    const authn = blockValidationOf(pair, null);
    await pair.file.store.signIn(
      { token: "account-b-token", refreshToken: "account-b-refresh" },
      shared.ACCOUNT_B,
    );
    const restoreLocal = mainLocalRestore(pair);
    const restoring = Promise.withResolvers<void>();
    const joiner = await shared.openWindow(
      pair.host,
      pair.main.openWindow("window-3"),
      {
        ...pair.bus.api(),
        restoreLocal: async (input: DesktopLocalAuthSessionExpected) => {
          await restoring.promise;
          return restoreLocal(input);
        },
      },
    );
    try {
      await vi.waitFor(() => {
        expect(authn.refused()).toBeGreaterThan(0);
        expect(shared.windowFace(joiner)).toEqual({
          status: "unverified",
          userId: "user-2",
        });
      });
    } finally {
      restoring.resolve();
      joiner.unmount();
    }
  });

  it("windows verified on A follow main's verified B when they cannot confirm B themselves", async () => {
    const pair = await verifiedOnA();
    const authn = blockValidationOf(pair, "account-b-token");
    await pair.file.store.signIn(
      { token: "account-b-token", refreshToken: "account-b-refresh" },
      shared.ACCOUNT_B,
    );
    const b = shared.signedInSnapshot("account-b-token", shared.PROFILE_B);
    await expect(pair.bus.api().set(b)).resolves.toMatchObject({
      outcome: "accepted",
    });
    expect(pair.session.get()).toMatchObject({
      verified: true,
      profile: { userId: "user-2" },
    });
    await vi.waitFor(() => {
      expect(authn.refused()).toBeGreaterThanOrEqual(2);
      for (const window of [pair.first, pair.second]) {
        expect(shared.windowFace(window)).toEqual({
          status: "unverified",
          userId: "user-2",
        });
      }
    });

    authn.lift();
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
  });

  it("a window validates its stored account while main's answer is still pending", async () => {
    const pair = await verifiedOnA();
    const cache = await import("@/lib/auth/provisional-session-snapshot");
    await cache.clearProvisionalSessionSnapshot(pair.host.secureStorage);
    const validate = vi.spyOn(pair.host, "validateAuthTokenIdentity");
    const mainRead = Promise.withResolvers<void>();
    let mainReads = 0;
    const opening = shared.openWindow(
      pair.host,
      pair.main.openWindow("window-3"),
      {
        ...pair.bus.api(),
        get: async () => {
          mainReads += 1;
          await mainRead.promise;
          return pair.session.getProjection();
        },
      },
    );
    await vi.waitFor(() => {
      expect(mainReads).toBeGreaterThan(0);
      expect(validate).toHaveBeenCalled();
    });
    mainRead.resolve();
    const joiner = await opening;
    try {
      expect(shared.windowFace(joiner)).toEqual({
        status: "signed-in",
        userId: "user-1",
      });
    } finally {
      joiner.unmount();
    }
  });

  it("a window whose first read of main failed shows no unverified account until main answers", async () => {
    const pair = await verifiedOnA();
    const authn = blockValidationOf(pair, null);
    await pair.file.store.signIn(
      { token: "account-b-token", refreshToken: "account-b-refresh" },
      shared.ACCOUNT_B,
    );
    await vi.waitFor(() => {
      expect(authn.refused()).toBeGreaterThanOrEqual(2);
    });
    const mainRead = Promise.withResolvers<void>();
    const restored: string[] = [];
    const restoreLocal = mainLocalRestore(pair);
    let mainReads = 0;
    const joiner = await shared.openWindow(
      pair.host,
      pair.main.openWindow("window-3"),
      {
        ...pair.bus.api(),
        get: async () => {
          mainReads += 1;
          if (mainReads === 1) throw new Error("main's session read failed");
          await mainRead.promise;
          return pair.session.getProjection();
        },
        restoreLocal: (input: DesktopLocalAuthSessionExpected) => {
          restored.push(input.userId);
          return restoreLocal(input);
        },
      },
    );
    try {
      expect(shared.windowFace(joiner).userId).toBeNull();
      mainRead.resolve();
      await vi.waitFor(() => {
        expect(shared.windowFace(joiner)).toEqual({
          status: "unverified",
          userId: "user-1",
        });
      });
      expect(restored).not.toContain("user-2");
    } finally {
      mainRead.resolve();
      joiner.unmount();
    }
  });

  it("a credentials change before main answers shows no other account in the new window", async () => {
    const pair = await verifiedOnA();
    const authn = blockValidationOf(pair, null);
    await pair.file.store.signIn(
      { token: "account-b-token", refreshToken: "account-b-refresh" },
      shared.ACCOUNT_B,
    );
    await vi.waitFor(() => {
      expect(authn.refused()).toBeGreaterThanOrEqual(2);
    });
    const requested = Promise.withResolvers<void>();
    const mainRead = Promise.withResolvers<void>();
    const opening = shared.openWindow(
      pair.host,
      pair.main.openWindow("window-3"),
      {
        ...pair.bus.api(),
        get: async () => {
          requested.resolve();
          await mainRead.promise;
          return pair.session.getProjection();
        },
      },
    );
    await requested.promise;
    const { useAuthStore } = await import("@/stores/auth/auth-store");
    const shown: (string | null)[] = [];
    const stop = useAuthStore.subscribe((state) => {
      shown.push(state.profile?.userId ?? null);
    });
    const refusedBefore = authn.refused();
    await pair.file.store.signIn(
      { token: "account-c-token", refreshToken: "account-c-refresh" },
      shared.ACCOUNT_C,
    );
    // The new window's reconcile tried C and could not verify it.
    await vi.waitFor(() => {
      expect(authn.refused()).toBeGreaterThan(refusedBefore + 2);
    });
    mainRead.resolve();
    const joiner = await opening;
    try {
      await vi.waitFor(() => {
        expect(shared.windowFace(joiner)).toEqual({
          status: "unverified",
          userId: "user-1",
        });
      });
      expect(shown).not.toContain("user-2");
      expect(shown).not.toContain("user-3");
    } finally {
      stop();
      joiner.unmount();
    }
  });

  it("a signed-in session main no longer verifies does not move a window off the file's account", async () => {
    const pair = await verifiedOnA();
    pair.session.revokeVerification("account-a-token");
    expect(pair.session.get()).toMatchObject({
      status: "signed-in",
      verified: false,
    });
    blockValidationOf(pair, "account-b-token");
    const checks: Promise<unknown>[] = [];
    const check = pair.host.validateAuthTokenIdentity.bind(pair.host);
    pair.host.validateAuthTokenIdentity = (token) => {
      const answer = check(token);
      checks.push(answer);
      return answer;
    };
    await pair.file.store.signIn(
      { token: "account-b-token", refreshToken: "account-b-refresh" },
      shared.ACCOUNT_B,
    );
    const restoring = Promise.withResolvers<void>();
    const restoreLocal = mainLocalRestore(pair);
    const restoreAsked = Promise.withResolvers<void>();
    const joiner = await shared.openWindow(
      pair.host,
      pair.main.openWindow("window-3"),
      {
        ...pair.bus.api(),
        restoreLocal: async (input: DesktopLocalAuthSessionExpected) => {
          restoreAsked.resolve();
          await restoring.promise;
          return restoreLocal(input);
        },
      },
    );
    try {
      await restoreAsked.promise;
      // Whatever checks the window started, A's included, have answered.
      await act(async () => {
        await Promise.all(checks);
      });
      expect(shared.windowFace(joiner)).toEqual({
        status: "unverified",
        userId: "user-2",
      });
    } finally {
      restoring.resolve();
      joiner.unmount();
    }
  });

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
    try {
      await vi.waitFor(() => {
        expect(mainReads).toBeGreaterThanOrEqual(3);
        expect(authn.refused()).toBeGreaterThan(0);
      });
      expect(shared.windowFace(joiner).userId).toBeNull();
      reachable = true;
      await vi.waitFor(
        () => {
          expect(shared.windowFace(joiner)).toEqual({
            status: "unverified",
            userId: "user-1",
          });
        },
        { timeout: 5_000 },
      );
    } finally {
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

/** Two windows signed in on A, which main holds verified. */
async function verifiedOnA(): Promise<shared.Pair> {
  const pair = await shared.bootPair(
    "account-a-token",
    shared.ACCOUNT_A,
    shared.PROFILE_A,
    { realWatcher: true },
  );
  await shared.waitInflight(pair.bus);
  const a = shared.signedInSnapshot("account-a-token", shared.PROFILE_A);
  expect(pair.session.setVerified(a, pair.session.beginCredentialSet(a))).toBe(
    true,
  );
  expect(pair.session.get().verified).toBe(true);
  return pair;
}

/** Main's local-restore handler, as a window's `restoreLocal` reaches it. */
function mainLocalRestore(
  pair: Pick<shared.Pair, "session" | "file">,
): (
  expected: DesktopLocalAuthSessionExpected,
) => Promise<DesktopLocalAuthSessionRestoreResult> {
  const handlers = new Map<
    string,
    (event: unknown, ...args: unknown[]) => unknown
  >();
  registerLocalAuthSessionRestore({
    authSession: pair.session,
    authTokenStore: pair.file.store,
    disposeFns: [],
    handleInvoke: (channel, handler) => {
      handlers.set(channel, handler);
    },
  });
  return async (expected) => {
    const handler = handlers.get(RunnerHostInvoke.authSessionRestoreLocal);
    if (handler === undefined) throw new Error("no local restore handler");
    const result = await handler({}, expected);
    if (
      result !== "restored" &&
      result !== "superseded" &&
      result !== "unavailable"
    )
      throw new Error("invalid local restore result");
    return result;
  };
}

/** Each session main commits, as `status:account`. */
function mainPublications(pair: shared.Pair): string[] {
  const published: string[] = [];
  pair.session.on("change", (snapshot) => {
    published.push(`${snapshot.status}:${snapshot.profile?.userId ?? "-"}`);
  });
  return published;
}

interface BlockedAuthn {
  /** Validations answered network-error so far. */
  refused(): number;
  lift(): void;
}

/** Authn cannot be reached for `token`, or for every token when `null`. */
function blockValidationOf(
  pair: Pick<shared.Pair, "host">,
  token: string | null,
): BlockedAuthn {
  const validate = pair.host.validateAuthTokenIdentity.bind(pair.host);
  let blocked = true;
  let refused = 0;
  pair.host.validateAuthTokenIdentity = (candidate) => {
    if (!blocked || (token !== null && candidate !== token))
      return validate(candidate);
    refused += 1;
    return Promise.resolve({ kind: "network-error" });
  };
  return {
    refused: () => refused,
    lift: () => {
      blocked = false;
    },
  };
}

/** Both windows and main on unverified A: authn was down at launch. */
async function offlineLaunchOnA(): Promise<
  shared.Pair & { readonly authn: BlockedAuthn }
> {
  const host = shared.makeHost();
  const authn = blockValidationOf({ host }, null);
  const file = await shared.bindFile(host, true);
  await host.tokenStore.signIn(
    { token: "account-a-token", refreshToken: "account-a-refresh" },
    shared.ACCOUNT_A,
  );
  const session = new DesktopAuthSession();
  const generation = session.beginSet();
  session.setLocal(
    {
      status: "unverified",
      token: "account-a-token",
      profile: shared.PROFILE_A,
      credentialVersion: 0,
    },
    generation,
  );
  const main = await DesktopStateTestMain.createWithSession(session);
  await shared.seedDistinct(main, "user-1", "saved-a");
  await shared.seedDistinct(main, "user-2", "saved-b");
  const bus = shared.createBus(session);
  const restoreLocal = mainLocalRestore({ session, file });
  const windowSession = { ...bus.api(), restoreLocal };
  const secondBridge = main.openWindow("window-2");
  const first = await shared.openWindow(host, main.bridge, windowSession);
  const second = await shared.openWindow(host, secondBridge, windowSession);
  const pair: shared.Pair = { host, main, session, bus, first, second, file };
  shared.pairs.push(pair);
  await vi.waitFor(() => {
    for (const window of [first, second]) {
      expect(shared.windowFace(window)).toEqual({
        status: "unverified",
        userId: "user-1",
      });
    }
  });
  return { ...pair, authn };
}
