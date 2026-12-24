/**
 * A window that quit with a task open, started again over main's own window,
 * account and ownership state: the real provider and account gate.
 */
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { act, render, waitFor } from "@testing-library/react";
import { expect } from "vitest";
import { credentialAccountHash } from "@traycer/protocol/config/credentials-wal";
import { createFakeRunnerHost } from "../../../__tests__/create-fake-runner-host";
import type { VerifiedDesktopAuthSessionSnapshot } from "../../../../desktop/src/electron-main/auth/desktop-auth-session";
import { nodeDesktopStateFs } from "../../../../desktop/src/electron-main/desktop-state/desktop-state-service";
import { isIndexFile } from "../../../../desktop/src/electron-main/desktop-state/__tests__/desktop-state-test-support";
import { DesktopStateStore } from "../../../../desktop/src/electron-main/windows/desktop-state-store";
import { EpicWindowOwnership } from "../../../../desktop/src/electron-main/windows/epic-window-ownership";
import {
  PerWindowState,
  type PerWindowStateChange,
} from "../../../../desktop/src/electron-main/windows/per-window-state";
import type { PerWindowSnapshot } from "../../../../desktop/src/ipc-contracts/window-types";
import {
  DesktopStateTestAuthSession,
  DesktopStateTestMain,
} from "@/lib/persist/__tests__/desktop-state-test-bridge";
import {
  bindAccountPreferences,
  installedAccountPreferences,
  openDesktopPreferences,
} from "@/lib/persist/preference-storage";
import { createDesktopWindowsBridgeForTests } from "@/lib/windows/test-support/desktop-windows-bridge";
import type {
  DesktopPerWindowSnapshot,
  DesktopWindowsBridge,
} from "@/lib/windows/types";
import { AccountPreferencesGate } from "@/providers/account-preferences-gate";
import { RunnerHostProvider } from "@/providers/runner-host-provider";
import { useWindowsBridgeHydrated } from "@/providers/windows-bridge-context";
import { WindowsBridgeProvider } from "@/providers/windows-bridge-provider";
import { useAuthStore } from "@/stores/auth/auth-store";
import { useEpicCanvasStore } from "@/stores/epics/canvas/store";
import { clearDesktopTabsPersistence } from "@/stores/tabs/desktop-tabs-persistence";
import { useTabsStore } from "@/stores/tabs/store";

export const RESTORED_WINDOW = "window-1";
export const RESTORED_ACCOUNT = "account-restored";
const WINDOW_FILE = "desktop-windows.json";
const logger = { warn: () => undefined, error: () => undefined };
const PROFILE = {
  userId: RESTORED_ACCOUNT,
  userName: "Restored",
  email: "restored@example.test",
};

interface SavedWindows {
  /** Every window as the account's last run saved it, by window id. */
  readonly windows: Readonly<Record<string, PerWindowSnapshot>>;
  /**
   * The same after one more change, saved to a file that was damaged since;
   * `null` when `windows` is in a whole file.
   */
  readonly damaged: Readonly<Record<string, PerWindowSnapshot>> | null;
  /** Main can read which saved start-page drafts are gone, so it serves them. */
  readonly indexReadable: boolean;
}

export interface RestoredWindow {
  readonly start: () => void;
  readonly firstLoadDone: () => Promise<void>;
  /** Holds the account's records back; answers the way to let them through. */
  readonly holdAccountRecords: () => () => void;
  /** Holds main's first answer about the window; answers the way to give it. */
  readonly holdFirstRead: () => () => void;
  /** The account's records are in and the window works under them. */
  readonly accountAgreed: () => Promise<void>;
  /** Main loses the account before it answers which window holds which task. */
  readonly signOutBeforeOwnershipAnswer: () => void;
  /** Main can read its index, does so and binds the window again. */
  readonly letIndexBeRead: () => Promise<void>;
  /** What main serves the window now. */
  readonly served: () => DesktopPerWindowSnapshot;
  /** Ends the run and answers the folder with its window file. */
  readonly quit: () => Promise<string>;
  readonly close: () => Promise<void>;
}

