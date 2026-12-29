import * as os from "node:os";
import {
  app,
  BrowserWindow,
  session,
  WebContentsView,
  type Event as ElectronEvent,
  type RenderProcessGoneDetails,
  type WebFrameMain,
} from "electron";
import type { NativeCaptureVideoHelperCdpMethod } from "@traycer/protocol/host/browser/native-capture";
import { isRecord } from "../guards";
import type { BrowserViewEntry } from "../manager/browser-view-entry";
import type { BrowserViewGuestDrawing } from "../manager/browser-view-guest-drawing";
import type { NativeCaptureVideoHelperCallbacks } from "./native-capture-source";

const HELPER_BOUNDS = { x: 0, y: 0, width: 16, height: 16 } as const;
const CPU_SAMPLE_INTERVAL_MS = 2_000;
const SYSTEM_CPU_SHORT_RATIO = 0.85;
/**
 * The Electron app's processes together use about 1.4 cores, on a machine
 * that is itself at least this busy. A machine with cores to spare keeps the
 * sharp picture however much the app uses.
 */
const APP_CPU_SHORT_PERCENT = 140;
const APP_CPU_SHORT_SYSTEM_RATIO = 0.6;
const STATIC_REPAINT_FOLLOWUP_DELAYS_MS = [30, 100, 220, 400] as const;
/** Keep change-driven mainFrame capture ahead of the helper 20s idle stall probe (10s = 0.1 fps). */
const IDLE_KEEPALIVE_TICKS = 5;
/**
 * Takes `getUserMedia` away from the helper page, in every form: Electron
 * answers its older screen capture form with the whole screen, under the same
 * permission as the capture of the tab. The page captures with
 * `getDisplayMedia` only.
 */
const REMOVE_SCREEN_CAPTURE_CALL = `(() => {
  const owners = [
    [globalThis.MediaDevices ? MediaDevices.prototype : null, "getUserMedia"],
    [Navigator.prototype, "getUserMedia"],
    [Navigator.prototype, "webkitGetUserMedia"],
    [Navigator.prototype, "mozGetUserMedia"],
  ];
  for (const [owner, key] of owners) {
    if (owner === null) continue;
    try {
      Object.defineProperty(owner, key, {
        value: undefined,
        writable: false,
        configurable: false,
      });
    } catch {}
  }
})()`;
/** Only reads: a page the removal never ran on must fail the check. */
const SCREEN_CAPTURE_CALL_REMOVED = `(
  navigator.mediaDevices?.getUserMedia === undefined &&
  navigator.getUserMedia === undefined &&
  navigator.webkitGetUserMedia === undefined
)`;

export interface DesktopVideoHelperDebugger {
  attach(protocolVersion: string): void;
  detach(): void;
  isAttached(): boolean;
  sendCommand(
    method: string,
    commandParams: Record<string, unknown>,
  ): Promise<unknown>;
  on(
    event: "message",
    listener: (event: unknown, method: string, params: unknown) => void,
  ): void;
  on(event: "detach", listener: (event: unknown, reason: string) => void): void;
  removeAllListeners(): void;
}

export interface DesktopVideoHelperWebContents {
  readonly debugger: DesktopVideoHelperDebugger;
  isDestroyed(): boolean;
  loadURL(url: string): Promise<void>;
  close(): void;
  setWindowOpenHandler(handler: () => { readonly action: "deny" }): void;
  on(
    event: "will-navigate",
    listener: (event: { preventDefault(): void }, url: string) => void,
  ): void;
  on(
    event: "render-process-gone",
    listener: (event: ElectronEvent, details: RenderProcessGoneDetails) => void,
  ): void;
  on(
    event: "frame-created",
    listener: (
      event: ElectronEvent,
      details: { readonly frame: { readonly parent: unknown } | null },
    ) => void,
  ): void;
  removeAllListeners(): void;
}

export interface DesktopVideoHelperView {
  readonly webContents: DesktopVideoHelperWebContents;
  setBounds(bounds: {
    readonly x: number;
    readonly y: number;
    readonly width: number;
    readonly height: number;
  }): void;
}

