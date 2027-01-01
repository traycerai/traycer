import type { DesktopLocalAuthSessionExpected } from "@/lib/windows/types";
import { describe, expect, it, vi } from "vitest";
import * as shared from "./main-owns-retirement.fixture";
import { RunnerHostInvoke } from "../../../../../desktop/src/ipc-contracts/ipc-channels";

describe("main owns retirement: cross-window projection", () => {
  shared.setupMainRetirementSuite();

  it(
    "5. a late B validation cannot replace C after the file adopts C",
    async () => {
      const observed = await shared.lateBValidationCannotReplaceC();
      expect(observed.fileUserId).toBe("user-3");
      expect(observed.sessionToken).toBe("account-c-token");
      expect(observed.firstUserId).toBe("user-3");
      expect(observed.secondUserId).toBe("user-3");
      expect(observed.principal).toBe("user-3");
    },
    shared.TEST_TIMEOUT_MS,
  );

  it(
    "5c. a rotate-first B reconciliation cannot replace C",
    async () => {
      const observed = await shared.rotateFirstBValidationCannotReplaceC();
      expect(observed.fileUserId).toBe("user-3");
      expect(observed.sessionToken).toBe("account-c-token");
      expect(observed.firstUserId).toBe("user-3");
      expect(observed.secondUserId).toBe("user-3");
      expect(observed.principal).toBe("user-3");
    },
    shared.TEST_TIMEOUT_MS,
  );

  it(
    "5b. a failed B validation keeps A signed in and retries the stored B pair",
    async () => {
      const observed = await shared.failedBValidationRetriesFromStore();
      expect(observed.firstUserId).toBe("user-2");
      expect(observed.secondUserId).toBe("user-2");
      expect(observed.sessionToken).toBe("account-b-token");
      expect(observed.fileUserId).toBe("user-2");
    },
    shared.TEST_TIMEOUT_MS,
  );

  it(
    "6. a late window adopts main's committed session after its local read fails",
    async () => {
      const pair = await shared.lateJoinerReadsMainSessionAfterEio();
      expect(shared.windowFace(pair.first)).toEqual({
        status: "signed-in",
        userId: "user-1",
      });
      expect(shared.windowFace(pair.second)).toEqual({
        status: "signed-in",
        userId: "user-1",
      });
      expect(pair.session.get().token).toBe("account-a-token");
    },
    shared.TEST_TIMEOUT_MS,
  );

  it(
    "6b. a held main get cannot replace a newer auth-session change",
    async () => {
      const pair = await shared.lateHeldBridgeGetCannotOverwriteNewerSession();
      expect(shared.windowFace(pair.first)).toEqual({
        status: "signed-in",
        userId: "user-2",
      });
      expect(shared.windowFace(pair.second)).toEqual({
        status: "signed-in",
        userId: "user-2",
      });
      expect(pair.session.get().token).toBe("account-b-token");
    },
    shared.TEST_TIMEOUT_MS,
  );

  it.each(["cancel", "owner closes"])(
    "replays a held-validation joiner's live attempt until %s",
    async (end) => {
      const pair = await shared.bootPair(
        "account-a-token",
        shared.ACCOUNT_A,
        shared.PROFILE_A,
        {
          realWatcher: false,
        },
      );
      const mainIpc = shared.registerMainAuthIpc(pair, true);
      shared.mutableHarness.restoreFetch();
      shared.mutableHarness.restoreFetch = shared.installDeviceFlowFetch();
      const started = await mainIpc.invoke(RunnerHostInvoke.deviceFlowStart);
      const attemptId = shared.objectField(started, "attemptId");
      if (typeof attemptId !== "string") throw new Error("No device attempt");
      const pending = Promise.withResolvers<void>();
      const validateNormally = pair.host.validateAuthTokenIdentity.bind(
        pair.host,
      );
      const validate = vi
        .spyOn(pair.host, "validateAuthTokenIdentity")
        .mockImplementation((token, signal) =>
          pending.promise.then(() => validateNormally(token, signal)),
        );
      const get = vi
        .spyOn(pair.host.tokenStore, "get")
        .mockRejectedValueOnce(new Error("credentials temporarily unreadable"));
      const joiner = await shared.openWindow(
        pair.host,
        pair.main.openWindow("window-3"),
        pair.bus.api(),
      );
      try {
        await vi.waitFor(
          () => {
            expect(validate).toHaveBeenCalled();
            expect(shared.windowFace(joiner).status).toBe("signing-in");
          },
          { timeout: 350 },
        );
        pending.resolve();
        await vi.waitFor(
          () =>
            expect(joiner.service.getCurrentSessionSnapshot().token).toBe(
              "account-a-token",
            ),
          { timeout: 350 },
        );
        expect(shared.windowFace(joiner).status).toBe("signing-in");
        expect(pair.session.getProjection().attempt?.attemptId).toBe(attemptId);

        if (end === "cancel") {
          await mainIpc.invoke(RunnerHostInvoke.deviceFlowCancel, attemptId);
        } else {
          mainIpc.destroyOwner();
        }
        expect(pair.session.getProjection().attempt).toBeNull();
        expect(shared.windowFace(joiner)).toEqual({
          status: "signed-in",
          userId: "user-1",
        });
        expect(shared.windowFace(pair.first).status).toBe("signed-in");
      } finally {
        pending.resolve();
        get.mockRestore();
        validate.mockRestore();
        joiner.unmount();
        mainIpc.dispose();
      }
    },
  );

  it.each([true, false])(
    "restores the joined window’s committed offline presentation after an attempt, cached startup %s",
    async (cached) => {
      const pair = await shared.bootPair(null, null, null, {
        realWatcher: false,
      });
      const mainIpc = shared.registerMainAuthIpc(pair, true);
      const validate = vi
        .spyOn(pair.host, "validateAuthTokenIdentity")
        .mockResolvedValue({ kind: "network-error" });
      pair.file.gate.open = false;
      await pair.file.store.signIn(
        { token: "account-a-token", refreshToken: "account-a-refresh" },
        shared.ACCOUNT_A,
      );
      if (cached) shared.seedProvisional(pair.host, "user-1");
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
          () => expect(pair.session.get().profile?.userId).toBe("user-1"),
          { timeout: 350 },
        );
        shared.mutableHarness.restoreFetch();
        shared.mutableHarness.restoreFetch = shared.installDeviceFlowFetch();
        const started = await mainIpc.invoke(RunnerHostInvoke.deviceFlowStart);
        const attemptId = shared.objectField(started, "attemptId");
        if (typeof attemptId !== "string") throw new Error("No device attempt");
        pair.host.secureStorageEntries.delete(shared.SNAPSHOT_KEY);
        joiner = await shared.openWindow(
          pair.host,
          pair.main.openWindow("window-4"),
          api,
        );
        expect(shared.windowFace(joiner).status).toBe("signing-in");
        if (cached) mainIpc.destroyOwner();
        else await mainIpc.invoke(RunnerHostInvoke.deviceFlowCancel, attemptId);

        const ownerState = owner.auth.useAuthStore.getState();
        const joinerState = joiner.auth.useAuthStore.getState();
        expect(ownerState.profile?.userId).toBe("user-1");
        expect(joinerState.profile?.userId).toBe("user-1");
        expect(owner.auth.showsAccountMenu(ownerState)).toBe(cached);
        expect(joiner.auth.showsAccountMenu(joinerState)).toBe(cached);
        expect(joiner.auth.useAuthStore.getState().status).toBe("unverified");
        expect(joiner.auth.useAuthStore.getState().profile).toMatchObject(
          cached ? { displayCachedAvatar: true } : { userId: "user-1" },
        );
        if (!cached)
          expect(
            joiner.auth.useAuthStore.getState().profile,
          ).not.toHaveProperty("displayCachedAvatar");
      } finally {
        joiner?.unmount();
        owner.unmount();
        validate.mockRestore();
        mainIpc.dispose();
      }
    },
  );
});
