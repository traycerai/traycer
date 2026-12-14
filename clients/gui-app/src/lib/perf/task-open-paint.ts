import type { SavedChatTabScrollState } from "@/stores/chats/chat-tab-state-cache";
import { telemetryEnabled } from "./perf-telemetry";
import type { EpicCanvasTileRef } from "@/stores/epics/canvas/types";
import type { ChatAnchor } from "./task-open";

type Kind = EpicCanvasTileRef["type"];
export type PaintStage =
  | "dom-ready"
  | "useful-paint"
  | "live-paint"
  | "draft-editable"
  | "actions"
  | "resource-role"
  | "fallback-a"
  | "live-frame"
  | "unverified-frame";

// A retained list's mount anchor is stale after a hide. Mirror only the
// occurrence already saved by the list, never the transcript.
const reading = new WeakMap<HTMLElement, string | null>();
export function rememberReading(
  container: HTMLElement | null,
  snapshot: SavedChatTabScrollState,
): void {
  if (!container || !telemetryEnabled()) return;
  reading.set(
    container,
    snapshot.mode === "following-end" ? null : (snapshot.anchorMessageId ?? ""),
  );
}

// The preview owns the resolved occurrence. Recheck the parked request on
// both sides of paint, including a jump that arrived after the DOM commit.
const chatPreviews = new WeakMap<
  Element,
  (anchor: ChatAnchor | undefined) => boolean
>();
export function rememberChatPreview(
  text: HTMLElement | null,
  requestId: number | undefined,
  current: () => number | undefined,
): void {
  if (!text || !telemetryEnabled()) return;
  chatPreviews.set(
    text,
    (anchor) =>
      (!anchor ||
        (requestId !== undefined && requestId === anchor.requestId)) &&
      current() === requestId,
  );
}

function targetKey(
  transcript: HTMLElement,
  anchor: ChatAnchor | undefined,
): string | undefined {
  if (anchor?.kind === "end")
    return anchor.landed ? transcript.dataset.openTail : undefined;
  if (anchor?.kind === "jump") return undefined;
  if (anchor) return anchor.row;
  const saved = reading.get(transcript);
  if (saved === null) return transcript.dataset.openTail;
  return saved ?? transcript.dataset.openRow;
}

function chatText(
  root: HTMLElement,
  anchor: ChatAnchor | undefined,
): Element | null {
  if (anchor?.kind === "block" && anchor.dock) {
    const id = CSS.escape(anchor.id);
    return anchor.dock.querySelector(
      `[data-navigation-highlighted="true"]:is([data-block-id="${id}"], [data-approval-id="${id}"])`,
    );
  }
  const transcript = root.querySelector<HTMLElement>("[data-open-row]");
  if (!transcript) return null;
  const key = targetKey(transcript, anchor);
  if (!key) return null;
  const row = transcript.querySelector(
    '[data-row-key="' + CSS.escape(key) + '"]',
  );
  if (!row) return null;
  if (anchor?.kind === "block")
    return row.querySelector(
      '[data-block-id="' + CSS.escape(anchor.resolved ?? anchor.id) + '"]',
    );
  // A collapsed agent message displays its preview instead of the find body.
  return mountedTarget(
    root,
    row,
    "[data-chat-find-unit], [data-chat-message-preview]",
  );
}

// A virtualizer mounts overscan on both sides. Sample the viewport first,
// including an interior text run of a turn that spans many screens.
function mountedTarget(
  scope: HTMLElement,
  owner: Element | ShadowRoot,
  selector: string,
): Element | null {
  const box = scope.getBoundingClientRect();
  if (typeof document.elementFromPoint === "function") {
    const surface = owner instanceof ShadowRoot ? owner : document;
    for (const fraction of [0.5, 0.75, 0.25]) {
      const y = box.top + fraction * box.height;
      for (const column of [0.5, 0.25]) {
        const hit = surface
          .elementFromPoint(box.left + column * box.width, y)
          ?.closest(selector);
        if (hit && owner.contains(hit)) return hit;
      }
    }
  }
  return owner.querySelector(selector);
}

