import { loggableError } from "@traycer-clients/shared/platform/desktop-state-fault";
import {
  BrowserWindow,
  app,
  contentTracing,
  webContents,
  type IpcMainInvokeEvent,
  type WebContents,
} from "electron";
import * as SentryElectron from "@sentry/electron/main";
import { mkdtemp } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describeLogError, log } from "./logger";
import { isSentryEnabled } from "./crash-reporter-state";
import {
  holdPageDebugger,
  isAttachedOutsideHolds,
} from "./page-debugger-holds";
import type {
  AppMetricsSnapshot,
  ProcessMetricsSnapshot,
  RendererJsHeapBreakdown,
  RendererJsHeapIsolate,
} from "../../ipc-contracts/platform-types";

/**
 * Snapshots process-wide and per-process resource usage for support
 * bundles. Combines `process.getProcessMemoryInfo()` (current process)
 * with `app.getAppMetrics()` (per child process: type, pid, cpu, memory).
 * Renderer attaches the result to bug reports.
 */
export async function handleGetMetrics(): Promise<ProcessMetricsSnapshot> {
  const memory = await process.getProcessMemoryInfo();
  return {
    main: memory,
    appMetrics: readAppMetrics(),
    cpuUsage: process.cpuUsage(),
  };
}

/**
 * The per-process figures alone, for a reader that polls them: the status
 * bar's desktop reading asks once a second while a window shows it. It takes
 * no memory reading of the main process: `process.getProcessMemoryInfo()`
 * requests a memory dump on Chromium's MemoryInfra thread on every call, and
 * that reader never looks at it.
 */
export function handleGetAppMetrics(): AppMetricsSnapshot {
  return { appMetrics: readAppMetrics() };
}

function readAppMetrics(): ProcessMetricsSnapshot["appMetrics"] {
  // Electron reports machine share here, unlike the host's per-core CPU.
  // Rename at the shared GUI/report producer so the unit is explicit.
  return app.getAppMetrics().map((metric) => {
    const { percentCPUUsage, ...cpu } = metric.cpu;
    return { ...metric, cpu: { ...cpu, cpuSharePercent: percentCPUUsage } };
  });
}

/**
 * On-demand V8 heap snapshot of the sender renderer. Returns the path the
 * snapshot was written to (a temp directory). Heavy operation - expect
 * the renderer to freeze for hundreds of ms while the heap walks.
 */
export async function handleTakeHeapSnapshot(
  event: IpcMainInvokeEvent,
): Promise<string | null> {
  const window = BrowserWindow.fromWebContents(event.sender);
  if (window === null || window.isDestroyed()) return null;
  const dir = await mkdtemp(join(tmpdir(), "traycer-heap-"));
  const filePath = join(dir, `renderer-${Date.now()}.heapsnapshot`);
  try {
    await window.webContents.takeHeapSnapshot(filePath);
    log.info("[diagnostics] heap snapshot captured");
    return filePath;
  } catch (err) {
    log.error("[diagnostics] heap snapshot failed", {
      error: loggableError(err),
    });
    return null;
  }
}

/**
 * Bounds the whole measurement. Every step is a single round trip to a
 * renderer that is alive enough to have sent this request, so a wait past this
 * is a wedged protocol session, not a slow one - and the `finally` below must
 * get to detach.
 */
const JS_HEAP_MEASURE_TIMEOUT_MS = 10_000;

interface AttachedWorkerTarget {
  readonly sessionId: string;
  readonly url: string;
}

interface DebuggerMessageListener {
  (
    event: Electron.Event,
    method: string,
    params: unknown,
    sessionId: string | undefined,
  ): void;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null;
}

function readOptionalSize(value: unknown): number | null {
  return typeof value === "number" ? value : null;
}

/**
 * `usedSize` / `totalSize` are the JS heap. `embedderHeapUsedSize` and
 * `backingStorageSize` are the memory attributed to the isolate that sits
 * OUTSIDE it - Blink's own objects, and `ArrayBuffer`/WASM backing stores such
 * as a diff highlighter worker's Oniguruma engine. Both are experimental
 * protocol fields, so each is carried only when the build answers with it;
 * dropping them would undercount precisely the workers this readout measures.
 */
