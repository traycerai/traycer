import { act } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import type {
  DesktopLocalAuthSessionExpected,
  DesktopLocalAuthSessionRestoreResult,
} from "@/lib/windows/types";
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

  it("an open window follows main's local restore of an outside switch to B, and A's data stays", async () => {
    const pair = await shared.bootOnA();
    const mainIpc = shared.registerMainAuthIpc(pair, false);
    pair.file.gate.open = false;
    const validate = pair.host.validateAuthTokenIdentity.bind(pair.host);
    pair.host.validateAuthTokenIdentity = (token) =>
      token === "account-b-token"
        ? Promise.resolve({ kind: "network-error" })
        : validate(token);
    try {
      await pair.file.store.signIn(
        { token: "account-b-token", refreshToken: "account-b-refresh" },
        shared.ACCOUNT_B,
      );
      await act(async () => {
        expect(
          await mainIpc.restoreLocal({
            userId: "user-2",
            token: "account-b-token",
          }),
        ).toBe("restored");
      });

      await vi.waitFor(() => {
        for (const window of [pair.first, pair.second]) {
          expect(shared.windowFace(window)).toEqual({
            status: "unverified",
            userId: "user-2",
          });
          expect(
            window.surface.useSurfaceHostSelectionStore.getState().selections
              .surface,
          ).toBe("saved-b");
        }
      });
      expect(await shared.accountPresent(pair.main, "user-1")).toBe(true);
      expect(await shared.credentialsUser(pair.file.environment)).toBe(
        "user-2",
      );
    } finally {
      mainIpc.dispose();
    }
  });
});
