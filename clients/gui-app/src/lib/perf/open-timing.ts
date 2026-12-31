import type { StreamDialCapture } from "@traycer-clients/shared/host-transport/i-stream-session";
import {
  observeOpenStreams,
  type OpenStreamMark,
} from "@traycer-clients/shared/host-transport/open-timing";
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
  readonly requests: RequestTiming[];
  readonly finish: (outcome: Outcome) => void;
  readonly mark: (gate: Gate, at: number) => void;
  readonly storeMark: (store: object, gate: StoreGate, at: number) => void;
  readonly checkFailure: () => boolean;
  stopPaint: (() => void) | undefined;
  stopMount: (() => void) | undefined;
}

interface DisplayedChatReader {
  readonly reader: object;
  readonly at: number;
}

let active: ActiveOpen | null = null;
let pendingOpen = false;

export function isOpenInProgress(): boolean {
  return pendingOpen || active !== null;
}

const presented = new Set<() => void>();

function notifyPresentation(outcome: Outcome): void {
  if (
    outcome === "painted" ||
    outcome === "shown" ||
    outcome === "empty" ||
    outcome === "folded"
  )
    for (const listener of presented) listener();
}

export function onOpenPresented(listener: () => void): () => void {
  presented.add(listener);
  return () => {
    presented.delete(listener);
  };
}

const pendingRequests: RequestTiming[] = [];
const surfaces = new Map<string, Surface>();
// Session identities stay private. A prewarm, pool slot or replacement worker
// may answer before the component commits the handle it actually consumes.
const taskStreams = new WeakMap<object, object>();
const taskStores = new Map<string, object>();
const chatStores = new Map<string, DisplayedChatReader>();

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
  const previous = chatStores.get(instanceId);
  const entry =
    previous?.reader === reader ? previous : { reader, at: performance.now() };
  chatStores.set(instanceId, entry);
  if (active?.destination.instanceId === instanceId) active.checkFailure();
  return () => {
    if (chatStores.get(instanceId) === entry) chatStores.delete(instanceId);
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
  readonly epicId: string;
  readonly issuedAt: number;
  readonly chatId: string | null;
  readonly source: object;
  readonly capture: StreamDialCapture;
  owner: ActiveOpen | "pending" | null;
  receivedAt?: number;
  failed?: boolean;
}

function matchesDestination(
  epicId: string,
  chatId: string | null,
  destination: OpenDestination,
): boolean {
  return (
    epicId === destination.epicId &&
    (chatId === null ||
      destination.instanceId === null ||
      destination.chatId === chatId)
  );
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
    chatStores.get(destination.instanceId)?.reader === request.source
  );
}

function recordRequest(open: ActiveOpen, request: RequestTiming): void {
  // A chat retry keeps the store's reader. Only its new stream can supply
  // that reader's snapshot or failure. Task streams can run side by side.
  if (request.chatId !== null) {
    const prior = open.requests.findIndex(
      (r) => r.source === request.source && r.chatId === request.chatId,
    );
    if (prior >= 0) {
      open.requests[prior].owner = null;
      open.requests.splice(prior, 1);
    }
  }
  request.owner = open;
  open.requests.push(request);
}

function dispatchOpenStream(
  task: string,
  chatId: string | null,
  source: object,
): OpenStreamMark | undefined {
  let owner: ActiveOpen | "pending" | null = null;
  if (pendingOpen) {
    owner = "pending";
  } else if (
    active !== null &&
    matchesDestination(task, chatId, active.destination)
  ) {
    owner = active;
  } else {
    return undefined;
  }
  const request: RequestTiming = {
    epicId: task,
    issuedAt: performance.now(),
    capture: { dial: undefined },
    chatId,
    source,
    owner,
  };
  if (owner === "pending") pendingRequests.push(request);
  else recordRequest(owner, request);
  let bound = false;
  return {
    bind(session) {
      if (bound || request.owner === null) return;
      bound = true;
      session.captureFirstSubscribeDial?.(request.capture);
    },
    receive(event) {
      if (request.owner === null) return;
      if (event !== "status") request.receivedAt ??= performance.now();
    },
    failed() {
      if (request.owner === null) return;
      request.failed = true;
      if (request.owner !== "pending") request.owner.checkFailure();
    },
  };
}

