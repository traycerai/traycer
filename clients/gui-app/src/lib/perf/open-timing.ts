import type { StreamDialCapture } from "@traycer-clients/shared/host-transport/i-stream-session";
import { observeOpenStreams } from "@traycer-clients/shared/host-transport/open-timing";
import type { TileKindId } from "@/stores/epics/canvas/tile-kinds";
import {
  isDocumentVisible,
  subscribeDocumentVisibility,
} from "@/lib/dom/document-visibility";
import { appLogger } from "@/lib/logger";

type VisibleOutcome = "painted" | "empty" | "folded" | "shown";
type Outcome =
  | VisibleOutcome
  | "failed"
  | "timeout"
  | "superseded"
  | "pagehide"
  | "hidden";
type StoreGate =
  | "sessionReadyMs"
  | "workerAppliedMs"
  | "projectionReceivedMs"
  | "snapshotLoadedMs";
type Gate = "canvasLiveMs" | "tileMountedMs" | "transcriptReadyMs";

export interface OpenDestination {
  readonly tabId: string;
  readonly epicId: string;
  readonly instanceId: string | null;
  readonly chatId: string | null;
  readonly kind: TileKindId | "task" | "empty-pane";
}

type WatchPaint = (finish: (outcome: VisibleOutcome) => void) => () => void;
interface Surface {
  readonly epicId: string;
  readonly chatId: string | null;
  readonly watch: WatchPaint;
}

interface ActiveOpen {
  destination: OpenDestination;
  readonly finish: (outcome: Outcome) => void;
  readonly mark: (gate: Gate, at: number) => void;
  readonly storeMark: (store: object, gate: StoreGate, at: number) => void;
  readonly checkFailure: () => boolean;
  stopPaint: (() => void) | undefined;
  stopMount: (() => void) | undefined;
}

let active: ActiveOpen | null = null;
const surfaces = new Map<string, Surface>();
// Session identities stay private. A prewarm, pool slot or replacement worker
// may answer before the component commits the handle it actually consumes.
const taskStreams = new WeakMap<object, object>();
const taskStores = new Map<string, object>();
const chatStores = new Map<string, object>();

export function bindTaskStreams(store: object, streams: object): void {
  taskStreams.set(store, streams);
}

export function displayTaskStore(tabId: string, store: object): () => void {
  taskStores.set(tabId, store);
  if (active?.destination.tabId === tabId) {
    active.storeMark(store, "sessionReadyMs", performance.now());
    active.checkFailure();
  }
  return () => {
    if (taskStores.get(tabId) === store) taskStores.delete(tabId);
  };
}

export function displayChatStore(
  instanceId: string,
  reader: object,
): () => void {
  chatStores.set(instanceId, reader);
  if (active?.destination.instanceId === instanceId) active.checkFailure();
  return () => {
    if (chatStores.get(instanceId) === reader) chatStores.delete(instanceId);
  };
}

function attachPaint(open: ActiveOpen): void {
  const { instanceId, epicId, chatId } = open.destination;
  if (instanceId === null) return;
  const surface = surfaces.get(instanceId);
  if (surface?.epicId !== epicId || surface.chatId !== chatId) return;
  open.stopPaint?.();
  if (chatId !== null) open.mark("transcriptReadyMs", performance.now());
  open.stopPaint = surface.watch(open.finish);
}

// A focus change in a split need not mount or reveal either tile.
export function watchOpenSurface(
  instanceId: string,
  epicId: string,
  chatId: string | null,
  watch: WatchPaint,
): () => void {
  const surface = { epicId, chatId, watch };
  surfaces.set(instanceId, surface);
  if (active?.destination.instanceId === instanceId) attachPaint(active);
  return () => {
    if (surfaces.get(instanceId) !== surface) return;
    surfaces.delete(instanceId);
    if (active?.destination.instanceId === instanceId) {
      active.stopPaint?.();
      active.stopPaint = undefined;
    }
  };
}

export function emptyPaneKey(tabId: string, paneId: string): string {
  return `empty-pane:${tabId}:${paneId}`;
}

export function watchEmptyCanvas(
  tabId: string,
  epicId: string,
  paneId: string,
): () => void {
  return watchOpenSurface(
    emptyPaneKey(tabId, paneId),
    epicId,
    null,
    (finish) => {
      let frame = requestAnimationFrame(() => {
        frame = requestAnimationFrame(() => finish("shown"));
      });
      return () => cancelAnimationFrame(frame);
    },
  );
}

export function markOpenGate(epicId: string, tabId: string, gate: Gate): void {
  if (
    active?.destination.epicId !== epicId ||
    active.destination.tabId !== tabId
  )
    return;
  active.mark(gate, performance.now());
}

export function markTaskGate(
  epicId: string,
  store: object,
  gate: StoreGate,
  at: number,
): void {
  if (active?.destination.epicId === epicId) active.storeMark(store, gate, at);
}

interface RequestTiming {
  readonly issuedAt: number;
  readonly chatId: string | null;
  readonly source: object;
  readonly capture: StreamDialCapture;
  receivedAt?: number;
  failed?: boolean;
}

function belongsTo(
  request: RequestTiming,
  destination: OpenDestination,
): boolean {
  if (request.chatId === null) {
    const store = taskStores.get(destination.tabId);
    return store !== undefined && taskStreams.get(store) === request.source;
  }
  return (
    request.chatId === destination.chatId &&
    destination.instanceId !== null &&
    chatStores.get(destination.instanceId) === request.source
  );
}

