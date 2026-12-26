import type { MouseInputEvent } from "electron";
import { EventEmitter } from "node:events";
import { BrowserDebugSession } from "../browser-debug-session";
import type {
  BrowserViewCapturedImage,
  BrowserViewCaptureOptions,
  BrowserViewCropRect,
  BrowserViewDebugger,
  BrowserViewWebContents,
  BrowserViewWebSource,
  BrowserViewWindowOpenDetails,
  BrowserViewWindowOpenResult,
} from "../../browser-view-port";

type BrowserViewFindInPageOptions = Parameters<
  BrowserViewWebContents["findInPage"]
>[1];
type BrowserViewDevToolsWebContents = Parameters<
  BrowserViewWebContents["setDevToolsWebContents"]
>[0];
type BrowserViewOpenDevToolsOptions = Parameters<
  BrowserViewWebContents["openDevTools"]
>[0];

export interface RecordedCommand {
  readonly method: string;
  readonly params: Record<string, unknown>;
  readonly sessionId: string | undefined;
}

export function commandKey(
  method: string,
  sessionId: string | undefined,
): string {
  return `${method}:${sessionId ?? "root"}`;
}

export class FakeDebugger implements BrowserViewDebugger {
  attached = false;
  attachmentGeneration = 0;
  readonly commands: RecordedCommand[] = [];
  readonly responses = new Map<string, unknown>();
  readonly failures = new Map<string, Error>();
  detachBeforeFailure = false;
  onSendCommand: ((command: RecordedCommand) => void) | null = null;
  onAttach: (() => void) | null = null;
  private readonly events = new EventEmitter();
  private readonly changeWaiters: Array<() => void> = [];
  private readonly deferredResponses = new Map<
    string,
    {
      consumed: boolean;
      readonly resolve: (response: unknown) => void;
      readonly reject: (error: Error) => void;
      readonly promise: Promise<unknown>;
    }
  >();
  private readonly deferredExpressionResponses = new Map<
    string,
    {
      consumed: boolean;
      readonly resolve: (response: unknown) => void;
      readonly promise: Promise<unknown>;
    }
  >();

  isAttached(): boolean {
    return this.attached;
  }

  attach(_protocolVersion: string): void {
    this.attached = true;
    this.attachmentGeneration += 1;
    this.onAttach?.();
    this.changed();
  }

  detach(): void {
    // Electron's `Debugger::Detach()` emits `detach` ("target closed") for the
    // detaches we ask for too, so the listener-ordering invariant is only real
    // if the fake does the same.
    this.attached = false;
    this.attachmentGeneration += 1;
    this.events.emit("detach", {}, "target closed");
    this.changed();
  }

  deferResponse(method: string, sessionId: string | undefined): void {
    let resolve!: (response: unknown) => void;
    let reject!: (error: Error) => void;
    const promise = new Promise<unknown>((resolveResponse, rejectResponse) => {
      resolve = resolveResponse;
      reject = rejectResponse;
    });
    this.deferredResponses.set(commandKey(method, sessionId), {
      consumed: false,
      promise,
      resolve,
      reject,
    });
    this.changed();
  }

  deferResponseForExpression(
    method: string,
    expression: string,
    sessionId: string | undefined,
  ): void {
    let resolve!: (response: unknown) => void;
    const promise = new Promise<unknown>((resolveResponse) => {
      resolve = resolveResponse;
    });
    this.deferredExpressionResponses.set(
      `${commandKey(method, sessionId)}:${expression}`,
      { consumed: false, promise, resolve },
    );
    this.changed();
  }

  resolveResponseForExpression(
    method: string,
    expression: string,
    sessionId: string | undefined,
    response: unknown,
  ): void {
    const key = `${commandKey(method, sessionId)}:${expression}`;
    const deferred = this.deferredExpressionResponses.get(key);
    if (deferred === undefined) {
      throw new Error(`No response pending for ${key}`);
    }
    this.deferredExpressionResponses.delete(key);
    deferred.resolve(response);
    this.changed();
  }

  resolveResponse(
    method: string,
    sessionId: string | undefined,
    response: unknown,
  ): void {
    const key = commandKey(method, sessionId);
    const deferred = this.deferredResponses.get(key);
    if (deferred === undefined) {
      throw new Error(`No response pending for ${key}`);
    }
    this.deferredResponses.delete(key);
    deferred.resolve(response);
    this.changed();
  }

