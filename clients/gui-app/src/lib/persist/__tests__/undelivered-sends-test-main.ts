import { EventEmitter } from "node:events";
import { mkdtemp, rm } from "node:fs/promises";
import { sendsLegacyApplier } from "../../../../../desktop/src/electron-main/desktop-state/legacy-appliers";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  DesktopStateService,
  nodeDesktopStateFs,
  type DesktopStateClock,
  type DesktopStateLogger,
} from "../../../../../desktop/src/electron-main/desktop-state/desktop-state-service";
import { DESKTOP_STATE_ROUTES } from "../../../../../desktop/src/electron-main/desktop-state/desktop-state-routes";
import {
  nodeUndeliveredSendsFs,
  UndeliveredSendsStore,
  type UndeliveredSendsFs,
} from "../../../../../desktop/src/electron-main/desktop-state/undelivered-sends-store";
import type { DesktopStateAdmissions } from "../../../../../desktop/src/electron-main/desktop-state/desktop-state-admissions";
import type { DraftImageStore } from "../../../../../desktop/src/electron-main/draft-images/draft-image-store";
import type { PerWindowState } from "../../../../../desktop/src/electron-main/windows/per-window-state";
import {
  registerPendingLandingReturnIpc,
  type PendingLandingReturnIpcEvent,
} from "../../../../../desktop/src/electron-main/ipc/pending-landing-return-ipc";
import { PendingLandingReturnMain } from "../../../../../desktop/src/electron-main/ipc/pending-landing-return-main";
import {
  captureUndeliveredSendsNotifier,
  registerUndeliveredSendsIpc,
  type UndeliveredSendsIpcBridge,
} from "../../../../../desktop/src/electron-main/ipc/undelivered-sends-ipc";
import {
  RunnerHostInvoke,
  RunnerHostSync,
} from "../../../../../desktop/src/ipc-contracts/ipc-channels";
import type { UndeliveredSendsResponse } from "@traycer-clients/shared/undelivered-sends-operations";
import type { UndeliveredSendsBridge } from "@/lib/persist/undelivered-sends-port";

const quietLogger: DesktopStateLogger = {
  info: () => undefined,
  warn: () => undefined,
  error: () => undefined,
};

/** Timers fire only when a test advances the clock. */
export class ManualSendsClock implements DesktopStateClock {
  private time = 1_735_689_600_000;
  private timers: { at: number; callback: () => void; live: boolean }[] = [];

  now(): number {
    return this.time;
  }

  schedule(delayMs: number, callback: () => void): { cancel(): void } {
    const timer = { at: this.time + delayMs, callback, live: true };
    this.timers.push(timer);
    return {
      cancel: () => {
        timer.live = false;
      },
    };
  }

  advance(ms: number): void {
    this.time += ms;
    const due = this.timers.filter((t) => t.live && t.at <= this.time);
    this.timers = this.timers.filter((t) => t.live && t.at > this.time);
    for (const timer of due) timer.callback();
  }
}

export class TestSendDocument extends EventEmitter {
  mainFrame = {};
  private destroyed = false;

  constructor(readonly id: number) {
    super();
  }

  isDestroyed(): boolean {
    return this.destroyed;
  }

  navigate(): void {
    this.mainFrame = {};
    this.emit("did-navigate");
  }

  destroy(): void {
    if (this.destroyed) return;
    this.destroyed = true;
    try {
      this.emit("destroyed");
    } finally {
      this.removeAllListeners();
    }
  }
}

interface TestWindow {
  readonly document: TestSendDocument;
  readonly handlers: Set<(keys: readonly string[]) => void>;
  delivers: boolean;
  readonly held: (readonly string[])[];
}

/**
 * The main process for undelivered sends: the real preference service and
 * sends store on one folder, reached through the real IPC module. A window's
 * change notices can be held in transit.
 */
