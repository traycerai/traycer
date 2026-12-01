import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DesktopStateStore } from "../../windows/desktop-state-store";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { RunnerHostInvoke } from "../../../ipc-contracts/ipc-channels";
import type { DesktopPublishedHostSnapshot } from "../../../ipc-contracts/host-types";
import type {
  IpcManagedWindow,
  IpcWindowRecord,
  IpcWindowRegistry,
} from "../runner-ipc-bridge";
import { DesktopAuthSession } from "../../auth/desktop-auth-session";
import { EpicWindowOwnership } from "../../windows/epic-window-ownership";
import { PerWindowState } from "../../windows/per-window-state";
import type {
  PerWindowLandingDraft,
  WindowSummary,
} from "../../../ipc-contracts/window-types";
import { shouldPreserveClosedWindowSnapshot } from "../windows-ipc";
import { FakeHostController } from "./fake-host-controller";

describe("shouldPreserveClosedWindowSnapshot", () => {
  it("prunes a deliberate mid-session close (not quitting, other windows remain)", () => {
    expect(
      shouldPreserveClosedWindowSnapshot({
        quitting: false,
        remainingWindowCount: 2,
      }),
    ).toBe(false);
  });

  it("preserves the last-window close (Win/Linux window-all-closed race, macOS red-light close)", () => {
    expect(
      shouldPreserveClosedWindowSnapshot({
        quitting: false,
        remainingWindowCount: 0,
      }),
    ).toBe(true);
  });

  it("preserves every closing window while quitting, even when others remain", () => {
    expect(
      shouldPreserveClosedWindowSnapshot({
        quitting: true,
        remainingWindowCount: 2,
      }),
    ).toBe(true);
  });

  it("preserves a quit that also happens to close the last window", () => {
    expect(
      shouldPreserveClosedWindowSnapshot({
        quitting: true,
        remainingWindowCount: 0,
      }),
    ).toBe(true);
  });
});

/**
 * `openDraftInNewWindow` (`RunnerHostInvoke.windowsRequestOpenDraftInNewWindow`)
 * coverage. Harness style copied verbatim from `runner-ipc.test.ts`'s Epic
 * open-in-new-window suite (`FakeWindowRegistry`, `buildWindow`, `sender`,
 * `FakeHost`/`FakeHostController` doubles, the `electron` module mock) - that
 * is the established pattern for driving `RunnerIpcBridge.install()` handlers
 * without a real Electron runtime, and the draft move is structurally the
 * same handler shape (source snapshot read, `windowRegistry.create` with a
 * `beforeLoad` seed, source patch, rollback-on-throw).
 */

type InvokeHandler = (
  event: unknown,
  ...args: unknown[]
) => unknown | Promise<unknown>;

type SyncHandler = (
  event: { returnValue: unknown },
  ...args: unknown[]
) => void;

const ipcMainState = {
  handlers: new Map<string, InvokeHandler>(),
  syncListeners: new Map<string, Set<SyncHandler>>(),
};

interface SentMessage {
  readonly channel: string;
  readonly payload: unknown;
}

interface CapturingWindow extends IpcManagedWindow {
  readonly sentMessages: SentMessage[];
}

vi.mock("@sentry/electron/main", () => ({
  init: vi.fn(),
  captureMessage: vi.fn(),
  captureException: vi.fn(),
}));

vi.mock("electron", () => ({
  app: {
    getVersion: (): string => "1.0.0",
    getPath: (_key: string): string => "/tmp/traycer-desktop-test",
    on: (_event: string, _listener: unknown): void => undefined,
    off: (_event: string, _listener: unknown): void => undefined,
  },
  safeStorage: {
    isEncryptionAvailable: (): boolean => false,
    encryptString: (_value: string): Buffer => Buffer.from("", "utf8"),
    decryptString: (_buf: Buffer): string => "",
  },
  shell: {
    openExternal: vi.fn(() => Promise.resolve()),
    openPath: vi.fn(() => Promise.resolve("")),
  },
  dialog: {
    showOpenDialog: vi.fn(async () => ({ canceled: true, filePaths: [] })),
    showSaveDialog: vi.fn(async () => ({ canceled: true })),
  },
  BrowserWindow: {
    fromWebContents: vi.fn(() => null),
  },
  Notification: {
    isSupported: (): boolean => false,
  },
  powerSaveBlocker: {
    start: vi.fn(() => 1),
    stop: vi.fn(),
    isStarted: vi.fn(() => true),
  },
  ipcMain: {
    handle: (channel: string, handler: InvokeHandler): void => {
      ipcMainState.handlers.set(channel, handler);
    },
    removeHandler: (channel: string): void => {
      ipcMainState.handlers.delete(channel);
    },
    on: (channel: string, listener: SyncHandler): void => {
      let set = ipcMainState.syncListeners.get(channel);
      if (set === undefined) {
        set = new Set();
        ipcMainState.syncListeners.set(channel, set);
      }
      set.add(listener);
    },
    removeListener: (channel: string, listener: SyncHandler): void => {
      ipcMainState.syncListeners.get(channel)?.delete(listener);
    },
  },
}));

