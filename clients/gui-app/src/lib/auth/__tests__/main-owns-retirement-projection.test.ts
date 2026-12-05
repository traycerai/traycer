import type { DesktopLocalAuthSessionExpected } from "@/lib/windows/types";
import { describe, expect, it, vi } from "vitest";
import { unlink } from "node:fs/promises";
import * as shared from "./main-owns-retirement.fixture";
import { worktreeIntentStagingKey } from "@/lib/persist";
import { cliCredentialsPath } from "@traycer/protocol/config/paths";
import { RunnerHostInvoke } from "../../../../../desktop/src/ipc-contracts/ipc-channels";
import {
  createSigningKey,
  jwksResponse,
  userBearerClaims,
} from "../../../../../desktop/src/electron-main/auth/__tests__/jws-fixture";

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
        .mockImplementation((token) =>
          pending.promise.then(() => validateNormally(token)),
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

  it(
    "7a. signing out A fences its held inbound validation in a window with no bearer",
    async () => {
      const signingKey = createSigningKey("r7-receiver-undo-a", "bearer");
      const token = signingKey.sign(
        userBearerClaims("user-1", Date.now() + 60 * 60 * 1_000),
      );
      const heldResponse = Promise.withResolvers<Response>();
      const secondValidationStarted = Promise.withResolvers<void>();
      const pair = await shared.bootPair(null, null, null, {
        realWatcher: false,
      });
      const ingestW2 = pair.second.service.ingestProjectedSessionSnapshot.bind(
        pair.second.service,
      );
      const heldProjection = Promise.withResolvers<{
        readonly settled: Promise<void>;
      }>();
      const w2ProjectionSpy = vi
        .spyOn(pair.second.service, "ingestProjectedSessionSnapshot")
        .mockImplementation((snapshot) => {
          const pending = ingestW2(snapshot);
          if (snapshot.token === token)
            heldProjection.resolve({ settled: pending });
          return pending;
        });
      let profileRequests = 0;
      shared.mutableHarness.restoreFetch();
      shared.mutableHarness.restoreFetch = shared.installFetch(
        (input, init) => {
          const url = shared.requestUrl(input);
          if (url === "http://localhost:5005/api/jwks") {
            return Promise.resolve(jwksResponse([signingKey.publicJwk]));
          }
          if (
            url === shared.VALIDATION_URL &&
            shared.authorizationOf(init) === `Bearer ${token}`
          ) {
            profileRequests += 1;
            if (profileRequests === 2) {
              secondValidationStarted.resolve();
              return heldResponse.promise;
            }
          }
          return Promise.resolve(shared.profileResponse("user-1"));
        },
      );
      const disposeRemoval = shared.registerDesktopStateRemovalIpc(pair);
      const mainIpc = shared.registerMainAuthIpc(pair, false);
      pair.file.gate.open = false;
      try {
        await expect(
          mainIpc.invoke(
            RunnerHostInvoke.authTokenStoreSignIn,
            { token, refreshToken: "r7-a-refresh" },
            shared.ACCOUNT_A,
          ),
        ).resolves.toBe("saved");
        await expect(
          mainIpc.invoke(
            RunnerHostInvoke.authSessionSet,
            shared.signedInSnapshot(token, shared.PROFILE_A),
          ),
        ).resolves.toMatchObject({ outcome: "accepted" });

        await secondValidationStarted.promise;
        const w2Adoption = await heldProjection.promise;
        await vi.waitFor(() => {
          expect(pair.first.service.getCurrentSessionSnapshot().token).toBe(
            token,
          );
          expect(
            pair.second.service.getCurrentSessionSnapshot().token,
          ).toBeNull();
        });

        await expect(pair.first.service.signOut()).resolves.toBe(true);
        await vi.waitFor(() => {
          expect(pair.session.get().status).toBe("signed-out");
        });
        expect(await pair.file.store.get()).toBeNull();

        heldResponse.resolve(shared.profileResponse("user-1"));
        await w2Adoption.settled;
        expect(
          pair.second.service.getCurrentSessionSnapshot().token,
        ).toBeNull();
        expect(shared.windowFace(pair.second).status).toBe("signed-out");
      } finally {
        heldResponse.resolve(shared.profileResponse("user-1"));
        w2ProjectionSpy.mockRestore();
        mainIpc.dispose();
        disposeRemoval();
      }
    },
    shared.TEST_TIMEOUT_MS,
  );

  it(
    "7b. a held A2 projection cannot replace W2's A1 after registered sign-out",
    async () => {
      const signingKey = createSigningKey("r7-receiver-signout-a2", "bearer");
      const a2 = signingKey.sign(
        userBearerClaims("user-1", Date.now() + 60 * 60 * 1_000),
      );
      const heldResponse = Promise.withResolvers<Response>();
      const secondValidationStarted = Promise.withResolvers<void>();
      const pair = await shared.bootPair(
        "account-a1-token",
        shared.ACCOUNT_A,
        shared.PROFILE_A,
        { realWatcher: false },
      );
      const ingestW2 = pair.second.service.ingestProjectedSessionSnapshot.bind(
        pair.second.service,
      );
      const heldProjection = Promise.withResolvers<{
        readonly settled: Promise<void>;
      }>();
      const terminalDelivery = Promise.withResolvers<{
        readonly settled: Promise<void>;
      }>();
      const w2ProjectionSpy = vi
        .spyOn(pair.second.service, "ingestProjectedSessionSnapshot")
        .mockImplementation((snapshot) => {
          const pending = ingestW2(snapshot);
          if (snapshot.token === a2)
            heldProjection.resolve({ settled: pending });
          if (
            snapshot.status === "signed-out" &&
            snapshot.credentialEnd?.token === a2
          ) {
            terminalDelivery.resolve({ settled: pending });
          }
          return pending;
        });
      let a2ProfileRequests = 0;
      shared.mutableHarness.restoreFetch();
      shared.mutableHarness.restoreFetch = shared.installFetch(
        (input, init) => {
          const url = shared.requestUrl(input);
          if (url === "http://localhost:5005/api/jwks") {
            return Promise.resolve(jwksResponse([signingKey.publicJwk]));
          }
          if (
            url === shared.VALIDATION_URL &&
            shared.authorizationOf(init) === `Bearer ${a2}`
          ) {
            a2ProfileRequests += 1;
            if (a2ProfileRequests === 2) {
              secondValidationStarted.resolve();
              return heldResponse.promise;
            }
          }
          return Promise.resolve(shared.profileResponse("user-1"));
        },
      );
      const disposeRemoval = shared.registerDesktopStateRemovalIpc(pair);
      const mainIpc = shared.registerMainAuthIpc(pair, false);
      pair.file.gate.open = false;
      try {
        await expect(
          mainIpc.invoke(
            RunnerHostInvoke.authTokenStoreSignIn,
            { token: a2, refreshToken: "r7-a2-refresh" },
            shared.ACCOUNT_A,
          ),
        ).resolves.toBe("saved");
        await expect(
          mainIpc.invoke(
            RunnerHostInvoke.authSessionSet,
            shared.signedInSnapshot(a2, shared.PROFILE_A),
          ),
        ).resolves.toMatchObject({ outcome: "accepted" });

        await secondValidationStarted.promise;
        const w2A2Adoption = await heldProjection.promise;
        await vi.waitFor(() => {
          expect(pair.session.get().token).toBe(a2);
          expect(pair.first.service.getCurrentSessionSnapshot().token).toBe(a2);
          expect(pair.second.service.getCurrentSessionSnapshot().token).toBe(
            "account-a1-token",
          );
        });
        expect(await pair.file.store.get()).toMatchObject({
          token: a2,
          refreshToken: "r7-a2-refresh",
          user: shared.ACCOUNT_A,
        });

        await expect(pair.first.service.signOut()).resolves.toBe(true);
        await vi.waitFor(() => {
          expect(pair.session.get().status).toBe("signed-out");
        });
        expect(await pair.file.store.get()).toBeNull();
        const deliveredEnd = await terminalDelivery.promise;
        await deliveredEnd.settled;
        expect(
          pair.second.service.getCurrentSessionSnapshot().token,
        ).toBeNull();
        expect(shared.windowFace(pair.second).status).toBe("signed-out");

        heldResponse.resolve(shared.profileResponse("user-1"));
        await w2A2Adoption.settled;
        expect(
          pair.second.service.getCurrentSessionSnapshot().token,
        ).toBeNull();
        expect(shared.windowFace(pair.second)).toEqual({
          status: "signed-out",
          userId: null,
        });
      } finally {
        heldResponse.resolve(shared.profileResponse("user-1"));
        w2ProjectionSpy.mockRestore();
        mainIpc.dispose();
        disposeRemoval();
      }
    },
    shared.TEST_TIMEOUT_MS,
  );

  it(
    "8. both windows adopt B when delayed A retirement interrupts file reconciliation",
    async () => {
      const hold: shared.WriteHold = { left: 0, held: 0, release: null };
      const signingKey = createSigningKey("round-eight-watcher-race", "bearer");
      const expiresAt = Date.now() + 60 * 60 * 1_000;
      const tokenA = signingKey.sign(userBearerClaims("user-1", expiresAt));
      const tokenB = signingKey.sign(userBearerClaims("user-2", expiresAt));
      const heldBResponses = [
        Promise.withResolvers<Response>(),
        Promise.withResolvers<Response>(),
      ];
      const releaseB = (): void => {
        for (const response of heldBResponses) {
          response.resolve(shared.profileResponse("user-2"));
        }
      };
      const bothBValidationsStarted = Promise.withResolvers<void>();
      const pair = await shared.bootPair(null, null, null, {
        realWatcher: true,
        serviceFs: shared.holdingFs(hold),
      });
      const mainIpc = shared.registerMainAuthIpc(pair, false);
      const disposeRemoval = shared.registerDesktopStateRemovalIpc(pair);
      const retirement = vi.spyOn(pair.main.service, "retireAccount");
      const delivered = new Map<boolean, number>();
      let blockingWrite: Promise<void> | null = null;
      let bRequests = 0;
      try {
        shared.mutableHarness.restoreFetch();
        shared.mutableHarness.restoreFetch = shared.installFetch(
          (input, init) => {
            const url = shared.requestUrl(input);
            if (url === "http://localhost:5005/api/jwks") {
              return Promise.resolve(jwksResponse([signingKey.publicJwk]));
            }
            const isB = shared.authorizationOf(init) === `Bearer ${tokenB}`;
            if (
              isB &&
              url === shared.VALIDATION_URL &&
              bRequests < heldBResponses.length
            ) {
              const held = heldBResponses[bRequests++];
              if (bRequests === heldBResponses.length) {
                bothBValidationsStarted.resolve();
              }
              return held.promise;
            }
            return Promise.resolve(
              shared.profileResponse(isB ? "user-2" : "user-1"),
            );
          },
        );

        pair.file.gate.open = false;
        const savedA = shared.nextCredentialStoreChange(pair.file.store);
        await expect(
          mainIpc.invoke(
            RunnerHostInvoke.authTokenStoreSignIn,
            { token: tokenA, refreshToken: "round-eight-a-refresh" },
            shared.ACCOUNT_A,
          ),
        ).resolves.toBe("saved");
        await expect(savedA).resolves.toMatchObject({
          present: true,
          userId: "user-1",
        });
        await expect(
          mainIpc.invoke(
            RunnerHostInvoke.authSessionSet,
            shared.signedInSnapshot(tokenA, shared.PROFILE_A),
          ),
        ).resolves.toMatchObject({ outcome: "accepted" });
        await vi.waitFor(() => {
          expect(pair.first.service.getCurrentSessionSnapshot().token).toBe(
            tokenA,
          );
          expect(pair.second.service.getCurrentSessionSnapshot().token).toBe(
            tokenA,
          );
          expect(shared.browserPrincipal(pair.session)).toBe("user-1");
        });

        // Deliver each half of the sequence to every renderer once, even if
        // the OS reports duplicate events for the same file change.
        pair.file.gate.acceptNotice = (change) => {
          const revision = delivered.get(change.present);
          if (revision !== undefined) return revision === change.revision;
          delivered.set(change.present, change.revision);
          return true;
        };
        pair.file.gate.open = true;
        hold.left = 1;
        await pair.main.service.setItem({
          requestId: "round-eight-block-retirement-lane",
          id: { key: shared.SURFACE, accountId: "user-1" },
          value: shared.surfacePick("held-a-write"),
        });
        blockingWrite = pair.main.service.flush();
        await vi.waitFor(() => expect(hold.held).toBe(1));

        const removed = shared.nextCredentialStoreChange(pair.file.store);
        await unlink(cliCredentialsPath(pair.file.environment));
        await expect(removed).resolves.toMatchObject({
          present: false,
          userId: null,
        });
        expect(retirement).toHaveBeenCalledOnce();
        expect(pair.session.get().token).toBeNull();

        const external = await shared.openFileStore(
          pair.file.environment,
          false,
        );
        const replacement = shared.nextCredentialStoreChange(pair.file.store);
        await expect(
          external.signIn(
            { token: tokenB, refreshToken: "round-eight-b-refresh" },
            shared.ACCOUNT_B,
          ),
        ).resolves.toBe("saved");
        await expect(replacement).resolves.toMatchObject({
          present: true,
          userId: "user-2",
        });
        await bothBValidationsStarted.promise;
        expect([...delivered.values()]).toEqual([
          (await removed).revision,
          (await replacement).revision,
        ]);
        pair.file.gate.open = false;

        shared.releaseHold(hold);
        await blockingWrite;
        await pair.main.flush();
        expect(pair.session.getProjection()).toMatchObject({
          status: "signed-out",
          credentialEnd: { accountId: "user-1", token: tokenA, retired: true },
        });
        expect(shared.windowFace(pair.first).status).toBe("signed-out");
        expect(shared.windowFace(pair.second).status).toBe("signed-out");
        releaseB();

        await vi.waitFor(
          () => {
            expect(pair.first.service.getCurrentSessionSnapshot().token).toBe(
              tokenB,
            );
            expect(pair.second.service.getCurrentSessionSnapshot().token).toBe(
              tokenB,
            );
            expect(pair.session.get().token).toBe(tokenB);
            expect(shared.browserPrincipal(pair.session)).toBe("user-2");
          },
          { timeout: 5_000 },
        );
        expect(await shared.credentialsUser(pair.file.environment)).toBe(
          "user-2",
        );
        expect(await shared.accountPresent(pair.main, "user-1")).toBe(false);
        expect(await shared.accountPresent(pair.main, "user-2")).toBe(true);
      } finally {
        if (hold.held > 0) shared.releaseHold(hold);
        releaseB();
        await blockingWrite?.catch(() => undefined);
        retirement.mockRestore();
        mainIpc.dispose();
        disposeRemoval();
      }
    },
    shared.TEST_TIMEOUT_MS,
  );

  it(
    "4c. each outside removal retires the current A or B session",
    async () => {
      for (const next of [
        { token: "account-a2-token", accountId: "user-1" },
        { token: "account-b-token", accountId: "user-2" },
      ]) {
        const pair = await shared.bootPair(
          "account-a-token",
          shared.ACCOUNT_A,
          shared.PROFILE_A,
          { realWatcher: true },
        );
        const dispose = shared.registerDesktopStateRemovalIpc(pair);
        pair.file.gate.open = false;
        try {
          await shared.removeOutside(pair);
          await shared.signInAs(pair.first, pair.host, next.token);
          await vi.waitFor(async () => {
            expect(await shared.credentialsUser(pair.file.environment)).toBe(
              next.accountId,
            );
          });
          shared.stage(next.accountId, "staged-before-outside-delete");
          await shared.removeOutside(pair);

          expect(pair.session.get().status).toBe("signed-out");
          expect(shared.browserPrincipal(pair.session)).toBeNull();
          expect(
            await shared.credentialsUser(pair.file.environment),
          ).toBeNull();
          expect(await shared.accountPresent(pair.main, "user-1")).toBe(false);
          expect(await shared.accountPresent(pair.main, "user-2")).toBe(
            next.accountId === "user-1",
          );
          expect(
            localStorage.getItem(worktreeIntentStagingKey(next.accountId)),
          ).toBeNull();
        } finally {
          dispose();
        }
      }
    },
    shared.TEST_TIMEOUT_MS,
  );
});
