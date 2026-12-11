import { pendingRemovalWrite } from "./main-owns-retirement-signout.fixture";
import { describe, expect, it, vi } from "vitest";
import * as shared from "./main-owns-retirement.fixture";
import { RunnerHostInvoke } from "../../../../../desktop/src/ipc-contracts/ipc-channels";
import {
  createSigningKey,
  userBearerClaims,
} from "../../../../../desktop/src/electron-main/auth/__tests__/jws-fixture";

describe("main owns retirement: sign-out lifecycle", () => {
  shared.setupMainRetirementSuite();

  it(
    "3. cancels a first device credential without retiring its preferences",
    async () => {
      const pair = await shared.bootPair(null, null, null, {
        realWatcher: false,
      });
      const dispose = shared.registerDesktopStateRemovalIpc(pair);
      const disposeAuthInvoke = shared.registerAuthTokenStoreInvokes(pair);
      pair.bus.holdTokens.add("first-a-token");
      try {
        await shared.beginSignIn(pair.first, pair.host, "first-a-token");
        await shared.waitUntilHeld(pair.bus, pair.first, "first-a-token");
        expect(pair.session.get().status).toBe("signed-out");
        expect(await shared.credentialsUser(pair.file.environment)).toBe(
          "user-1",
        );

        expect(await pair.first.service.signOut()).toBe(true);
        expect(await shared.credentialsUser(pair.file.environment)).toBeNull();
        pair.bus.releaseHolds();
        await shared.waitInflight(pair.bus);

        expect(pair.session.get().status).toBe("signed-out");
        expect(pair.session.get().token).toBeNull();
        expect(shared.windowFace(pair.first).status).toBe("signed-out");
        expect(shared.windowFace(pair.second).status).toBe("signed-out");
        expect(await shared.accountPresent(pair.main, "user-1")).toBe(true);
        expect(
          (await pair.file.store.readAccountRetirements()).receipts,
        ).toEqual([]);
      } finally {
        pair.bus.releaseHolds();
        disposeAuthInvoke();
        dispose();
      }
    },
    shared.TEST_TIMEOUT_MS,
  );

  it(
    "3b. cancelling a pending B sign-in does not restore displaced A over C",
    async () => {
      const pair = await shared.bootOnA();
      const disposeAuthInvoke = shared.registerAuthTokenStoreInvokes(pair);
      pair.bus.holdTokens.add("account-b-token");
      try {
        await shared.beginSignIn(pair.first, pair.host, "account-b-token");
        await shared.waitUntilHeld(pair.bus, pair.first, "account-b-token");
        await pair.file.store.signIn(
          { token: "account-c-token", refreshToken: "account-c-refresh" },
          shared.ACCOUNT_C,
        );

        await pair.first.service.signOut();
        pair.bus.releaseHolds();
        await shared.waitInflight(pair.bus);
        expect(await pair.file.store.get()).toMatchObject({
          token: "account-c-token",
          refreshToken: "account-c-refresh",
          user: shared.ACCOUNT_C,
        });
        expect(pair.session.get().token).toBe("account-c-token");
      } finally {
        pair.bus.releaseHolds();
        disposeAuthInvoke();
      }
    },
    shared.TEST_TIMEOUT_MS,
  );

  it(
    "3c. cancelling pending A1 keeps the current same-account A2 pair",
    async () => {
      const pair = await shared.bootOnA();
      const dispose = shared.registerDesktopStateRemovalIpc(pair);
      const disposeAuthInvoke = shared.registerAuthTokenStoreInvokes(pair);
      pair.file.gate.open = false;
      pair.bus.holdTokens.add("account-a1-token");
      try {
        await shared.beginSignIn(pair.first, pair.host, "account-a1-token");
        await shared.waitUntilHeld(pair.bus, pair.first, "account-a1-token");
        expect(await shared.credentialsUser(pair.file.environment)).toBe(
          "user-1",
        );

        await pair.file.store.signIn(
          { token: "account-a2-token", refreshToken: "account-a2-refresh" },
          shared.ACCOUNT_A,
        );
        expect(await pair.file.store.get()).toMatchObject({
          token: "account-a2-token",
          refreshToken: "account-a2-refresh",
          user: shared.ACCOUNT_A,
        });

        await expect(pair.first.service.signOut()).resolves.toBe(false);
        pair.bus.releaseHolds();
        await shared.waitInflight(pair.bus);
        expect(await pair.file.store.get()).toMatchObject({
          token: "account-a2-token",
          refreshToken: "account-a2-refresh",
          user: shared.ACCOUNT_A,
        });
        expect(await shared.accountPresent(pair.main, "user-1")).toBe(true);
        expect(await shared.accountPresent(pair.main, "user-2")).toBe(true);
      } finally {
        pair.bus.releaseHolds();
        disposeAuthInvoke();
        dispose();
      }
    },
    shared.TEST_TIMEOUT_MS,
  );

  it.each(["the same store", "another store"] as const)(
    "a set that starts after pending A1 cancellation cannot restore the principal after %s saves A2",
    async (writer) => {
      const key = createSigningKey("cancelled-pending-a1", "bearer");
      const a1 = key.sign(
        userBearerClaims("user-1", Date.now() + 60 * 60 * 1_000),
      );
      const pair = await shared.bootPair(null, null, null, {
        realWatcher: false,
      });
      shared.mutableHarness.restoreFetch();
      shared.mutableHarness.restoreFetch = shared.installMainBearerFetch(key);
      const disposeRemoval = shared.registerDesktopStateRemovalIpc(pair);
      const mainIpc = shared.registerMainAuthIpc(pair, false);
      pair.file.gate.open = false;
      try {
        await expect(
          mainIpc.invoke(
            RunnerHostInvoke.authTokenStoreSignIn,
            { token: a1, refreshToken: "pending-a1-refresh" },
            shared.ACCOUNT_A,
          ),
        ).resolves.toBe("saved");

        const replacement =
          writer === "the same store"
            ? pair.file.store
            : await shared.openFileStore(pair.file.environment, false);
        const a2 = {
          token: "account-a2-token",
          refreshToken: "account-a2-refresh",
        };
        await expect(replacement.signIn(a2, shared.ACCOUNT_A)).resolves.toBe(
          "saved",
        );
        await expect(
          mainIpc.invoke(
            RunnerHostInvoke.authTokenStoreCancelPendingSignIn,
            "user-1",
            a1,
          ),
        ).resolves.toMatchObject({ kind: "kept", credentials: a2 });
        await pair.main.flush();
        expect(await pair.file.store.get()).toMatchObject(a2);

        await expect(
          mainIpc.invoke(
            RunnerHostInvoke.authSessionSet,
            shared.signedInSnapshot(a1, shared.PROFILE_A),
          ),
        ).resolves.toEqual({ outcome: "superseded" });
        expect(shared.browserPrincipal(pair.session)).toBeNull();
        expect(await shared.accountPresent(pair.main, "user-1")).toBe(true);
        expect(await shared.accountPresent(pair.main, "user-2")).toBe(true);
      } finally {
        mainIpc.dispose();
        disposeRemoval();
      }
    },
    shared.TEST_TIMEOUT_MS,
  );

  it(
    "a stale cancel keeps a credential already accepted by main",
    async () => {
      const key = createSigningKey("accepted-pending", "bearer");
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
      try {
        await expect(
          mainIpc.invoke(
            RunnerHostInvoke.authTokenStoreSignIn,
            { token, refreshToken: "accepted-refresh" },
            shared.ACCOUNT_A,
          ),
        ).resolves.toBe("saved");
        await expect(
          mainIpc.invoke(
            RunnerHostInvoke.authSessionSet,
            shared.signedInSnapshot(token, shared.PROFILE_A),
          ),
        ).resolves.toMatchObject({ outcome: "accepted" });

        await expect(
          mainIpc.invoke(
            RunnerHostInvoke.authTokenStoreCancelPendingSignIn,
            "user-1",
            token,
          ),
        ).resolves.toMatchObject({ kind: "kept", credentials: { token } });
        expect(pair.session.get().token).toBe(token);
        expect(await pair.file.store.get()).toMatchObject({ token });
      } finally {
        mainIpc.dispose();
      }
    },
    shared.TEST_TIMEOUT_MS,
  );

  it(
    "a superseded renderer save keeps the bearer another window adopted",
    async () => {
      const key = createSigningKey("accepted-pending", "bearer");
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
      const saved = Promise.withResolvers<void>();
      const releaseSave = Promise.withResolvers<void>();
      const undone = Promise.withResolvers<unknown>();
      const signIn = vi
        .spyOn(pair.host.tokenStore, "signIn")
        .mockImplementation(async (tokens, identity) => {
          const result = await mainIpc.invoke(
            RunnerHostInvoke.authTokenStoreSignIn,
            tokens,
            identity,
          );
          if (result !== "saved") throw new Error("expected a durable sign-in");
          saved.resolve();
          await releaseSave.promise;
          return "saved";
        });
      const undo = vi
        .spyOn(pair.host.tokenStore, "deleteIfToken")
        .mockImplementation(async (expectedToken) => {
          const result = await mainIpc.invoke(
            RunnerHostInvoke.authTokenStoreDeleteIfToken,
            expectedToken,
          );
          if (result !== "deleted" && result !== "kept")
            throw new Error("unexpected undo outcome");
          undone.resolve(result);
          return result;
        });
      try {
        await shared.beginSignIn(pair.first, pair.host, token);
        await saved.promise;
        await pair.first.service.signIn();
        await expect(
          mainIpc.invoke(
            RunnerHostInvoke.authSessionSet,
            shared.signedInSnapshot(token, shared.PROFILE_A),
          ),
        ).resolves.toMatchObject({ outcome: "accepted" });
        releaseSave.resolve();
        const outcome = await undone.promise;
        expect((await pair.file.store.get())?.token === token).toBe(true);
        expect(pair.session.get().token === token).toBe(true);
        expect(outcome).toBe("kept");
      } finally {
        releaseSave.resolve();
        signIn.mockRestore();
        undo.mockRestore();
        mainIpc.dispose();
      }
    },
    shared.TEST_TIMEOUT_MS,
  );

  it.each([
    ["cancel", "before removal"],
    ["undo", "before removal"],
    ["cancel", "while removal writes"],
    ["undo", "while removal writes"],
  ] as const)(
    "a pending %s respects main adoption %s",
    async (kind, order) => {
      const key = createSigningKey("pending-removal", "bearer");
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
      const entered = Promise.withResolvers<void>();
      const release = Promise.withResolvers<void>();
      const verified = Promise.withResolvers<void>();
      const reconcile = pair.file.store.reconcileAccountRetirements.bind(
        pair.file.store,
      );
      const observeVerification = vi
        .spyOn(pair.file.store, "reconcileAccountRetirements")
        .mockImplementation(async () => {
          await reconcile();
          verified.resolve();
        });
      let removal: Promise<unknown> | undefined;
      let adoption: Promise<unknown> | undefined;
      try {
        await expect(
          mainIpc.invoke(
            RunnerHostInvoke.authTokenStoreSignIn,
            { token, refreshToken: "pending-refresh" },
            shared.ACCOUNT_A,
          ),
        ).resolves.toBe("saved");
        const adopt = () =>
          mainIpc.invoke(
            RunnerHostInvoke.authSessionSet,
            shared.signedInSnapshot(token, shared.PROFILE_A),
          );
        const remove = () =>
          kind === "undo"
            ? mainIpc.invoke(
                RunnerHostInvoke.authTokenStoreDeleteIfToken,
                token,
              )
            : mainIpc.invoke(
                RunnerHostInvoke.authTokenStoreCancelPendingSignIn,
                "user-1",
                token,
              );
        if (order === "while removal writes") {
          const marker = kind === "undo" ? ".quarantine.json." : ".meta.json.";
          pendingRemovalWrite.hold = async (path) => {
            if (!path.includes(marker)) return;
            pendingRemovalWrite.hold = null;
            entered.resolve();
            await release.promise;
          };
          removal = remove();
          await entered.promise;
          adoption = adopt();
          await verified.promise;
          release.resolve();
        } else {
          adoption = adopt();
          await expect(adoption).resolves.toMatchObject({
            outcome: "accepted",
          });
          removal = remove();
        }
        await removal;
        if (order === "before removal") {
          expect((await pair.file.store.get())?.token === token).toBe(true);
          expect(pair.session.get().token === token).toBe(true);
        } else {
          await expect(adoption).resolves.toEqual({ outcome: "superseded" });
          expect(await pair.file.store.get()).toBeNull();
          expect(pair.session.get().token).toBeNull();
        }
      } finally {
        pendingRemovalWrite.hold = null;
        release.resolve();
        await removal?.catch(() => undefined);
        await adoption?.catch(() => undefined);
        observeVerification.mockRestore();
        mainIpc.dispose();
      }
    },
    shared.TEST_TIMEOUT_MS,
  );
});