const contentSelectors: Partial<Record<Kind, string>> = {
  "managed-command-output":
    '[data-testid="managed-command-output-virtual-list"] [data-output-text]',
  "pr-detail": '[data-testid="pr-detail-body"] h1',
  "comm-graph":
    '[data-testid^="comm-graph-node-"][data-host-status], canvas[data-office-drawn], [data-testid="comm-graph-empty"]',
  "deleted-artifacts":
    '[data-deleted-entry], [data-deleted-empty], [data-testid="deleted-artifacts-computer-needed"]',
  blank:
    '[data-confirmed-opener="true"] [data-slot="command-item"]:not([aria-disabled="true"])',
  html: "iframe[data-document-ready]",
  canvas: "iframe[data-document-ready]",
};
const documentKinds = new Set<Kind>(["story", "ticket", "spec", "review"]);
const fileKinds = new Set<Kind>([
  "file",
  "workspace-file",
  "pr-diff",
  "snapshot-diff",
  "git-diff",
]);

function fileContent(
  root: HTMLElement,
  shadow: ShadowRoot | null,
): Element | null {
  const image = root.querySelector<HTMLImageElement>(
    "img.image-preview-outline, img[data-artifact-inert-image]",
  );
  if (image?.complete && image.naturalWidth > 0 && image.naturalHeight > 0)
    return image;
  return (
    mountedTarget(
      root,
      root,
      "[data-artifact-file-text]:not(:empty), [data-artifact-file-painted]",
    ) ??
    shadow?.querySelector("[data-line][data-workspace-file-reveal]") ??
    (shadow &&
      mountedTarget(root, shadow, "[data-line][data-line-index]:not(:empty)"))
  );
}

function content(
  root: HTMLElement,
  kind: Kind,
  anchor: ChatAnchor | undefined,
  shadow: ShadowRoot | null,
): Element | null {
  if (kind === "chat" || kind === "published-chat")
    return chatText(root, anchor);
  if (documentKinds.has(kind))
    return mountedTarget(
      root,
      root,
      "[data-node-id] [data-artifact-editor] :is(p,h1,h2,h3,pre):not(:empty)",
    );
  if (fileKinds.has(kind)) return fileContent(root, shadow);
  const selector = contentSelectors[kind];
  return selector === undefined ? null : mountedTarget(root, root, selector);
}

// A DOM box alone accepts empty editors, offscreen rows and the painted-over
// pane below a modal. Sample a visible glyph run, bounded even for a huge turn.
function visible(
  element: Element,
  rect: DOMRect,
  scope: HTMLElement,
  hitOwner: HTMLElement | null,
): boolean {
  if (
    !element.isConnected ||
    document.visibilityState !== "visible" ||
    element.closest(
      '[data-pane-focused="false"], [data-paint-held], [inert], [aria-hidden="true"]',
    ) ||
    typeof element.checkVisibility !== "function" ||
    !element.checkVisibility({
      opacityProperty: true,
      visibilityProperty: true,
      contentVisibilityAuto: true,
    })
  )
    return false;
  const bounds = scope.getBoundingClientRect();
  const left = Math.max(0, rect.left, bounds.left);
  const right = Math.min(window.innerWidth, rect.right, bounds.right);
  const top = Math.max(0, rect.top, bounds.top);
  const bottom = Math.min(window.innerHeight, rect.bottom, bounds.bottom);
  if (right - left < 2 || bottom - top < 3) return false;
  const x = (left + right) / 2;
  const y = (top + bottom) / 2;
  if (typeof document.elementFromPoint !== "function") return false;
  const hit = document.elementFromPoint(x, y);
  const owner = element.getRootNode();
  if (owner instanceof ShadowRoot)
    return hit === owner.host && element.contains(owner.elementFromPoint(x, y));
  return element.contains(hit) || (hitOwner !== null && ownsHit(hitOwner, hit));
}

function ownsHit(owner: HTMLElement, hit: Element | null): boolean {
  // A reconnect overlay ignores pointer events. The hit must still belong
  // to that exact simulator, even when a sibling surface covers the pane.
  if (owner.dataset.testid === "simulator-surface")
    return (
      hit === owner ||
      hit?.closest('[data-testid="simulator-frame"]')?.parentElement === owner
    );
  return owner.contains(hit);
}

function glyphAt(
  caret: CaretPosition,
  element: Element,
  scope: HTMLElement,
): boolean {
  const text = caret.offsetNode;
  if (!(text instanceof Text) || !element.contains(text) || !text.parentElement)
    return false;
  const from = Math.max(0, caret.offset - 4);
  if (!text.substringData(from, 8).trim()) return false;
  const range = document.createRange();
  range.setStart(text, from);
  range.setEnd(text, Math.min(text.length, from + 8));
  return visible(
    text.parentElement,
    range.getBoundingClientRect(),
    scope,
    null,
  );
}