function streamFields(
  requests: RequestTiming[],
  destination: OpenDestination,
  start: number,
) {
  const relevant = requests.filter((r) => belongsTo(r, destination));
  const received = relevant
    .filter((r) => r.receivedAt !== undefined)
    .sort((a, b) => (a.receivedAt ?? 0) - (b.receivedAt ?? 0));
  const task = received.find((r) => r.chatId === null);
  const chat = received.find((r) => r.chatId !== null);
  // A later leg cannot stand in for an unobserved first write.
  const legUnknown = relevant.some((r) => !r.capture.dial);
  const legs = legUnknown ? [] : relevant.flatMap((r) => r.capture.dial ?? []);
  const fresh = legs
    .filter((leg) => leg.enqueuedAt >= start)
    .sort((a, b) => a.enqueuedAt - b.enqueuedAt)
    .at(0);
  const reused =
    legs.length > 0 &&
    legs.every((leg) => leg.openedAt !== null && leg.openedAt < start);
  const offset = (at: number | null | undefined) =>
    at === null || at === undefined ? null : Math.round(at - start);
  return {
    streamAmbiguous: requests.some(
      (r) =>
        (r.chatId === null || r.chatId === destination.chatId) &&
        !relevant.some((matched) => matched.chatId === r.chatId),
    ),
    legUnknown,
    connectionReused: fresh || reused ? reused : null,
    issueMs: offset(relevant.at(0)?.issuedAt),
    enqueueMs: offset(fresh?.enqueuedAt),
    grantMs: offset(fresh?.grantedAt),
    taskStateMs: offset(task?.receivedAt),
    chatSnapshotMs: offset(chat?.receivedAt),
  };
}

export function selectOpen(
  destination: OpenDestination | null,
  start: number,
  lastInputAt: number | null,
): ActiveOpen | null {
  if (
    active &&
    destination &&
    active.destination.tabId === destination.tabId &&
    active.destination.epicId === destination.epicId &&
    active.destination.instanceId === null
  ) {
    active.destination = destination;
    if (active.checkFailure()) return null;
    attachPaint(active);
    return active;
  }
  active?.finish("superseded");
  if (!destination) return null;
  const { epicId } = destination;
  const openId = crypto.randomUUID();
  const requests: RequestTiming[] = [];
  const gates: Record<Gate, number | null> = {
    canvasLiveMs: null,
    tileMountedMs: null,
    transcriptReadyMs: null,
  };
  const storeGates = new Map<object, Partial<Record<StoreGate, number>>>();
  const open: ActiveOpen = {
    destination,
    finish,
    stopPaint: undefined,
    stopMount: undefined,
    mark(gate, at) {
      gates[gate] ??= Math.round(at - start);
    },
    storeMark(store, gate, at) {
      if (at < start) return;
      const timings = storeGates.get(store) ?? {};
      timings[gate] ??= Math.round(at - start);
      storeGates.set(store, timings);
    },
    checkFailure() {
      const failed = requests.some(
        (r) => r.failed && belongsTo(r, open.destination),
      );
      if (failed) finish("failed");
      return failed;
    },
  };
  active = open;
  const hide = (): void => finish("pagehide");
  const timeout = window.setTimeout(() => finish("timeout"), 90_000);
  window.addEventListener("pagehide", hide);
  const stopVisibility = subscribeDocumentVisibility(() => {
    if (!isDocumentVisible()) finish("hidden");
  });
  if (!isDocumentVisible()) {
    finish("hidden");
    return null;
  }

  function finish(result: Outcome): void {
    if (active !== open) return;
    const outcome = isDocumentVisible() ? result : "hidden";
    const elapsed = Math.round(performance.now() - start);
    active = null;
    stopVisibility();
    open.stopMount?.();
    open.stopPaint?.();
    open.stopMount = undefined;
    open.stopPaint = undefined;
    observeOpenStreams(null);
    window.clearTimeout(timeout);
    window.removeEventListener("pagehide", hide);
    const { chatId, kind, tabId } = open.destination;
    const store = taskStores.get(tabId);
    const selected = store && storeGates.get(store);
    const timing = streamFields(requests, open.destination, start);
    appLogger.info("[open-timing]", {
      openId,
      epicId,
      chatId,
      kind,
      outcome,
      selectedMs: 0,
      lastInputAgeMs:
        lastInputAt === null ? null : Math.round(start - lastInputAt),
      ...timing,
      streamAmbiguous:
        timing.streamAmbiguous || (storeGates.size > 0 && !selected),
      sessionReadyMs: null,
      workerAppliedMs: null,
      projectionReceivedMs: null,
      snapshotLoadedMs: null,
      ...selected,
      ...gates,
      tileShownMs:
        outcome === "shown" || outcome === "empty" || outcome === "folded"
          ? elapsed
          : null,
      rowsPaintedMs: outcome === "painted" ? elapsed : null,
    });
    requests.length = 0;
    storeGates.clear();
  }

  observeOpenStreams((task, chatId, source) => {
    if (task !== epicId) return;
    if (
      chatId !== null &&
      open.destination.instanceId !== null &&
      open.destination.chatId !== chatId
    )
      return;
    const request: RequestTiming = {
      issuedAt: performance.now(),
      capture: { dial: undefined },
      chatId,
      source,
    };
    requests.push(request);
    return {
      bind(session) {
        session.captureFirstSubscribeDial?.(request.capture);
      },
      receive(event) {
        if (active !== open) return;
        if (event !== "status") request.receivedAt = performance.now();
      },
      failed() {
        if (active !== open) return;
        request.failed = true;
        open.checkFailure();
      },
    };
  });
  attachPaint(open);
  return open;
}