export interface DesktopVideoHelperWindow {
  isDestroyed(): boolean;
  destroy(): void;
  addView(view: DesktopVideoHelperView): void;
  removeView(view: DesktopVideoHelperView): void;
  onClosed(listener: () => void): void;
}

/** What the helper page is allowed, by the origin or URL Electron reports. */
export interface DesktopVideoHelperPermissions {
  /**
   * A granted `media` check opens no device. It is what makes the helper
   * offer its real addresses on every interface instead of `.local` names a
   * phone may not resolve.
   */
  allowsCheck(permission: string, requestingOrigin: string): boolean;
  /**
   * A request is what opens a device or a capture. Only a capture of video
   * from the page itself is granted: the page runs code the host sends, and
   * it must never reach this computer's camera, microphone or system sound.
   */
  allowsRequest(
    permission: string,
    requestingUrl: string,
    mediaTypes: readonly string[],
    isMainFrame: boolean,
  ): boolean;
}

export interface DesktopVideoHelperPartition {
  configureForTarget(
    permissions: DesktopVideoHelperPermissions,
    readTargetMainFrame: () => WebFrameMain | null,
  ): void;
  clearHandlers(): void;
}

export interface DesktopVideoHelperRuntime {
  createHiddenWindow(): DesktopVideoHelperWindow;
  createPartition(partitionName: string): DesktopVideoHelperPartition;
  createView(partitionName: string): DesktopVideoHelperView;
  /** True when the desktop machine or Electron app is currently short of CPU. */
  readCpuShortage(): boolean;
  scheduleInterval(fn: () => void, intervalMs: number): () => void;
  scheduleTimeout(fn: () => void, delayMs: number): () => void;
}

export interface CpuTickSnapshot {
  readonly busy: number;
  readonly total: number;
}

function readCpuTicks(): CpuTickSnapshot {
  let busy = 0;
  let total = 0;
  for (const cpu of os.cpus()) {
    const { user, nice, sys, irq, idle } = cpu.times;
    const active = user + nice + sys + irq;
    busy += active;
    total += active + idle;
  }
  return { busy, total };
}

/** The app's processes' CPU use since the last read, as Electron reports it. */
function readAppCpuPercent(): number {
  if (typeof app?.getAppMetrics !== "function") return 0;
  let appPercent = 0;
  for (const metric of app.getAppMetrics()) {
    const percent = metric.cpu?.percentCPUUsage;
    if (
      typeof percent === "number" &&
      Number.isFinite(percent) &&
      percent > 0
    ) {
      appPercent += percent;
    }
  }
  return appPercent;
}

/**
 * Electron measures a process's usage since the last time it was asked, so
 * the app's usage is read on every tick, and once at the start: a tick that
 * skipped it would leave the next one averaging over several.
 */
export function createCpuShortageReader(
  readTicks: () => CpuTickSnapshot,
  readAppPercent: () => number,
): () => boolean {
  let previous = readTicks();
  readAppPercent();
  return () => {
    const next = readTicks();
    const appPercent = readAppPercent();
    const busyDelta = next.busy - previous.busy;
    const totalDelta = next.total - previous.total;
    previous = next;
    const systemRatio = totalDelta > 0 ? busyDelta / totalDelta : 0;
    if (systemRatio >= SYSTEM_CPU_SHORT_RATIO) return true;
    if (systemRatio < APP_CPU_SHORT_SYSTEM_RATIO) return false;
    // Electron divides each process's usage by the processor count, so the
    // sum is a share of the whole machine, not of one core.
    return appPercent * os.cpus().length >= APP_CPU_SHORT_PERCENT;
  };
}