function readHeapUsage(
  result: unknown,
): Omit<RendererJsHeapIsolate, "kind" | "url"> | null {
  if (!isRecord(result)) return null;
  const { usedSize, totalSize, embedderHeapUsedSize, backingStorageSize } =
    result;
  if (typeof usedSize !== "number" || typeof totalSize !== "number") {
    return null;
  }
  return {
    usedBytes: usedSize,
    totalBytes: totalSize,
    embedderBytes: readOptionalSize(embedderHeapUsedSize),
    backingStorageBytes: readOptionalSize(backingStorageSize),
  };
}

/**
 * `Target.attachedToTarget` params. Only dedicated workers are collected: a
 * service worker or a shared worker belongs to the browser context, not to
 * this window's process, and would be counted against the wrong renderer.
 */
function readAttachedWorkerTarget(
  params: unknown,
): AttachedWorkerTarget | null {
  if (!isRecord(params)) return null;
  const { sessionId, targetInfo } = params;
  if (typeof sessionId !== "string" || !isRecord(targetInfo)) return null;
  if (targetInfo.type !== "worker" || typeof targetInfo.url !== "string") {
    return null;
  }
  return { sessionId, url: targetInfo.url };
}

/**
 * Set when the measurement has lost its awaiter, so the work still running
 * behind it stops touching the debugger.
 *
 * CDP commands cannot be cancelled - `sendCommand` resolves when the browser
 * answers, and a timed-out `measureIsolates` keeps going. Left alone it would
 * reach its own cleanup and send `Target.setAutoAttach: false` after the outer
 * `finally` detached; the harmful case is not the detached session (that command
 * simply fails) but a LATER measurement having re-attached by then, whose
 * auto-attach the straggler would switch off mid-flight, costing it every worker
 * row and reporting a page-only breakdown as if that were the truth.
 */
interface MeasurementCancellation {
  cancelled: boolean;
}

function withTimeout<T>(
  work: Promise<T>,
  timeoutMs: number,
  cancellation: MeasurementCancellation,
): Promise<T> {
  let timer: NodeJS.Timeout | null = null;
  const timeout = new Promise<never>((_resolve, reject) => {
    timer = setTimeout(() => {
      cancellation.cancelled = true;
      reject(new Error(`js heap measurement timed out after ${timeoutMs}ms`));
    }, timeoutMs);
  });
  // `Promise.race` keeps a handler on `work`, so a late rejection from the
  // straggler is absorbed here rather than surfacing as an unhandled rejection.
  return Promise.race([work, timeout]).finally(() => {
    if (timer !== null) clearTimeout(timer);
  });
}

/**
 * Per-isolate JS heap usage for the sender renderer: the page, plus every
 * dedicated worker it currently runs.
 *
 * WHY. A heap snapshot (`handleTakeHeapSnapshot`) walks the main thread's
 * isolate and nothing else. The renderer also runs one V8 isolate per
 * dedicated worker - an epic runtime worker per live epic session, a pool of
 * diff highlighter workers - and none of their memory shows up in that file.
 * The 2026-09-03 staging investigation had a 1.5 GB renderer whose snapshot
 * accounted for 190 MB; this readout is what was missing to say where the rest
 * lived.
 *
 * HOW. Chrome DevTools Protocol over `webContents.debugger`, the same channel
 * the browser tiles use. A page-scoped session cannot list targets
 * (`Target.getTargets` is browser-scoped), so the workers are reached the way
 * DevTools reaches them: `Target.setAutoAttach` with `flatten: true`, which
 * attaches to every existing dedicated worker and announces each one with a
 * `Target.attachedToTarget` event carrying a session id. `Runtime.getHeapUsage`
 * on that session id answers for that isolate. Nothing is paused
 * (`waitForDebuggerOnStart: false`) and nothing is enabled, so the workers
 * never notice; the whole thing is a handful of round trips.
 *
 * Shares the page's debugger with the agent focus guard through the page's
 * debugger holds; the guard depends on no auto-attach state. Refuses one
 * attached outside those holds: the auto-attach toggle is session-wide state,
 * and flipping it under an unknown session would detach the workers that
 * session was tracking.
 */