  rejectResponse(
    method: string,
    sessionId: string | undefined,
    error: Error,
  ): void {
    const key = commandKey(method, sessionId);
    const deferred = this.deferredResponses.get(key);
    if (deferred === undefined) {
      throw new Error(`No response pending for ${key}`);
    }
    this.deferredResponses.delete(key);
    deferred.reject(error);
    this.changed();
  }

  sendCommand(
    method: string,
    commandParams: Record<string, unknown>,
    sessionId: string | undefined,
  ): Promise<unknown> {
    const command = { method, params: commandParams, sessionId };
    this.commands.push(command);
    this.onSendCommand?.(command);
    this.changed();
    const key = commandKey(method, sessionId);
    const expression = String(commandParams.expression ?? "");
    const deferredExpression = [
      ...this.deferredExpressionResponses.entries(),
    ].find(
      ([responseKey, pending]) =>
        !pending.consumed &&
        responseKey.startsWith(`${key}:`) &&
        expression.includes(responseKey.slice(key.length + 1)),
    )?.[1];
    if (deferredExpression !== undefined) {
      deferredExpression.consumed = true;
      return deferredExpression.promise;
    }
    const failure = this.failures.get(key) ?? this.failures.get(method);
    if (failure !== undefined) {
      if (this.detachBeforeFailure) this.attached = false;
      return Promise.reject(failure);
    }
    const deferred = this.deferredResponses.get(key);
    if (deferred !== undefined && !deferred.consumed) {
      deferred.consumed = true;
      return deferred.promise;
    }
    const expressionResponse = [...this.responses.entries()].find(
      ([responseKey]) =>
        responseKey.startsWith(`${method}:`) &&
        expression.includes(responseKey.slice(method.length + 1)),
    )?.[1];
    return Promise.resolve(
      this.responses.get(key) ??
        expressionResponse ??
        this.responses.get(method) ??
        {},
    );
  }

  on(event: string, listener: (...args: unknown[]) => void): void {
    this.events.on(event, listener);
  }

  off(event: string, listener: (...args: unknown[]) => void): void {
    this.events.off(event, listener);
  }

  emitMessage(
    method: string,
    params: Record<string, unknown>,
    sessionId: string | undefined,
  ): void {
    this.events.emit("message", {}, method, params, sessionId);
  }

  emitDetach(reason: string): void {
    this.attached = false;
    this.attachmentGeneration += 1;
    this.events.emit("detach", {}, reason);
    this.changed();
  }

  async until(predicate: () => boolean): Promise<void> {
    while (!predicate()) {
      await new Promise<void>((resolve) => this.changeWaiters.push(resolve));
    }
  }

  private changed(): void {
    for (const resolve of this.changeWaiters.splice(0)) resolve();
  }

  listenerCount(event: string): number {
    return this.events.listenerCount(event);
  }
}

class FakeCapturedImage implements BrowserViewCapturedImage {
  constructor(
    private readonly bytes: Uint8Array,
    private readonly qualities: number[],
  ) {}

  getSize(): { readonly width: number; readonly height: number } {
    return { width: 800, height: 600 };
  }

  toJPEG(quality: number): Uint8Array {
    this.qualities.push(quality);
    return this.bytes;
  }

  toDataURL(): string {
    return "";
  }

  isEmpty(): boolean {
    return this.bytes.byteLength === 0;
  }

  crop(_rect: {
    readonly x: number;
    readonly y: number;
    readonly width: number;
    readonly height: number;
  }): BrowserViewCapturedImage {
    return this;
  }

  toPNG(): Uint8Array {
    return this.bytes;
  }
}