function createDefaultRuntime(): DesktopVideoHelperRuntime {
  const readCpuShortage = createCpuShortageReader(
    readCpuTicks,
    readAppCpuPercent,
  );
  return {
    createHiddenWindow: () => {
      const win = new BrowserWindow({
        width: HELPER_BOUNDS.width,
        height: HELPER_BOUNDS.height,
        show: false,
      });
      return {
        isDestroyed: () => win.isDestroyed(),
        destroy: () => {
          if (!win.isDestroyed()) win.destroy();
        },
        addView: (view) => {
          if (!win.isDestroyed() && view instanceof WebContentsView) {
            win.contentView.addChildView(view);
          }
        },
        removeView: (view) => {
          if (!win.isDestroyed() && view instanceof WebContentsView) {
            win.contentView.removeChildView(view);
          }
        },
        onClosed: (listener) => {
          win.once("closed", listener);
        },
      };
    },
    createPartition: (partitionName) => {
      const part = session.fromPartition(partitionName, { cache: false });
      return {
        configureForTarget: (permissions, readTargetMainFrame) => {
          part.setSSLConfig({ minVersion: "tls1.2" });
          part.setDevicePermissionHandler(() => false);
          part.setUSBProtectedClassesHandler(() => []);
          part.setBluetoothPairingHandler((_details, callback) => {
            callback({ confirmed: false });
          });
          part.setPermissionCheckHandler((_wc, permission, requestingOrigin) =>
            permissions.allowsCheck(permission, requestingOrigin),
          );
          part.setPermissionRequestHandler(
            (_wc, permission, callback, details) => {
              callback(
                permissions.allowsRequest(
                  permission,
                  details.requestingUrl ?? "",
                  "mediaTypes" in details ? (details.mediaTypes ?? []) : [],
                  details.isMainFrame,
                ),
              );
            },
          );
          part.setDisplayMediaRequestHandler((_request, callback) => {
            const frame = readTargetMainFrame();
            if (frame === null) {
              callback({});
              return;
            }
            callback({ video: frame });
          });
        },
        clearHandlers: () => {
          // Refusing, not unset: with no handler Electron grants, and a page
          // that is closing can still ask.
          part.setDisplayMediaRequestHandler((_request, callback) => {
            callback({});
          });
          part.setPermissionCheckHandler(() => false);
          part.setPermissionRequestHandler((_wc, _permission, callback) => {
            callback(false);
          });
          void part.clearStorageData().catch(() => undefined);
        },
      };
    },
    createView: (partitionName) => {
      const view = new WebContentsView({
        webPreferences: {
          partition: partitionName,
          contextIsolation: true,
          nodeIntegration: false,
          sandbox: true,
          backgroundThrottling: false,
        },
      });
      return view;
    },
    readCpuShortage,
    scheduleInterval: (fn, intervalMs) => {
      const timer = setInterval(fn, intervalMs);
      timer.unref?.();
      return () => clearInterval(timer);
    },
    scheduleTimeout: (fn, delayMs) => {
      const timer = setTimeout(fn, delayMs);
      timer.unref?.();
      return () => clearTimeout(timer);
    },
  };
}

function parseLoopbackHelperOrigin(rawUrl: string): string {
  let parsed: URL;
  try {
    parsed = new URL(rawUrl);
  } catch {
    throw new Error("Invalid video helper URL.");
  }
  const loopbackHost =
    parsed.hostname === "127.0.0.1" ||
    parsed.hostname === "[::1]" ||
    parsed.hostname === "localhost";
  if (
    parsed.protocol !== "http:" ||
    !loopbackHost ||
    !parsed.pathname.endsWith("/browser-helper")
  ) {
    throw new Error(
      "Video helper URL must target the local browser-helper path.",
    );
  }
  return parsed.origin;
}

function annotateCpuShortageSignals(
  cdpResponse: unknown,
  cpuShort: boolean,
): unknown {
  if (!cpuShort || !isRecord(cdpResponse)) return cdpResponse;
  const result = cdpResponse["result"];
  if (!isRecord(result)) return cdpResponse;
  const value = result["value"];
  if (!Array.isArray(value)) return cdpResponse;
  let mutated = false;
  const mapped = value.map((item: unknown) => {
    if (
      isRecord(item) &&
      item["kind"] === "capturePacing" &&
      item["limitation"] === "none"
    ) {
      mutated = true;
      return {
        ...item,
        cpuLimited: true,
        limitation: "cpu",
      };
    }
    return item;
  });
  if (!mutated) return cdpResponse;
  return {
    ...cdpResponse,
    result: {
      ...result,
      value: mapped,
    },
  };
}