const measuring = new WeakSet<Electron.Debugger>();

export async function handleMeasureJsHeaps(
  event: IpcMainInvokeEvent,
): Promise<RendererJsHeapBreakdown | null> {
  const contents = event.sender;
  if (contents.isDestroyed()) return null;
  const debuggerApi = contents.debugger;
  if (isAttachedOutsideHolds(debuggerApi)) {
    log.warn(
      "[diagnostics] js heap measurement skipped: a debugger outside the app's holds is attached to this window",
    );
    return null;
  }
  // One at a time per page: the auto-attach and worker sessions are shared.
  if (measuring.has(debuggerApi)) {
    log.warn(
      "[diagnostics] js heap measurement skipped: one is already running in this window",
    );
    return null;
  }
  const attachedWorkers = new Map<string, AttachedWorkerTarget>();
  const onMessage: DebuggerMessageListener = (_event, method, params) => {
    if (method !== "Target.attachedToTarget") return;
    const target = readAttachedWorkerTarget(params);
    if (target === null) return;
    attachedWorkers.set(target.sessionId, target);
  };
  const hold = holdPageDebugger(debuggerApi);
  if (hold === null) return null;
  measuring.add(debuggerApi);
  debuggerApi.on("message", onMessage);
  const cancellation: MeasurementCancellation = { cancelled: false };
  try {
    const isolates = await withTimeout(
      measureIsolates(
        debuggerApi,
        contents.getURL(),
        attachedWorkers,
        cancellation,
      ),
      JS_HEAP_MEASURE_TIMEOUT_MS,
      cancellation,
    );
    const pid = contents.getOSProcessId();
    const metric = app.getAppMetrics().find((entry) => entry.pid === pid);
    const breakdown: RendererJsHeapBreakdown = {
      capturedAt: Date.now(),
      workingSetBytes:
        metric === undefined ? null : metric.memory.workingSetSize * 1024,
      isolates,
    };
    log.info("[diagnostics] js heaps measured", {
      isolates: isolates.length,
      usedBytes: isolates.reduce((sum, isolate) => sum + isolate.usedBytes, 0),
      totalBytes: isolates.reduce(
        (sum, isolate) => sum + isolate.totalBytes,
        0,
      ),
      embedderBytes: isolates.reduce(
        (sum, isolate) => sum + (isolate.embedderBytes ?? 0),
        0,
      ),
      backingStorageBytes: isolates.reduce(
        (sum, isolate) => sum + (isolate.backingStorageBytes ?? 0),
        0,
      ),
    });
    return breakdown;
  } catch (err) {
    log.warn("[diagnostics] js heap measurement failed", {
      error: describeLogError(err),
    });
    return null;
  } finally {
    debuggerApi.removeListener("message", onMessage);
    // The session outlives this measurement while the agent focus guard holds
    // it: the workers it attached and the session-wide auto-attach are undone
    // however it ended. Sent, not awaited: a renderer that stopped answering
    // the measurement may not answer these either, and neither the hold nor
    // the next measurement waits on them. A failure says nothing about the
    // rows read.
    if (debuggerApi.isAttached()) {
      undoWorkerAttach(debuggerApi, attachedWorkers);
    }
    hold.release();
    measuring.delete(debuggerApi);
  }
}

function undoWorkerAttach(
  debuggerApi: Electron.Debugger,
  attachedWorkers: ReadonlyMap<string, AttachedWorkerTarget>,
): void {
  const undo = (method: string, params: Record<string, unknown>): void => {
    void debuggerApi.sendCommand(method, params).catch((err: unknown) => {
      log.debug("[diagnostics] worker attach cleanup failed", {
        method,
        error: describeLogError(err),
      });
    });
  };
  for (const sessionId of attachedWorkers.keys()) {
    undo("Target.detachFromTarget", { sessionId });
  }
  undo("Target.setAutoAttach", {
    autoAttach: false,
    waitForDebuggerOnStart: false,
    flatten: true,
  });
}