vi.mock("electron-log", () => ({
  default: {
    transports: {
      file: { level: "info" },
      console: { level: "info" },
    },
    info: vi.fn(),
    warn: vi.fn(),
    error: vi.fn(),
    debug: vi.fn(),
  },
}));

class FakeHost {
  private snapshot: DesktopPublishedHostSnapshot | null = null;
  pidMetadataFile = "/tmp/fake-traycer-host-windows-ipc/pid.json";
  identityEnrollmentFile =
    "/tmp/fake-traycer-host-windows-ipc/identity/enrollment.json";
  isDisposed = false;
  private readonly listeners = new Set<
    (snapshot: DesktopPublishedHostSnapshot | null) => void
  >();

  getSnapshot(): DesktopPublishedHostSnapshot | null {
    return this.snapshot;
  }
  on(
    _event: "change",
    listener: (snapshot: DesktopPublishedHostSnapshot | null) => void,
  ): void {
    this.listeners.add(listener);
  }
  off(
    _event: "change",
    listener: (snapshot: DesktopPublishedHostSnapshot | null) => void,
  ): void {
    this.listeners.delete(listener);
  }
  noteEndpointAnswered(): void {}
  notifyRespawning(): void {}
  async reloadSnapshotFromDisk(): Promise<DesktopPublishedHostSnapshot | null> {
    return this.snapshot;
  }
  ensureWatcherInstalled(): void {}
  async getRecentLogTail(_maxLines: number): Promise<string | null> {
    return null;
  }
}

function buildWindow(): CapturingWindow {
  const messages: SentMessage[] = [];
  return {
    sentMessages: messages,
    isDestroyed: () => false,
    isFocused: () => false,
    isVisible: () => true,
    show: () => undefined,
    focus: () => undefined,
    webContents: {
      send: (channel: string, payload: unknown): void => {
        messages.push({ channel, payload });
      },
    },
  };
}

/** Mirrors `runner-ipc.test.ts`'s `FakeWindowRegistry`, including the
 * `createFailure` knob the destination-throw test needs: `create()` always
 * runs `beforeLoad` (matching the real registry seeding the destination
 * BEFORE the window finishes loading) and only rejects afterward. */
class FakeWindowRegistry implements IpcWindowRegistry {
  private readonly recordsByWindowId = new Map<string, IpcWindowRecord>();
  private readonly windowIdByWebContentsId = new Map<number, string>();
  private readonly listeners = new Set<() => void>();
  private mruWindowId: string | null = null;
  createCount = 0;
  closeRequests: string[] = [];
  forceCloseRequests: string[] = [];
  initialRoutes: Array<string | null> = [];
  createFailure: Error | null = null;
  /**
   * Runs inside `create`, after `beforeLoad` - the stand-in for whatever the
   * SOURCE window does while the destination is still loading, which the real
   * `create` awaits.
   */
  duringCreate: (() => void) | null = null;
  beforeDestinationLoad: (() => Promise<void>) | null = null;
  holdReturnFromCreate: Promise<void> | null = null;

  add(windowId: string, webContentsId: number, window: IpcManagedWindow): void {
    this.recordsByWindowId.set(windowId, { windowId, webContentsId, window });
    this.windowIdByWebContentsId.set(webContentsId, windowId);
    this.mruWindowId = windowId;
    this.emitChange();
  }