type ViewportProbe = (expression: string) => (() => void) | null;

function falseEvaluation(response: unknown): boolean {
  if (!isRecord(response) || response["exceptionDetails"] !== undefined)
    return false;
  const result = response["result"];
  return (
    isRecord(result) &&
    result["type"] === "boolean" &&
    result["value"] === false
  );
}

interface ActiveHelperRecord {
  readonly viewportProbe: ViewportProbe | undefined;
  readonly helperId: string;
  readonly owner: symbol;
  readonly entry: BrowserViewEntry;
  readonly partitionSlot: number;
  readonly partition: DesktopVideoHelperPartition;
  readonly view: DesktopVideoHelperView;
  readonly drawing: BrowserViewGuestDrawing;
  readonly callbacks: NativeCaptureVideoHelperCallbacks;
  readonly detachGuestDestroyed: () => void;
  cancelFollowupRepaint: (() => void) | null;
  closed: boolean;
  /** Settles when the helper closes, so an open still loading can end. */
  readonly whenClosed: Promise<void>;
  readonly settleClosed: () => void;
}

export interface DesktopVideoHelperHostOptions {
  readonly holdDrawn: (entry: BrowserViewEntry) => BrowserViewGuestDrawing;
  readonly runtime: DesktopVideoHelperRuntime | null;
}

/**
 * Hosts per-tab WebRTC capture helpers inside at most ONE hidden top-level
 * BrowserWindow for the entire desktop app. Each captured tab gets its own
 * isolated ephemeral in-memory partition whose display-media handler is bound
 * exclusively to that tab's guest `mainFrame`, and the single hidden window is
 * destroyed immediately whenever no tab is streaming video.
 */
export class DesktopVideoHelperHost {
  private readonly holdDrawn: (
    entry: BrowserViewEntry,
  ) => BrowserViewGuestDrawing;
  private readonly runtime: DesktopVideoHelperRuntime;
  private readonly helpers = new Map<string, ActiveHelperRecord>();
  private helperWindow: DesktopVideoHelperWindow | null = null;
  private stopCpuSampler: (() => void) | null = null;
  private cpuShort = false;
  private readonly partitionsBySlot = new Map<
    number,
    DesktopVideoHelperPartition
  >();
  private readonly usedPartitionSlots = new Set<number>();
  private disposed = false;

  constructor(options: DesktopVideoHelperHostOptions) {
    this.holdDrawn = options.holdDrawn;
    this.runtime = options.runtime ?? createDefaultRuntime();
  }

  activeHelperCount(): number {
    return this.helpers.size;
  }

  hasHelperWindow(): boolean {
    return this.helperWindow !== null && !this.helperWindow.isDestroyed();
  }