async function measureIsolates(
  debuggerApi: Electron.Debugger,
  pageUrl: string,
  attachedWorkers: ReadonlyMap<string, AttachedWorkerTarget>,
  cancellation: MeasurementCancellation,
): Promise<ReadonlyArray<RendererJsHeapIsolate>> {
  const isolates: RendererJsHeapIsolate[] = [];
  const page = readHeapUsage(
    await debuggerApi.sendCommand("Runtime.getHeapUsage", {}),
  );
  if (page !== null) isolates.push({ kind: "page", url: pageUrl, ...page });
  // Every guard below is read in the same synchronous step as the command it
  // protects, so a cancellation cannot slip between the two.
  if (cancellation.cancelled) return isolates;
  await debuggerApi.sendCommand("Target.setAutoAttach", {
    autoAttach: true,
    waitForDebuggerOnStart: false,
    flatten: true,
  });
  // The attach announcements for existing workers are delivered before the
  // command's own response on the same ordered channel; one turn of the event
  // loop is the belt to that suspender, so a late event is not a missed row.
  await new Promise<void>((resolve) => {
    setImmediate(resolve);
  });
  for (const worker of attachedWorkers.values()) {
    if (cancellation.cancelled) break;
    try {
      const usage = readHeapUsage(
        await debuggerApi.sendCommand(
          "Runtime.getHeapUsage",
          {},
          worker.sessionId,
        ),
      );
      if (usage === null) continue;
      isolates.push({ kind: "worker", url: worker.url, ...usage });
    } catch (err) {
      // A worker that exited between the attach and the read. Its row is
      // simply absent; the others still answer.
      log.debug("[diagnostics] worker heap read failed", {
        url: worker.url,
        error: describeLogError(err),
      });
    }
  }
  return isolates;
}

const MEMORY_SAMPLE_INTERVAL_MS = 5 * 60_000;
// Renderer working-set (KB) past which we surface a breadcrumb. The renderer
// old-space ceiling is 4 GB (see `configureV8HeapSize`), raised
// "conservatively; bump if telemetry shows usage approaching this" - 3 GB
// working-set is that "approaching the cap" signal made observable. The two
// are not the same number: a working set is the whole renderer process's
// resident memory, not V8 old-space usage, so this is a proxy for nearing the
// cap and not a heap reading.
const RENDERER_MEMORY_WARN_KB = 3 * 1024 * 1024;
// A renderer that legitimately sits above the cap would otherwise fire a
// breadcrumb every sample tick; throttle the warn + breadcrumb to at most
// once per renderer per hour so a sustained high-memory tab stays a signal,
// not a flood.
const MEMORY_WARN_THROTTLE_MS = 60 * 60_000;

interface RendererMemoryWarnState {
  readonly lastWarnAt: number;
  readonly captured: boolean;
}

const memoryWarnStateByPid = new Map<number, RendererMemoryWarnState>();

/**
 * Low-frequency renderer-memory sampler. Logs per-renderer working-set and
 * breadcrumbs to Sentry when a renderer approaches the old-space cap, so the
 * "bump 4 GB if telemetry shows" loop the heap-size comment asks for actually
 * exists. `.unref()` so it never holds the process open.
 *
 * The interval is armed only while a web contents is alive, since every
 * renderer it samples belongs to one: an app with every window closed (macOS
 * keeps running) holds no timer.
 *
 * Every throttled crossing leaves a breadcrumb, which costs no quota and
 * still rides along with any later crash report from the process; only the
 * FIRST crossing for a pid also captures a message. That keeps the
 * threshold-transition signal a warning-level event carries while capping the
 * cost at one event per renderer - the per-hour event this used to send was
 * 19k events in a single period, throttle included.
 */