function readable(element: Element, scope: HTMLElement): boolean {
  // A multi-screen text node has no visible prefix. Test the glyph at the
  // hit, with the same occlusion check as the bounded prefix fallback.
  if (typeof Range.prototype.getBoundingClientRect !== "function") return false;
  const box = scope.getBoundingClientRect();
  if (typeof document.caretPositionFromPoint === "function") {
    for (const y of [0.25, 0.5, 0.75]) {
      const caret = document.caretPositionFromPoint(
        box.left + box.width / 2,
        box.top + y * box.height,
      );
      if (caret && glyphAt(caret, element, scope)) return true;
    }
  }
  const walker = document.createTreeWalker(element, NodeFilter.SHOW_TEXT);
  for (let i = 0; i < 32; i++) {
    const node = walker.nextNode();
    if (!(node instanceof Text)) return false;
    const offset = node.substringData(0, 128).search(/\S/);
    if (offset < 0 || !node.parentElement) continue;
    const range = document.createRange();
    range.setStart(node, offset);
    range.setEnd(node, Math.min(node.length, offset + 64));
    if (visible(node.parentElement, range.getBoundingClientRect(), scope, null))
      return true;
  }
  return false;
}

// A reused JPEG or simulator seed cannot prove a live frame. Keep opaque
// receipts for this observer only. No frame data is retained or copied.
let pendingJpegs: WeakSet<object> | undefined;
let surfaceFrame:
  | ((surface: HTMLElement, hit: HTMLElement | null) => void)
  | undefined;
export function noteJpegArrival(image: object): void {
  pendingJpegs?.add(image);
}
export function noteJpegPresented(
  image: object,
  element: HTMLImageElement | null,
  hit: HTMLElement | null,
): void {
  if (element && pendingJpegs?.delete(image)) surfaceFrame?.(element, hit);
}
export function noteSurfaceFrame(
  element: HTMLElement,
  hit: HTMLElement | null,
): void {
  surfaceFrame?.(element, hit);
}

let terminalRender:
  | ((element: HTMLElement, hasOutput: () => boolean) => void)
  | undefined;
export function noteTerminalRender(
  element: HTMLElement,
  hasOutput: () => boolean,
): void {
  terminalRender?.(element, hasOutput);
}

function isGraphicTarget(
  target: Element,
  terminal: HTMLElement | null,
): boolean {
  return (
    target === terminal ||
    target instanceof HTMLImageElement ||
    target instanceof HTMLIFrameElement ||
    target instanceof HTMLCanvasElement ||
    target.hasAttribute("data-artifact-file-painted")
  );
}

function awaitsLivePaint(bound: boolean, kind: Kind): boolean {
  return bound || kind === "chat";
}

/**
 * Observe only the committed, currently focused scope. A mutation schedules
 * one sample and a recheck across a paint opportunity, never a frame loop.
 * No inference about fresh admission or watch coverage is made here.
 */
