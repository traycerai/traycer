import { v4 as uuid } from "uuid";
import { observeHostDials } from "@traycer-clients/shared/host-transport/ws-dial-gate";
import { logPerfEvent, telemetryEnabled } from "./perf-telemetry";
import {
  observeComposer,
  observeContent,
  type PaintStage,
} from "./task-open-paint";
import type { TabActivationIntent } from "@/lib/tab-navigation/intents";
import type { EpicCanvasTileRef } from "@/stores/epics/canvas/types";

type Entry =
  | "selection"
  | "notification"
  | "link"
  | "history"
  | "restore"
  | "touch";
type End =
  | "superseded"
  | "abandoned"
  | "refused"
  | "unsupported"
  | "observation-end";
type PaneStage =
  | "resource-role"
  | "watch-coverage"
  | "fresh-covered-decision"
  | "content-ready"
  | "confirmed"
  | "still-b"
  | "live-frame"
  | "useful-paint"
  | "live-paint"
  | "live-ready"
  | "actions"
  | "unsupported"
  | "refused";
type Stage =
  | PaintStage
  | PaneStage
  | End
  | "intent"
  | "retry"
  | "task-request"
  | "task-role"
  | "task-confirmed"
  | "task-failure"
  | "reconnect"
  | "local-edit"
  | "shell"
  | "dial-enqueue"
  | "dial-grant";
type NodeIdentity = Pick<EpicCanvasTileRef, "id" | "instanceId" | "type">;
export type ChatAnchor =
  | {
      kind: "message" | "block" | "event";
      id: string;
      requestId?: number;
      resolved?: string;
      messageId?: string;
      dock?: HTMLElement;
      row?: string;
    }
  | { kind: "end"; landed?: boolean; requestId?: number }
  | { kind: "jump"; chatId: string; hostId: string; requestId: number | null };
interface Target {
  epicId: string;
  tabId: string | null;
  resource?: string | undefined;
  instance?: string | undefined;
  anchor?: ChatAnchor | undefined;
  publicId?: string | undefined;
  hostId?: string | undefined;
  waiting?: boolean;
}
interface Pane {
  readonly element: HTMLElement;
  readonly epicId: string;
  readonly tabId: string;
  readonly node: NodeIdentity;
  readonly hostId?: string | undefined;
  readonly seeded?: boolean;
  readonly mayEdit?: (() => boolean) | undefined;
}
interface Journey {
  readonly id: string;
  readonly input: Entry;
  readonly start: number;
  readonly target: Target;
  readonly timer: number;
  readonly disconnect: () => void;
  generation: number;
  attempt: number;
  seen: Set<Stage>;
  dials: number;
  stopPaint: (() => void) | undefined;
  stopEditor?: () => void;

  deferred?: boolean;
}

// One renderer, one foreground destination. Names used to correlate a
// presentation are never part of the event schema.
let active: Journey | undefined;
let focused: Pane | undefined;
let editorPane: Pane | undefined;
const emptyLandings = new Map<string, { epicId: string; group: string }>();
let resolving: string | undefined;
let input:
  | {
      entry: Entry;
      start: number;
      anchor: ChatAnchor | undefined;
      resource: { id: string; hostId: string | undefined } | undefined;
    }
  | undefined;

function emit(journey: Journey, stage: Stage, dial: number | null): void {
  if (active !== journey || (dial === null && journey.seen.has(stage))) return;
  journey.seen.add(stage);
  const now = performance.now();
  logPerfEvent("task.open", {
    journeyId: journey.id,
    generation: journey.generation,
    input: journey.input,
    stage,
    elapsedMs: Math.max(0, now - journey.start),
    attemptMs: Math.max(0, now - journey.attempt),
    pane: focused && matches(journey, focused) ? focused.node.type : null,
    dial,
  });
}

function end(reason: End): void {
  if (!active) return;
  const journey = active;
  emit(journey, reason, null);
  active = undefined;
  window.clearTimeout(journey.timer);
  journey.disconnect();
  journey.stopPaint?.();
  journey.stopEditor?.();
  journey.stopPaint = undefined;
  journey.stopEditor = undefined;
  window.removeEventListener("pagehide", abandonTaskOpen);
}

export function abandonTaskOpen(): void {
  end("abandoned");
}

function matches(journey: Journey, pane: Pane): boolean {
  const target = journey.target;
  return (
    target.waiting !== true &&
    target.publicId === undefined &&
    (target.hostId === undefined || target.hostId === pane.hostId) &&
    target.epicId === pane.epicId &&
    (target.tabId === null || target.tabId === pane.tabId) &&
    (target.resource === undefined || target.resource === pane.node.id) &&
    (target.instance === undefined || target.instance === pane.node.instanceId)
  );
}

