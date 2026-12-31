import type { DesktopStateAdmissionSession } from "../../../../../desktop/src/electron-main/desktop-state/desktop-state-admissions";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  DesktopStateService,
  nodeDesktopStateFs,
  type DesktopStateLogger,
} from "../../../../../desktop/src/electron-main/desktop-state/desktop-state-service";
import { DESKTOP_STATE_ROUTES } from "../../../../../desktop/src/electron-main/desktop-state/desktop-state-routes";
import { LandingSendStore } from "../../../../../desktop/src/electron-main/desktop-state/landing-send-store";
import { drainQuitState } from "../../../../../desktop/src/electron-main/desktop-state/quit-state-drain";
import {
  nodeUndeliveredSendsFs,
  type UndeliveredSendsFs,
  type WriteAtEnd,
} from "../../../../../desktop/src/electron-main/desktop-state/undelivered-sends-store";
import {
  registerLandingSendsIpc,
  type LandingSendsIpcBridge,
  type LandingSendContents,
} from "../../../../../desktop/src/electron-main/ipc/landing-sends-ipc";
import { landingStagingShown } from "../../../../../desktop/src/electron-main/windows/landing-staging-shown";
import { DesktopStateStore } from "../../../../../desktop/src/electron-main/windows/desktop-state-store";
import {
  PerWindowState,
  type PerWindowStateChange,
} from "../../../../../desktop/src/electron-main/windows/per-window-state";
import type {
  LandingDraftRetirementSnapshot,
  LandingSendsRequest,
  LandingSendsResponse,
  LandingSendsView,
} from "@traycer-clients/shared/landing-send-operations";
import {
  ManualSendsClock,
  TestSendDocument,
} from "@/lib/persist/__tests__/undelivered-sends-test-main";
import type { LandingSendsBridge } from "@/lib/persist/landing-sends-port";
import { RunnerHostEvent } from "../../../../../desktop/src/ipc-contracts/ipc-channels";
import type { DesktopPerWindowSnapshot } from "@/lib/windows/types";

const quietLogger: DesktopStateLogger = {
  info: () => undefined,
  warn: () => undefined,
  error: () => undefined,
};

/** The landing sends' file work, failing whichever step a test names. */
export class FaultyLandingSendsFs implements UndeliveredSendsFs {
  /** Writes the next calls fail, by step. */
  failNext: "write" | "rename" | null = null;
  /** While it holds for what a save writes, a line or the whole list, that save fails. */
  refusesSave: (data: string) => boolean = () => false;

  readFile(path: string): string {
    return nodeUndeliveredSendsFs.readFile(path);
  }

  writeFile(path: string, data: string): void {
    if (this.refusesSave(data)) throw new Error("save refused");
    if (this.failNext === "write") {
      this.failNext = null;
      throw new Error("disk full");
    }
    nodeUndeliveredSendsFs.writeFile(path, data);
  }

  writeUnforced(path: string, data: string): void {
    nodeUndeliveredSendsFs.writeUnforced(path, data);
  }

  writeAt(path: string, at: number, data: string, end: WriteAtEnd): void {
    // The save then writes the whole list, whose own step fails as well.
    if (this.failNext !== null || this.refusesSave(data))
      throw new Error("no line may be added");
    nodeUndeliveredSendsFs.writeAt(path, at, data, end);
  }

  rename(from: string, to: string): void {
    if (this.failNext === "rename") {
      this.failNext = null;
      throw new Error("rename failed");
    }
    nodeUndeliveredSendsFs.rename(from, to);
  }

  syncDirectory(path: string): void {
    nodeUndeliveredSendsFs.syncDirectory(path);
  }

  unlink(path: string): void {
    nodeUndeliveredSendsFs.unlink(path);
  }

  mkdir(path: string): string | undefined {
    return nodeUndeliveredSendsFs.mkdir(path);
  }

  readdir(path: string): readonly string[] {
    return nodeUndeliveredSendsFs.readdir(path);
  }
}