export class FakeWebContents
  extends EventEmitter
  implements BrowserViewWebContents
{
  readonly id = 1;
  readonly focusedFrame = null;
  private readonly debuggerImpl = new FakeDebugger();
  /** Electron's native getter throws once the WebContents is destroyed. */
  get debugger(): FakeDebugger {
    if (this.destroyed) throw new Error("Object has been destroyed");
    return this.debuggerImpl;
  }
  destroyed = false;
  readonly session = {
    cookies: {
      get: () => Promise.resolve([]),
      set: () => Promise.resolve(),
      flushStore: () => Promise.resolve(),
    },
  };
  readonly navigationHistory = undefined;
  /** Each `setIgnoreMenuShortcuts` value, in order. */
  readonly menuShortcutsIgnored: boolean[] = [];
  setIgnoreMenuShortcuts(ignore: boolean): void {
    this.menuShortcutsIgnored.push(ignore);
  }
  readonly qualities: number[] = [];
  captureCount = 0;
  readonly captureRequests: Array<{
    readonly rect: BrowserViewCropRect | undefined;
    readonly options: BrowserViewCaptureOptions;
  }> = [];
  deferCaptures = false;
  private bytes: Uint8Array = Uint8Array.from([1, 2, 3]);
  private readonly captureResolvers: Array<
    (image: BrowserViewCapturedImage) => void
  > = [];

  setCaptureBytes(bytes: Uint8Array): void {
    this.bytes = bytes;
  }

  resolveNextCapture(bytes: Uint8Array): void {
    const resolve = this.captureResolvers.shift();
    if (resolve === undefined) throw new Error("No capture is pending");
    resolve(new FakeCapturedImage(bytes, this.qualities));
  }

  loadURL(_url: string): Promise<unknown> {
    return Promise.resolve();
  }

  executeJavaScript(_script: string, _userGesture: boolean): Promise<unknown> {
    return Promise.resolve();
  }

  executeJavaScriptInIsolatedWorld(
    _worldId: number,
    _scripts: readonly BrowserViewWebSource[],
    _userGesture: boolean,
  ): Promise<unknown> {
    return Promise.resolve(true);
  }

  capturePage(
    rect: BrowserViewCropRect | undefined,
    options: BrowserViewCaptureOptions,
  ): Promise<BrowserViewCapturedImage> {
    this.captureRequests.push({ rect, options });
    this.captureCount += 1;
    if (this.deferCaptures) {
      return new Promise((resolve) => {
        this.captureResolvers.push(resolve);
      });
    }
    return Promise.resolve(new FakeCapturedImage(this.bytes, this.qualities));
  }

  getURL(): string {
    return "";
  }

  getTitle(): string {
    return "";
  }

  isDestroyed(): boolean {
    return this.destroyed;
  }

  close(): void {}

  /** Each reload asked of the guest itself, in order. */
  readonly reloads: Array<"reload" | "reloadIgnoringCache"> = [];

  reload(): void {
    this.reloads.push("reload");
  }

  reloadIgnoringCache(): void {
    this.reloads.push("reloadIgnoringCache");
  }

  stop(): void {}

  invalidate(): void {}

  findInPage(_text: string, _options: BrowserViewFindInPageOptions): number {
    return 0;
  }

  stopFindInPage(_action: "clearSelection"): void {}

  getZoomFactor(): number {
    return 1;
  }

  setZoomFactor(_factor: number): void {}

  /** The mouse events sent to the page from here. */
  readonly sentMouseEvents: MouseInputEvent[] = [];
  sendInputEvent(mouse: MouseInputEvent): void {
    this.sentMouseEvents.push(mouse);
  }

  setVisualZoomLevelLimits(
    _minimumLevel: number,
    _maximumLevel: number,
  ): Promise<void> {
    return Promise.resolve();
  }

  setBackgroundThrottling(_allowed: boolean): void {}

  setDevToolsWebContents(_webContents: BrowserViewDevToolsWebContents): void {}

  openDevTools(_options: BrowserViewOpenDevToolsOptions): void {}

  setWindowOpenHandler(
    _handler: (
      details: BrowserViewWindowOpenDetails,
    ) => BrowserViewWindowOpenResult,
  ): void {}
}

export interface BrowserDebugSessionHarness {
  readonly session: BrowserDebugSession;
  readonly webContents: FakeWebContents;
  /** Every detach the session reported as one it did not ask for. */
  readonly detachReports: string[];
}

export function createHarness(): BrowserDebugSessionHarness {
  const webContents = new FakeWebContents();
  const detachReports: string[] = [];
  const session = new BrowserDebugSession({
    webContents,
    onDetached: (reason) => {
      detachReports.push(reason);
    },
    interceptFileChooser: () => false,
    isPageChanging: () => false,
  });
  return { session, webContents, detachReports };
}

export function createHarnessWith(options: {
  readonly interceptFileChooser: () => boolean;
  readonly isPageChanging: () => boolean;
}): BrowserDebugSessionHarness {
  const webContents = new FakeWebContents();
  const detachReports: string[] = [];
  const session = new BrowserDebugSession({
    webContents,
    onDetached: (reason) => {
      detachReports.push(reason);
    },
    interceptFileChooser: options.interceptFileChooser,
    isPageChanging: options.isPageChanging,
  });
  return { session, webContents, detachReports };
}