function attach(): void {
  const journey = active;
  if (!journey || journey.deferred) return;
  journey.stopPaint?.();
  journey.stopPaint = undefined;
  const pane = focused;
  if (!pane || !matches(journey, pane)) {
    attachEditor(journey);
    return;
  }
  if (pane.seeded) {
    const landing = emptyLandings.get(pane.tabId);
    if (
      landing?.epicId !== pane.epicId ||
      landing.group !== pane.node.instanceId
    )
      return;
  }
  // Pin the chosen slot. Rotation, delayed siblings and layout focus may
  // conceal that slot, but can never pay its outstanding deadline.
  journey.target.tabId = pane.tabId;
  journey.target.instance = pane.node.instanceId;
  journey.target.resource = pane.node.id;
  journey.target.hostId = pane.hostId;
  attachEditor(journey);
  emit(journey, "shell", null);
  if (
    journey.seen.has("live-paint") ||
    journey.seen.has("unverified-frame") ||
    (!pane.element.hasAttribute("data-open-bound") &&
      pane.node.type !== "chat" &&
      journey.seen.has("useful-paint"))
  )
    return;
  const generation = journey.generation;
  journey.stopPaint = observeContent(
    pane.element,
    pane.node.type,
    journey.target.anchor,
    (stage) => {
      if (
        focused === pane &&
        generation === journey.generation &&
        matches(journey, pane)
      )
        emit(journey, stage, null);
    },
  );
}

function currentEditor(journey: Journey, pane: Pane): boolean {
  return (
    !journey.deferred &&
    matches(journey, pane) &&
    (journey.target.instance !== undefined ||
      focused === undefined ||
      (focused.tabId === pane.tabId &&
        focused.node.instanceId === pane.node.instanceId))
  );
}

function attachEditor(journey: Journey): void {
  journey.stopEditor?.();
  const pane = editorPane;
  if (
    !pane ||
    !currentEditor(journey, pane) ||
    (journey.seen.has("draft-editable") && journey.seen.has("actions"))
  )
    return;
  const generation = journey.generation;
  journey.stopEditor = observeComposer(pane.element, (stage) => {
    if (
      editorPane === pane &&
      generation === journey.generation &&
      currentEditor(journey, pane) &&
      pane.mayEdit?.() !== false
    )
      emit(journey, stage, null);
  });
}

export function commitOpeningEditor(pane: Pane): (() => void) | undefined {
  if (!telemetryEnabled()) return undefined;
  if (
    active &&
    editorPane &&
    currentEditor(active, editorPane) &&
    !matches(active, pane)
  )
    return undefined;
  editorPane = pane;
  if (active) attachEditor(active);
  return () => {
    if (editorPane !== pane) return;
    editorPane = undefined;
    active?.stopEditor?.();
  };
}

export function confirmEmptyLanding(
  epicId: string,
  tabId: string,
  group: string,
): (() => void) | undefined {
  if (!telemetryEnabled()) return undefined;
  const landing = { epicId, group };
  emptyLandings.set(tabId, landing);
  if (focused?.seeded && focused.tabId === tabId) attach();
  return () => {
    if (emptyLandings.get(tabId) !== landing) return;
    emptyLandings.delete(tabId);
    if (focused?.seeded && focused.tabId === tabId) attach();
  };
}

export function confirmRouteLanding({
  epicId,
  tabId,
  publicId,
  node,
  instance,
}: {
  epicId: string;
  tabId: string;
  publicId: string | undefined;
  node: EpicCanvasTileRef;
  instance: string;
}): void {
  const target = active?.target;
  if (
    !target ||
    target.epicId !== epicId ||
    (target.tabId !== null && target.tabId !== tabId) ||
    target.publicId !== publicId ||
    (publicId === undefined && target.resource !== node.id) ||
    (target.instance !== undefined && target.instance !== instance) ||
    (target.hostId !== undefined && target.hostId !== node.hostId)
  )
    return;
  Object.assign(target, {
    tabId,
    publicId: undefined,
    waiting: false,
    hostId: node.type === "chat" ? node.hostId : target.hostId,
    resource: node.id,
    instance,
  });
  attach();
}

// A lookup can outlive its originator. Only its own continuation may
// resolve this pending intent. Never leave a global input across an await.
export function startTaskLink(epicId: string): (land: () => void) => void {
  begin({ epicId, tabId: null, waiting: true }, "link", performance.now());
  const pending = active?.id;
  return (land) => {
    const previous = resolving;
    resolving = pending;
    try {
      land();
    } finally {
      resolving = previous;
    }
  };
}

