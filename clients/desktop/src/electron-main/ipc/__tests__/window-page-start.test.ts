import { EventEmitter } from "node:events";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  afterEach,
  beforeEach,
  describe,
  expect,
  it,
  onTestFinished,
  vi,
} from "vitest";
import type { DesktopAppUpdateSnapshot } from "../../../ipc-contracts/app-update-types";
import type { DesktopPublishedHostSnapshot } from "../../../ipc-contracts/host-types";
import { installAutoUpdater } from "../../app/updater";
import { DesktopAuthSession } from "../../auth/desktop-auth-session";
import { BootWindow } from "../../startup/__tests__/boot-fixtures";
import { initialRouteForRestoredWindow } from "../../startup/window-initial-route";
import { EpicWindowOwnership } from "../../windows/epic-window-ownership";
import { PerWindowState } from "../../windows/per-window-state";
import { WindowRegistry } from "../../windows/window-registry";
import { RunnerIpcBridge } from "../register-runner-ipc";
import type { IpcHostLifecycle } from "../runner-ipc-bridge";
import { FakeHostController } from "./fake-host-controller";

// What a window's page reads from main as it starts. The page's half is the
// whole real preload; main's half is the real window registry, bridge and
// updater. Only Electron between them is replaced.

type Handler = (event: unknown, ...args: unknown[]) => unknown;
type SyncListener = (
  event: { returnValue: unknown },
  ...args: unknown[]
) => void;

interface StartedPage {
  readonly initialRoute: string | null;
  readonly windows: { readonly windowId: string };
  readonly appUpdates: {
    getSnapshot(): Promise<DesktopAppUpdateSnapshot>;
    onChange(handler: (snapshot: DesktopAppUpdateSnapshot) => void): unknown;
  };
}

interface ReplacedElectron {
  readonly handlers: Map<string, Handler>;
  readonly syncListeners: Map<string, SyncListener>;
  userData: string;
  /** The running page: its window, what it listens for, what its preload gave. */
  page: {
    readonly webContentsId: number;
    readonly listeners: Map<string, (event: unknown, payload: unknown) => void>;
    exposed: StartedPage | null;
  };
}

const electron = vi.hoisted((): ReplacedElectron => ({
  handlers: new Map(),
  syncListeners: new Map(),
  userData: "",
  page: { webContentsId: 0, listeners: new Map(), exposed: null },
}));

vi.mock("@sentry/electron/main", () => ({}));
vi.mock("electron-updater", async () => {
  const { EventEmitter: Emitter } = await import("node:events");
  return { autoUpdater: new Emitter() };
});
vi.mock("electron", async () => {
  const { EventEmitter: Emitter } = await import("node:events");
  const asked = () => ({
    returnValue: undefined,
    sender: { id: electron.page.webContentsId },
    senderFrame: { parent: null },
  });
  return {
    app: {
      getVersion: () => "1.0.0",
      getPath: () => electron.userData,
      on: () => undefined,
      off: () => undefined,
    },
    autoUpdater: new Emitter(),
    BrowserWindow: { fromWebContents: () => null },
    contextBridge: {
      exposeInMainWorld: (_name: string, value: StartedPage) => {
        electron.page.exposed = value;
      },
    },
    ipcMain: {
      handle: (channel: string, handler: Handler) => {
        electron.handlers.set(channel, handler);
      },
      removeHandler: (channel: string) => {
        electron.handlers.delete(channel);
      },
      on: (channel: string, listener: SyncListener) => {
        electron.syncListeners.set(channel, listener);
      },
      removeListener: (channel: string) => {
        electron.syncListeners.delete(channel);
      },
    },
    ipcRenderer: {
      invoke: async (channel: string, ...args: unknown[]) =>
        electron.handlers.get(channel)?.(asked(), ...args),
      on: (
        channel: string,
        listener: (event: unknown, payload: unknown) => void,
      ) => {
        electron.page.listeners.set(channel, listener);
      },
      removeListener: () => undefined,
      sendSync: (channel: string, ...args: unknown[]): unknown => {
        const event = asked();
        electron.syncListeners.get(channel)?.(event, ...args);
        return event.returnValue ?? null;
      },
    },
    webUtils: { getPathForFile: () => "" },
  };
});

class StoppedHost extends EventEmitter implements IpcHostLifecycle {
  readonly pidMetadataFile = "/nonexistent/pid.json";
  readonly identityEnrollmentFile = "/nonexistent/enrollment.json";
  readonly isDisposed = false;

  getSnapshot(): DesktopPublishedHostSnapshot | null {
    return null;
  }
  noteEndpointAnswered(): void {}
  notifyRespawning(): void {}
  reloadSnapshotFromDisk(): Promise<DesktopPublishedHostSnapshot | null> {
    return Promise.resolve(null);
  }
  ensureWatcherInstalled(): void {}
  onLifecycleRecordsChanged(): () => void {
    return () => undefined;
  }
  getRecentLogTail(): Promise<string | null> {
    return Promise.resolve(null);
  }
}