export function observeContent(
  root: HTMLElement,
  kind: Kind,
  anchor: ChatAnchor | undefined,
  mark: (stage: PaintStage) => void,
): () => void {
  let stopped = false;
  let pending = 0;
  let painted = false;
  let live = false;
  let frame: HTMLElement | null = null;
  let frameHit: HTMLElement | null = null;
  let frameStream: MediaProvider | null = null;
  let terminal: HTMLElement | null = null;
  let shadow: ShadowRoot | null = null;
  const chat = kind === "chat" || kind === "published-chat";
  const bound = root.hasAttribute("data-open-bound");
  const awaitsLive = awaitsLivePaint(bound, kind);
  const streaming = kind === "browser-session" || kind === "simulator";
  const observer = new MutationObserver(schedule);
  const resize =
    typeof ResizeObserver === "undefined" ? null : new ResizeObserver(schedule);

  function onFrame(surface: HTMLElement, hit: HTMLElement | null): void {
    if (painted || !root.contains(surface)) return;
    frame = surface;
    frameHit = hit;
    frameStream =
      surface instanceof HTMLVideoElement ? surface.srcObject : null;
    schedule();
  }

  function fileSurface(): ShadowRoot | null {
    const next =
      root.querySelector("[data-diffs-host] diffs-container")?.shadowRoot ??
      null;
    if (next !== shadow) {
      shadow = next;
      if (next)
        observer.observe(next, {
          childList: true,
          subtree: true,
          characterData: true,
        });
    }
    return next;
  }

  const reconnectSelector =
    kind === "simulator"
      ? '[data-testid="simulator-surface"][data-lifecycle="reconnecting"] > [data-testid="simulator-surface-overlay"]'
      : '[data-testid="screencast-connecting"]';
  const fallbackSelector = bound ? "[data-open-fallback]" : reconnectSelector;
  function media(ready: Map<PaintStage, Element>): void {
    const fallback = root.querySelector(fallbackSelector);
    if (
      fallback &&
      visible(
        fallback,
        fallback.getBoundingClientRect(),
        root,
        !bound && kind === "simulator" ? fallback.parentElement : null,
      )
    ) {
      ready.set("fallback-a", fallback);
      return;
    }
    if (!frame || !root.contains(frame)) return;
    if (
      frame instanceof HTMLVideoElement &&
      (!frameStream || frame.srcObject !== frameStream)
    )
      return;
    if (
      frame instanceof HTMLImageElement &&
      (!frame.complete || !frame.naturalWidth)
    )
      return;
    mark("dom-ready");
    if (!visible(frame, frame.getBoundingClientRect(), root, frameHit)) return;
    if (kind === "simulator") {
      ready.set("unverified-frame", frame);
      return;
    }
    ready.set("live-frame", frame);
    ready.set("useful-paint", frame);
    ready.set("live-paint", frame);
  }

  function probeTarget(ready: Map<PaintStage, Element>, target: Element): void {
    const graphic = isGraphicTarget(target, terminal);
    if (!graphic && !target.hasChildNodes()) return;
    mark("dom-ready");
    if (
      graphic
        ? !visible(target, target.getBoundingClientRect(), root, null)
        : !readable(
            target,
            anchor?.kind === "block" && anchor.dock ? anchor.dock : root,
          )
    )
      return;
    if (target instanceof HTMLIFrameElement) {
      // A confirmed document in an opaque frame can still be empty.
      ready.set("unverified-frame", target);
      return;
    }
    if (!painted) ready.set("useful-paint", target);
    const liveTarget = bound
      ? target.closest("[data-open-confirmed]") &&
        !target.closest("[data-open-inert]")
      : chat && root.querySelector("[data-open-live]");
    if (liveTarget) ready.set("live-paint", target);
  }

  function paintTarget(): Element | null {
    if (bound) {
      const preview = chat ? root.querySelector("[data-open-inert]") : null;
      if (preview)
        return !painted && chatPreviews.get(preview)?.(anchor) ? preview : null;
      if (!root.querySelector("[data-open-confirmed]")) return null;
    }
    return (
      terminal ??
      content(root, kind, anchor, fileKinds.has(kind) ? fileSurface() : null)
    );
  }

  function sample(): Map<PaintStage, Element> {
    const ready = new Map<PaintStage, Element>();
    if (
      !root.isConnected ||
      (root.dataset.active !== "true" &&
        root.dataset.confirmedOpener !== "true")
    )
      return ready;
    if (!bound && chat && root.querySelector("[data-open-access]"))
      mark("resource-role");
    if (streaming) media(ready);
    else if (!painted || (awaitsLive && !live)) {
      const target = paintTarget();
      if (target) probeTarget(ready, target);
    }
    return ready;
  }

  function schedule(): void {
    if (stopped || pending) return;
    pending = requestAnimationFrame(() => {
      if (stopped) return;
      const before = sample();
      pending = requestAnimationFrame(() => {
        pending = 0;
        if (stopped) return;
        const after = sample();
        for (const [stage, element] of after) {
          if (before.get(stage) !== element) {
            schedule();
            continue;
          }
          mark(stage);
          if (stage === "useful-paint") painted = true;
          if (stage === "live-paint") live = true;
          if (stage === "unverified-frame") stop();
        }
        if (live || (painted && !awaitsLive)) stop();
      });
    });
  }
  function onRender(element: HTMLElement, hasOutput: () => boolean): void {
    if (!root.contains(element) || painted) return;
    terminal = hasOutput() ? element : null;
    schedule();
  }
  function stop(): void {
    stopped = true;
    if (pending) cancelAnimationFrame(pending);
    observer.disconnect();
    resize?.disconnect();
    if (surfaceFrame === onFrame) {
      surfaceFrame = undefined;
      pendingJpegs = undefined;
    }
    if (terminalRender === onRender) terminalRender = undefined;
    root.removeEventListener("scroll", schedule, true);
    root.removeEventListener("load", schedule, true);
    root.removeEventListener("transitionend", schedule, true);
    document.removeEventListener("visibilitychange", schedule);
  }
  // Bound frames are timed by the surface's non-seed paint receipt.
  if (streaming && !bound) {
    surfaceFrame = onFrame;
    if (kind === "browser-session") pendingJpegs = new WeakSet();
  }
  if (kind === "terminal") terminalRender = onRender;
  observer.observe(root, {
    childList: true,
    subtree: true,
    characterData: true,
    attributes: true,
    attributeFilter: [
      "data-artifact-file-painted",
      "data-artifact-file-text",
      "data-confirmed-opener",
      "data-document-ready",
      "data-office-drawn",
      "data-open-row",
      "data-open-tail",
      "data-open-live",
      "data-open-access",
      "data-open-fallback",
      "data-open-confirmed",
      "data-open-inert",
      "data-navigation-highlighted",
      "data-row-key",
      "data-workspace-file-reveal",
      "hidden",
      "inert",
      "class",
      "style",
      "data-lifecycle",
    ],
  });
  if (anchor?.kind === "block" && anchor.dock && !root.contains(anchor.dock))
    observer.observe(anchor.dock, {
      childList: true,
      subtree: true,
      attributes: true,
    });
  observePaintHold(observer, root);
  resize?.observe(root);
  root.addEventListener("scroll", schedule, true);
  root.addEventListener("load", schedule, true);
  root.addEventListener("transitionend", schedule, true);
  document.addEventListener("visibilitychange", schedule);
  schedule();
  return stop;
}