  async create(options: {
    readonly initialRoute: string | null;
    readonly beforeLoad: ((windowId: string) => void | Promise<void>) | null;
  }): Promise<string> {
    this.createCount += 1;
    this.initialRoutes.push(options.initialRoute);
    const windowId = `created-${this.createCount}`;
    this.add(windowId, 1000 + this.createCount, buildWindow());
    if (this.beforeDestinationLoad !== null) await this.beforeDestinationLoad();
    await options.beforeLoad?.(windowId);
    this.duringCreate?.();
    if (this.holdReturnFromCreate !== null) await this.holdReturnFromCreate;
    if (this.createFailure !== null) {
      return Promise.reject(this.createFailure);
    }
    return Promise.resolve(windowId);
  }

  closeById(windowId: string): Promise<void> {
    this.closeRequests.push(windowId);
    const record = this.recordsByWindowId.get(windowId);
    if (record === undefined) {
      return Promise.resolve();
    }
    this.recordsByWindowId.delete(windowId);
    this.windowIdByWebContentsId.delete(record.webContentsId);
    if (this.mruWindowId === windowId) {
      this.mruWindowId = this.records().at(-1)?.windowId ?? null;
    }
    this.emitChange();
    return Promise.resolve();
  }

  forceCloseById(windowId: string): Promise<void> {
    this.forceCloseRequests.push(windowId);
    const record = this.recordsByWindowId.get(windowId);
    if (record === undefined) {
      return Promise.resolve();
    }
    this.recordsByWindowId.delete(windowId);
    this.windowIdByWebContentsId.delete(record.webContentsId);
    if (this.mruWindowId === windowId) {
      this.mruWindowId = this.records().at(-1)?.windowId ?? null;
    }
    this.emitChange();
    return Promise.resolve();
  }

  focusMru(): boolean {
    return this.mruWindowId !== null && this.focusById(this.mruWindowId);
  }

  focusById(windowId: string): boolean {
    const record = this.recordsByWindowId.get(windowId);
    if (record === undefined || record.window.isDestroyed()) {
      return false;
    }
    if (!record.window.isVisible()) {
      record.window.show();
    }
    record.window.focus();
    this.mruWindowId = windowId;
    this.emitChange();
    return true;
  }

  list(): readonly WindowSummary[] {
    return Array.from(this.recordsByWindowId.values()).map((record) => ({
      windowId: record.windowId,
      title: record.windowId,
      isFocused: record.windowId === this.mruWindowId,
      isVisible: record.window.isVisible(),
    }));
  }

  records(): readonly IpcWindowRecord[] {
    return Array.from(this.recordsByWindowId.values());
  }

  getRecordById(windowId: string): IpcWindowRecord | null {
    return this.recordsByWindowId.get(windowId) ?? null;
  }

  getRecordByWebContentsId(webContentsId: number): IpcWindowRecord | null {
    const windowId = this.windowIdByWebContentsId.get(webContentsId);
    return windowId === undefined ? null : this.getRecordById(windowId);
  }

  getMruRecord(): IpcWindowRecord | null {
    return this.mruWindowId === null
      ? null
      : this.getRecordById(this.mruWindowId);
  }

  mostRecentlyFocusedId(): string | null {
    return this.mruWindowId;
  }

  on(_event: "change", listener: () => void): void {
    this.listeners.add(listener);
  }

  off(_event: "change", listener: () => void): void {
    this.listeners.delete(listener);
  }

  private emitChange(): void {
    for (const listener of this.listeners) {
      listener();
    }
  }
}

function sender(webContentsId: number): {
  readonly sender: { readonly id: number };
  readonly senderFrame: { readonly parent: null };
} {
  return {
    sender: { id: webContentsId },
    senderFrame: { parent: null },
  };
}

function buildDraft(id: string): PerWindowLandingDraft {
  return {
    id,
    content: { type: "doc" },
    selection: null,
    lastTouchedAt: 0,
    settings: null,
    composerMode: null,
    workspace: null,
    closed: null,
  };
}

function buildBridge(registry: FakeWindowRegistry) {
  return buildBridgeWithState(registry, new PerWindowState(null));
}