let registry: WindowRegistry<BootWindow>;
let perWindowState: PerWindowState;
let bridge: RunnerIpcBridge;

/** Runs the real preload as the page of `webContentsId`. */
async function startPage(webContentsId: number): Promise<StartedPage> {
  electron.page = { webContentsId, listeners: new Map(), exposed: null };
  vi.resetModules();
  await import("../../../electron-preload/preload-bridge");
  const { exposed } = electron.page;
  if (exposed === null) throw new Error("the preload gave the page nothing");
  return exposed;
}

beforeEach(() => {
  electron.userData = mkdtempSync(join(tmpdir(), "traycer-page-start-"));
  let made = 0;
  registry = new WindowRegistry<BootWindow>({
    createWindow: ({ windowId }) => {
      made += 1;
      const window = new BootWindow(windowId, made);
      window.onSend(({ channel, payload }) => {
        if (electron.page.webContentsId !== window.webContents.id) return;
        electron.page.listeners.get(channel)?.({}, payload);
      });
      return window;
    },
    loadWindow: () => Promise.resolve(),
  });
  perWindowState = new PerWindowState(null);
  bridge = new RunnerIpcBridge({
    host: new StoppedHost(),
    hostController: new FakeHostController(),
    authnBaseUrl: "https://authn.example.invalid",
    authRedirectUri: null,
    tray: null,
    zoomController: undefined,
    authTokenStore: undefined,
    windowRegistry: registry,
    ownership: new EpicWindowOwnership(null),
    perWindowState,
    authSession: new DesktopAuthSession(),
    quitState: undefined,
  });
  bridge.install();
});

afterEach(() => {
  bridge.dispose();
  registry.dispose();
  rmSync(electron.userData, { recursive: true, force: true });
});

describe("the route a window's page opens at", () => {
  it("is its own window's, at the first load and after a reload", async () => {
    for (const [windowId, initialRoute] of [
      ["window-a", "/epics/epic-a/tab-a"],
      ["window-b", null],
      ["window-c", "epics/no-leading-slash"],
    ] as const)
      registry.createWithId({ windowId, initialRoute, beforeLoad: null });

    const opened: Array<readonly [string, string | null]> = [];
    for (const webContentsId of [1, 2, 3, 1]) {
      const page = await startPage(webContentsId);
      opened.push([page.windows.windowId, page.initialRoute]);
    }

    expect(opened).toEqual([
      ["window-a", "/epics/epic-a/tab-a"],
      ["window-b", null],
      ["window-c", "/"],
      ["window-a", "/epics/epic-a/tab-a"],
    ]);
  });

  it("stays the one the window was made with when its saved state changes before the page asks", async () => {
    await perWindowState.update("window-a", {
      epicTabs: [{ id: "tab-a", epicId: "epic-a", name: "A" }],
      activeTabId: "tab-a",
    });
    registry.createWithId({
      windowId: "window-a",
      initialRoute: initialRouteForRestoredWindow(perWindowState, "window-a"),
      beforeLoad: null,
    });
    await perWindowState.update("window-a", { activeTabId: null });
    expect(initialRouteForRestoredWindow(perWindowState, "window-a")).toBe("/");

    expect((await startPage(1)).initialRoute).toBe("/epics/epic-a/tab-a");
  });

  it("is not told to a page that belongs to no window of the app", async () => {
    registry.createWithId({
      windowId: "window-a",
      initialRoute: "/epics/epic-a/tab-a",
      beforeLoad: null,
    });

    expect((await startPage(99)).initialRoute).toBeNull();
  });
});

describe("a page that starts before the updater is set up", () => {
  it("hears of the saved update channel once it is", async () => {
    const resourcesPath = Object.getOwnPropertyDescriptor(
      process,
      "resourcesPath",
    );
    onTestFinished(() => {
      if (resourcesPath === undefined)
        Reflect.deleteProperty(process, "resourcesPath");
      else Object.defineProperty(process, "resourcesPath", resourcesPath);
    });
    Object.defineProperty(process, "resourcesPath", {
      configurable: true,
      value: electron.userData,
    });
    writeFileSync(
      join(electron.userData, "update-preferences.json"),
      JSON.stringify({ allowPrerelease: true }),
    );
    registry.createWithId({
      windowId: "window-a",
      initialRoute: null,
      beforeLoad: null,
    });
    const page = await startPage(1);
    const heard: boolean[] = [];
    page.appUpdates.onChange(({ allowPrerelease }) =>
      heard.push(allowPrerelease),
    );
    expect((await page.appUpdates.getSnapshot()).allowPrerelease).toBe(false);

    await installAutoUpdater(true, {
      isAnyWindowFocused: () => true,
      focusPrimaryWindow: () => undefined,
      installBlockedReason: () => null,
    });

    expect(heard).toEqual([true]);
    expect((await page.appUpdates.getSnapshot()).allowPrerelease).toBe(true);
  });
});