function begin(target: Target, entry: Entry, start: number): void {
  if (resolving) {
    if (active?.id === resolving) {
      Object.assign(active.target, { waiting: false }, target);
      attach();
    }
    return;
  }
  end("superseded");
  if (!telemetryEnabled()) return;
  const journey: Journey = {
    id: uuid(),
    input: entry,
    start,
    target,
    generation: 1,
    attempt: start,
    seen: new Set(),
    dials: 0,
    stopPaint: undefined,
    // Even a never-settling transport has a recorded start. Retain no DOM
    // observers indefinitely. The observation window includes the 64s hold.
    timer: window.setTimeout(() => end("observation-end"), 90_000),
    disconnect: observeHostDials((priority) => {
      if (
        priority === "background" ||
        journey.dials >= 12 ||
        journey.seen.has("live-paint")
      )
        return undefined;
      const generation = journey.generation;
      const dial = ++journey.dials;
      emit(journey, "dial-enqueue", dial);
      return (granted) => {
        if (granted !== "background" && generation === journey.generation)
          emit(journey, "dial-grant", dial);
      };
    }),
  };
  active = journey;
  window.addEventListener("pagehide", abandonTaskOpen);
  emit(journey, "intent", null);
  attach();
}

// Native clicks can wait for host discovery. Keep the renderer clock with
// that exact event without changing its payload or using its wall timestamp.
const notificationStarts = new WeakMap<object, number>();
export function recordNotificationClick<T extends object>(event: T): T {
  if (telemetryEnabled()) notificationStarts.set(event, performance.now());
  return event;
}

export function withTaskInput<T>(
  entry: "notification" | "selection" | "touch",
  resource: { id: string; hostId: string | undefined } | undefined,
  anchor: ChatAnchor | undefined,
  route: () => T,
): T {
  const previous = input;
  // A search response can route through the notification helper before
  // replacing its message jump with the specific reply the user chose.
  if (
    previous?.anchor?.kind === "jump" &&
    previous.resource?.id === resource?.id &&
    previous.resource?.hostId === resource?.hostId
  )
    return route();
  input = {
    entry,
    start: previous?.start ?? performance.now(),
    anchor,
    resource,
  };
  try {
    return route();
  } finally {
    input = previous;
  }
}

export function resumeNotificationClick(
  event: object,
  activate: () => void,
): void {
  const previous = input;
  const start = notificationStarts.get(event);
  if (start !== undefined)
    input = {
      entry: "notification",
      start,
      anchor: undefined,
      resource: undefined,
    };
  try {
    activate();
  } finally {
    input = previous;
  }
}

export function noteParkedTranscriptJump(
  hostId: string,
  chatId: string,
  requestId: number,
): void {
  const anchor = input?.anchor;
  if (!anchor) return;
  const matchesDestination =
    anchor.kind === "jump"
      ? anchor.hostId === hostId && anchor.chatId === chatId
      : input?.resource?.hostId === hostId && input.resource.id === chatId;
  if (matchesDestination) anchor.requestId = requestId;
}

function requestedInstance(
  intent: Extract<TabActivationIntent, { epicId: string }>,
): string | undefined {
  if (intent.kind !== "open-epic") return intent.nestedFocus?.tileInstanceId;
  if (intent.preparation?.kind === "activate-tile")
    return intent.preparation.tileTabId;
  return undefined;
}

export function selectTask(intent: TabActivationIntent): void {
  if (!("epicId" in intent)) {
    abandonTaskOpen();
    return;
  }
  begin(
    requestedTarget(intent),
    input?.entry ??
      (intent.focus?.focusedAt !== undefined ? "link" : "selection"),
    input?.start ?? performance.now(),
  );
}

function requestedTarget(
  intent: Extract<TabActivationIntent, { epicId: string }>,
): Target {
  const preparation = intent.kind === "open-epic" ? intent.preparation : null;
  const requested =
    preparation?.kind === "open-tile" ? preparation.node : undefined;
  const instance = requestedInstance(intent);
  const destination = requested ?? input?.resource;
  const resource = destination?.id ?? intent.focus?.focusArtifactId;
  return {
    epicId: intent.epicId,
    tabId: intent.tabId,
    resource,
    instance,
    hostId: destination?.hostId,
    waiting:
      requested !== undefined ||
      (resource !== undefined && instance === undefined),
    publicId: intent.focus?.focusAgentPublicId,
    anchor: input?.anchor,
  };
}

