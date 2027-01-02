import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { postDeskPresenceViaHttp } from "@traycer-clients/shared/host-client/desk-presence";
import type {
  DesktopStateChange,
  DesktopStateRecordValue,
} from "../../../ipc-contracts/desktop-state-types";
import { registryRig } from "../../windows/__tests__/registry-fake-window";
import { installDesktopDeskPresence } from "../desktop-desk-presence";

type CreatedListener = (event: unknown, contents: unknown) => void;

const electron = vi.hoisted(() => ({
  created: new Set<(event: unknown, contents: unknown) => void>(),
  post: vi.fn<typeof postDeskPresenceViaHttp>(),
  idleSeconds: 1,
}));

vi.mock("electron", () => ({
  app: {
    on: (_event: "web-contents-created", listener: CreatedListener) => {
      electron.created.add(listener);
    },
    off: (_event: "web-contents-created", listener: CreatedListener) => {
      electron.created.delete(listener);
    },
  },
  powerMonitor: {
    getSystemIdleTime: () => electron.idleSeconds,
    getSystemIdleState: () => "active",
  },
}));
// The real adapter and reporter run; only the request stays in the test.
vi.mock("@traycer-clients/shared/host-client/desk-presence", () => ({
  postDeskPresenceViaHttp: electron.post,
}));
vi.mock("../logger", () => ({
  log: { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() },
}));

/** The page of one `BrowserWindow`, as `web-contents-created` announces it. */
class FakePage {
  private destroyed = false;
  private readonly listeners = new Map<
    string,
    Set<(...args: unknown[]) => void>
  >();

  constructor(readonly id: number) {}

  getType(): string {
    return "window";
  }

  destroy(): void {
    this.destroyed = true;
    this.emit("destroyed");
  }

  isDestroyed(): boolean {
    return this.destroyed;
  }

  on(event: string, listener: (...args: unknown[]) => void): void {
    const bucket = this.listeners.get(event) ?? new Set();
    bucket.add(listener);
    this.listeners.set(event, bucket);
  }

  once(event: string, listener: (...args: unknown[]) => void): void {
    this.on(event, listener);
  }

  off(event: string, listener: (...args: unknown[]) => void): void {
    this.listeners.get(event)?.delete(listener);
  }

  emit(event: string, ...args: unknown[]): void {
    for (const listener of [...(this.listeners.get(event) ?? [])]) {
      listener(...args);
    }
  }

  finishLoad(): void {
    this.emit("did-finish-load");
  }

  startNavigation(): void {
    this.emit("did-start-navigation", {
      isMainFrame: true,
      isSameDocument: false,
    });
  }

  failPreload(): void {
    this.emit("preload-error", {}, "preload.js", new Error("preload failed"));
  }

  failLoad(isMainFrame: boolean): void {
    this.emit(
      "did-fail-load",
      {},
      -105,
      "ERR_NAME_NOT_RESOLVED",
      "app://traycer",
      isMainFrame,
    );
  }
}

const disposers: Array<() => void> = [];