/** The sign-in ends. */
export function signOut(): void {
  act(() => {
    useAuthStore.setState({
      status: "signed-out",
      profile: null,
      contextMetadata: null,
    });
  });
}

/** The stored sign-in is read. */
export function signIn(): void {
  act(() => {
    useAuthStore.setState({
      status: "signed-in",
      profile: PROFILE,
      contextMetadata: { userId: RESTORED_ACCOUNT, username: "Restored" },
    });
  });
}

export function openTasks(): readonly string[] {
  return useEpicCanvasStore.getState().openTabOrder;
}

export function resetTabStores(): void {
  useEpicCanvasStore.setState(useEpicCanvasStore.getInitialState(), true);
  useTabsStore.setState(useTabsStore.getInitialState(), true);
}

export async function createRestoredWindow(
  saved: SavedWindows,
): Promise<RestoredWindow> {
  const directory = await mkdtemp(join(tmpdir(), "traycer-restored-window-"));
  const filePath = join(directory, WINDOW_FILE);
  const lastRun = new DesktopStateStore({ filePath, logger });
  await lastRun.load();
  await lastRun.mountLandingAccount(
    credentialAccountHash(RESTORED_ACCOUNT),
    () => true,
    () => true,
  );
  for (const windows of [saved.windows, saved.damaged]) {
    if (windows === null) continue;
    const written = lastRun.setWindowSnapshots(windows, [], null);
    await lastRun.flush();
    await written;
  }
  if (saved.damaged !== null) await writeFile(filePath, "half a file\0\0\0");
  return openRestoredWindow(directory, saved.indexReadable);
}

