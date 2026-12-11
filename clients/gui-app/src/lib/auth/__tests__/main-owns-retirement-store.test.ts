import { describe, expect, it, vi } from "vitest";
import * as shared from "./main-owns-retirement.fixture";
import { unlinkSync, writeFileSync } from "node:fs";
import { unlink } from "node:fs/promises";
import { cliCredentialsPath } from "@traycer/protocol/config/paths";
import { RunnerHostInvoke } from "../../../../../desktop/src/ipc-contracts/ipc-channels";
import {
  createSigningKey,
  jwksResponse,
  userBearerClaims,
} from "../../../../../desktop/src/electron-main/auth/__tests__/jws-fixture";
import { credentialAccountHash } from "@traycer/protocol/config/credentials-wal";
import type { StagingCutoffs } from "@traycer-clients/shared/preference-field-edits";
import {
  nodeDesktopStateFs,
  type DesktopStateFs,
} from "../../../../../desktop/src/electron-main/desktop-state/desktop-state-service";

describe("main owns retirement: store ownership", () => {
  shared.setupMainRetirementSuite();

  it(
    "1. a held A set then a sign-out of B retires B, and a sign-out of A leaves B's file",
    async () => {
      await shared.heldSetSignOutOfB();
      await shared.signOutOfAWhileFileHoldsB();
    },
    shared.TEST_TIMEOUT_MS,
  );

  it(
    "1b. main retires A after the last renderer closes before delete reply",
    async () => {
      const pair = await shared.bootOnA();
      const dispose = shared.registerDesktopStateRemovalIpc(pair);
      const disposeAuthInvoke = shared.registerAuthTokenStoreInvokes(pair);
      const deleteA = pair.host.tokenStore.deleteIfAccount.bind(
        pair.host.tokenStore,
      );
      const deleteReply = Promise.withResolvers<void>();
      const deleteCommitted =
        Promise.withResolvers<shared.AccountCredentialDeletion>();
      pair.host.tokenStore.deleteIfAccount = async (
        accountId,
        expectedToken,
      ) => {
        const result = await deleteA(accountId, expectedToken);
        deleteCommitted.resolve(result);
        await deleteReply.promise;
        return result;
      };
      let signOut: Promise<boolean> | null = null;
      try {
        pair.file.gate.open = false;
        pair.second.unmount();
        const pendingSignOut = pair.first.service.signOut();
        signOut = pendingSignOut;
        await expect(deleteCommitted.promise).resolves.toEqual({
          kind: "deleted",
          accountId: "user-1",
          token: "account-a-token",
          refreshToken: "account-a-token-refresh",
        });
        pair.first.unmount();

        await vi.waitFor(async () => {
          expect(pair.session.get().status).toBe("signed-out");
          expect(shared.browserPrincipal(pair.session)).toBeNull();
          expect(shared.trayUserId(pair.session)).toBeNull();
          expect(
            await shared.credentialsUser(pair.file.environment),
          ).toBeNull();
          expect(await shared.accountAbsent(pair.main, "user-1")).toBe(true);
        });
        expect(await shared.accountPresent(pair.main, "user-2")).toBe(true);
        deleteReply.resolve();
        await expect(pendingSignOut).resolves.toBe(false);
      } finally {
        deleteReply.resolve();
        if (signOut !== null) await signOut.catch(() => false);
        disposeAuthInvoke();
        dispose();
      }
    },
    shared.TEST_TIMEOUT_MS,
  );

  it(
    "1d. a delayed B end does not retire newly adopted A2 staging after A1 retirement",
    async () => {
      const hold: shared.WriteHold = { left: 0, held: 0, release: null };
      const pair = await shared.bootPair(
        "account-a-token",
        shared.ACCOUNT_A,
        shared.PROFILE_A,
        { realWatcher: false, serviceFs: shared.holdingFs(hold) },
      );
      const disposeRemoval = shared.registerDesktopStateRemovalIpc(pair);
      shared.stageMounted(pair.first, "/old-a1-stage");
      shared.stageMounted(pair.second, "/old-a1-stage");
      const signingKey = createSigningKey("round-six-delayed-a2", "bearer");
      const tokenA2 = signingKey.sign(
        userBearerClaims("user-1", Date.now() + 60 * 60 * 1_000),
      );
      const heldJwks = Promise.withResolvers<Response>();
      let jwksRequests = 0;
      let blockingWrite: Promise<unknown> | null = null;
      let mainIpc: shared.MainAuthIpc | null = null;
      try {
        await vi.waitFor(
          () => {
            expect(shared.mountedStaging(pair.first)).not.toBeNull();
            expect(shared.mountedStaging(pair.second)).not.toBeNull();
          },
          { timeout: 1_000 },
        );

        pair.file.gate.open = false;
        await pair.first.service.signOut();
        await vi.waitFor(
          async () => {
            expect(pair.session.get().status).toBe("signed-out");
            expect(await shared.accountAbsent(pair.main, "user-1")).toBe(true);
            expect(await shared.stagedOnDisk(pair.main, "user-1")).toBe("null");
            expect(shared.mountedStaging(pair.first)).toBeNull();
            expect(shared.mountedStaging(pair.second)).toBeNull();
          },
          { timeout: 1_000 },
        );

        await shared.signInAs(pair.second, pair.host, "account-b-token");
        await vi.waitFor(
          () => {
            expect(pair.session.get().token).toBe("account-b-token");
            expect(shared.windowFace(pair.first).userId).toBe("user-2");
            expect(shared.windowFace(pair.second).userId).toBe("user-2");
          },
          { timeout: 1_000 },
        );

        mainIpc = shared.registerMainAuthIpc(pair, false);
        hold.left = 1;
        await pair.main.service.setItem({
          requestId: "hold-before-delayed-b-end",
          id: { key: shared.SURFACE, accountId: "user-2" },
          value: shared.surfacePick("held-b-write"),
        });
        blockingWrite = pair.main.service.flush();
        await vi.waitFor(
          () => {
            expect(hold.held).toBe(1);
          },
          { timeout: 1_000 },
        );

        await expect(
          mainIpc.invoke(
            RunnerHostInvoke.authTokenStoreDeleteIfAccount,
            "user-2",
          ),
        ).resolves.toMatchObject({
          kind: "deleted",
          accountId: "user-2",
          token: "account-b-token",
        });
        expect(pair.session.get().token).toBeNull();

        shared.mutableHarness.restoreFetch();
        shared.mutableHarness.restoreFetch = shared.installFetch(
          (input, init) => {
            if (shared.requestUrl(input) === "http://localhost:5005/api/jwks") {
              jwksRequests += 1;
              return heldJwks.promise;
            }
            const authorization = shared.authorizationOf(init);
            const token = authorization?.startsWith("Bearer ")
              ? authorization.slice("Bearer ".length)
              : "";
            return Promise.resolve(
              shared.profileResponse(token === tokenA2 ? "user-1" : "user-2"),
            );
          },
        );
        await shared.signInAs(pair.first, pair.host, tokenA2);
        await vi.waitFor(
          () => {
            expect(jwksRequests).toBeGreaterThan(0);
            expect(pair.session.get().token).toBeNull();
            expect(shared.windowFace(pair.first).userId).toBe("user-1");
          },
          { timeout: 1_000 },
        );
        shared.stageMounted(pair.first, "/fresh-a2-stage");
        await vi.waitFor(
          () => {
            expect(shared.mountedStaging(pair.first)).not.toBeNull();
          },
          { timeout: 1_000 },
        );

        shared.releaseHold(hold);
        await blockingWrite;
        await pair.main.flush();
        await vi.waitFor(
          async () => {
            expect(pair.session.get().status).toBe("signed-out");
            expect(await shared.accountAbsent(pair.main, "user-2")).toBe(true);
          },
          { timeout: 1_000 },
        );
        expect(pair.session.getProjection().credentialEnd).toMatchObject({
          accountId: "user-2",
          token: "account-b-token",
          committedToken: "account-b-token",
          retired: true,
        });
        expect(shared.windowFace(pair.first)).toEqual({
          status: "signed-in",
          userId: "user-1",
        });
        expect(shared.windowFace(pair.second)).toEqual({
          status: "signed-out",
          userId: null,
        });
        expect(shared.mountedStaging(pair.first)).not.toBeNull();

        heldJwks.resolve(jwksResponse([signingKey.publicJwk]));
        await shared.waitInflight(pair.bus);
        await vi.waitFor(
          () => {
            expect(shared.windowFace(pair.first).userId).toBe("user-1");
            expect(shared.windowFace(pair.second).userId).toBe("user-1");
            expect(shared.mountedStaging(pair.first)).not.toBeNull();
            expect(shared.mountedStaging(pair.second)).not.toBeNull();
            expect(pair.session.get().token).toBe(tokenA2);
          },
          { timeout: 1_000 },
        );
        await vi.waitFor(async () => {
          const staged = await shared.stagedOnDisk(pair.main, "user-1");
          expect(staged).toContain("/fresh-a2-stage");
          expect(staged).not.toContain("/old-a1-stage");
        });
      } finally {
        if (hold.held > 0) shared.releaseHold(hold);
        heldJwks.resolve(jwksResponse([signingKey.publicJwk]));
        await blockingWrite?.catch(() => undefined);
        mainIpc?.dispose();
        disposeRemoval();
      }
    },
    shared.TEST_TIMEOUT_MS,
  );

  it(
    "1c. an empty-file rotate after B was observed leaves A's records intact",
    async () => {
      const pair = await shared.bootPair(
        "account-a-token",
        shared.ACCOUNT_A,
        shared.PROFILE_A,
        { realWatcher: true },
      );
      const dispose = shared.registerDesktopStateRemovalIpc(pair);
      const stagedA = shared.stage("user-1", "staged-a");
      pair.file.gate.open = false;
      try {
        const observedB = shared.nextCredentialChange(pair.file.store);
        await pair.file.store.signIn(
          { token: "account-b-token", refreshToken: "account-b-refresh" },
          shared.ACCOUNT_B,
        );
        await observedB;
        expect(await shared.credentialsUser(pair.file.environment)).toBe(
          "user-2",
        );
        expect(shared.windowFace(pair.first).userId).toBe("user-1");

        const observedRemoval = shared.nextCredentialChange(pair.file.store);
        await unlink(cliCredentialsPath(pair.file.environment));
        await observedRemoval;
        await vi.waitFor(async () => {
          expect(await shared.accountAbsent(pair.main, "user-2")).toBe(true);
        });

        shared.mutableHarness.restoreFetch();
        shared.mutableHarness.restoreFetch =
          shared.installRejectingFetch("account-a-token");
        const rotateCompleted = Promise.withResolvers<string>();
        const rotate = pair.host.tokenStore.rotate.bind(pair.host.tokenStore);
        pair.host.tokenStore.rotate = async (expected) => {
          const result = await rotate(expected);
          if (expected.token === "account-a-token") {
            rotateCompleted.resolve(result.outcome);
          }
          return result;
        };
        await pair.first.service.fetchAuthenticatedUser().catch(() => null);
        await expect(rotateCompleted.promise).resolves.toBe("deleted");
        await pair.main.flush();

        expect(await shared.accountPresent(pair.main, "user-1")).toBe(true);
        expect(
          await shared.readDirectorySurface(pair.main.directory, "user-1"),
        ).toEqual(shared.surfacePick("saved-a"));
        expect(localStorage.getItem(stagedA)).toBe("staged-a");
        expect(pair.session.get().token).toBe("account-a-token");
        expect(shared.browserPrincipal(pair.session)).toBe("user-1");
        expect(shared.trayUserId(pair.session)).toBe("user-1");
        expect(shared.windowFace(pair.first).userId).toBe("user-1");
        expect(shared.windowFace(pair.second).userId).toBe("user-1");
      } finally {
        dispose();
      }
    },
    shared.TEST_TIMEOUT_MS,
  );

  it(
    "preservation. deleteIfToken undo leaves A records and staging intact",
    async () => {
      const pair = await shared.bootPair(
        "account-a-token",
        shared.ACCOUNT_A,
        shared.PROFILE_A,
        { realWatcher: true },
      );
      const dispose = shared.registerDesktopStateRemovalIpc(pair);
      const stagedA = shared.stage("user-1", "staged-a");
      const savedA2 = shared.nextCredentialStoreChange(pair.file.store);
      const saveLanded = Promise.withResolvers<void>();
      const releaseSave = Promise.withResolvers<void>();
      const undoCompleted = Promise.withResolvers<"deleted" | "kept">();
      const signIn = pair.host.tokenStore.signIn.bind(pair.host.tokenStore);
      const deleteIfToken = pair.host.tokenStore.deleteIfToken.bind(
        pair.host.tokenStore,
      );
      pair.host.tokenStore.signIn = async (tokens, identity) => {
        const result = await signIn(tokens, identity);
        if (tokens.token === "superseded-a2-token") {
          saveLanded.resolve();
          await releaseSave.promise;
        }
        return result;
      };
      pair.host.tokenStore.deleteIfToken = async (token) => {
        const result = await deleteIfToken(token);
        if (token === "superseded-a2-token") undoCompleted.resolve(result);
        return result;
      };
      try {
        await shared.beginSignIn(pair.first, pair.host, "superseded-a2-token");
        await saveLanded.promise;
        await expect(savedA2).resolves.toMatchObject({
          present: true,
          userId: "user-1",
        });
        pair.host.deviceFlow.nextAuthorization = null;
        await pair.first.service.signIn();
        const absentA2 = shared.nextCredentialStoreChange(pair.file.store);

        releaseSave.resolve();
        await expect(undoCompleted.promise).resolves.toBe("deleted");
        await expect(absentA2).resolves.toMatchObject({ present: false });
        await pair.main.flush();

        expect(await shared.accountPresent(pair.main, "user-1")).toBe(true);
        expect(
          await shared.readDirectorySurface(pair.main.directory, "user-1"),
        ).toEqual(shared.surfacePick("saved-a"));
        expect(localStorage.getItem(stagedA)).toBe("staged-a");
        expect(await shared.credentialsUser(pair.file.environment)).toBeNull();
      } finally {
        releaseSave.resolve();
        dispose();
      }
    },
    shared.TEST_TIMEOUT_MS,
  );

  it(
    "preservation. a coalesced CLI logout and A re-entry do not retire A",
    async () => {
      const pair = await shared.bootPair(
        "account-a-token",
        shared.ACCOUNT_A,
        shared.PROFILE_A,
        { realWatcher: true },
      );
      const dispose = shared.registerDesktopStateRemovalIpc(pair);
      const stagedA = shared.stage("user-1", "staged-a");
      try {
        const saved = await pair.file.store.get();
        if (saved === null) throw new Error("A credentials were not saved");
        const changed = shared.nextCredentialStoreChange(pair.file.store);
        const credentialPath = cliCredentialsPath(pair.file.environment);
        unlinkSync(credentialPath);
        writeFileSync(
          credentialPath,
          JSON.stringify({
            ...saved,
            token: "account-a2-token",
            refreshToken: "account-a2-refresh",
            savedAt: new Date().toISOString(),
          }),
          { encoding: "utf8" },
        );
        await expect(changed).resolves.toMatchObject({
          present: true,
          userId: "user-1",
        });
        await vi.waitFor(() => {
          expect(pair.session.get().token).toBe("account-a2-token");
          expect(shared.windowFace(pair.first).userId).toBe("user-1");
          expect(shared.windowFace(pair.second).userId).toBe("user-1");
        });
        await pair.main.flush();

        expect(await shared.accountPresent(pair.main, "user-1")).toBe(true);
        expect(
          await shared.readDirectorySurface(pair.main.directory, "user-1"),
        ).toEqual(shared.surfacePick("saved-a"));
        expect(localStorage.getItem(stagedA)).toBe("staged-a");
      } finally {
        dispose();
      }
    },
    shared.TEST_TIMEOUT_MS,
  );

  it(
    "2. removing held A at the store fences it while committed B stays live",
    async () => {
      const pair = await shared.bootOnB();
      const dispose = shared.registerDesktopStateRemovalIpc(pair);
      let signInProducer: Promise<void> | null = null;
      try {
        pair.bus.holdTokens.add("fresh-a-token");
        signInProducer = shared.beginSignIn(
          pair.first,
          pair.host,
          "fresh-a-token",
        );
        void signInProducer.catch(() => undefined);
        await signInProducer;
        await shared.waitUntilHeld(pair.bus, pair.first, "fresh-a-token");
        await pair.file.store.deleteIfAccount("user-1", undefined);
        pair.bus.releaseHolds();
        await shared.waitInflight(pair.bus);
        expect(pair.session.get().token).toBe("account-b-token");
        expect(shared.browserPrincipal(pair.session)).toBe("user-2");
        expect(shared.trayUserId(pair.session)).toBe("user-2");
        expect(shared.windowFace(pair.first).userId).toBe("user-2");
        expect(shared.windowFace(pair.second).userId).toBe("user-2");
        expect(await shared.credentialsUser(pair.file.environment)).toBeNull();
        expect(await shared.accountPresent(pair.main, "user-2")).toBe(true);
        expect(await shared.accountAbsent(pair.main, "user-1")).toBe(true);
      } finally {
        pair.bus.holdTokens.delete("fresh-a-token");
        try {
          pair.first.unmount();
        } finally {
          pair.bus.releaseHolds();
          try {
            if (signInProducer !== null)
              await signInProducer.catch(() => undefined);
            await shared.waitInflight(pair.bus);
          } finally {
            dispose();
          }
        }
      }
    },
    shared.TEST_TIMEOUT_MS,
  );

  it(
    "2b. removing A1 while B verification is pending preserves B",
    async () => {
      const built = await shared.openHeldLane();
      let blocking: Promise<unknown> | null = null;
      let pendingB: Promise<unknown> | null = null;
      try {
        blocking = built.bridge.setItem({
          requestId: "hold-before-pending-b",
          id: { key: shared.SURFACE, accountId: "user-1" },
          value: shared.surfacePick("held-a1-write"),
          admissionId: built.admissions.current().admissionId,
        });
        void blocking.catch(() => undefined);
        await vi.waitFor(() => {
          expect(built.hold.held).toBe(1);
        });
        await built.file.store.deleteIfAccount("user-1", undefined);
        await built.file.store.signIn(
          { token: "account-b-token", refreshToken: "account-b-refresh" },
          shared.ACCOUNT_B,
        );
        built.bus.holdTokens.add("account-b-token");
        pendingB = built.bus
          .api()
          .set(shared.signedInSnapshot("account-b-token", shared.PROFILE_B));
        void pendingB.catch(() => undefined);
        await vi.waitFor(() => {
          expect(built.bus.heldCount()).toBeGreaterThan(0);
        });
        shared.releaseHold(built.hold);
        await blocking;
        await built.service.flush();
        built.bus.releaseHolds();
        const result = await pendingB;
        await built.service.flush();

        expect(result).toMatchObject({ outcome: "accepted" });
        expect(built.session.get().token).toBe("account-b-token");
        expect(built.session.get().profile?.userId).toBe("user-2");
        expect(await shared.credentialsUser(built.file.environment)).toBe(
          "user-2",
        );
        expect(
          await shared.readDirectorySurface(built.directory, "user-1"),
        ).toBeNull();
        expect(
          await shared.readDirectorySurface(built.directory, "user-2"),
        ).toEqual(shared.surfacePick("saved-b"));
      } finally {
        built.hold.left = 0;
        if (built.hold.release !== null) shared.releaseHold(built.hold);
        built.bus.releaseHolds();
        try {
          await Promise.allSettled([blocking, pendingB]);
          await built.service.flush();
        } finally {
          built.disposeRemovalIpc();
        }
      }
    },
    shared.TEST_TIMEOUT_MS,
  );

  it(
    "keeps a window's mounted staging when the ledger it waited on reads, and resets it for a new receipt",
    async () => {
      const pair = await shared.bootOnA();
      let receipt: string | null = null;
      let cutoffs: StagingCutoffs | null = null;
      pair.main.admissions.trackRetirementReceipts(
        () => receipt,
        () => cutoffs,
      );
      // import.json is unread: the admission names no receipt or cutoffs.
      pair.main.admissions.renewAccountView();
      shared.stageMounted(pair.first, "/picked-while-unread");

      // It reads, and holds A's earlier sign-out.
      receipt = "earlier-sign-out-of-a";
      cutoffs = {
        global: 0,
        accounts: { [credentialAccountHash(shared.ACCOUNT_A.id)]: 1 },
      };
      pair.main.admissions.renewAccountView();
      // The window reloads its account records for the new view; main kept
      // the pick.
      await vi.waitFor(() =>
        expect(shared.mountedStaging(pair.first)).toMatchObject({
          entries: [{ workspacePath: "/picked-while-unread" }],
        }),
      );

      // A new sign-out of A retires its records in main.
      const dispose = shared.registerDesktopStateRemovalIpc(pair);
      receipt = "new-sign-out-of-a";
      await pair.main.service.observeAccountRetirements({
        receipts: [
          {
            accountHash: credentialAccountHash(shared.ACCOUNT_A.id),
            id: "new-sign-out-of-a",
            epoch: 1,
          },
        ],
      });
      pair.main.admissions.renewAccountView();
      await vi.waitFor(() =>
        expect(shared.mountedStaging(pair.first)).toBeNull(),
      );
      expect(
        await shared.stagedOnDisk(pair.main, shared.ACCOUNT_A.id),
      ).not.toContain("/picked-while-unread");
      dispose();
    },
    shared.TEST_TIMEOUT_MS,
  );

  it(
    "resets a window's mounted staging for a sign-out made while import.json could not be read, once it reads",
    async () => {
      let ledgerUnreadable = true;
      const serviceFs: DesktopStateFs = {
        ...nodeDesktopStateFs,
        readFile: async (path) => {
          if (ledgerUnreadable && path.endsWith("/import.json")) {
            throw Object.assign(new Error("EIO: import.json unreadable"), {
              code: "EIO",
            });
          }
          return nodeDesktopStateFs.readFile(path);
        },
      };
      const pair = await shared.bootPair(
        "account-a-token",
        shared.ACCOUNT_A,
        shared.PROFILE_A,
        { realWatcher: false, serviceFs },
      );
      const dispose = shared.registerDesktopStateRemovalIpc(pair);
      shared.stageMounted(pair.first, "/picked-before-sign-out");

      // The CLI signs A out; the receipt waits for the ledger.
      await pair.main.service.observeAccountRetirements({
        receipts: [
          {
            accountHash: credentialAccountHash(shared.ACCOUNT_A.id),
            id: "cli-sign-out-of-a",
            epoch: 1,
          },
        ],
      });
      expect(shared.mountedStaging(pair.first)).toMatchObject({
        entries: [{ workspacePath: "/picked-before-sign-out" }],
      });

      ledgerUnreadable = false;
      await pair.main.service.flush();
      await vi.waitFor(() =>
        expect(shared.mountedStaging(pair.first)).toBeNull(),
      );
      dispose();
    },
    shared.TEST_TIMEOUT_MS,
  );
});
