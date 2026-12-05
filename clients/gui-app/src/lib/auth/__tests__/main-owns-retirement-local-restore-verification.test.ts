import { act } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import type { DesktopLocalAuthSessionExpected } from "@/lib/windows/types";
import * as shared from "./main-owns-retirement.fixture";

import {
  blockValidationOf,
  mainLocalRestore,
  verifiedOnA,
} from "./main-owns-retirement-local-restore.fixture";

describe("main owns retirement: desktop local restore", () => {
  shared.setupMainRetirementSuite();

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
});