export class UndeliveredSendsTestMain implements UndeliveredSendsIpcBridge {
  readonly disposeFns: Array<() => void> = [];
  private readonly syncHandlers = new Map<
    string,
    (event: PendingLandingReturnIpcEvent, ...args: unknown[]) => unknown
  >();
  private readonly invokeHandlers = new Map<
    string,
    (event: PendingLandingReturnIpcEvent, ...args: unknown[]) => unknown
  >();
  private readonly windows = new Map<string, TestWindow>();
  private nextDocumentId = 0;
  private pendingLandingReturns: PendingLandingReturnMain | null = null;
  private readonly invalidatePendingLandingReturns = (
    keys: readonly string[],
    wholeStore: boolean,
  ): void => {
    this.pendingLandingReturns?.invalidate(keys, wholeStore);
  };
  readonly windowRegistry = {
    records: (): readonly { readonly windowId: string }[] =>
      [...this.windows.keys()].map((windowId) => ({ windowId })),
    getRecordByWebContentsId: (
      webContentsId: number,
    ): { readonly windowId: string } | null => {
      for (const [windowId, window] of this.windows) {
        if (window.document.id === webContentsId) return { windowId };
      }
      return null;
    },
  };

  private constructor(
    readonly directory: string,
    readonly service: DesktopStateService,
    readonly store: UndeliveredSendsStore,
    readonly clock: ManualSendsClock,
  ) {
    registerUndeliveredSendsIpc(
      this,
      store,
      this.invalidatePendingLandingReturns,
    );
  }

  attachPendingLandingReturn(
    accounts: DesktopStateAdmissions,
    windows: PerWindowState,
    images: DraftImageStore,
  ): void {
    if (this.pendingLandingReturns !== null)
      throw new Error("pending landing returns are already attached");
    const returns = new PendingLandingReturnMain(
      accounts,
      windows,
      this.service,
      this.store,
      images,
      (document) => {
        const windowId = this.windowRegistry.getRecordByWebContentsId(
          document.id,
        )?.windowId;
        return windowId !== undefined &&
          this.windows.get(windowId)?.document === document &&
          !document.isDestroyed()
          ? windowId
          : null;
      },
      (writer) =>
        captureUndeliveredSendsNotifier(
          this,
          writer,
          this.invalidatePendingLandingReturns,
        ),
    );
    this.pendingLandingReturns = returns;
    registerPendingLandingReturnIpc(this, returns);
  }

  /** A process start on `directory`, or on a new folder. */
  static async start(
    directory: string | null,
    fs: UndeliveredSendsFs,
  ): Promise<UndeliveredSendsTestMain> {
    const folder =
      directory ?? (await mkdtemp(join(tmpdir(), "traycer-sends-test-")));
    const clock = new ManualSendsClock();
    const service = new DesktopStateService({
      directory: folder,
      routes: DESKTOP_STATE_ROUTES,
      fs: nodeDesktopStateFs,
      clock,
      logger: quietLogger,
    });
    await service.load();
    return UndeliveredSendsTestMain.attach({
      service,
      folder,
      clock,
      fs,
    });
  }

  static async attach(input: {
    readonly service: DesktopStateService;
    readonly folder: string;
    readonly clock: ManualSendsClock;
    readonly fs: UndeliveredSendsFs;
  }): Promise<UndeliveredSendsTestMain> {
    const { service, folder, clock, fs } = input;
    const store = new UndeliveredSendsStore({
      directory: folder,
      fs,
      clock,
      logger: quietLogger,
      ledger: service,
    });
    store.load();
    // As desktop startup registers it.
    service.registerLegacyFamily("sends", sendsLegacyApplier(store));
    await service.recoverLegacy();
    return new UndeliveredSendsTestMain(folder, service, store, clock);
  }

  static startDefault(): Promise<UndeliveredSendsTestMain> {
    return UndeliveredSendsTestMain.start(null, nodeUndeliveredSendsFs);
  }

  handleSync(
    channel: string,
    compute: (
      event: PendingLandingReturnIpcEvent,
      ...args: unknown[]
    ) => unknown,
  ): void {
    this.syncHandlers.set(channel, compute);
  }

  handleInvoke(
    channel: string,
    compute: (
      event: PendingLandingReturnIpcEvent,
      ...args: unknown[]
    ) => unknown,
  ): void {
    this.invokeHandlers.set(channel, compute);
  }

  fanOut(channel: string, payload: unknown): void {
    for (const windowId of this.windows.keys()) {
      this.safeSendToWindow(windowId, channel, payload);
    }
  }