function desk() {
  const { registry, created } = registryRig([]);
  let settings: DesktopStateRecordValue | null = null;
  let revision = 0;
  const settingsListeners = new Set<(change: DesktopStateChange) => void>();
  const adapter = installDesktopDeskPresence(
    {
      deviceRecordValues: () => [settings],
      onChange: (listener) => {
        settingsListeners.add(listener);
        return () => settingsListeners.delete(listener);
      },
    },
    registry,
  );
  disposers.push(adapter.dispose);
  adapter.syncAuth({
    status: "signed-in",
    token: "synthetic-bearer",
    profile: {
      userId: "user-a",
      userName: "Synthetic account",
      email: "synthetic test identity",
    },
    credentialVersion: 1,
    verified: true,
  });

  function openWindow(windowId: string) {
    // Electron announces the page while the window is still being built.
    const page = new FakePage(created.length + 1);
    for (const listener of electron.created) listener({}, page);
    registry.createWithId({ windowId, initialRoute: null, beforeLoad: null });
    const window = created[created.length - 1];
    Object.assign(window.webContents, {
      isDestroyed: () => page.isDestroyed(),
      isCrashed: () => {
        if (page.isDestroyed())
          throw new TypeError("Object has been destroyed");
        return false;
      },
    });
    return { window, page };
  }

  /** Reports posted since the last call, once the sends have gone out. */
  async function takeReports() {
    await vi.advanceTimersByTimeAsync(0);
    const reports = electron.post.mock.calls.map((call) => call[3]);
    electron.post.mockClear();
    return reports;
  }

  async function takeStates(): Promise<string[]> {
    return (await takeReports()).map((report) => report.state);
  }

  /** Saves the Alerts page's Notify switches, as the settings store does. */
  function saveNotify(notificationNotify: Record<string, boolean>): void {
    settings = { state: { notificationNotify } };
    revision += 1;
    for (const listener of settingsListeners) {
      listener({
        kind: "record",
        requestId: null,
        id: { key: "traycer-gui-app:settings", accountId: null },
        record: { value: settings, revision },
      });
    }
  }

  return { registry, openWindow, takeReports, takeStates, saveNotify };
}

beforeEach(() => {
  vi.useFakeTimers({
    toFake: [
      "setTimeout",
      "clearTimeout",
      "setInterval",
      "clearInterval",
      "performance",
      "Date",
    ],
  });
  electron.idleSeconds = 1;
  electron.post.mockReset();
  electron.post.mockResolvedValue("ok");
});

afterEach(() => {
  for (const dispose of disposers.splice(0)) dispose();
  vi.useRealTimers();
});

