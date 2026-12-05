import { act } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import type {
  DesktopLocalAuthSessionExpected,
  DesktopLocalAuthSessionRestoreResult,
} from "@/lib/windows/types";
import * as shared from "./main-owns-retirement.fixture";

import {
  blockValidationOf,
  mainLocalRestore,
  mainPublications,
  verifiedOnA,
} from "./main-owns-retirement-local-restore.fixture";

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
});