export function startRendererMemorySampler(): void {
  const live = new Set<WebContents>();
  let timer: NodeJS.Timeout | null = null;
  const track = (contents: WebContents): void => {
    if (contents.isDestroyed() || live.has(contents)) return;
    live.add(contents);
    contents.once("destroyed", () => {
      live.delete(contents);
      if (live.size > 0 || timer === null) return;
      clearInterval(timer);
      timer = null;
      // No renderer is left, so no throttle entry names a live pid.
      memoryWarnStateByPid.clear();
    });
    if (timer !== null) return;
    timer = setInterval(sampleRendererMemory, MEMORY_SAMPLE_INTERVAL_MS);
    timer.unref();
  };
  app.on("web-contents-created", (_event, contents) => {
    track(contents);
  });
  for (const contents of webContents.getAllWebContents()) track(contents);
}

function sampleRendererMemory(): void {
  const renderers = app
    .getAppMetrics()
    .filter((metric) => metric.type === "Tab");
  const now = Date.now();
  for (const renderer of renderers) {
    if (renderer.memory.workingSetSize < RENDERER_MEMORY_WARN_KB) continue;
    const state = memoryWarnStateByPid.get(renderer.pid);
    const lastWarnAt = state?.lastWarnAt ?? 0;
    if (now - lastWarnAt < MEMORY_WARN_THROTTLE_MS) continue;
    const firstCrossing = state === undefined || !state.captured;
    memoryWarnStateByPid.set(renderer.pid, {
      lastWarnAt: now,
      captured: true,
    });
    const fields = {
      pid: renderer.pid,
      workingSetKb: renderer.memory.workingSetSize,
      peakWorkingSetKb: renderer.memory.peakWorkingSetSize,
    };
    log.warn("[diagnostics] renderer memory approaching cap", fields);
    if (isSentryEnabled()) {
      SentryElectron.addBreadcrumb({
        category: "renderer.memory",
        level: "warning",
        message: "renderer memory approaching old-space cap",
        data: fields,
      });
      if (firstCrossing) {
        SentryElectron.captureMessage(
          "renderer memory approaching old-space cap",
          {
            level: "warning",
            tags: { workingSetKb: String(renderer.memory.workingSetSize) },
          },
        );
      }
    }
  }
  // Drop throttle state for renderers that no longer exist so the map
  // can't grow unbounded across renderer churn.
  const livePids = new Set(renderers.map((renderer) => renderer.pid));
  for (const pid of memoryWarnStateByPid.keys()) {
    if (!livePids.has(pid)) memoryWarnStateByPid.delete(pid);
  }
}

let activeTraceCategories: readonly string[] | null = null;

/**
 * Starts Chrome content tracing for in-the-field perf bugs. Captures a
 * curated set of categories - Chromium accepts a large set, but most
 * apps only need devtools + v8 + blink. Renderer should call `traceStop`
 * within a bounded time to avoid filling disk.
 */
export async function handleTraceStart(): Promise<boolean> {
  if (activeTraceCategories !== null) {
    log.warn("[diagnostics] trace already running");
    return false;
  }
  const categories = [
    "devtools.timeline",
    "v8",
    "v8.execute",
    "blink",
    "blink.user_timing",
    "disabled-by-default-v8.gc",
  ];
  await contentTracing.startRecording({
    included_categories: categories,
  });
  activeTraceCategories = categories;
  log.info("[diagnostics] trace started", { categories });
  return true;
}

/**
 * Stops the active trace and writes it to a temp file. Returns the path
 * so the renderer can attach it to a support ticket.
 */
export async function handleTraceStop(): Promise<string | null> {
  if (activeTraceCategories === null) {
    log.warn("[diagnostics] trace stop called with no active trace");
    return null;
  }
  const dir = await mkdtemp(join(tmpdir(), "traycer-trace-"));
  const filePath = join(dir, `trace-${Date.now()}.pftrace`);
  const written = await contentTracing.stopRecording(filePath);
  activeTraceCategories = null;
  log.info("[diagnostics] trace stopped");
  return written;
}
