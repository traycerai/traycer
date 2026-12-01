import { describe, expect, it, vi } from "vitest";
import * as shared from "./main-owns-retirement.fixture";
import { RunnerHostInvoke } from "../../../../../desktop/src/ipc-contracts/ipc-channels";
import { DesktopAuthSession } from "../../../../../desktop/src/electron-main/auth/desktop-auth-session";
import { isFieldRecord } from "@traycer-clients/shared/preference-field-edits";
import type {
  RendererAccountRetirement,
  RendererAccountRetirementStatus,
} from "@traycer-clients/shared/auth/account-retirement";
import { persistKey, STORE_KEYS } from "@/lib/persist";

const PART_CACHE = "traycer-chat-parts-v1";

interface SavedAccountCaches {
  readonly profiles: readonly string[];
  readonly owner: unknown;
}

function savedAccountCaches(): SavedAccountCaches {
  const raw = localStorage.getItem(persistKey(STORE_KEYS.verifiedProfileCache));
  const parsed: unknown = raw === null ? null : JSON.parse(raw);
  const state = isFieldRecord(parsed) ? parsed.state : null;
  if (!isFieldRecord(state)) return { profiles: [], owner: undefined };
  const profiles = isFieldRecord(state.profilesByUserId)
    ? Object.keys(state.profilesByUserId).sort()
    : [];
  return { profiles, owner: state.cacheOwnerId };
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

interface Relaunch {
  readonly window: shared.OpenedWindow;
  readonly receipts: () => Promise<
    readonly RendererAccountRetirementStatus[] | null
  >;
  close(): void;
}

/**
 * The app starting again on main's records: a fresh main session, the
 * production receipt IPC, and one window reading receipts through it.
 * `hold` keeps that window's receipt reads unanswered until it resolves.
 */
async function relaunch(
  pair: shared.Pair,
  session: DesktopAuthSession,
  hold: Promise<void> | null,
): Promise<Relaunch> {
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
    (await invoke(RunnerHostInvoke.authSessionReadAccountRetirements)) as
      | readonly RendererAccountRetirementStatus[]
      | null;
  const restoreLocks = installReceiptLocks();
  const auth = {
    ...bus.api(),
    readAccountRetirements: async () => {
      if (hold !== null) await hold;
      return receipts();
    },
    acknowledgeAccountRetirements: async (
      values: readonly RendererAccountRetirement[],
    ) => {
      await invoke(
        RunnerHostInvoke.authSessionAcknowledgeAccountRetirements,
        values,
      );
    },
  };
  const window = await shared.openWindow(
    pair.host,
    pair.main.openWindow("relaunched"),
    auth,
  );
  return {
    window,
    receipts,
    close: () => {
      window.unmount();
      stop();
      restoreLocks();
    },
  };
}

async function quitAndSignOutA(pair: shared.Pair) {
  pair.first.unmount();
  pair.second.unmount();
  const cli = await shared.openFileStore(pair.file.environment, false);
  await cli.delete();
  return cli;
}

async function settled(launch: Relaunch): Promise<void> {
  await vi.waitFor(async () => {
    const statuses = await launch.receipts();
    expect(statuses).not.toBeNull();
    expect(statuses?.every((status) => !status.pending)).toBe(true);
  });
}

describe("account caches follow main's retirement receipts", () => {
  shared.setupMainRetirementSuite();

  it(
    "retires A's caches on the next launch after the CLI signed A out while the app was closed",
    async () => {
      const deleteBrowserCache = vi.fn<(name: string) => Promise<boolean>>(() =>
        Promise.resolve(true),
      );
      vi.stubGlobal("caches", { delete: deleteBrowserCache, open: vi.fn() });
      const pair = await shared.bootOnA();
      await vi.waitFor(() => {
        expect(savedAccountCaches()).toEqual({
          profiles: ["user-1"],
          owner: "user-1",
        });
      });
      const cli = await quitAndSignOutA(pair);
      await pair.main.service.observeAccountRetirements(
        await cli.readAccountRetirements(),
      );
      expect(deleteBrowserCache).not.toHaveBeenCalled();

      const launch = await relaunch(pair, new DesktopAuthSession(), null);
      try {
        await settled(launch);
        expect(savedAccountCaches()).toEqual({ profiles: [], owner: null });
        expect(deleteBrowserCache).toHaveBeenCalledWith(PART_CACHE);
      } finally {
        launch.close();
        vi.unstubAllGlobals();
      }
    },
    shared.TEST_TIMEOUT_MS,
  );

  it(
    "keeps A's caches when A signed in again after the receipt",
    async () => {
      const deleteBrowserCache = vi.fn<(name: string) => Promise<boolean>>(() =>
        Promise.resolve(true),
      );
      vi.stubGlobal("caches", { delete: deleteBrowserCache, open: vi.fn() });
      const pair = await shared.bootOnA();
      await vi.waitFor(() => {
        expect(savedAccountCaches().owner).toBe("user-1");
      });
      const cli = await quitAndSignOutA(pair);
      await cli.signIn(
        { token: "account-a2-token", refreshToken: "account-a2-refresh" },
        shared.ACCOUNT_A,
      );
      await pair.main.service.observeAccountRetirements(
        await cli.readAccountRetirements(),
      );
      const session = new DesktopAuthSession();
      session.set(
        shared.signedInSnapshot("account-a2-token", shared.PROFILE_A),
      );

      const launch = await relaunch(pair, session, null);
      try {
        await settled(launch);
        await vi.waitFor(() => {
          expect(shared.windowFace(launch.window).userId).toBe("user-1");
        });
        expect(savedAccountCaches()).toEqual({
          profiles: ["user-1"],
          owner: "user-1",
        });
        expect(deleteBrowserCache).not.toHaveBeenCalled();
      } finally {
        launch.close();
        vi.unstubAllGlobals();
      }
    },
    shared.TEST_TIMEOUT_MS,
  );

  it(
    "leaves B's caches when A's receipt arrives after B was adopted",
    async () => {
      const deleteBrowserCache = vi.fn<(name: string) => Promise<boolean>>(() =>
        Promise.resolve(true),
      );
      vi.stubGlobal("caches", { delete: deleteBrowserCache, open: vi.fn() });
      const pair = await shared.bootOnA();
      await vi.waitFor(() => {
        expect(savedAccountCaches().owner).toBe("user-1");
      });
      const cli = await quitAndSignOutA(pair);
      await cli.signIn(
        { token: "account-b-token", refreshToken: "account-b-refresh" },
        shared.ACCOUNT_B,
      );
      await pair.main.service.observeAccountRetirements(
        await cli.readAccountRetirements(),
      );
      const session = new DesktopAuthSession();
      session.set(shared.signedInSnapshot("account-b-token", shared.PROFILE_B));
      const late = Promise.withResolvers<void>();

      const launch = await relaunch(pair, session, late.promise);
      try {
        await vi.waitFor(() => {
          expect(shared.windowFace(launch.window).userId).toBe("user-2");
          expect(savedAccountCaches()).toEqual({
            profiles: ["user-2"],
            owner: "user-2",
          });
        });
        // Adopting B retired A's parts as the owner moved.
        expect(deleteBrowserCache).toHaveBeenCalledTimes(1);

        late.resolve();
        await settled(launch);
        expect(savedAccountCaches()).toEqual({
          profiles: ["user-2"],
          owner: "user-2",
        });
        expect(deleteBrowserCache).toHaveBeenCalledTimes(1);
      } finally {
        launch.close();
        vi.unstubAllGlobals();
      }
    },
    shared.TEST_TIMEOUT_MS,
  );
});