  async openHelper(input: {
    readonly viewportProbe?: ViewportProbe;
    readonly helperId: string;
    readonly owner: symbol;
    readonly entry: BrowserViewEntry;
    readonly url: string;
    readonly callbacks: NativeCaptureVideoHelperCallbacks;
  }): Promise<void> {
    if (this.disposed) {
      throw new Error("Desktop video helper host is disposed.");
    }
    if (input.entry.webContents.isDestroyed()) {
      throw new Error("The guest tab is closed.");
    }
    const allowedOrigin = parseLoopbackHelperOrigin(input.url);
    this.closeHelper(input.helperId, null);

    const drawing = this.holdDrawn(input.entry);
    let partitionSlot: number | null = null;
    let partition: DesktopVideoHelperPartition | null = null;
    let view: DesktopVideoHelperView | null = null;
    let win: DesktopVideoHelperWindow;
    try {
      const allocated = this.allocatePartitionSlot();
      partitionSlot = allocated.slot;
      partition = allocated.partition;
      view = this.runtime.createView(allocated.partitionName);
      win = this.ensureWindow();
    } catch (error) {
      if (view !== null && !view.webContents.isDestroyed()) {
        try {
          view.webContents.close();
        } catch {
          // Ignore close failure after partial setup error.
        }
      }
      try {
        partition?.clearHandlers();
      } catch {
        // Ignore handler reset failure after partial setup error.
      }
      if (partitionSlot !== null) {
        this.usedPartitionSlots.delete(partitionSlot);
      }
      drawing.release();
      this.teardownWindowIfIdle();
      throw error;
    }

    const onGuestDestroyed = (): void => {
      this.closeHelper(input.helperId, "guest-destroyed");
    };
    input.entry.webContents.on("destroyed", onGuestDestroyed);
    const closing = Promise.withResolvers<void>();
    const record: ActiveHelperRecord = {
      viewportProbe: input.viewportProbe,
      helperId: input.helperId,
      owner: input.owner,
      entry: input.entry,
      partitionSlot,
      partition,
      view,
      drawing,
      callbacks: input.callbacks,
      detachGuestDestroyed: () => {
        input.entry.webContents.off("destroyed", onGuestDestroyed);
      },
      cancelFollowupRepaint: null,
      closed: false,
      whenClosed: closing.promise,
      settleClosed: closing.resolve,
    };
    this.helpers.set(input.helperId, record);
    this.ensureCpuSampler();
    let restricted = false;

    try {
      // Electron reports an origin with a trailing slash, so the origins are
      // compared parsed, never as text.
      const isHelperUrl = (url: string): boolean =>
        URL.canParse(url) && new URL(url).origin === allowedOrigin;
      const permissions: DesktopVideoHelperPermissions = {
        allowsCheck: (permission, requestingOrigin) =>
          permission === "media" && isHelperUrl(requestingOrigin),
        allowsRequest: (permission, requestingUrl, mediaTypes, isMainFrame) =>
          restricted &&
          !record.closed &&
          isMainFrame &&
          permission === "display-capture" &&
          !mediaTypes.includes("audio") &&
          isHelperUrl(requestingUrl),
      };
      partition.configureForTarget(permissions, () => {
        if (record.closed || input.entry.webContents.isDestroyed()) {
          return null;
        }
        return input.entry.webContents.mainFrame ?? null;
      });
      view.webContents.setWindowOpenHandler(() => ({ action: "deny" }));
      view.webContents.on("will-navigate", (event, targetUrl) => {
        if (targetUrl !== input.url) event.preventDefault();
      });
      // The page creates no frame of its own. One made by code sent to it
      // would hold an untouched copy of the screen capture call, so the
      // helper ends with the first.
      view.webContents.on("frame-created", (_event, details) => {
        if (details.frame === null || details.frame.parent !== null) {
          this.closeHelper(input.helperId, "helper-frame-created");
        }
      });
      view.webContents.on("render-process-gone", (_event, details) => {
        this.closeHelper(
          input.helperId,
          `render-process-gone:${details.reason}`,
        );
      });
      win.addView(view);
      view.setBounds(HELPER_BOUNDS);

      await drawing.ready;
      if (record.closed || input.entry.webContents.isDestroyed()) {
        throw new Error("Video helper closed during guest draw setup.");
      }

      // An empty page first: the removal has to be in place before the
      // helper page's own scripts run, and it is installed through a page.
      await this.untilClosed(record, view.webContents.loadURL("about:blank"));
      view.webContents.debugger.attach("1.3");
      view.webContents.debugger.on("message", (_event, method, params) => {
        if (record.closed || method !== "Runtime.bindingCalled") return;
        if (!isRecord(params)) return;
        const name = params["name"];
        const payload = params["payload"];
        if (typeof name !== "string" || typeof payload !== "string") return;
        record.callbacks.onCdpEvent(record.helperId, "Runtime.bindingCalled", {
          name,
          payload,
        });
      });
      view.webContents.debugger.on("detach", (_event, reason) => {
        this.closeHelper(input.helperId, `debugger-detached:${reason}`);
      });

      // Chromium runs the script below only while the Page domain is enabled.
      await this.untilClosed(
        record,
        view.webContents.debugger.sendCommand("Page.enable", {}),
      );
      await this.untilClosed(
        record,
        view.webContents.debugger.sendCommand(
          "Page.addScriptToEvaluateOnNewDocument",
          { source: REMOVE_SCREEN_CAPTURE_CALL },
        ),
      );
      await this.untilClosed(record, view.webContents.loadURL(input.url));
      const removed = await this.untilClosed(
        record,
        view.webContents.debugger.sendCommand("Runtime.evaluate", {
          expression: SCREEN_CAPTURE_CALL_REMOVED,
          returnByValue: true,
        }),
      );
      if (
        !isRecord(removed) ||
        !isRecord(removed["result"]) ||
        removed["result"]["value"] !== true
      ) {
        throw new Error("Video helper page could not be restricted.");
      }
      restricted = true;
    } catch (error) {
      // A later open of the same id closed this helper and holds the id now.
      if (this.helpers.get(input.helperId) === record) {
        this.closeHelper(input.helperId, null);
      }
      throw error;
    }
  }