export function bindOpeningInstance(
  epicId: string,
  tabId: string,
  instance: string | undefined,
): void {
  if (
    !active ||
    active.target.epicId !== epicId ||
    !active.target.waiting ||
    (active.target.tabId !== null && active.target.tabId !== tabId) ||
    (resolving !== undefined && resolving !== active.id) ||
    !instance
  )
    return;
  Object.assign(active.target, { tabId, instance, waiting: false });
  attach();
}

export function deferSelection(deferred: boolean): void {
  if (!active) return;
  active.deferred = deferred;
  if (deferred) {
    active.stopPaint?.();
    active.stopEditor?.();
  } else attach();
}

let historyStart: number | undefined;
export function noteHistoryStep(): void {
  historyStart = performance.now();
}

function routeStart(entry: Entry): number {
  if (entry === "restore") return 0;
  if (entry === "history" && historyStart !== undefined) {
    const time = historyStart;
    historyStart = undefined;
    return time;
  }
  return performance.now();
}

function echoesSelection(current: Target, target: Target): boolean {
  return (
    current.tabId === target.tabId &&
    current.epicId === target.epicId &&
    current.instance === target.instance &&
    (target.instance !== undefined ||
      (current.publicId === target.publicId &&
        current.resource === target.resource))
  );
}

export function selectRoute(
  target: Target,
  entry: "restore" | "link" | "history",
): void {
  if (active?.deferred) return;
  if (entry === "restore" && active) {
    if (
      active.input === "restore" &&
      active.target.epicId === target.epicId &&
      (target.resource !== undefined ||
        target.publicId !== undefined ||
        target.instance !== undefined)
    ) {
      Object.assign(active.target, target);
      attach();
    }
    return;
  }
  if (entry === "link" && active && echoesSelection(active.target, target))
    return;
  begin(target, entry, routeStart(entry));
}

// Coordinator commands can also change selection without a route intent.
// Sample *before* materialization and do not restart a queued activation.
export function commitTaskSelection(
  epicId: string,
  tabId: string,
  started: number,
): void {
  if (active?.deferred || (resolving !== undefined && active?.id !== resolving))
    return;
  if (
    active?.target.epicId === epicId &&
    (active.target.tabId === null || active.target.tabId === tabId)
  ) {
    active.target.tabId = tabId;
    return;
  }
  begin({ epicId, tabId }, "selection", started);
}

export function selectPane(
  target: {
    epicId: string;
    tabId: string;
    instance: string;
    resource?: string;
    hostId?: string;
  },
  start: number,
  entry: "touch" | "selection",
): void {
  const { tabId, instance } = target;
  // A jump is a new selection even when its tile already has focus.
  if (input?.anchor && input.resource) {
    begin(
      {
        ...target,
        resource: input.resource.id,
        hostId: input.resource.hostId,
        anchor: input.anchor,
      },
      input.entry,
      input.start,
    );
    return;
  }
  if (resolving) {
    begin(target, entry, start);
    return;
  }
  if (focused?.tabId === tabId && focused.node.instanceId === instance) return;
  if (active?.target.tabId === tabId && active.target.instance === instance)
    return;
  begin(target, entry, start);
}

export function retryTaskOpen(epicId: string, instance: string | null): void {
  const journey = active;
  if (
    !journey ||
    journey.target.epicId !== epicId ||
    (instance !== null && instance !== journey.target.instance)
  )
    return;
  const anchor = journey.target.anchor;
  if (anchor?.kind === "end") delete anchor.landed;
  else if (anchor && anchor.kind !== "jump") {
    delete anchor.row;
    delete anchor.resolved;
    delete anchor.dock;
  }
  journey.generation++;
  journey.attempt = performance.now();
  journey.seen.clear();
  emit(journey, "retry", null);
  attach();
}

export function taskOpenStage(
  epicId: string,
  stage:
    | "task-request"
    | "task-role"
    | "task-confirmed"
    | "task-failure"
    | "reconnect"
    | "refused"
    | "unsupported",
): void {
  if (!active || active.target.epicId !== epicId) return;
  if (stage === "refused" || stage === "unsupported")
    end(active.seen.has("useful-paint") ? "observation-end" : stage);
  else emit(active, stage, null);
}