function syncObserver(): void {
  observeOpenStreams(
    active !== null || pendingOpen ? dispatchOpenStream : null,
  );
}

function retireRequests(list: RequestTiming[]): void {
  for (const request of list) request.owner = null;
  list.length = 0;
}

function adoptPendingRequests(open: ActiveOpen): boolean {
  let failed = false;
  for (const request of pendingRequests) {
    if (matchesDestination(request.epicId, request.chatId, open.destination)) {
      recordRequest(open, request);
      if (request.failed === true) failed = true;
    } else {
      request.owner = null;
    }
  }
  pendingRequests.length = 0;
  return failed;
}

function adoptDisplayedPendingOnHide(
  open: ActiveOpen,
  result: Outcome,
  outcome: Outcome,
): void {
  if (
    result === "superseded" ||
    (outcome !== "hidden" && outcome !== "pagehide") ||
    pendingRequests.length === 0
  )
    return;
  let keep = 0;
  for (const request of pendingRequests) {
    if (
      request.epicId === open.destination.epicId &&
      belongsTo(request, open.destination)
    ) {
      recordRequest(open, request);
    } else {
      pendingRequests[keep] = request;
      keep += 1;
    }
  }
  pendingRequests.length = keep;
}

export function beginPendingOpen(): void {
  pendingOpen = true;
  syncObserver();
}

export function settlePendingOpen(): void {
  pendingOpen = false;
  if (active !== null) {
    if (adoptPendingRequests(active)) active.checkFailure();
  } else {
    retireRequests(pendingRequests);
  }
  syncObserver();
}

function chatReaderCommittedMs(
  destination: OpenDestination,
  start: number,
): number | null {
  if (destination.instanceId === null) return null;
  const displayed = chatStores.get(destination.instanceId);
  return displayed !== undefined && displayed.at >= start
    ? Math.round(displayed.at - start)
    : null;
}

function streamFields(
  requests: RequestTiming[],
  destination: OpenDestination,
  start: number,
) {
  const relevant = requests.filter((r) => belongsTo(r, destination));
  const chatIssued = relevant.find((r) => r.chatId !== null);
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
    chatIssueMs: offset(chatIssued?.issuedAt),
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
    pendingOpen = false;
    adoptPendingRequests(active);
    syncObserver();
    if (active.checkFailure()) return null;
    attachPaint(active);
    return active;
  }
  active?.finish("superseded");
  if (!destination) {
    pendingOpen = false;
    retireRequests(pendingRequests);
    syncObserver();
    return null;
  }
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
    requests,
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
        (r) => r.failed === true && belongsTo(r, open.destination),
      );
      if (failed) finish("failed");
      return failed;
    },
  };
  active = open;
  pendingOpen = false;
  adoptPendingRequests(open);
  syncObserver();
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
    adoptDisplayedPendingOnHide(open, result, outcome);
    active = null;
    syncObserver();
    stopVisibility();
    open.stopMount?.();
    open.stopPaint?.();
    open.stopMount = undefined;
    open.stopPaint = undefined;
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
      chatReaderCommittedMs: chatReaderCommittedMs(open.destination, start),
      ...gates,
      tileShownMs:
        outcome === "shown" || outcome === "empty" || outcome === "folded"
          ? elapsed
          : null,
      rowsPaintedMs: outcome === "painted" ? elapsed : null,
    });
    retireRequests(requests);
    storeGates.clear();
    notifyPresentation(outcome);
  }

  if (open.checkFailure()) return null;
  attachPaint(open);
  return open;
}