  /**
   * A step of an open. Closing a helper removes the listeners a load settles
   * on, so a helper closed meanwhile is told by the close itself.
   */
  private async untilClosed<T>(
    record: ActiveHelperRecord,
    step: Promise<T>,
  ): Promise<T> {
    const closed = record.whenClosed.then((): never => {
      throw new Error("Video helper closed while loading.");
    });
    const result = await Promise.race([step, closed]);
    if (record.closed || record.view.webContents.isDestroyed()) {
      throw new Error("Video helper closed while loading.");
    }
    return result;
  }

  async sendCdp(
    helperId: string,
    owner: symbol,
    method: NativeCaptureVideoHelperCdpMethod,
    params: Record<string, unknown>,
  ): Promise<unknown> {
    const record = this.helpers.get(helperId);
    if (
      record === undefined ||
      record.owner !== owner ||
      record.closed ||
      record.view.webContents.isDestroyed()
    ) {
      throw new Error("Video helper is not open.");
    }
    const failed =
      method === "Runtime.evaluate" && typeof params["expression"] === "string"
        ? record.viewportProbe?.(params["expression"])
        : null;
    const response = await record.view.webContents.debugger.sendCommand(
      method,
      params,
    );
    if (method === "Runtime.evaluate") {
      if (failed && falseEvaluation(response) && this.isOpen(record)) failed();
      return annotateCpuShortageSignals(response, this.cpuShort);
    }
    return response;
  }

  private isOpen(record: ActiveHelperRecord): boolean {
    return (
      this.helpers.get(record.helperId) === record &&
      !record.closed &&
      !record.view.webContents.isDestroyed() &&
      !record.entry.webContents.isDestroyed()
    );
  }

  repaint(helperId: string, owner: symbol): void {
    const record = this.helpers.get(helperId);
    if (record === undefined || record.owner !== owner || record.closed) return;
    if (!record.entry.webContents.isDestroyed()) {
      record.entry.webContents.invalidate();
    }
    record.cancelFollowupRepaint?.();
    const cancels = STATIC_REPAINT_FOLLOWUP_DELAYS_MS.map((delayMs) =>
      this.runtime.scheduleTimeout(() => {
        if (!record.closed && !record.entry.webContents.isDestroyed()) {
          record.entry.webContents.invalidate();
        }
      }, delayMs),
    );
    record.cancelFollowupRepaint = () => {
      for (const cancel of cancels) cancel();
    };
  }

  closeForOwner(helperId: string, owner: symbol): void {
    const record = this.helpers.get(helperId);
    if (record === undefined || record.owner !== owner) return;
    this.closeHelper(helperId, null);
  }

  closeAllForOwner(owner: symbol): void {
    for (const [helperId, record] of Array.from(this.helpers.entries())) {
      if (record.owner === owner) {
        this.closeHelper(helperId, null);
      }
    }
  }