describe("installDesktopDeskPresence", () => {
  it("goes away when the last window closes, not when one hides, and returns once a reopened one loads", async () => {
    const d = desk();
    expect(await d.takeStates()).toEqual(["away"]);
    const first = d.openWindow("first");
    const second = d.openWindow("second");
    expect(await d.takeStates()).toEqual([]);

    first.page.finishLoad();
    second.page.finishLoad();
    expect(await d.takeStates()).toEqual(["here"]);

    await d.registry.closeById("second");
    second.page.destroy();
    first.window.hide();
    expect(await d.takeStates()).toEqual([]);

    await d.registry.closeById("first");
    first.page.destroy();
    expect(await d.takeStates()).toEqual(["away"]);

    const reopened = d.openWindow("reopened");
    expect(await d.takeStates()).toEqual([]);
    reopened.page.finishLoad();
    expect(await d.takeStates()).toEqual(["here"]);
  });

  it("drops destroyed pages before their windows emit closed", async () => {
    const d = desk();
    const first = d.openWindow("first");
    const second = d.openWindow("second");
    first.page.finishLoad();
    second.page.finishLoad();
    expect((await d.takeStates()).at(-1)).toBe("here");

    second.page.destroy();
    expect(second.window.isDestroyed()).toBe(false);
    expect(d.registry.windowIdsByRecency()).toEqual(["first"]);
    expect(await d.takeStates()).toEqual([]);

    first.page.destroy();
    expect(d.registry.windowIdsByRecency()).toEqual([]);
    expect(await d.takeStates()).toEqual(["away"]);

    await d.registry.closeById("second");
    await d.registry.closeById("first");
    expect(await d.takeStates()).toEqual([]);
  });

  it("goes away when the only page crashes and returns once it has loaded again", async () => {
    const d = desk();
    const { window, page } = d.openWindow("only");
    page.finishLoad();
    expect((await d.takeStates()).at(-1)).toBe("here");

    let crashed = true;
    Object.assign(window.webContents, { isCrashed: () => crashed });
    page.emit("render-process-gone");
    window.rendererGone();
    expect(await d.takeStates()).toEqual(["away"]);

    // Reconnecting: no longer crashed, and a registry change, but no page yet.
    crashed = false;
    window.hide();
    expect(await d.takeStates()).toEqual([]);

    page.finishLoad();
    expect(await d.takeStates()).toEqual(["here"]);
  });

  it.each([
    {
      failure: "the page fails to load",
      fail: (page: FakePage) => page.failLoad(true),
    },
    {
      failure: "the preload script throws",
      fail: (page: FakePage) => page.failPreload(),
    },
  ])(
    "stays away when $failure, until a new document loads",
    async ({ fail }) => {
      const d = desk();
      expect(await d.takeStates()).toEqual(["away"]);

      const { window, page } = d.openWindow("only");
      fail(page);
      page.finishLoad();
      window.hide();
      expect(await d.takeStates()).toEqual([]);

      page.startNavigation();
      page.emit("did-navigate");
      page.finishLoad();
      expect(await d.takeStates()).toEqual(["here"]);
    },
  );

  it("keeps a loaded page through a cancelled navigation, until another commits", async () => {
    const d = desk();
    const { window, page } = d.openWindow("only");
    page.finishLoad();
    expect((await d.takeStates()).at(-1)).toBe("here");

    page.startNavigation();
    window.hide();
    expect(await d.takeStates()).toEqual([]);

    page.startNavigation();
    page.emit("did-navigate");
    expect(await d.takeStates()).toEqual(["away"]);
  });

  it("keeps a loaded page through a subframe failure, not a main-frame one", async () => {
    const d = desk();
    const { page } = d.openWindow("only");
    page.finishLoad();
    expect((await d.takeStates()).at(-1)).toBe("here");

    page.failLoad(false);
    expect(await d.takeStates()).toEqual([]);

    page.failLoad(true);
    expect(await d.takeStates()).toEqual(["away"]);
  });

  it("rechecks a lease of exactly 60 s a second before it ends", async () => {
    electron.idleSeconds = 240;
    const d = desk();
    d.openWindow("only").page.finishLoad();
    expect((await d.takeReports()).at(-1)).toMatchObject({
      state: "here",
      idleMs: 240_000,
    });

    // The OS clock runs on through the +15, +30 and +45 s polls.
    for (const idleSeconds of [255, 270, 285]) {
      electron.idleSeconds = idleSeconds;
      await vi.advanceTimersByTimeAsync(15_000);
    }
    await vi.advanceTimersByTimeAsync(13_999);
    expect(await d.takeReports()).toEqual([]);

    // New input, seen first by the check at +59 s, ahead of the 60 s renewal.
    electron.idleSeconds = 2;
    await vi.advanceTimersByTimeAsync(1);

    expect(await d.takeReports()).toMatchObject([
      { state: "here", idleMs: 2_000 },
    ]);
  });

  it("renews a short lease before it ends after input in another app", async () => {
    electron.idleSeconds = 295;
    const d = desk();
    d.openWindow("only").page.finishLoad();
    expect((await d.takeReports()).at(-1)).toMatchObject({
      state: "here",
      idleMs: 295_000,
    });

    // Input elsewhere 2 s later: the OS clock drops, no Traycer window hears it.
    await vi.advanceTimersByTimeAsync(3_999);
    expect(await d.takeReports()).toEqual([]);
    electron.idleSeconds = 2;
    await vi.advanceTimersByTimeAsync(1);

    expect(await d.takeReports()).toMatchObject([
      { state: "here", idleMs: 2_000 },
    ]);
  });

  it("reports the kinds the saved Notify switches leave on, as they change", async () => {
    const d = desk();
    d.openWindow("only").page.finishLoad();
    expect((await d.takeReports()).at(-1)).toMatchObject({
      state: "here",
      alertSeverities: ["needs_action", "failure", "done"],
    });

    d.saveNotify({ done: false, info: true });
    expect(await d.takeReports()).toMatchObject([
      { state: "here", alertSeverities: ["needs_action", "failure", "info"] },
    ]);

    d.saveNotify({
      needs_action: false,
      failure: false,
      done: false,
      info: false,
    });
    expect(await d.takeReports()).toMatchObject([
      { state: "here", alertSeverities: [] },
    ]);
  });
});
