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
        restoreLocal: async (input: DesktopLocalAuthSessionExpected) => {
          restored.push(input.userId);
          return restoreLocal(input);
        },
      },
    );
    await vi.waitFor(() => {
      expect(mainReads).toBe(1);
    });
    // Startup waits for main's answer: nothing of B left the new window.
    expect(restored).toEqual([]);
    expect(pair.bus.sets.slice(sets)).toEqual([]);
    mainRead.resolve();
    const joiner = await opening;
    try {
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
