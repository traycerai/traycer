import { unsignedJwt } from "@traycer-clients/shared/test-fixtures/unsigned-jwt";
import { isFieldRecord } from "@traycer-clients/shared/preference-field-edits";
import { describe, expect, it, vi } from "vitest";
import * as shared from "./main-owns-retirement.fixture";
import { createHash } from "node:crypto";
import { readFile, unlink, writeFile } from "node:fs/promises";
import { cliCredentialsPath } from "@traycer/protocol/config/paths";
import { RunnerHostInvoke } from "../../../../../desktop/src/ipc-contracts/ipc-channels";
import {
  createSigningKey,
  jwksResponse,
  userBearerClaims,
} from "../../../../../desktop/src/electron-main/auth/__tests__/jws-fixture";
import { worktreeIntentStagingKey } from "@/lib/persist";
import type { ChatRunSettings } from "@traycer/protocol/host/agent/gui/subscribe";
import type {
  RendererAccountRetirement,
  RendererAccountRetirementStatus,
} from "@traycer-clients/shared/auth/account-retirement";

const pendingRemovalWrite = vi.hoisted(() => ({
  hold: null as ((path: string, data: unknown) => void | Promise<void>) | null,
}));

vi.mock("node:fs/promises", async (importOriginal) => {
  const real = await importOriginal<typeof import("node:fs/promises")>();
  return {
    ...real,
    writeFile: async (...args: Parameters<typeof real.writeFile>) => {
      const [path, data] = args;
      if (typeof path === "string")
        await pendingRemovalWrite.hold?.(path, data);
      return real.writeFile(...args);
    },
  };
});

function installReceiptLocks(): () => void {
  const originalLocks = Object.getOwnPropertyDescriptor(navigator, "locks");
  let lockQueue = Promise.resolve();
  Object.defineProperty(navigator, "locks", {
    configurable: true,
    value: {
      request: (_name: string, run: () => Promise<boolean>) => {
        const result = lockQueue.then(run);
        lockQueue = result.then(
          () => undefined,
          () => undefined,
        );
        return result;
      },
    },
  });
  return () => {
    if (originalLocks === undefined) Reflect.deleteProperty(navigator, "locks");
    else Object.defineProperty(navigator, "locks", originalLocks);
  };
}

function persistedKeys(
  value: unknown,
  path: readonly string[],
): readonly string[] {
  let record = value;
  for (const field of path) {
    if (!isFieldRecord(record)) throw new Error("missing persisted map");
    record = record[field];
  }
  if (!isFieldRecord(record)) throw new Error("missing persisted map");
  return Object.keys(record).sort();
}