interface TestWindow {
  readonly contents: TestSendDocument;
  readonly retirementHandlers: Set<
    (snapshot: LandingDraftRetirementSnapshot) => void
  >;
  readonly stampHandlers: Set<(view: LandingSendsView | null) => void>;
  readonly snapshotHandlers: Set<(snapshot: DesktopPerWindowSnapshot) => void>;
  /** While false, main's notices to this window wait in transit. */
  delivers: boolean;
  readonly held: (() => void)[];
  /** Main answered, but the answer never reached the window. */
  loseNextReply: LandingSendsRequest["kind"] | null;
}

/**
 * The main process for landing sends: the real preference service, window
 * state and landing send store on one folder, reached through the real IPC
 * module. Main's notices to a window can be held in transit.
 */
/** The main-process state a draft account's landing sends attach to. */
export type DraftAccountArgs = readonly [
  service: DesktopStateService,
  folder: string,
  clock: ManualSendsClock,
  session: DesktopStateAdmissionSession | null,
];

export class LandingSendsTestMain implements LandingSendsIpcBridge {
  readonly disposeFns: Array<() => void> = [];
  private compute:
    | ((
        event: { readonly sender: LandingSendContents },
        ...args: unknown[]
      ) => unknown)
    | null = null;
  private nextContentsId = 1;
  private readonly windowsById = new Map<string, TestWindow>();
  private readonly registryListeners = new Set<() => void>();
  private readonly viewWatchers = new Set<() => void>();
  readonly windowRegistry = {
    records: (): readonly { readonly windowId: string }[] =>
      [...this.windowsById.keys()].map((windowId) => ({ windowId })),
    on: (_event: "change", listener: () => void): void => {
      this.registryListeners.add(listener);
    },
    off: (_event: "change", listener: () => void): void => {
      this.registryListeners.delete(listener);
    },
    getRecordByWebContentsId: (
      webContentsId: number,
    ): { readonly windowId: string } | null => {
      for (const [windowId, window] of this.windowsById) {
        if (window.contents.id === webContentsId) return { windowId };
      }
      return null;
    },
  };

  readonly directory: string;
  readonly service: DesktopStateService;
  readonly disk: DesktopStateStore;
  readonly windows: PerWindowState;
  readonly store: LandingSendStore;
  readonly fs: FaultyLandingSendsFs;
  /** Main's clock: the stamp file's read retries run on it. */
  readonly clock: ManualSendsClock;

  private constructor(parts: {
    readonly directory: string;
    readonly service: DesktopStateService;
    readonly disk: DesktopStateStore;
    readonly windows: PerWindowState;
    readonly store: LandingSendStore;
    readonly fs: FaultyLandingSendsFs;
    readonly clock: ManualSendsClock;
  }) {
    const { service, windows, store } = parts;
    this.directory = parts.directory;
    this.service = service;
    this.disk = parts.disk;
    this.windows = windows;
    this.store = store;
    this.fs = parts.fs;
    this.clock = parts.clock;
    service.setLandingStagingPlacement(
      landingStagingShown(
        windows,
        (id) => this.windowsById.has(id),
        () => null,
      ),
    );
    this.disposeFns.push(service.trackMirroredDraftRetirements(store));
    windows.bindDeliveredLandingDrafts(store);
    windows.followAcceptedClear(() => service.publishedClearRevision());
    registerLandingSendsIpc(this, store, windows);
    const onChange = (change: PerWindowStateChange): void => {
      // A window's own update is not echoed back to it, as in production.
      if (change.origin === "update" || change.origin === "clear") return;
      this.notify(change.windowId, (window) => {
        for (const handler of window.snapshotHandlers) handler(change.snapshot);
      });
    };
    windows.on("change", onChange);
    this.disposeFns.push(() => {
      windows.off("change", onChange);
    });
    const stopClear = service.onChange((change) => {
      if (change.kind === "cleared")
        void windows.clearLandingDrafts(change.revision);
    });
    this.disposeFns.push(stopClear);
  }

  /** A process start on `directory`, or on a new folder. */
  static async start(directory: string | null): Promise<LandingSendsTestMain> {
    const folder =
      directory ?? (await mkdtemp(join(tmpdir(), "traycer-landing-sends-")));
    const clock = new ManualSendsClock();
    const service = new DesktopStateService({
      directory: folder,
      routes: DESKTOP_STATE_ROUTES,
      fs: nodeDesktopStateFs,
      clock,
      logger: quietLogger,
    });
    await service.load();
    return LandingSendsTestMain.attach(service, folder, clock);
  }

