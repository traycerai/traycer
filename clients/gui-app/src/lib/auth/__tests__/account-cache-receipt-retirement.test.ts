import { afterEach, describe, expect, it, vi } from "vitest";
import * as shared from "./main-owns-retirement.fixture";
import { RunnerHostInvoke } from "../../../../../desktop/src/ipc-contracts/ipc-channels";
import { DesktopAuthSession } from "../../../../../desktop/src/electron-main/auth/desktop-auth-session";
import { isFieldRecord } from "@traycer-clients/shared/preference-field-edits";
import { accountBucketHash } from "@traycer-clients/shared/auth/account-bucket-hash";
import type {
  RendererAccountRetirement,
  RendererAccountRetirementStatus,
} from "@traycer-clients/shared/auth/account-retirement";
import { persistKey, STORE_KEYS } from "@/lib/persist";

const SHARED_PARTS = "traycer-chat-parts-v1";

function partsOf(accountId: string, lifetime: string): string {
  return `${SHARED_PARTS}:${accountBucketHash(accountId)}:${lifetime}`;
}

/** `CacheStorage` as the renderer sees it: named stores, listed and deleted. */
class FakeCacheStorage {
  readonly names = new Set<string>();
  failDeletes = false;

  open(name: string): Promise<{
    match(): Promise<undefined>;
    put(): Promise<void>;
  }> {
    this.names.add(name);
    return Promise.resolve({
      match: () => Promise.resolve(undefined),
      put: () => Promise.resolve(),
    });
  }

  keys(): Promise<readonly string[]> {
    return Promise.resolve([...this.names]);
  }

  delete(name: string): Promise<boolean> {
    if (this.failDeletes) return Promise.reject(new Error("storage refused"));
    return Promise.resolve(this.names.delete(name));
  }
}

interface SavedProfiles {
  readonly profiles: readonly string[];
  readonly lifetimes: unknown;
}

function savedProfiles(): SavedProfiles {
  const raw = localStorage.getItem(persistKey(STORE_KEYS.verifiedProfileCache));
  const parsed: unknown = raw === null ? null : JSON.parse(raw);
  const state = isFieldRecord(parsed) ? parsed.state : null;
  if (!isFieldRecord(state)) return { profiles: [], lifetimes: undefined };
  return {
    profiles: isFieldRecord(state.profilesByUserId)
      ? Object.keys(state.profilesByUserId).sort()
      : [],
    lifetimes: state.lifetimesByUserId,
  };
}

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

type Statuses = readonly RendererAccountRetirementStatus[] | null;

interface Launch {
  readonly window: shared.OpenedWindow;
  readonly receipts: () => Promise<Statuses>;
  /** The receipt ids this window acknowledged to main. */
  readonly acknowledgedIds: readonly string[];
  close(): void;
}

/**
 * The app starting on main's records: a main session, the production receipt
 * IPC, and one window reading receipts through it. `late` answers that
 * window's first read when it resolves, with what it resolves to: a window
 * whose read was answered before other windows moved on.
 */
async function launch(
  pair: shared.Pair,
  session: DesktopAuthSession,
  name: string,
  late: Promise<Statuses> | null,
): Promise<Launch> {
  const bus = shared.createBus(session);
  const captured =
    Promise.withResolvers<
      (channel: string, ...args: unknown[]) => Promise<unknown>
    >();
  const stop = shared.registerDesktopStateRemovalIpcFor({
    session,
    service: pair.main.service,
    admissions: pair.main.admissions,
    fileStore: pair.file.store,
    bus,
    onAccountRetired: (retirement) => bus.emitAccountRetired(retirement),
    captureInvoke: captured.resolve,
  });
  const invoke = await captured.promise;
  const receipts = async () =>
    (await invoke(
      RunnerHostInvoke.authSessionReadAccountRetirements,
    )) as Statuses;
  let first = late;
  const acknowledgedIds: string[] = [];
  const restoreLocks = installReceiptLocks();
  const auth = {
    ...bus.api(),
    readAccountRetirements: async () => {
      if (first === null) return receipts();
      const answer = await first;
      first = null;
      return answer;
    },
    acknowledgeAccountRetirements: async (
      values: readonly RendererAccountRetirement[],
    ) => {
      acknowledgedIds.push(...values.map((value) => value.id));
      await invoke(
        RunnerHostInvoke.authSessionAcknowledgeAccountRetirements,
        values,
      );
    },
  };
  const window = await shared.openWindow(
    pair.host,
    pair.main.openWindow(name),
    auth,
  );
  return {
    window,
    receipts,
    acknowledgedIds,
    close: () => {
      window.unmount();
      stop();
      restoreLocks();
    },
  };
}

function sessionOn(token: string, profile: typeof shared.PROFILE_A) {
  const session = new DesktopAuthSession();
  session.set(shared.signedInSnapshot(token, profile));
  return session;
}

async function acknowledged(running: Launch): Promise<void> {
  await vi.waitFor(async () => {
    const statuses = await running.receipts();
    expect(statuses).not.toBeNull();
    expect(statuses?.every((status) => !status.pending)).toBe(true);
  });
}

/**
 * A desktop session on A that cached A's profile and parts, then a quit and
 * the CLI's sign-out of A, as the next launch finds them.
 */