async function buildBridgeWithState(
  registry: FakeWindowRegistry,
  perWindowState: PerWindowState,
) {
  const mod = await import("../register-runner-ipc");
  const bridge = new mod.RunnerIpcBridge({
    host: new FakeHost(),
    hostController: new FakeHostController(),
    authnBaseUrl: "http://localhost:5005",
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
  return { bridge, perWindowState };
}

function draftOpenHandler(): InvokeHandler {
  const handler = ipcMainState.handlers.get(
    RunnerHostInvoke.windowsRequestOpenDraftInNewWindow,
  );
  if (handler === undefined) {
    throw new Error("open-draft-in-new-window handler missing");
  }
  return handler;
}

beforeEach(() => {
  ipcMainState.handlers.clear();
  ipcMainState.syncListeners.clear();
});

afterEach(() => {
  vi.clearAllMocks();
});

describe("openDraftInNewWindow (windowsRequestOpenDraftInNewWindow)", () => {
  it("moves the draft into a freshly created window with a new owner incarnation", async () => {
    const registry = new FakeWindowRegistry();
    const windowA = buildWindow();
    registry.add("window-a", 101, windowA);
    const { bridge, perWindowState } = await buildBridge(registry);
    const draftA = buildDraft("draft-a");
    const draftB = buildDraft("draft-b");
    perWindowState.update("window-a", {
      landingDrafts: [draftA, draftB],
      activeLandingDraftId: "draft-a",
    });
    bridge.install();

    const handler = draftOpenHandler();

    await expect(
      Promise.resolve(handler(sender(101), "draft-a")),
    ).resolves.toEqual({ result: "moved", windowId: "created-1" });

    expect(registry.initialRoutes).toEqual(["/draft/draft-a"]);
    expect(
      perWindowState.get("created-1").landingDrafts[0].ownershipEpoch,
    ).toEqual(expect.any(String));
    expect(registry.mostRecentlyFocusedId()).toBe("created-1");

    // Source: the moved draft is pruned and the active pointer (which named
    // it) is nulled; the other draft is untouched.
    expect(perWindowState.get("window-a")).toMatchObject({
      landingDrafts: [draftB],
      activeLandingDraftId: null,
    });

    // Destination: seeded exactly per the epic-move sibling shape, minus
    // ownership - epicTabs/canvasByTabId/activeTabId are the empty defaults,
    // and the moved draft is the sole landing draft, active.
    expect(perWindowState.get("created-1")).toMatchObject({
      revision: 1,
      epicTabs: [],
      activeTabId: null,
      canvasByTabId: {},
      landingDrafts: [draftA],
      activeLandingDraftId: "draft-a",
      tabStripLayout: null,
      activeRoute: null,
    });
    bridge.dispose();
  });

  it("does not null the source's active-draft pointer when a DIFFERENT draft stayed active", async () => {
    const registry = new FakeWindowRegistry();
    const windowA = buildWindow();
    registry.add("window-a", 101, windowA);
    const { bridge, perWindowState } = await buildBridge(registry);
    const draftA = buildDraft("draft-a");
    const draftB = buildDraft("draft-b");
    perWindowState.update("window-a", {
      landingDrafts: [draftA, draftB],
      activeLandingDraftId: "draft-b",
    });
    bridge.install();

    await expect(
      Promise.resolve(draftOpenHandler()(sender(101), "draft-a")),
    ).resolves.toEqual({ result: "moved", windowId: "created-1" });

    expect(perWindowState.get("window-a")).toMatchObject({
      landingDrafts: [draftB],
      activeLandingDraftId: "draft-b",
    });
    bridge.dispose();
  });

  it("prunes from the source's CURRENT snapshot, not the one read before the destination loaded", async () => {
    const registry = new FakeWindowRegistry();
    const windowA = buildWindow();
    registry.add("window-a", 101, windowA);
    const { bridge, perWindowState } = await buildBridge(registry);
    const draftA = buildDraft("draft-a");
    const draftB = buildDraft("draft-b");
    const draftC = buildDraft("draft-c");
    perWindowState.update("window-a", {
      landingDrafts: [draftA, draftB],
      activeLandingDraftId: "draft-a",
    });
    bridge.install();
    // The source keeps working while the destination loads: a third draft is
    // started and becomes active. Writing the pre-await array back wholesale
    // would erase it.
    registry.duringCreate = () => {
      perWindowState.update("window-a", {
        landingDrafts: [draftA, draftB, draftC],
        activeLandingDraftId: "draft-c",
      });
    };

    await expect(
      Promise.resolve(draftOpenHandler()(sender(101), "draft-a")),
    ).resolves.toEqual({ result: "moved", windowId: "created-1" });
    // The prune is deferred by a microtask so a throwing `update` cannot fail
    // the move.
    await Promise.resolve();

    expect(perWindowState.get("window-a")).toMatchObject({
      landingDrafts: [draftB, draftC],
      // Read from the current snapshot too: the moved draft is no longer the
      // active one, so the pointer is left alone rather than nulled.
      activeLandingDraftId: "draft-c",
    });
    bridge.dispose();
  });

  it("moves the latest source edit accepted before the destination starts loading", async () => {
    const registry = new FakeWindowRegistry();
    registry.add("window-a", 101, buildWindow());
    const { bridge, perWindowState } = await buildBridge(registry);
    bridge.install();
    try {
      const update = ipcMainState.handlers.get(
        RunnerHostInvoke.perWindowStateUpdate,
      );
      if (update === undefined) throw new Error("update handler missing");
      const original = buildDraft("draft-a");
      const edited = {
        ...original,
        content: {
          type: "doc",
          content: [
            {
              type: "paragraph",
              content: [{ type: "text", text: "Edited before transfer" }],
            },
          ],
        },
      };
      await update(sender(101), {
        landingDrafts: [original],
        activeLandingDraftId: original.id,
      });
      registry.beforeDestinationLoad = async () => {
        await update(sender(101), { landingDrafts: [edited] });
      };
      const move = await draftOpenHandler()(sender(101), original.id);
      expect(move).toEqual({ result: "moved", windowId: "created-1" });
      expect(perWindowState.get("created-1").landingDrafts).toMatchObject([
        edited,
      ]);
    } finally {
      bridge.dispose();
    }
  });

  it("keeps an acknowledged move exclusive when the source retries an older draft projection", async () => {
    const registry = new FakeWindowRegistry();
    registry.add("window-a", 101, buildWindow());
    const { bridge, perWindowState } = await buildBridge(registry);
    bridge.install();
    try {
      const update = ipcMainState.handlers.get(
        RunnerHostInvoke.perWindowStateUpdate,
      );
      if (update === undefined) throw new Error("update handler missing");
      const moved = buildDraft("draft-a");
      const stayed = buildDraft("draft-b");
      const earlier = {
        landingDrafts: [moved, stayed],
        activeLandingDraftId: moved.id,
      };
      await update(sender(101), earlier);
      expect(await draftOpenHandler()(sender(101), moved.id)).toEqual({
        result: "moved",
        windowId: "created-1",
      });

      await update(sender(101), earlier);

      expect(perWindowState.get("window-a")).toMatchObject({
        landingDrafts: [stayed],
        activeLandingDraftId: null,
      });
      expect(perWindowState.get("created-1").landingDrafts).toMatchObject([
        moved,
      ]);
    } finally {
      bridge.dispose();
    }
  });

  it("persists the source removal and destination copy in the same window snapshot", async () => {
    const directory = await mkdtemp(join(tmpdir(), "traycer-move-draft-"));
    const filePath = join(directory, "desktop-windows.json");
    const logger = { warn: vi.fn(), error: vi.fn() };
    const store = new DesktopStateStore({ filePath, logger });
    await store.load();
    const registry = new FakeWindowRegistry();
    registry.add("window-a", 101, buildWindow());
    const perWindowState = new PerWindowState(store);
    const { bridge } = await buildBridgeWithState(registry, perWindowState);
    const allowCreateToReturn = Promise.withResolvers<void>();
    registry.holdReturnFromCreate = allowCreateToReturn.promise;
    const destinationPublished = Promise.withResolvers<void>();
    perWindowState.on("change", ({ windowId }) => {
      if (windowId === "created-1") destinationPublished.resolve();
    });
    const draft = buildDraft("draft-a");
    await perWindowState.update("window-a", { landingDrafts: [draft] });
    bridge.install();
    const move = Promise.resolve(draftOpenHandler()(sender(101), draft.id));
    try {
      await destinationPublished.promise;
      const reopened = new DesktopStateStore({ filePath, logger });
      await reopened.load();
      const saved = new PerWindowState(reopened);
      expect(saved.get("created-1").landingDrafts).toMatchObject([draft]);
      expect(saved.get("window-a").landingDrafts).toEqual([]);
    } finally {
      allowCreateToReturn.resolve();
      await move;
      await store.flush();
      bridge.dispose();
      await rm(directory, { recursive: true, force: true });
    }
  });

  it("preserves destination edits and unrelated drafts if a stale rollback follows the transfer", async () => {
    const directory = await mkdtemp(join(tmpdir(), "traycer-move-rollback-"));
    const filePath = join(directory, "desktop-windows.json");
    const logger = { warn: vi.fn(), error: vi.fn() };
    const store = new DesktopStateStore({ filePath, logger });
    await store.load();
    const registry = new FakeWindowRegistry();
    registry.add("window-a", 101, buildWindow());
    const perWindowState = new PerWindowState(store);
    const { bridge } = await buildBridgeWithState(registry, perWindowState);
    const original = buildDraft("draft-a");
    const local = buildDraft("draft-b");
    await perWindowState.update("window-a", {
      landingDrafts: [original, local],
    });
    registry.createFailure = new Error("destination load failed after edit");
    registry.duringCreate = () => {
      const destination = perWindowState.get("created-1");
      const row = destination.landingDrafts.find(
        (draft) => draft.id === original.id,
      );
      if (row === undefined) throw new Error("missing transferred draft");
      void perWindowState.update("created-1", {
        landingDrafts: [
          { ...row, content: { type: "doc", text: "saved edit" } },
          buildDraft("another-draft"),
        ],
      });
    };
    bridge.install();
    try {
      await expect(
        Promise.resolve(draftOpenHandler()(sender(101), original.id)),
      ).rejects.toThrow("destination load failed after edit");
      await store.flush();
      const reopened = new DesktopStateStore({ filePath, logger });
      await reopened.load();
      const saved = new PerWindowState(reopened);
      expect(saved.get("created-1").landingDrafts).toMatchObject([
        { id: original.id, content: { type: "doc", text: "saved edit" } },
        { id: "another-draft" },
      ]);
      expect(saved.get("window-a").landingDrafts).toEqual([local]);
      expect(registry.forceCloseRequests).toEqual([]);
    } finally {
      bridge.dispose();
      await rm(directory, { recursive: true, force: true });
    }
  });

  it("returns not-found and creates no window when the draft is absent from the source snapshot", async () => {
    const registry = new FakeWindowRegistry();
    const windowA = buildWindow();
    registry.add("window-a", 101, windowA);
    const { bridge, perWindowState } = await buildBridge(registry);
    perWindowState.update("window-a", {
      landingDrafts: [buildDraft("draft-a")],
      activeLandingDraftId: "draft-a",
    });
    bridge.install();

    await expect(
      Promise.resolve(
        draftOpenHandler()(sender(101), "draft-that-does-not-exist"),
      ),
    ).resolves.toEqual({ result: "not-found", windowId: "" });

    expect(registry.createCount).toBe(0);
    // Source is untouched - a refused move never mutates anything.
    expect(perWindowState.get("window-a")).toMatchObject({
      landingDrafts: [{ id: "draft-a" }],
      activeLandingDraftId: "draft-a",
    });
    bridge.dispose();
  });

  it("clears and force-closes the seeded destination and rethrows when window creation fails", async () => {
    const registry = new FakeWindowRegistry();
    registry.createFailure = new Error("load failed");
    const windowA = buildWindow();
    registry.add("window-a", 101, windowA);
    const { bridge, perWindowState } = await buildBridge(registry);
    const draftA = buildDraft("draft-a");
    perWindowState.update("window-a", {
      landingDrafts: [draftA],
      activeLandingDraftId: "draft-a",
    });
    bridge.install();

    await expect(
      Promise.resolve(draftOpenHandler()(sender(101), "draft-a")),
    ).rejects.toThrow("load failed");

    // The destination was seeded during `beforeLoad` (before the create
    // promise rejected), so it must be explicitly unwound: cleared and
    // force-closed, never left as an orphaned window record or a leftover
    // per-window snapshot.
    expect(registry.closeRequests).toEqual([]);
    expect(registry.forceCloseRequests).toEqual(["created-1"]);
    expect(registry.getRecordById("created-1")).toBeNull();
    expect(perWindowState.get("created-1")).toEqual({
      revision: 0,
      epicTabs: [],
      activeTabId: null,
      canvasByTabId: {},
      landingDrafts: [],
      activeLandingDraftId: null,
      tabStripLayout: null,
      activeRoute: null,
    });

    expect(perWindowState.get("window-a")).toMatchObject({
      activeLandingDraftId: "draft-a",
      landingDrafts: [{ ...draftA, ownershipEpoch: expect.any(String) }],
    });
    bridge.dispose();
  });
});