  safeSendToWindow(windowId: string, channel: string, payload: unknown): void {
    void channel;
    const window = this.windows.get(windowId);
    if (window === undefined || !Array.isArray(payload)) return;
    const keys = payload.filter((key) => typeof key === "string");
    if (!window.delivers) {
      window.held.push(keys);
      return;
    }
    for (const handler of window.handlers) handler(keys);
  }

  /** The bridge `windowId`'s preload would hand its renderer. */
  bridgeFor(windowId: string): UndeliveredSendsBridge {
    this.closeWindow(windowId);
    return this.bridgeForDocument(
      windowId,
      new TestSendDocument(++this.nextDocumentId),
    );
  }

  /** One renderer supplies the same sender to both landing and pending IPC. */
  bridgeForDocument(
    windowId: string,
    document: TestSendDocument,
  ): UndeliveredSendsBridge {
    if (document.isDestroyed())
      throw new Error("cannot bind a closed document");
    const previous = this.windows.get(windowId);
    const owner = this.windowRegistry.getRecordByWebContentsId(document.id);
    if (owner !== null && owner.windowId !== windowId)
      throw new Error("document belongs to another window");
    if (previous?.document === document)
      throw new Error("document already has a pending bridge");
    if (previous !== undefined) this.closeWindow(windowId);
    if (this.nextDocumentId < document.id) this.nextDocumentId = document.id;
    const window: TestWindow = {
      document,
      handlers: new Set(),
      delivers: true,
      held: [],
    };
    this.windows.set(windowId, window);
    const event: PendingLandingReturnIpcEvent = {
      sender: document,
      senderFrame: document.mainFrame,
    };
    const sendSync = (channel: string, request: unknown): unknown => {
      const handler = this.syncHandlers.get(channel);
      if (handler === undefined) throw new Error("no sync handler registered");
      return handler(event, request);
    };
    const bridge: UndeliveredSendsBridge = {
      call: (request) => {
        const answer = sendSync(RunnerHostSync.undeliveredSends, request);
        if (typeof answer !== "object" || answer === null) {
          return { kind: "unavailable", reason: "main did not answer" };
        }
        return answer as UndeliveredSendsResponse;
      },
      onChange: (handler) => {
        window.handlers.add(handler);
        return {
          dispose: () => {
            window.handlers.delete(handler);
          },
        };
      },
    };
    if (this.pendingLandingReturns === null) return bridge;
    return {
      ...bridge,
      prepareLandingReturn: async (request) => {
        const handler = this.invokeHandlers.get(
          RunnerHostInvoke.pendingLandingReturnPrepare,
        );
        if (handler === undefined)
          throw new Error("no pending return handler registered");
        return await handler(event, request);
      },
      finishLandingReturn: (request): unknown =>
        sendSync(RunnerHostSync.pendingLandingReturn, request),
    };
  }

  /** The window closes: main no longer counts its renderer. */
  closeWindow(windowId: string): void {
    const window = this.windows.get(windowId);
    this.windows.delete(windowId);
    window?.document.destroy();
  }

  /** Hold `windowId`'s change notices until `deliver`. */
  hold(windowId: string): void {
    const window = this.windows.get(windowId);
    if (window !== undefined) window.delivers = false;
  }

  deliver(windowId: string): void {
    const window = this.windows.get(windowId);
    if (window === undefined) return;
    window.delivers = true;
    for (const keys of window.held.splice(0)) {
      for (const handler of window.handlers) handler(keys);
    }
  }

  /** What main has for `key` right now. */
  read(key: string): string | null {
    const answer = this.store.call(
      { kind: "get", key },
      { windowId: null },
    ).response;
    if (answer.kind !== "value") throw new Error(`answered ${answer.kind}`);
    return answer.value;
  }

  /** Quit: main drains its writes, the import ledger included, then stops. */
  async close(): Promise<void> {
    await this.service.flush();
    for (const windowId of this.windows.keys()) this.closeWindow(windowId);
    for (const dispose of this.disposeFns.splice(0)) dispose();
    this.store.dispose();
  }

  async remove(): Promise<void> {
    await this.close();
    await rm(this.directory, { recursive: true, force: true });
  }
}