  static async attach(
    service: DesktopStateService,
    folder: string,
    clock: ManualSendsClock,
  ): Promise<LandingSendsTestMain> {
    return LandingSendsTestMain.attachWithDraftAccount(
      service,
      folder,
      clock,
      null,
    );
  }

  static async attachWithDraftAccount(
    service: DesktopStateService,
    folder: string,
    clock: ManualSendsClock,
    session: DesktopStateAdmissionSession | null,
  ): Promise<LandingSendsTestMain> {
    return LandingSendsTestMain.attachWithDraftAccountAndWindows(
      [service, folder, clock, session],
      () => () => undefined,
    );
  }

  /** Install account projection before recovery delivery binds to the window store. */
  static async attachWithDraftAccountAndWindows(
    [service, folder, clock, session]: DraftAccountArgs,
    bindWindows: (windows: PerWindowState) => () => void,
  ): Promise<LandingSendsTestMain> {
    const disk = new DesktopStateStore({
      filePath: join(folder, "desktop-windows.json"),
      logger: { warn: () => undefined, error: () => undefined },
    });
    await disk.load();
    const stopClearFence = disk.bindClearFence(service);
    let store: LandingSendStore | null = null;
    let disposeBinding: (() => void) | null = null;
    let attached: LandingSendsTestMain;
    try {
      const fs = new FaultyLandingSendsFs();
      store = new LandingSendStore({
        directory: folder,
        fs,
        clock,
        logger: quietLogger,
        ledger: service,
      });
      if (session !== null) store.bindDraftAccountSession(session);
      store.load();
      const windows = new PerWindowState(disk);
      disposeBinding = bindWindows(windows);
      attached = new LandingSendsTestMain({
        directory: folder,
        service,
        disk,
        windows,
        store,
        fs,
        clock,
      });
    } catch (error) {
      const failures: unknown[] = [error];
      for (const cleanup of [
        disposeBinding,
        stopClearFence,
        store === null ? null : () => store?.dispose(),
      ]) {
        if (cleanup === null) continue;
        try {
          cleanup();
        } catch (cleanupError) {
          failures.push(cleanupError);
        }
      }
      try {
        await disk.flush();
      } catch (flushError) {
        failures.push(flushError);
      }
      if (failures.length === 1) throw error;
      throw new AggregateError(failures);
    }
    attached.disposeFns.push(stopClearFence, disposeBinding);
    return attached;
  }

  handleSync(
    channel: string,
    compute: (
      event: { readonly sender: LandingSendContents },
      ...args: unknown[]
    ) => unknown,
  ): void {
    void channel;
    this.compute = compute;
  }

  fanOut(channel: string, payload: unknown): void {
    if (channel === RunnerHostEvent.landingSendsChange)
      for (const watch of [...this.viewWatchers]) watch();
    for (const windowId of this.windowsById.keys()) {
      this.notify(windowId, (window) => {
        if (channel === RunnerHostEvent.landingDraftRetirementsChange) {
          for (const handler of window.retirementHandlers)
            handler(payload as LandingDraftRetirementSnapshot);
        } else {
          for (const handler of window.stampHandlers)
            handler(payload as LandingSendsView | null);
        }
      });
    }
  }

  private notify(windowId: string, deliver: (window: TestWindow) => void) {
    const window = this.windowsById.get(windowId);
    if (window === undefined) return;
    if (window.delivers) deliver(window);
    else window.held.push(() => deliver(window));
  }