/** The next start over the window file in `directory`. */
export async function openRestoredWindow(
  directory: string,
  readable: boolean,
): Promise<RestoredWindow> {
  const stops: Array<() => void> = [];
  const session = new DesktopStateTestAuthSession();
  const signedIn: VerifiedDesktopAuthSessionSnapshot = {
    status: "signed-in",
    token: "synthetic-token",
    profile: PROFILE,
    credentialVersion: 1,
    verified: true,
  };
  session.set(signedIn);
  let indexReadable = readable;
  const main = await DesktopStateTestMain.createWithSessionAndFs(session, {
    ...nodeDesktopStateFs,
    readFile: async (path) => {
      if (!indexReadable && isIndexFile(path))
        throw Object.assign(new Error("EIO"), { code: "EIO" });
      return nodeDesktopStateFs.readFile(path);
    },
  });
  const file = new DesktopStateStore({
    filePath: join(directory, WINDOW_FILE),
    logger,
  });
  await file.load();
  stops.push(file.bindClearFence(main.service));
  const ownership = new EpicWindowOwnership(file);
  const windows = new PerWindowState(file);
  // As desktop startup keeps the two together.
  windows.on("change", ({ snapshot }) => {
    if (snapshot.landingAccountChanged === true) ownership.restoreMountedTabs();
  });
  main.attachSavedLandingWindows(windows, file);
  stops.push(windows.followAccounts(main.admissions));

  // Main binds the window as it loads the account, before it answers.
  let recordsHeld: Promise<void> = Promise.resolve();
  const load = main.bridge.loadAccount.bind(main.bridge);
  main.bridge.loadAccount = async (request) => {
    await recordsHeld;
    const answer = await load(request);
    if (answer.kind === "loaded")
      await windows.bindLandingAccount(
        RESTORED_WINDOW,
        request.accountId,
        request.admissionId,
      );
    return answer;
  };
  await openDesktopPreferences(main.bridge);

  let onOwnershipRead: () => void = () => undefined;
  let firstRead: Promise<void> = Promise.resolve();
  const bridge = windowsBridge(windows, stops, {
    read: async () => {
      await firstRead;
      return windows.landingProjection(RESTORED_WINDOW);
    },
    // As main's own handler answers it.
    ownership: async (admission) => {
      await Promise.resolve();
      onOwnershipRead();
      return windows.landingMoveLifetime(RESTORED_WINDOW, admission)()
        ? ownership.snapshot()
        : null;
    },
  });

  let firstLoad = false;
  function Shell() {
    firstLoad = useWindowsBridgeHydrated();
    const signedIn = useAuthStore((state) => state.status === "signed-in");
    return signedIn ? (
      <AccountPreferencesGate>
        <div />
      </AccountPreferencesGate>
    ) : null;
  }

  const quit = async (): Promise<string> => {
    indexReadable = true;
    for (const stop of stops.toReversed()) stop();
    clearDesktopTabsPersistence();
    bindAccountPreferences(null);
    useAuthStore.setState(useAuthStore.getInitialState(), true);
    resetTabStores();
    await main.close();
    return directory;
  };
  return {
    start: () => {
      const runnerHost = Object.assign(createFakeRunnerHost({}), {
        windows: bridge,
      });
      render(
        <RunnerHostProvider runnerHost={runnerHost}>
          <WindowsBridgeProvider>
            <Shell />
          </WindowsBridgeProvider>
        </RunnerHostProvider>,
      );
    },
    firstLoadDone: () =>
      waitFor(() => {
        expect(firstLoad).toBe(true);
      }),
    holdAccountRecords: () => {
      const held = Promise.withResolvers<void>();
      recordsHeld = held.promise;
      return held.resolve;
    },
    holdFirstRead: () => {
      const held = Promise.withResolvers<void>();
      firstRead = held.promise;
      return held.resolve;
    },
    accountAgreed: () =>
      waitFor(() => {
        expect(installedAccountPreferences()).toBe(RESTORED_ACCOUNT);
      }),
    signOutBeforeOwnershipAnswer: () => {
      onOwnershipRead = () =>
        session.set({
          status: "signed-out",
          token: null,
          profile: null,
          credentialVersion: 2,
        });
    },
    letIndexBeRead: async () => {
      indexReadable = true;
      await main.service.flush();
      const { admissionId } = main.admissions.current();
      expect(
        await windows.bindLandingAccount(
          RESTORED_WINDOW,
          RESTORED_ACCOUNT,
          admissionId,
        ),
      ).toBe(true);
    },
    served: () => windows.landingProjection(RESTORED_WINDOW),
    quit,
    close: async () => {
      await rm(await quit(), { recursive: true, force: true });
    },
  };
}

/** Main's window bridge, answered by main's own window state. */
function windowsBridge(
  windows: PerWindowState,
  stops: Array<() => void>,
  answers: {
    readonly read: () => Promise<DesktopPerWindowSnapshot>;
    readonly ownership: DesktopWindowsBridge["ownership"]["snapshot"];
  },
): DesktopWindowsBridge {
  const handlers = new Set<(snapshot: DesktopPerWindowSnapshot) => void>();
  const onWindowChange = (change: PerWindowStateChange): void => {
    if (change.windowId !== RESTORED_WINDOW || change.origin === "update")
      return;
    for (const handler of handlers) handler(change.snapshot);
  };
  windows.on("change", onWindowChange);
  stops.push(() => windows.off("change", onWindowChange));
  const base = createDesktopWindowsBridgeForTests(
    { claims: [], releases: [], focusRequests: [], perWindowUpdates: [] },
    { ok: true },
  );
  return {
    ...base,
    windowId: RESTORED_WINDOW,
    ownership: { ...base.ownership, snapshot: answers.ownership },
    perWindowState: {
      get: answers.read,
      capabilities: () => Promise.resolve(windows.capabilities()),
      update: (patch) => windows.update(RESTORED_WINDOW, patch),
      onChange: (handler) => {
        handlers.add(handler);
        return { dispose: () => handlers.delete(handler) };
      },
    },
  };
}