function observePaintHold(observer: MutationObserver, root: HTMLElement): void {
  const record = root.parentElement?.closest(
    '[data-paint-held], [data-testid^="stable-tile-surface-record-"]',
  );
  if (record)
    observer.observe(record, {
      attributes: true,
      attributeFilter: ["data-paint-held", "aria-hidden", "class", "inert"],
    });
}

// A restored composer can be a sibling of the transcript. Its own focused
// placement owns this observation. The rendered button includes the model
// gate, while the composer also knows whether dispatch is blocked.
export function observeComposer(
  root: HTMLElement,
  mark: (stage: PaintStage) => void,
): () => void {
  let stopped = false;
  let pending = 0;
  let editable = false;
  let enabled = false;
  const observer = new MutationObserver(schedule);
  const resize =
    typeof ResizeObserver === "function" ? new ResizeObserver(schedule) : null;
  function candidate(selector: string): Element | null {
    const node = root.querySelector(selector);
    if (!node || node.closest('[inert],[aria-hidden="true"]')) return null;
    return visible(node, node.getBoundingClientRect(), root, null)
      ? node
      : null;
  }
  function sample() {
    return {
      editor: editable ? null : candidate('[contenteditable="true"]'),
      send:
        enabled || root.dataset.openSubmit !== "true"
          ? null
          : candidate('[data-open-send]:enabled:not([aria-disabled="true"])'),
    };
  }
  function schedule(): void {
    if (stopped || pending) return;
    pending = requestAnimationFrame(() => {
      const before = sample();
      pending = requestAnimationFrame(() => {
        pending = 0;
        if (stopped) return;
        const after = sample();
        if (after.editor && after.editor === before.editor) {
          editable = true;
          mark("draft-editable");
        }
        if (after.send && after.send === before.send) {
          enabled = true;
          mark("actions");
        }
        if (editable && enabled) stop();
        else if (before.editor !== after.editor || before.send !== after.send)
          schedule();
      });
    });
  }
  function stop(): void {
    stopped = true;
    if (pending) cancelAnimationFrame(pending);
    observer.disconnect();
    resize?.disconnect();
    document.removeEventListener("visibilitychange", schedule);
  }
  observer.observe(root, {
    subtree: true,
    childList: true,
    attributes: true,
    attributeFilter: [
      "contenteditable",
      "inert",
      "aria-hidden",
      "aria-disabled",
      "disabled",
      "data-open-submit",
    ],
  });
  observePaintHold(observer, root);
  resize?.observe(root);
  document.addEventListener("visibilitychange", schedule);
  schedule();
  return stop;
}