// Sibling preparations run concurrently. Only the committed focus can
// contribute a receipt, even when both panes show the same resource.
export function openingPaneStage(
  pane: { epicId: string; viewTabId: string; node: NodeIdentity },
  stage: PaneStage,
): void {
  if (
    !active ||
    active.deferred ||
    !focused ||
    focused.epicId !== pane.epicId ||
    focused.tabId !== pane.viewTabId ||
    focused.node.instanceId !== pane.node.instanceId ||
    focused.node.id !== pane.node.id ||
    !matches(active, focused)
  )
    return;
  if (stage === "unsupported" || stage === "refused")
    taskOpenStage(pane.epicId, stage);
  else {
    emit(active, stage, null);
    if (stage === "live-paint") active.stopPaint?.();
  }
}

export function commitTaskShell(epicId: string, tabId: string): void {
  if (
    active?.target.epicId === epicId &&
    (active.target.tabId === null || active.target.tabId === tabId)
  )
    emit(active, "shell", null);
}

export function commitOpeningPane(pane: Pane): (() => void) | undefined {
  if (!telemetryEnabled()) return undefined;
  focused = pane;
  attach();
  return () => {
    if (focused !== pane) return;
    focused = undefined;
    active?.stopPaint?.();
    if (active) active.stopPaint = undefined;
  };
}

export function resolveOpeningMessage(
  instance: string,
  original: string,
  rendered: string,
): void {
  const anchor = active?.target.anchor;
  if (
    (anchor?.kind === "message" || anchor?.kind === "block") &&
    anchor.id === original &&
    active?.target.instance === instance
  )
    anchor.resolved = rendered;
}

// The chat tile already resolves a parked request to the exact row/card.
export function resolveOpeningJump(
  instance: string,
  requestId: number,
  messageId: string | null,
  blockId: string | null,
): void {
  const journey = active;
  if (!journey || journey.target.instance !== instance) return;
  const anchor = journey.target.anchor;
  if (anchor?.kind !== "jump" || anchor.requestId !== requestId) return;
  if (blockId !== null)
    journey.target.anchor = {
      kind: "block",
      id: blockId,
      ...(messageId === null ? {} : { messageId }),
    };
  else if (messageId !== null)
    journey.target.anchor = { kind: "message", id: messageId };
  else return;
  attach();
}

// Pending questions and approvals replace the editor. The tile owns the
// highlight and its dock, which can be portalled outside the transcript.
export function openingCardLanded(
  instance: string,
  id: string,
  dock: HTMLElement,
): (() => void) | undefined {
  const anchor = active?.target.anchor;
  if (
    anchor?.kind !== "block" ||
    anchor.id !== id ||
    active?.target.instance !== instance
  )
    return undefined;
  anchor.dock = dock;
  attach();
  return () => {
    if (anchor.dock !== dock) return;
    delete anchor.dock;
    if (active?.target.anchor === anchor) attach();
  };
}

function landingAnchor(container: HTMLElement | null): ChatAnchor | undefined {
  if (
    !active?.target.anchor ||
    !focused ||
    !container ||
    !focused.element.contains(container) ||
    !matches(active, focused) ||
    !telemetryEnabled()
  )
    return undefined;
  return active.target.anchor;
}

export function openingEndLanded(container: HTMLElement | null): void {
  const anchor = landingAnchor(container);
  if (anchor?.kind !== "end") return;
  anchor.landed = true;
  attach();
}

// The transcript owns occurrence selection. A raw protocol ID need not
// equal the projected row (a split assistant turn, for example).
export function openingRowLanded(
  container: HTMLElement | null,
  messageId: string,
  blockId: string | null,
  rowKey: () => string,
): void {
  const anchor = landingAnchor(container);
  if (!anchor || anchor.kind === "end" || anchor.kind === "jump") return;
  if (
    anchor.kind === "block"
      ? (anchor.resolved ?? anchor.id) !== blockId ||
        (anchor.messageId !== undefined && anchor.messageId !== messageId)
      : (anchor.resolved ?? anchor.id) !== messageId
  )
    return;
  anchor.row = rowKey();
  attach();
}

export function noteChatBytes(
  epicId: string,
  hostId: string,
  chatId: string,
): void {
  if (
    !active ||
    !focused ||
    focused.element.hasAttribute("data-open-bound") ||
    focused.epicId !== epicId ||
    focused.node.id !== chatId ||
    focused.hostId !== hostId ||
    !matches(active, focused)
  )
    return;
  emit(active, "content-ready", null);
}

export function noteLocalEdit(editor: HTMLElement): void {
  if (
    !active ||
    !editorPane ||
    !currentEditor(active, editorPane) ||
    editorPane.mayEdit?.() === false ||
    !editorPane.element.contains(editor) ||
    !editor.closest("[data-chat-composer]") ||
    !editor.isContentEditable ||
    !editor.contains(document.activeElement)
  )
    return;
  emit(active, "local-edit", null);
}