  /** `windowId`'s preload: its landing sends channel and its window state. */
  openWindow(windowId: string): {
    readonly document: TestSendDocument;
    readonly landingSends: LandingSendsBridge;
    readonly updateWindowState: (
      patch: Parameters<PerWindowState["update"]>[1],
    ) => Promise<unknown>;
    readonly onSnapshot: (
      handler: (snapshot: DesktopPerWindowSnapshot) => void,
    ) => void;
    readonly firstSnapshot: () => DesktopPerWindowSnapshot;
  } {
    const previous = this.windowsById.get(windowId);
    previous?.contents.navigate();
    const window: TestWindow = {
      contents:
        previous?.contents ?? new TestSendDocument(this.nextContentsId++),
      stampHandlers: new Set(),
      retirementHandlers: new Set(),
      snapshotHandlers: new Set(),
      delivers: true,
      held: [],
      loseNextReply: null,
    };
    this.windowsById.set(windowId, window);
    for (const listener of [...this.registryListeners]) listener();
    return {
      document: window.contents,
      landingSends: {
        call: (request) => {
          if (this.compute === null)
            return { kind: "unavailable", reason: "main stopped" };
          const answer: unknown = this.compute(
            { sender: window.contents },
            request,
          );
          if (window.loseNextReply === request.kind) {
            window.loseNextReply = null;
            return { kind: "unavailable", reason: "main did not answer" };
          }
          return answer as LandingSendsResponse;
        },
        onRetirementsChange: (handler) => {
          window.retirementHandlers.add(handler);
          return {
            dispose: () => {
              window.retirementHandlers.delete(handler);
            },
          };
        },
        onChange: (handler) => {
          window.stampHandlers.add(handler);
          return {
            dispose: () => {
              window.stampHandlers.delete(handler);
            },
          };
        },
      },
      updateWindowState: (patch) =>
        this.compute === null
          ? Promise.reject(new Error("main stopped"))
          : this.windows.update(windowId, patch),
      onSnapshot: (handler) => {
        window.snapshotHandlers.add(handler);
      },
      firstSnapshot: () => this.windows.landingProjection(windowId),
    };
  }

  /** Hold `windowId`'s notices from main until `deliver`. */
  hold(windowId: string): void {
    const window = this.windowsById.get(windowId);
    if (window !== undefined) window.delivers = false;
  }

  deliver(windowId: string): void {
    const window = this.windowsById.get(windowId);
    if (window === undefined) return;
    window.delivers = true;
    for (const notice of window.held.splice(0)) notice();
  }

  /** The window closes: it leaves the registry, as main's registry says. */
  closeWindow(windowId: string): void {
    this.windowsById.get(windowId)?.contents.destroy();
    this.windowsById.delete(windowId);
    for (const listener of [...this.registryListeners]) listener();
  }

  loseRenderer(windowId: string): void {
    this.windowsById.get(windowId)?.contents.emit("render-process-gone");
  }

  /** Main processes the request before its answer is lost. */
  loseNextReply(windowId: string, kind: LandingSendsRequest["kind"]): void {
    const window = this.windowsById.get(windowId);
    if (window !== undefined) window.loseNextReply = kind;
  }

  /**
   * Main's view once `accepts` holds: now, or at the first landing-sends
   * notice main publishes after which it does, however its windows hold.
   */
  whenView(
    accepts: (view: LandingSendsView) => boolean,
  ): Promise<LandingSendsView> {
    return new Promise((resolve) => {
      const check = (): void => {
        const view = this.store.view();
        if (view === null || !accepts(view)) return;
        this.viewWatchers.delete(check);
        resolve(view);
      };
      this.viewWatchers.add(check);
      check();
    });
  }

  /** Main's view right now. */
  view(): LandingSendsView {
    const view = this.store.view();
    if (view === null) throw new Error("main does not serve the landing sends");
    return view;
  }

  /** The landing draft ids main holds for `windowId`. */
  draftIds(windowId: string): string[] {
    return this.windows.get(windowId).landingDrafts.map(({ id }) => id);
  }

  /** Quit: main drains its writes, then stops. */
  async close(): Promise<void> {
    let drainError: unknown = null;
    let drainFailed = false;
    try {
      await drainQuitState({
        endPicksCopy: () => this.store.flushLandingRetirementsAtQuit(),
        windows: this.disk,
        service: this.service,
      });
    } catch (error) {
      drainFailed = true;
      drainError = error;
    } finally {
      this.stop();
    }
    const settled = await Promise.allSettled([
      this.disk.flush(),
      this.service.flush(),
    ]);
    if (drainFailed) throw drainError;
    for (const result of settled) {
      if (result.status === "rejected") throw result.reason;
    }
  }

  /** Stop without a graceful flush. */
  stop(): void {
    this.compute = null;
    for (const dispose of this.disposeFns.splice(0)) dispose();
    this.store.dispose();
  }

  async remove(): Promise<void> {
    this.stop();
    await this.service.flush();
    await this.disk.flush();
    await rm(this.directory, { recursive: true, force: true });
  }
}
