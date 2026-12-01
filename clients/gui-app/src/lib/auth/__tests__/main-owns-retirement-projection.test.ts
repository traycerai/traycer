import { describe, expect, it, vi } from "vitest";
import * as shared from "./main-owns-retirement.fixture";
import { worktreeIntentStagingKey } from "@/lib/persist";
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

  it(
    "7a. undoing A fences its held inbound validation in a window with no bearer",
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
      const mainIpc = shared.registerMainAuthIpc(pair, false);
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

        await expect(
          mainIpc.invoke(RunnerHostInvoke.authTokenStoreDeleteIfToken, token),
        ).resolves.toBe("deleted");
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
