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
  UNDELIVERED_SENDS_STALE_TOMBSTONES_KEPT,
  UndeliveredSendsStore,
  type UndeliveredSendsFs,
} from "../../../../../desktop/src/electron-main/desktop-state/undelivered-sends-store";
import {
  registerUndeliveredSendsIpc,
  type UndeliveredSendsIpcBridge,
} from "../../../../../desktop/src/electron-main/ipc/undelivered-sends-ipc";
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

interface TestWindow {
  readonly webContentsId: number;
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
  private compute:
    | ((
        event: { readonly sender: { readonly id: number } },
        ...args: unknown[]
      ) => unknown)
    | null = null;
  private readonly windows = new Map<string, TestWindow>();
  readonly windowRegistry = {
    records: (): readonly { readonly windowId: string }[] =>
      [...this.windows.keys()].map((windowId) => ({ windowId })),
    getRecordByWebContentsId: (
      webContentsId: number,
    ): { readonly windowId: string } | null => {
      for (const [windowId, window] of this.windows) {
        if (window.webContentsId === webContentsId) return { windowId };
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
    registerUndeliveredSendsIpc(this, store);
  }

  /** A process start on `directory`, or on a new folder. */
  static start(
    directory: string | null,
    fs: UndeliveredSendsFs,
  ): Promise<UndeliveredSendsTestMain> {
    return UndeliveredSendsTestMain.startKeeping(
      directory,
      fs,
      UNDELIVERED_SENDS_STALE_TOMBSTONES_KEPT,
    );
  }

  /** A process start whose store keeps `staleTombstonesKept` for stale windows. */
  static async startKeeping(
    directory: string | null,
    fs: UndeliveredSendsFs,
    staleTombstonesKept: number,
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
      staleTombstonesKept,
    });
  }

  static async attach(input: {
    readonly service: DesktopStateService;
    readonly folder: string;
    readonly clock: ManualSendsClock;
    readonly fs: UndeliveredSendsFs;
    readonly staleTombstonesKept: number;
  }): Promise<UndeliveredSendsTestMain> {
    const { service, folder, clock, fs, staleTombstonesKept } = input;
    const store = new UndeliveredSendsStore({
      directory: folder,
      fs,
      clock,
      logger: quietLogger,
      ledger: service,
      staleTombstonesKept,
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
      event: { readonly sender: { readonly id: number } },
      ...args: unknown[]
    ) => unknown,
  ): void {
    void channel;
    this.compute = compute;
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
    const window: TestWindow = {
      webContentsId: this.windows.size + 1,
      handlers: new Set(),
      delivers: true,
      held: [],
    };
    this.windows.set(windowId, window);
    return {
      call: (request) => {
        if (this.compute === null) throw new Error("no handler registered");
        const answer: unknown = this.compute(
          { sender: { id: window.webContentsId } },
          request,
        );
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
  }

  /** The window closes: main no longer counts its renderer. */
  closeWindow(windowId: string): void {
    this.windows.delete(windowId);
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
      { windowId: null, liveWindowIds: [...this.windows.keys()] },
    ).response;
    if (answer.kind !== "value") throw new Error(`answered ${answer.kind}`);
    return answer.value;
  }

  /** Quit: main drains its writes, the import ledger included, then stops. */
  async close(): Promise<void> {
    await this.service.flush();
    for (const dispose of this.disposeFns.splice(0)) dispose();
    this.store.dispose();
  }

  async remove(): Promise<void> {
    await this.close();
    await rm(this.directory, { recursive: true, force: true });
  }
}