async function quitAfterCachingA(storage: FakeCacheStorage) {
  const pair = await shared.bootOnA();
  pair.first.unmount();
  pair.second.unmount();
  // As main does at startup: it reads the WAL before answering receipts.
  await pair.main.service.observeAccountRetirements(
    await pair.file.store.readAccountRetirements(),
  );
  const first = await launch(
    pair,
    sessionOn("account-a-token", shared.PROFILE_A),
    "first-launch",
    null,
  );
  await vi.waitFor(async () => {
    expect(await first.receipts()).toEqual([]);
  });
  expect(savedProfiles().profiles).toEqual(["user-1"]);
  await storage.open(partsOf("user-1", "none"));
  await storage.open(SHARED_PARTS);
  first.close();
  const cli = await shared.openFileStore(pair.file.environment, false);
  await cli.delete();
  return { pair, cli };
}

describe("account caches follow main's retirement receipts", () => {
  shared.setupMainRetirementSuite();

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it(
    "retires A's caches on the next launch after the CLI signed A out while the app was closed",
    async () => {
      const storage = new FakeCacheStorage();
      vi.stubGlobal("caches", storage);
      const { pair, cli } = await quitAfterCachingA(storage);
      await pair.main.service.observeAccountRetirements(
        await cli.readAccountRetirements(),
      );

      const next = await launch(
        pair,
        new DesktopAuthSession(),
        "next-launch",
        null,
      );
      try {
        await acknowledged(next);
        expect(savedProfiles().profiles).toEqual([]);
        expect([...storage.names]).toEqual([]);
      } finally {
        next.close();
      }
    },
    shared.TEST_TIMEOUT_MS,
  );

  it(
    "retires what A cached before its sign-out when A signed in again before the next launch, and keeps what A caches after",
    async () => {
      const storage = new FakeCacheStorage();
      vi.stubGlobal("caches", storage);
      const { pair, cli } = await quitAfterCachingA(storage);
      await cli.signIn(
        { token: "account-a2-token", refreshToken: "account-a2-refresh" },
        shared.ACCOUNT_A,
      );
      const walReceipts = await cli.readAccountRetirements();
      await pair.main.service.observeAccountRetirements(walReceipts);
      const receipt = walReceipts[0].id;

      const next = await launch(
        pair,
        sessionOn("account-a2-token", shared.PROFILE_A),
        "next-launch",
        null,
      );
      try {
        await acknowledged(next);
        // A's validation in its new lifetime caches A again, stamped with
        // the receipt it follows; nothing from before the sign-out is left.
        await vi.waitFor(() => {
          expect(savedProfiles()).toEqual({
            profiles: ["user-1"],
            lifetimes: { "user-1": receipt },
          });
        });
        expect([...storage.names]).toEqual([]);

        await storage.open(partsOf("user-1", receipt));
        const again = await launch(
          pair,
          sessionOn("account-a2-token", shared.PROFILE_A),
          "after-that",
          null,
        );
        try {
          await acknowledged(again);
          expect([...storage.names]).toEqual([partsOf("user-1", receipt)]);
          expect(savedProfiles().profiles).toEqual(["user-1"]);
        } finally {
          again.close();
        }
      } finally {
        next.close();
      }
    },
    shared.TEST_TIMEOUT_MS,
  );

  it(
    "leaves B's caches when a window reads A's receipt after B cached",
    async () => {
      const storage = new FakeCacheStorage();
      vi.stubGlobal("caches", storage);
      const { pair, cli } = await quitAfterCachingA(storage);
      await cli.signIn(
        { token: "account-b-token", refreshToken: "account-b-refresh" },
        shared.ACCOUNT_B,
      );
      await pair.main.service.observeAccountRetirements(
        await cli.readAccountRetirements(),
      );
      const onB = sessionOn("account-b-token", shared.PROFILE_B);
      const late = Promise.withResolvers<Statuses>();
      const behind = await launch(pair, onB, "behind", late.promise);
      const stale = await behind.receipts();
      const current = await launch(pair, onB, "on-b", null);
      try {
        await acknowledged(current);
        await vi.waitFor(() => {
          expect(savedProfiles().profiles).toEqual(["user-2"]);
        });
        await storage.open(partsOf("user-2", "none"));

        // The window behind still reads A's receipt as pending.
        late.resolve(stale);
        await vi.waitFor(() => {
          expect(behind.acknowledgedIds).toEqual(
            stale?.map((status) => status.id),
          );
        });
        expect([...storage.names]).toEqual([partsOf("user-2", "none")]);
        expect(savedProfiles().profiles).toEqual(["user-2"]);
      } finally {
        behind.close();
        current.close();
      }
    },
    shared.TEST_TIMEOUT_MS,
  );

  it(
    "keeps the receipt until A's parts are deleted, and deletes them on a later read",
    async () => {
      const storage = new FakeCacheStorage();
      vi.stubGlobal("caches", storage);
      const { pair, cli } = await quitAfterCachingA(storage);
      await pair.main.service.observeAccountRetirements(
        await cli.readAccountRetirements(),
      );
      storage.failDeletes = true;

      const next = await launch(
        pair,
        new DesktopAuthSession(),
        "next-launch",
        null,
      );
      try {
        await vi.waitFor(() => {
          expect(savedProfiles().profiles).toEqual([]);
        });
        const held = await next.receipts();
        expect(held?.map((status) => status.pending)).toEqual([true]);
        expect(storage.names.has(partsOf("user-1", "none"))).toBe(true);

        storage.failDeletes = false;
        await acknowledged(next);
        expect([...storage.names]).toEqual([]);
      } finally {
        next.close();
      }
    },
    shared.TEST_TIMEOUT_MS,
  );
});
