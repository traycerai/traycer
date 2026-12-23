import { pendingRemovalWrite } from "./main-owns-retirement-signout.fixture";
import { describe, expect, it, vi } from "vitest";
import * as shared from "./main-owns-retirement.fixture";
import { RunnerHostInvoke } from "../../../../../desktop/src/ipc-contracts/ipc-channels";
import {
  createSigningKey,
  jwksResponse,
  userBearerClaims,
} from "../../../../../desktop/src/electron-main/auth/__tests__/jws-fixture";

describe("main owns retirement: sign-out lifecycle", () => {
  shared.setupMainRetirementSuite();

  it.each(["none", "prepare", "finalize"] as const)(
    "publishes only the remaining bearer after cancellation with WAL fault at %s",
    async (fault) => {
      const key = createSigningKey("landed-rollback", "bearer");
      const token = key.sign(
        userBearerClaims("user-1", Date.now() + 60 * 60 * 1_000),
      );
      const pair = await shared.bootPair(null, null, null, {
        realWatcher: false,
      });
      shared.mutableHarness.restoreFetch();
      shared.mutableHarness.restoreFetch = shared.installMainBearerFetch(key);
      const mainIpc = shared.registerMainAuthIpc(pair, false);
      pair.file.gate.open = false;
      const save = (t: string) =>
        mainIpc.invoke(
          RunnerHostInvoke.authTokenStoreSignIn,
          { token: t, refreshToken: "dummy-refresh" },
          shared.ACCOUNT_A,
        );
      try {
        await expect(save("prior-bearer")).resolves.toBe("saved");
        await expect(save(token)).resolves.toBe("saved");
        if (fault !== "none") {
          pendingRemovalWrite.hold = (path, data) => {
            if (
              path.includes(".meta.json.") &&
              typeof data === "string" &&
              data.includes('"pending": null') === (fault === "finalize")
            ) {
              throw Object.assign(new Error("blocked WAL write"), {
                code: "EACCES",
              });
            }
          };
        }
        const cancel = mainIpc.invoke(
          RunnerHostInvoke.authTokenStoreCancelPendingSignIn,
          "user-1",
          token,
        );
        if (fault !== "none")
          await expect(cancel).rejects.toThrow("did not land");
        else await expect(cancel).resolves.toMatchObject({ kind: "kept" });
        pendingRemovalWrite.hold = null;
        const pendingRemains = fault === "prepare";
        const remaining = pendingRemains ? token : "prior-bearer";
        expect((await pair.file.store.get())?.token === remaining).toBe(true);
        await expect(
          mainIpc.invoke(
            RunnerHostInvoke.authSessionSet,
            shared.signedInSnapshot(token, shared.PROFILE_A),
          ),
        ).resolves.toMatchObject({
          outcome: pendingRemains ? "accepted" : "superseded",
        });
        expect(pair.session.get().token === token).toBe(pendingRemains);
      } finally {
        pendingRemovalWrite.hold = null;
        mainIpc.dispose();
      }
    },
    shared.TEST_TIMEOUT_MS,
  );

  it(
    "3d. cancelling B restores the latest displaced A refresh pair",
    async () => {
      const pair = await shared.bootOnA();
      const dispose = shared.registerDesktopStateRemovalIpc(pair);
      const disposeAuthInvoke = shared.registerAuthTokenStoreInvokes(pair);
      pair.file.gate.open = false;
      pair.bus.holdTokens.add("account-b-token");
      try {
        await pair.file.store.signIn(
          { token: "account-a2-token", refreshToken: "account-a2-refresh" },
          shared.ACCOUNT_A,
        );
        await shared.beginSignIn(pair.first, pair.host, "account-b-token");
        await shared.waitUntilHeld(pair.bus, pair.first, "account-b-token");

        await pair.first.service.signOut();
        pair.bus.releaseHolds();
        await shared.waitInflight(pair.bus);

        expect(await pair.file.store.get()).toMatchObject({
          token: "account-a2-token",
          refreshToken: "account-a2-refresh",
          user: shared.ACCOUNT_A,
        });
        expect(await shared.credentialsUser(pair.file.environment)).toBe(
          "user-1",
        );
        expect(pair.session.get().token).not.toBe("account-a-token");
      } finally {
        pair.bus.releaseHolds();
        disposeAuthInvoke();
        dispose();
      }
    },
    shared.TEST_TIMEOUT_MS,
  );

  it(
    "3e. cancel restore to B fences a sibling A verification before its reply",
    async () => {
      const signingKey = createSigningKey("account-scope-fixture", "bearer");
      const accountAToken = signingKey.sign(
        userBearerClaims("user-1", Date.now() + 60 * 60 * 1_000),
      );
      let jwksRequests = 0;
      const jwksReply = Promise.withResolvers<Response>();
      shared.mutableHarness.restoreFetch();
      shared.mutableHarness.restoreFetch = shared.installFetch(
        (input, init) => {
          if (shared.requestUrl(input) === "http://localhost:5005/api/jwks") {
            jwksRequests += 1;
            return jwksReply.promise;
          }
          return Promise.resolve(
            shared.profileResponse(
              shared.userIdForAuthorization(shared.authorizationOf(init)),
            ),
          );
        },
      );

      const pair = await shared.bootOnB();
      const bProjection = shared.signedInSnapshot(
        "account-b-token",
        shared.PROFILE_B,
      );
      const bGeneration = pair.session.beginCredentialSet(bProjection);
      if (!pair.session.setVerified(bProjection, bGeneration)) {
        throw new Error("main did not accept the committed B fixture");
      }
      const disposeRemoval = shared.registerDesktopStateRemovalIpc(pair);
      const mainIpc = shared.registerMainAuthIpc(pair, false);
      const cancelStarted = Promise.withResolvers<void>();
      const restoreCommitted =
        Promise.withResolvers<shared.AccountCredentialDeletion>();
      const releaseCancelReply = Promise.withResolvers<void>();
      const cancelPending = pair.host.tokenStore.cancelPendingSignIn?.bind(
        pair.host.tokenStore,
      );
      if (cancelPending === undefined) {
        throw new Error("the token store has no pending-sign-in cancel path");
      }
      pair.file.gate.open = false;
      const restoreFile = pair.file.store.cancelPendingSignIn.bind(
        pair.file.store,
      );
      const releaseRestore = Promise.withResolvers<void>();
      pair.file.store.cancelPendingSignIn = async (accountId, pendingToken) => {
        cancelStarted.resolve();
        await releaseRestore.promise;
        const result = await restoreFile(accountId, pendingToken);
        restoreCommitted.resolve(result);
        return result;
      };
      pair.host.tokenStore.cancelPendingSignIn = async (
        accountId,
        pendingToken,
      ) => {
        const result = await cancelPending(accountId, pendingToken);
        await releaseCancelReply.promise;
        return result;
      };

      let pendingSignOut: Promise<boolean> | null = null;
      let siblingSet: Promise<unknown> | null = null;
      try {
        await shared.beginSignIn(pair.first, pair.host, accountAToken);
        await vi.waitFor(() => {
          expect(jwksRequests).toBeGreaterThan(0);
        });

        pendingSignOut = pair.first.service.signOut();
        void pendingSignOut.catch(() => false);
        await cancelStarted.promise;

        const startedSiblingSet = pair.bus
          .api()
          .set(shared.signedInSnapshot(accountAToken, shared.PROFILE_A));
        siblingSet = startedSiblingSet;
        void startedSiblingSet.catch(() => undefined);
        expect(pair.bus.sets.at(-1)?.token).toBe(accountAToken);
        releaseRestore.resolve();
        await expect(restoreCommitted.promise).resolves.toMatchObject({
          kind: "kept",
          credentials: {
            token: "account-b-token",
            refreshToken: "account-b-token-refresh",
            user: shared.ACCOUNT_B,
          },
        });
        expect(await pair.file.store.get()).toMatchObject({
          token: "account-b-token",
          refreshToken: "account-b-token-refresh",
          user: shared.ACCOUNT_B,
        });

        jwksReply.resolve(jwksResponse([signingKey.publicJwk]));
        await expect(startedSiblingSet).resolves.toMatchObject({
          outcome: "superseded",
        });
        await shared.waitInflight(pair.bus);
        await vi.waitFor(() => {
          expect(pair.session.get().token).toBe("account-b-token");
          expect(shared.windowFace(pair.first).userId).toBe("user-2");
          expect(shared.windowFace(pair.second).userId).toBe("user-2");
        });
        releaseCancelReply.resolve();
        await expect(pendingSignOut).resolves.toBe(false);

        expect(await pair.file.store.get()).toMatchObject({
          token: "account-b-token",
          refreshToken: "account-b-token-refresh",
          user: shared.ACCOUNT_B,
        });
        expect(pair.session.get().token).toBe("account-b-token");
        expect(shared.browserPrincipal(pair.session)).toBe("user-2");
        expect(shared.trayUserId(pair.session)).toBe("user-2");
        expect(shared.windowFace(pair.first).userId).toBe("user-2");
        expect(shared.windowFace(pair.second).userId).toBe("user-2");
        expect(
          await shared.readDirectorySurface(pair.main.directory, "user-1"),
        ).toEqual(shared.surfacePick("saved-a"));
        expect(
          await shared.readDirectorySurface(pair.main.directory, "user-2"),
        ).toEqual(shared.surfacePick("saved-b"));
      } finally {
        jwksReply.resolve(jwksResponse([signingKey.publicJwk]));
        releaseRestore.resolve();
        releaseCancelReply.resolve();
        try {
          await Promise.allSettled([siblingSet, pendingSignOut]);
          await shared.waitInflight(pair.bus);
        } finally {
          mainIpc.dispose();
          disposeRemoval();
        }
      }
    },
    shared.TEST_TIMEOUT_MS,
  );
});