describe("main owns retirement: sign-out lifecycle", () => {
  shared.setupMainRetirementSuite();

  it(
    "caps the merged harness effort and worktree memory maps from two windows",
    async () => {
      const pair = await shared.bootOnA();
      const accountId = shared.ACCOUNT_A.id;
      const hostId = "capped-host";
      const harnessKey = "traycer-gui-app:composer-harness-memory";
      const worktreeKey = "traycer-gui-app:worktree-intent-memory";
      const folder = (workspacePath: string) => ({
        kind: "local" as const,
        workspacePath,
        repoIdentifier: null,
        isPrimary: true,
      });
      const seeds = Array.from({ length: 200 }, (_, index) => index);
      await pair.main.writeRecord(accountId, harnessKey, {
        version: 3,
        state: {
          byHost: {
            [hostId]: {
              lastProfileByHarness: {},
              lastModelByHarness: {},
              effortByHarnessModel: Object.fromEntries(
                seeds.map((index) => [
                  `codex model-${index}`,
                  {
                    reasoningEffort: null,
                    serviceTier: null,
                    updatedAt: index,
                  },
                ]),
              ),
            },
          },
          legacy: {
            lastProfileByHarness: {},
            lastModelByHarness: {},
            effortByHarnessModel: {},
          },
        },
      });
      await pair.main.writeRecord(accountId, worktreeKey, {
        version: 2,
        state: {
          byHost: {
            [hostId]: {
              folderIntentByPath: Object.fromEntries(
                seeds.map((index) => [
                  `/folder-${index}`,
                  { intent: folder(`/folder-${index}`), updatedAt: index },
                ]),
              ),
              epicIntentByEpicId: Object.fromEntries(
                seeds.map((index) => [
                  `epic-${index}`,
                  {
                    intent: { entries: [folder(`/folder-${index}`)] },
                    updatedAt: index,
                  },
                ]),
              ),
            },
          },
          legacyFolderIntentByPath: {},
          legacyEpicIntentByEpicId: {},
        },
      });
      const open = async (id: string) => {
        const renderer = await shared.openWindow(
          pair.host,
          pair.main.openWindow(id),
          pair.bus.api(),
        );
        const { useComposerHarnessMemoryStore } =
          await import("@/stores/composer/composer-harness-memory-store");
        const { useWorktreeIntentMemoryStore } =
          await import("@/stores/worktree/worktree-intent-memory-store");
        await vi.waitFor(() => {
          expect(
            useComposerHarnessMemoryStore.getState().byHost[hostId]
              ?.effortByHarnessModel["codex model-199"],
          ).toBeDefined();
          expect(
            useWorktreeIntentMemoryStore.getState().byHost[hostId]
              ?.epicIntentByEpicId["epic-199"],
          ).toBeDefined();
        });
        return {
          renderer,
          harness: useComposerHarnessMemoryStore,
          worktree: useWorktreeIntentMemoryStore,
        };
      };
      const first = await open("capped-memory-1");
      const second = await open("capped-memory-2");
      const settings: ChatRunSettings = {
        harnessId: "codex",
        model: "first",
        reasoningEffort: null,
        serviceTier: null,
        profileId: null,
        permissionMode: "supervised",
        agentMode: "regular",
        ultracode: false,
      };
      try {
        first.harness.getState().record(hostId, settings);
        second.harness
          .getState()
          .record(hostId, { ...settings, model: "second" });
        first.worktree
          .getState()
          .setFolderIntent(hostId, folder("/first"), 200);
        second.worktree
          .getState()
          .setFolderIntent(hostId, folder("/second"), 201);
        first.worktree
          .getState()
          .setEpicIntent("first", hostId, { entries: [folder("/first")] }, 200);
        second.worktree
          .getState()
          .setEpicIntent(
            "second",
            hostId,
            { entries: [folder("/second")] },
            201,
          );
        await pair.main.flush();
        const service = await pair.main.reopen();
        const result = await service.loadAccount({
          requestId: "read-capped-maps",
          accountId,
          importReport: { kind: "failed" },
          emailImport: null,
          admit: () => true,
          stillAdmitted: () => true,
        });
        const retained = seeds.slice(2);
        const host = ["state", "byHost", hostId];
        expect(
          persistedKeys(result?.records[harnessKey]?.value, [
            ...host,
            "effortByHarnessModel",
          ]),
        ).toEqual(
          [
            ...retained.map((index) => `codex model-${index}`),
            "codex first",
            "codex second",
          ].sort(),
        );
        const state = result?.records[worktreeKey]?.value;
        expect(persistedKeys(state, [...host, "folderIntentByPath"])).toEqual(
          [
            ...retained.map((index) => `/folder-${index}`),
            "/first",
            "/second",
          ].sort(),
        );
        expect(persistedKeys(state, [...host, "epicIntentByEpicId"])).toEqual(
          [
            ...retained.map((index) => `epic-${index}`),
            "first",
            "second",
          ].sort(),
        );
      } finally {
        first.renderer.unmount();
        second.renderer.unmount();
      }
    },
    shared.TEST_TIMEOUT_MS,
  );

  it(
    "refuses staging from a window whose retirement and auth end have not arrived",
    async () => {
      const pair = await shared.bootPair(
        "before-held-delivery",
        shared.ACCOUNT_A,
        shared.PROFILE_A,
        { realWatcher: false },
      );
      pair.first.unmount();
      pair.second.unmount();
      const receipts =
        Promise.withResolvers<
          (channel: string, ...args: unknown[]) => Promise<unknown>
        >();
      const stop = shared.registerDesktopStateRemovalIpcFor({
        session: pair.session,
        service: pair.main.service,
        admissions: pair.main.admissions,
        fileStore: pair.file.store,
        bus: pair.bus,
        onAccountRetired: (event) => pair.bus.emitAccountRetired(event),
        captureInvoke: receipts.resolve,
      });
      const invoke = await receipts.promise;
      const read = async () =>
        (await invoke(RunnerHostInvoke.authSessionReadAccountRetirements)) as
          | readonly RendererAccountRetirementStatus[]
          | null;
      const live = {
        ...pair.bus.api(),
        readAccountRetirements: read,
        acknowledgeAccountRetirements: async (
          values: readonly RendererAccountRetirement[],
        ) => {
          await invoke(
            RunnerHostInvoke.authSessionAcknowledgeAccountRetirements,
            values,
          );
        },
      };
      const delayed: Array<() => void> = [];
      const stale: typeof live = {
        ...live,
        onChange: (hear) =>
          live.onChange((projection) => {
            delayed.push(() => hear(projection));
          }),
        onAccountRetired: (hear) =>
          live.onAccountRetired((receipt) => {
            delayed.push(() => hear(receipt));
          }),
      };
      const windows: shared.OpenedWindow[] = [];
      const restoreLocks = installReceiptLocks();
      const key = worktreeIntentStagingKey(shared.ACCOUNT_A.id);
      const open = async (
        id: string,
        auth: typeof live,
      ): Promise<shared.OpenedWindow> => {
        const window = await shared.openWindow(
          pair.host,
          pair.main.openWindow(id),
          auth,
        );
        windows.push(window);
        await vi.waitFor(() => {
          expect(
            window.staging.useWorktreeIntentStagingStore.persist.getOptions()
              .name,
          ).toBe(key);
        });
        return window;
      };
      try {
        const first = await open("receipt-w1", live);
        const second = await open("receipt-w2", stale);
        shared.stageMounted(second, "/before-retirement");
        await vi.waitFor(async () =>
          expect(
            await shared.stagedOnDisk(pair.main, shared.ACCOUNT_A.id),
          ).toContain("/before-retirement"),
        );
        pair.file.gate.open = false;
        await pair.file.store.deleteIfAccount(shared.ACCOUNT_A.id, undefined);
        await vi.waitFor(async () => {
          expect(await read()).toEqual([
            expect.objectContaining({ pending: false }),
          ]);
          expect(
            await shared.stagedOnDisk(pair.main, shared.ACCOUNT_A.id),
          ).toBe("null");
        });
        expect(shared.windowFace(second).userId).toBe(shared.ACCOUNT_A.id);
        expect(delayed.length).toBeGreaterThanOrEqual(2);
        shared.stageMounted(second, "/stale-after-ack");
        await navigator.locks.request(
          "traycer-account-retirement",
          () => undefined,
        );

        await shared.signInAs(first, pair.host, "after-held-delivery");
        const reopened = await open("receipt-reopen", live);
        expect(shared.mountedStaging(reopened)).toBeNull();
        expect(
          await shared.stagedOnDisk(pair.main, shared.ACCOUNT_A.id),
        ).not.toContain("/stale-after-ack");

        shared.stageMounted(reopened, "/fresh-after-held-delivery");
        await vi.waitFor(async () =>
          expect(
            await shared.stagedOnDisk(pair.main, shared.ACCOUNT_A.id),
          ).toContain("/fresh-after-held-delivery"),
        );
        for (const deliver of delayed.splice(0)) deliver();
        await navigator.locks.request(
          "traycer-account-retirement",
          () => undefined,
        );
        await vi.waitFor(() =>
          expect(JSON.stringify(shared.mountedStaging(second))).not.toContain(
            "/stale-after-ack",
          ),
        );
        const disk = await shared.stagedOnDisk(pair.main, shared.ACCOUNT_A.id);
        expect(disk).toContain("/fresh-after-held-delivery");
        expect(disk).not.toContain("/stale-after-ack");
      } finally {
        for (const window of windows) window.unmount();
        restoreLocks();
        stop();
      }
    },
    shared.TEST_TIMEOUT_MS,
  );

  it(
    "clears A's mounted staging on a receipt-only retirement and keeps B's staging",
    async () => {
      const pair = await shared.bootPair(
        "account-a-token",
        shared.ACCOUNT_A,
        shared.PROFILE_A,
        {
          realWatcher: false,
        },
      );
      const disposer = shared.registerDesktopStateRemovalIpc(pair);
      const otherStore = await shared.openFileStore(
        pair.file.environment,
        false,
      );
      try {
        const otherKey = shared.stage("user-2", "keep-other-staging");
        shared.stageMounted(pair.first, "/coalesced-a1-staging");
        shared.stageMounted(pair.second, "/coalesced-a1-staging");
        await vi.waitFor(() => {
          expect(shared.mountedStaging(pair.first)).not.toBeNull();
          expect(shared.mountedStaging(pair.second)).not.toBeNull();
        });
        await vi.waitFor(async () => {
          expect(await shared.stagedOnDisk(pair.main, "user-1")).toContain(
            "/coalesced-a1-staging",
          );
        });
        await otherStore.delete(undefined);
        const next = shared.signedInSnapshot(
          "account-a2-token",
          shared.PROFILE_A,
        );
        pair.session.set(next);
        const history = await pair.file.store.readAccountRetirements();
        expect(history.receipts).toHaveLength(1);
        await pair.main.service.observeAccountRetirements(history);
        expect(shared.mountedStaging(pair.first)).toBeNull();
        expect(shared.mountedStaging(pair.second)).toBeNull();
        expect(await shared.stagedOnDisk(pair.main, "user-1")).toBe("null");
        expect(localStorage.getItem(otherKey)).toBe("keep-other-staging");
        expect(pair.session.get().token).toBe(next.token);

        await otherStore.signIn(
          { token: "other-token", refreshToken: "other-refresh" },
          shared.ACCOUNT_B,
        );
        await otherStore.delete(undefined);
        await pair.main.service.observeAccountRetirements(
          await otherStore.readAccountRetirements(),
        );
        expect(localStorage.getItem(otherKey)).toBeNull();
        expect(pair.session.get().token).toBe(next.token);
      } finally {
        disposer();
      }
    },
    shared.TEST_TIMEOUT_MS,
  );

  it(
    "resets mounted account preferences while the WAL is held and restores them on recovery",
    async () => {
      const pair = await shared.bootPair(
        "account-a-token",
        shared.ACCOUNT_A,
        shared.PROFILE_A,
        {
          realWatcher: false,
        },
      );
      const disposer = shared.registerDesktopStateRemovalIpc(pair);
      try {
        const firstSurface = pair.first.surface.useSurfaceHostSelectionStore;
        const secondSurface = pair.second.surface.useSurfaceHostSelectionStore;
        await vi.waitFor(() => {
          expect(firstSurface.getState().selections.surface).toBe("saved-a");
          expect(secondSurface.getState().selections.surface).toBe("saved-a");
        });
        await pair.main.service.observeAccountRetirements(null);
        await vi.waitFor(() => {
          expect(firstSurface.getState().selections).toEqual({});
          expect(secondSurface.getState().selections).toEqual({});
        });
        expect(pair.session.get().token).toBe("account-a-token");
        expect(
          await shared.readDirectorySurface(pair.main.directory, "user-1"),
        ).toEqual(shared.surfacePick("saved-a"));

        await pair.main.service.observeAccountRetirements({
          receipts: [],
          evictedThrough: 0,
        });
        await vi.waitFor(() => {
          expect(firstSurface.getState().selections.surface).toBe("saved-a");
          expect(secondSurface.getState().selections.surface).toBe("saved-a");
        });
      } finally {
        disposer();
      }
    },
    shared.TEST_TIMEOUT_MS,
  );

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

  it.each([
    { change: "an independent sign-in", sameFamily: false },
    { change: "a refresh of the captured sign-in", sameFamily: true },
  ])(
    "keeps the local pair when $change lands before sign-out reaches main",
    async ({ sameFamily }) => {
      const familyId = "captured-family";
      const original = unsignedJwt({ familyId, iat: 1 });
      const pair = await shared.bootPair(
        original,
        shared.ACCOUNT_A,
        shared.PROFILE_A,
        {
          realWatcher: false,
        },
      );
      const writer = await shared.openFileStore(pair.file.environment, false);
      const disposeAuthInvoke = shared.registerAuthTokenStoreInvokes(pair);
      const entered = Promise.withResolvers<void>();
      const resume = Promise.withResolvers<void>();
      const deleteIfAccount = pair.file.store.deleteIfAccount.bind(
        pair.file.store,
      );
      const parked = vi
        .spyOn(pair.file.store, "deleteIfAccount")
        .mockImplementationOnce(async (accountId, expectedToken) => {
          entered.resolve();
          await resume.promise;
          return deleteIfAccount(accountId, expectedToken);
        });
      const replacement = {
        token: unsignedJwt({
          familyId: sameFamily ? familyId : "independent-family",
          iat: 2,
        }),
        refreshToken: "account-a2-refresh",
      };
      const fetchBeforeSignOut = globalThis.fetch;
      const revoked: boolean[] = [];
      const fetchSpy = vi
        .spyOn(globalThis, "fetch")
        .mockImplementation((input, init) => {
          const url = input instanceof Request ? input.url : input.toString();
          if (!url.endsWith("/api/v3/auth/sign-out")) {
            return fetchBeforeSignOut(input, init);
          }
          revoked.push(
            init?.body ===
              JSON.stringify({ refreshToken: replacement.refreshToken }),
          );
          return Promise.resolve(new Response(null, { status: 204 }));
        });
      const signOut = pair.first.service.signOut();
      try {
        await entered.promise;
        await writer.signIn(replacement, shared.ACCOUNT_A);
        resume.resolve();
        await expect(signOut).resolves.toBe(!sameFamily);
        expect(revoked).toEqual(sameFamily ? [true] : []);
        expect((await pair.file.store.get())?.token === replacement.token).toBe(
          true,
        );
        expect(
          (await pair.file.store.readAccountRetirements()).receipts,
        ).toEqual([]);
      } finally {
        resume.resolve();
        await signOut.catch(() => undefined);
        fetchSpy.mockRestore();
        parked.mockRestore();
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
      try {
        await shared.beginSignIn(pair.first, pair.host, accountAToken);
        await vi.waitFor(() => {
          expect(jwksRequests).toBeGreaterThan(0);
        });

        pendingSignOut = pair.first.service.signOut();
        await cancelStarted.promise;

        const siblingSet = pair.bus
          .api()
          .set(shared.signedInSnapshot(accountAToken, shared.PROFILE_A));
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
        await expect(siblingSet).resolves.toMatchObject({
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
        releaseCancelReply.resolve();
        if (pendingSignOut !== null) await pendingSignOut.catch(() => false);
        mainIpc.dispose();
        disposeRemoval();
      }
    },
    shared.TEST_TIMEOUT_MS,
  );

  it(
    "3. a queued A1 removal renews committed A2 and rejects the old admission",
    async () => {
      const observed = await shared.runQueuedRetirement();
      expect(observed.surface).toBeNull();
      expect(observed.reloadedSurface).toBeNull();
      expect(observed.admissionId).toBeGreaterThan(observed.admittedId);
      expect(observed.sessionStatus).toBe("signed-in");
      expect(observed.sessionUserId).toBe("user-1");
      expect(observed.sessionToken).toBe("account-a2-token");
    },
    shared.TEST_TIMEOUT_MS,
  );

  it(
    "4. an outside delete after a provisional A boot retires A without a window predecessor",
    async () => {
      const pair = await shared.bootProvisionalA();
      const dispose = shared.registerDesktopStateRemovalIpc(pair);
      try {
        const changed = shared.nextCredentialChange(pair.file.store);
        await unlink(cliCredentialsPath(pair.file.environment));
        await changed;
        await vi.waitFor(() => {
          expect(shared.windowFace(pair.first).status).toBe("signed-out");
        });
        expect(pair.session.get().status).toBe("signed-out");
        expect(pair.session.get().profile).toBeNull();
        expect(shared.browserPrincipal(pair.session)).toBeNull();
        expect(shared.trayUserId(pair.session)).toBeNull();
        expect(await shared.accountPresent(pair.main, "user-1")).toBe(false);
        expect(await shared.credentialsUser(pair.file.environment)).toBeNull();
      } finally {
        dispose();
      }
    },
    shared.TEST_TIMEOUT_MS,
  );

  it.each([
    ["watch", false],
    ["watch followed by an explicit read", true],
  ] as const)(
    "retires A when malformed credentials seen by %s are then removed",
    async (_observation, readAgain) => {
      const pair = await shared.bootPair(
        "account-a-token",
        shared.ACCOUNT_A,
        shared.PROFILE_A,
        { realWatcher: true },
      );
      const dispose = shared.registerDesktopStateRemovalIpc(pair);
      const credentialPath = cliCredentialsPath(pair.file.environment);
      try {
        pair.file.gate.open = false;
        const malformedRead = shared.nextCredentialStoreChange(pair.file.store);
        await writeFile(credentialPath, "{", "utf8");
        await expect(malformedRead).resolves.toMatchObject({ present: false });
        if (readAgain) {
          await expect(pair.file.store.get()).rejects.toThrow(
            "credentials file is unavailable",
          );
        }
        expect(pair.session.get().token).toBe("account-a-token");
        expect(await shared.accountPresent(pair.main, "user-1")).toBe(true);

        const missingRead = shared.nextCredentialStoreChange(pair.file.store);
        await unlink(credentialPath);
        await expect(missingRead).resolves.toMatchObject({ present: false });
        await vi.waitFor(
          () => {
            expect(pair.session.get().status).toBe("signed-out");
          },
          { timeout: 1_000 },
        );
        expect(shared.windowFace(pair.first).status).toBe("signed-out");
        expect(shared.windowFace(pair.second).status).toBe("signed-out");
        expect(shared.browserPrincipal(pair.session)).toBeNull();
        expect(shared.trayUserId(pair.session)).toBeNull();
        expect(await shared.accountPresent(pair.main, "user-1")).toBe(false);
        expect(await shared.accountPresent(pair.main, "user-2")).toBe(true);
      } finally {
        dispose();
      }
    },
    shared.TEST_TIMEOUT_MS,
  );

  it(
    "preserves A when valid credentials are restored after a malformed read",
    async () => {
      const pair = await shared.bootPair(
        "account-a-token",
        shared.ACCOUNT_A,
        shared.PROFILE_A,
        { realWatcher: true },
      );
      const dispose = shared.registerDesktopStateRemovalIpc(pair);
      const credentialPath = cliCredentialsPath(pair.file.environment);
      const stagingKey = shared.stage("user-1", "staged-a");
      try {
        pair.file.gate.open = false;
        const validBytes = await readFile(credentialPath);
        const malformedRead = shared.nextCredentialStoreChange(pair.file.store);
        await writeFile(credentialPath, "{", "utf8");
        await expect(malformedRead).resolves.toMatchObject({ present: false });
        expect(pair.session.get().token).toBe("account-a-token");
        expect(await shared.accountPresent(pair.main, "user-1")).toBe(true);

        const restoredRead = shared.nextCredentialStoreChange(pair.file.store);
        await writeFile(credentialPath, validBytes);
        await expect(restoredRead).resolves.toMatchObject({
          present: true,
          userId: "user-1",
        });
        expect(pair.session.get().token).toBe("account-a-token");
        expect(shared.windowFace(pair.first).userId).toBe("user-1");
        expect(shared.windowFace(pair.second).userId).toBe("user-1");
        expect(shared.browserPrincipal(pair.session)).toBe("user-1");
        expect(await shared.accountPresent(pair.main, "user-1")).toBe(true);
        expect(localStorage.getItem(stagingKey)).toBe("staged-a");
      } finally {
        dispose();
      }
    },
    shared.TEST_TIMEOUT_MS,
  );

  it(
    "4c. a quarantined A credential is unavailable but does not retire A",
    async () => {
      const pair = await shared.bootPair(
        "account-a-token",
        shared.ACCOUNT_A,
        shared.PROFILE_A,
        { realWatcher: true },
      );
      const dispose = shared.registerDesktopStateRemovalIpc(pair);
      try {
        const credentialPath = cliCredentialsPath(pair.file.environment);
        const bytes = await readFile(credentialPath, "utf8");
        await writeFile(
          `${credentialPath}.quarantine.json`,
          JSON.stringify({
            tokenDigests: [
              createHash("sha256")
                .update("account-a-token", "utf8")
                .digest("hex"),
            ],
          }),
          "utf8",
        );
        const observed = shared.nextCredentialChange(pair.file.store);
        await writeFile(credentialPath, bytes, "utf8");
        await observed;

        await expect(pair.file.store.get()).rejects.toThrow(
          "credentials file is unavailable",
        );
        await pair.main.flush();
        expect(await shared.credentialsUser(pair.file.environment)).toBe(
          "user-1",
        );
        expect(pair.session.get().status).toBe("signed-in");
        expect(pair.session.get().token).toBe("account-a-token");
        expect(shared.browserPrincipal(pair.session)).toBe("user-1");
        expect(await shared.accountPresent(pair.main, "user-1")).toBe(true);
        expect(await shared.accountPresent(pair.main, "user-2")).toBe(true);
      } finally {
        dispose();
      }
    },
    shared.TEST_TIMEOUT_MS,
  );

  it(
    "4d. a queued A1 retirement cannot restore staging after A2's relayed attempt ends",
    async () => {
      const hold: shared.WriteHold = { left: 0, held: 0, release: null };
      const pair = await shared.bootPair(
        "account-a1-token",
        shared.ACCOUNT_A,
        shared.PROFILE_A,
        { realWatcher: false, serviceFs: shared.holdingFs(hold) },
      );
      const initial = shared.signedInSnapshot(
        "account-a1-token",
        shared.PROFILE_A,
      );
      const initialGeneration = pair.session.beginCredentialSet(initial);
      if (!pair.session.setVerified(initial, initialGeneration)) {
        throw new Error("main did not accept the committed A1 fixture");
      }
      const expectNoStagedIntents = async (): Promise<void> => {
        expect(await shared.stagedOnDisk(pair.main, "user-1")).not.toContain(
          "/old-a1-staging",
        );
      };
      shared.stageMounted(pair.first, "/old-a1-staging");
      shared.stageMounted(pair.second, "/old-a1-staging");
      await vi.waitFor(async () => {
        expect(shared.mountedStaging(pair.first)).not.toBeNull();
        expect(shared.mountedStaging(pair.second)).not.toBeNull();
        expect(await shared.stagedOnDisk(pair.main, "user-1")).toContain(
          "/old-a1-staging",
        );
      });
      const disposeRemoval = shared.registerDesktopStateRemovalIpc(pair);
      const mainIpc = shared.registerMainAuthIpc(pair, true);
      let blockingWrite: Promise<unknown> | null = null;
      try {
        pair.file.gate.open = false;
        hold.left = 1;
        await pair.main.service.setItem({
          requestId: "hold-a1-retirement-lane",
          id: { key: shared.SURFACE, accountId: "user-1" },
          value: {
            version: 1,
            state: { selections: { surface: "held-a1-write" } },
          },
        });
        blockingWrite = pair.main.service.flush();
        await vi.waitFor(() => {
          expect(hold.held).toBe(1);
        });

        await expect(
          mainIpc.invoke(
            RunnerHostInvoke.authTokenStoreDeleteIfAccount,
            "user-1",
          ),
        ).resolves.toMatchObject({
          kind: "deleted",
          accountId: "user-1",
          token: "account-a1-token",
        });

        await vi.waitFor(() => {
          expect(shared.mountedStaging(pair.first)).toBeNull();
          expect(shared.mountedStaging(pair.second)).toBeNull();
        });

        const signingKey = createSigningKey("round-six-a2", "bearer");
        const accountA2Token = signingKey.sign(
          userBearerClaims("user-1", Date.now() + 60 * 60 * 1_000),
        );
        shared.mutableHarness.restoreFetch();
        shared.mutableHarness.restoreFetch =
          shared.installMainBearerFetch(signingKey);
        await shared.signInAs(pair.first, pair.host, accountA2Token);
        await vi.waitFor(() => {
          expect(pair.session.get().token).toBe(accountA2Token);
          expect(shared.browserPrincipal(pair.session)).toBe("user-1");
          expect(shared.windowFace(pair.first).userId).toBe("user-1");
          expect(shared.windowFace(pair.second).userId).toBe("user-1");
        });

        shared.mutableHarness.restoreFetch();
        shared.mutableHarness.restoreFetch = shared.installDeviceFlowFetch();
        const started = await mainIpc.invoke(RunnerHostInvoke.deviceFlowStart);
        const attemptId = shared.objectField(started, "attemptId");
        if (typeof attemptId !== "string") {
          throw new Error("deviceFlowStart did not return its attempt id");
        }
        expect(pair.session.getProjection().attempt).toEqual({
          ownerWindowId: "window-1",
          attemptId,
        });
        await vi.waitFor(() => {
          expect(shared.windowFace(pair.first).status).toBe("signing-in");
          expect(shared.windowFace(pair.second).status).toBe("signing-in");
        });
        expect(shared.mountedStaging(pair.first)).toBeNull();
        expect(shared.mountedStaging(pair.second)).toBeNull();

        shared.releaseHold(hold);
        await blockingWrite;
        await pair.main.flush();
        await vi.waitFor(async () => {
          expect(await shared.accountPresent(pair.main, "user-1")).toBe(false);
          await expectNoStagedIntents();
          expect(shared.mountedStaging(pair.first)).toBeNull();
          expect(shared.mountedStaging(pair.second)).toBeNull();
        });
        expect(pair.session.get().token).toBe(accountA2Token);
        expect(shared.windowFace(pair.first).status).toBe("signing-in");
        expect(shared.windowFace(pair.second).status).toBe("signing-in");

        await mainIpc.invoke(RunnerHostInvoke.deviceFlowCancel, attemptId);
        await vi.waitFor(() => {
          expect(shared.windowFace(pair.first)).toEqual({
            status: "signed-in",
            userId: "user-1",
          });
          expect(shared.windowFace(pair.second)).toEqual({
            status: "signed-in",
            userId: "user-1",
          });
        });
        expect(pair.session.get().token).toBe(accountA2Token);
        await expectNoStagedIntents();
        expect(shared.mountedStaging(pair.first)).toBeNull();
        expect(shared.mountedStaging(pair.second)).toBeNull();
      } finally {
        if (hold.held > 0) shared.releaseHold(hold);
        await blockingWrite?.catch(() => undefined);
        mainIpc.dispose();
        disposeRemoval();
      }
    },
    shared.TEST_TIMEOUT_MS,
  );
});