  closeAllForEntry(entry: BrowserViewEntry): void {
    for (const [helperId, record] of Array.from(this.helpers.entries())) {
      if (record.entry === entry) {
        this.closeHelper(helperId, "guest-forgotten");
      }
    }
  }

  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    for (const helperId of Array.from(this.helpers.keys())) {
      this.closeHelper(helperId, null);
    }
    for (const partition of this.partitionsBySlot.values()) {
      try {
        partition.clearHandlers();
      } catch {
        // Best-effort partition cleanup on shutdown.
      }
    }
    this.partitionsBySlot.clear();
    this.usedPartitionSlots.clear();
    this.teardownWindowIfIdle();
  }

  private allocatePartitionSlot(): {
    readonly slot: number;
    readonly partitionName: string;
    readonly partition: DesktopVideoHelperPartition;
  } {
    let slot = 0;
    while (this.usedPartitionSlots.has(slot)) {
      slot += 1;
    }
    const partitionName = `video-helper-slot-${slot}`;
    let partition = this.partitionsBySlot.get(slot);
    if (partition === undefined) {
      partition = this.runtime.createPartition(partitionName);
      this.partitionsBySlot.set(slot, partition);
    }
    this.usedPartitionSlots.add(slot);
    return { slot, partitionName, partition };
  }

  private ensureWindow(): DesktopVideoHelperWindow {
    if (this.helperWindow !== null && !this.helperWindow.isDestroyed()) {
      return this.helperWindow;
    }
    const created = this.runtime.createHiddenWindow();
    this.helperWindow = created;
    created.onClosed(() => {
      if (this.helperWindow === created) {
        this.helperWindow = null;
      }
      for (const helperId of Array.from(this.helpers.keys())) {
        this.closeHelper(helperId, "helper-window-closed");
      }
    });
    return created;
  }

  private ensureCpuSampler(): void {
    if (this.stopCpuSampler !== null || this.helpers.size === 0) return;
    // Prime baseline tick delta without marking the initial attach CPU-short.
    void this.runtime.readCpuShortage();
    this.cpuShort = false;
    let ticks = 0;
    this.stopCpuSampler = this.runtime.scheduleInterval(() => {
      this.cpuShort = this.runtime.readCpuShortage();
      ticks += 1;
      if (ticks % IDLE_KEEPALIVE_TICKS === 0) {
        for (const record of this.helpers.values()) {
          if (!record.closed && !record.entry.webContents.isDestroyed()) {
            record.entry.webContents.invalidate();
          }
        }
      }
    }, CPU_SAMPLE_INTERVAL_MS);
  }

  private teardownWindowIfIdle(): void {
    if (this.helpers.size > 0) return;
    this.stopCpuSampler?.();
    this.stopCpuSampler = null;
    this.cpuShort = false;
    const win = this.helperWindow;
    this.helperWindow = null;
    if (win !== null && !win.isDestroyed()) {
      win.destroy();
    }
  }

  private closeHelper(helperId: string, notifyReason: string | null): void {
    const record = this.helpers.get(helperId);
    if (record === undefined) {
      this.teardownWindowIfIdle();
      return;
    }
    this.helpers.delete(helperId);
    if (record.closed) {
      this.teardownWindowIfIdle();
      return;
    }
    record.closed = true;
    record.settleClosed();
    record.cancelFollowupRepaint?.();
    record.cancelFollowupRepaint = null;
    record.detachGuestDestroyed();
    try {
      if (
        !record.view.webContents.isDestroyed() &&
        record.view.webContents.debugger.isAttached()
      ) {
        record.view.webContents.debugger.detach();
      }
    } catch {
      // Already detached on renderer exit.
    }
    try {
      record.view.webContents.debugger.removeAllListeners();
    } catch {
      // Ignore destroyed webContents cleanup errors.
    }
    try {
      record.view.webContents.removeAllListeners();
    } catch {
      // Ignore destroyed webContents cleanup errors.
    }
    try {
      this.helperWindow?.removeView(record.view);
    } catch {
      // Window may already be closing.
    }
    try {
      if (!record.view.webContents.isDestroyed()) {
        record.view.webContents.close();
      }
    } catch {
      // Ignore close race on crashed renderer.
    }
    try {
      record.partition.clearHandlers();
    } catch {
      // Best-effort partition handler cleanup.
    }
    this.usedPartitionSlots.delete(record.partitionSlot);
    record.drawing.release();
    this.teardownWindowIfIdle();
    if (notifyReason !== null) {
      record.callbacks.onClosed(helperId, notifyReason);
    }
  }
}
