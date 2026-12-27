import { runInNewContext } from "node:vm";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { BrowserCdpTarget } from "@traycer/protocol/host/browser/contracts";
import type { NativeCaptureTouchGestureReport } from "@traycer/protocol/host/browser/native-capture";
import type { BrowserViewportGeometry } from "@traycer/protocol/host/browser/viewport";
import {
  FRAME_VIEW_CASES,
  type FrameBoxCase,
} from "@traycer/protocol/host/browser/__tests__/touch-frame-view-cases";
import type { FrameView } from "@traycer/protocol/host/browser/touch-frame-view";
import type {
  BrowserViewElectronViewport,
  BrowserViewNativeTabCapability,
} from "@traycer-clients/shared/platform/browser-view";
import { RunnerHostEvent } from "../../../../ipc-contracts/ipc-channels";
import { isRecord } from "../../guards";
import { BrowserViewAnnotationHost } from "../../manager/browser-view-annotation-host";
import { BrowserViewDrawHolds } from "../../manager/browser-view-draw-holds";
import type { BrowserViewEntry } from "../../manager/browser-view-entry";
import { BrowserViewEntryRegistry } from "../../manager/browser-view-entry-registry";
import { BrowserViewViewport } from "../../manager/browser-view-viewport";
import { BrowserViewDebugSessions } from "../../manager/debug-session-for";
import { NativeBrowserViewLifecycle } from "../../manager/native-browser-view-lifecycle";
import { BrowserDebugSession } from "../browser-debug-session";
import type { DesktopTouchPlan } from "../desktop-touch-frames";
import type { DesktopTouchGesturesObserverSink } from "../desktop-touch-gestures";
import {
  FakeWebContents,
  type RecordedCommand,
} from "./browser-debug-session-test-support";

const ROOT_TARGET: BrowserCdpTarget = { kind: "root" };

interface FakeRect {
  readonly left: number;
  readonly top: number;
  readonly width: number;
  readonly height: number;
}

/** A row is as high as the computed `lineHeight`. */
const ROW_HEIGHT = 20;

/**
 * The offset a page finds at a point of text it drew in `rows`, 8 px a
 * character, the point counted from the text's corner. At a row's left edge it
 * is that row's first offset, which at a break is where the row above ends. At
 * a row's right edge it is the offset before that row's line break.
 */
function offsetInRows(rows: readonly string[], x: number, y: number): number {
  const row = Math.max(
    0,
    Math.min(rows.length - 1, Math.floor(y / ROW_HEIGHT)),
  );
  const rowStart = rows.slice(0, row).join("").length;
  const end = rows[row].replace(/\n$/, "").length;
  const column = Math.max(0, Math.min(end, Math.round(x / 8)));
  return rowStart + column;
}

/** The box around `[start, end]` of text drawn in `rows` from `corner`. */
function boxAroundRows(
  rows: readonly string[],
  corner: FakeRect,
  start: number,
  end: number,
) {
  const parts = rows.flatMap((row, index) => {
    const rowStart = rows.slice(0, index).join("").length;
    const from = Math.max(start - rowStart, 0);
    const to = Math.min(end - rowStart, row.length);
    return from < to ? [{ from, to, index }] : [];
  });
  const left = corner.left + 8 * Math.min(...parts.map(({ from }) => from));
  const right = corner.left + 8 * Math.max(...parts.map(({ to }) => to));
  const top = corner.top + ROW_HEIGHT * parts[0].index;
  const bottom = corner.top + ROW_HEIGHT * (parts[parts.length - 1].index + 1);
  return {
    left,
    top,
    right,
    bottom,
    width: right - left,
    height: bottom - top,
  };
}

/** The place of the caret at `offset` of text drawn in `rows` from `corner`. */
function caretInRows(
  rows: readonly string[],
  corner: FakeRect,
  offset: number,
) {
  let row = 0;
  let rowStart = 0;
  while (row < rows.length - 1 && rowStart + rows[row].length <= offset) {
    rowStart += rows[row].length;
    row += 1;
  }
  const left = corner.left + 8 * (offset - rowStart);
  const top = corner.top + ROW_HEIGHT * row;
  return {
    left,
    top,
    right: left + 8,
    bottom: top + ROW_HEIGHT,
    width: 8,
    height: ROW_HEIGHT,
  };
}

class FakeNode {
  nodeType: 1 | 3 | 11 = 1;
  localName = "div";
  isConnected = true;
  parentElement: FakeNode | null = null;
  get parentNode(): FakeNode | null {
    return this.parentElement;
  }
  /** Of a shadow root, the element it is in. */
  host: FakeNode | null = null;
  assignedSlot: FakeNode | null = null;
  shadowRoot: null = null;
  isContentEditable = false;
  nodeValue: string | null = null;
  attributes: Record<string, string> = {};
  style = {
    userSelect: "text",
    whiteSpace: "pre-wrap",
    paddingLeft: "0px",
    paddingRight: "0px",
    paddingTop: "0px",
    paddingBottom: "0px",
    borderLeftWidth: "0px",
    borderTopWidth: "0px",
    borderBottomWidth: "0px",
    textAlign: "start",
    unicodeBidi: "normal",
    webkitTextSecurity: "none",
    lineHeight: `${ROW_HEIGHT}px`,
    letterSpacing: "normal",
    boxSizing: "content-box",
    height: "auto",
    overflowY: "visible",
    overscrollBehaviorY: "auto",
    position: "static",
    top: "auto",
    bottom: "auto",
  };
  rect: FakeRect = { left: 0, top: 0, width: 390, height: 844 };
  href = "";
  src = "";
  currentSrc = "";
  textContent = "";
  innerText = "";
  innerHTML = "";
  type = "text";
  value = "";
  disabled = false;
  readOnly = false;
  selectionStart: number | null = 0;
  selectionEnd: number | null = 0;
  selectionDirection: "forward" | "backward" | "none" = "forward";
  clientLeft = 0;
  clientTop = 0;
  clientWidth = 200;
  clientHeight = 32;
  offsetWidth = 200;
  offsetHeight = 32;
  /** Of a frame element, the window of the document in it. */
  contentWindow: object | null = null;
  /** Of a frame element, the window of the document it stands in. */
  ownerDocument: { readonly defaultView: object } = { defaultView: {} };
  scrollHeight = 32;
  /** A right-to-left row is drawn mirrored in the box. */
  rightToLeft = false;
  scrollLeft = 0;
  scrollTop = 0;
  /** How far down it can scroll, and the boxes that move as it does. */
  scrollEnd = 0;
  scrolled: readonly FakeNode[] = [];
  firstChild: FakeNode | null = null;
  private readonly listeners = new Map<
    string,
    Array<(event: Record<string, unknown>) => void>
  >();

  getAttribute(name: string): string | null {
    return this.attributes[name] ?? null;
  }

  hasAttribute(name: string): boolean {
    return name in this.attributes;
  }

  matches(): boolean {
    return false;
  }

  getBoundingClientRect(): FakeRect & {
    readonly right: number;
    readonly bottom: number;
  } {
    return {
      ...this.rect,
      right: this.rect.left + this.rect.width,
      bottom: this.rect.top + this.rect.height,
    };
  }

  getClientRects(): readonly FakeRect[] {
    return [this.rect];
  }

  scrollIntoView(): void {}

  scrollBy({ top }: { readonly top: number }): void {
    const before = this.scrollTop;
    this.scrollTop = Math.max(0, Math.min(this.scrollEnd, before + top));
    for (const node of this.scrolled)
      node.rect = {
        ...node.rect,
        top: node.rect.top + before - this.scrollTop,
      };
  }

  contains(other: FakeNode | null): boolean {
    for (let cur: FakeNode | null = other; cur !== null; cur = cur.parentNode) {
      if (cur === this) return true;
    }
    return false;
  }

  /** As `contains`, but by the tree the page is drawn from. */
  draws(other: FakeNode): boolean {
    let cur: FakeNode | null = other;
    while (cur !== null && cur !== this)
      cur = cur.assignedSlot ?? cur.parentNode ?? cur.host;
    return cur === this;
  }

  getRootNode(): unknown {
    return { nodeType: 9, host: null };
  }

  focus(): void {
    this.onFocus?.(this);
  }

  onFocus: ((node: FakeNode) => void) | null = null;

  setSelectionRange(
    start: number,
    end: number,
    direction: "forward" | "backward" | "none" | undefined,
  ): void {
    this.selectionStart = start;
    this.selectionEnd = end;
    this.selectionDirection = direction ?? "forward";
  }

  addEventListener(
    type: string,
    fn: (event: Record<string, unknown>) => void,
  ): void {
    const list = this.listeners.get(type) ?? [];
    list.push(fn);
    this.listeners.set(type, list);
  }

  dispatchEvent(event: Record<string, unknown>): boolean {
    const type = String(event["type"] ?? "");
    let cancelled = false;
    event["preventDefault"] = () => {
      cancelled = true;
    };
    Object.defineProperty(event, "defaultPrevented", {
      configurable: true,
      get: () => cancelled,
    });
    for (let cur: FakeNode | null = this; cur !== null; cur = cur.parentNode) {
      for (const fn of cur.listeners.get(type) ?? []) {
        fn(event);
      }
    }
    return !cancelled;
  }
}

interface FingerPlace {
  readonly x: number;
  readonly y: number;
}

interface GuestTouch {
  readonly clientX: number;
  readonly clientY: number;
}

class TouchGesturesVmHarness {
  readonly webContents = new FakeWebContents();
  readonly session: BrowserDebugSession;
  readonly gestureEvents: NativeCaptureTouchGestureReport[] = [];
  readonly glideEvents: boolean[] = [];
  readonly contextMenuClicks: Array<{
    readonly clientX: number;
    readonly clientY: number;
    readonly issuedAt: number;
  }> = [];

  readonly html = new FakeNode();
  readonly body = new FakeNode();
  readonly paragraph = new FakeNode();
  readonly paragraphText = new FakeNode();
  readonly input = new FakeNode();
  readonly link = new FakeNode();
  readonly linkTextNode = new FakeNode();
  readonly image = new FakeNode();

  activeElement: FakeNode | null = null;
  /** Select a link's text before its `contextmenu`, as a macOS context click does. */
  contextClickSelectsLink = false;
  /** The caret the page finds under any point; undefined derives it from the point. */
  caretUnderPoint:
    | { readonly offsetNode: FakeNode; readonly offset: number }
    | null
    | undefined = undefined;
  /** Text the page drew in rows of its own, which then place the carets. */
  drawnText: {
    readonly offsetNode: FakeNode;
    readonly element: FakeNode;
    readonly rows: readonly string[];
  } | null = null;
  /**
   * Object ids `closedHost()` answers with, in turn, each holding a closed root.
   * The page's own script can't: its touches here have no places. Null leaves
   * the question to it.
   */
  closedHosts: string[] | null = null;
  /** Boxes over the page's own ones, the topmost last. */
  layers: readonly FakeNode[] = [];
  private frames: ((now: number) => void)[] = [];
  private frameTime = 0;
  /**
   * Answers a command in place of the harness, where it gives one: the
   * documents of an embed are only scripted.
   */
  scripted: ((command: RecordedCommand) => unknown) | null = null;
  /** The roots the last caret lookup was given. */
  caretShadowRoots: readonly unknown[] = [];
  /** How often the page was asked for the caret under a point. */
  caretAsks = 0;
  /** Something lies over the page from this x rightwards. */
  coveredFromX = Number.POSITIVE_INFINITY;
  /** The width `measureText` gives each character. */
  charWidth = 8;
  private heldAnswer: {
    readonly matches: (command: RecordedCommand) => boolean;
    readonly reached: () => void;
    readonly released: Promise<void>;
  } | null = null;
  /** The page above is an embed of the tab's, this far from its corner. */
  embed: {
    readonly contextId: number;
    readonly left: number;
    readonly top: number;
  } | null = null;
  private hitResolver: (x: number, y: number) => FakeNode;
  private bindingName: string | null = null;
  private nextContextId = 20;
  /** Whether the tab is on its way to another document. */
  pageChanging = false;
  private gestureContextId: number | null = null;
  private vmScope: Record<string, unknown> | null = null;
  private unsubGestures: (() => void) | null = null;

  private selAnchorNode: FakeNode | null = null;
  private selAnchorOffset = 0;
  private selFocusNode: FakeNode | null = null;
  private selFocusOffset = 0;

  constructor() {
    this.html.localName = "html";
    this.html.clientHeight = 844;
    this.body.localName = "body";
    this.body.parentElement = this.html;

    this.paragraph.localName = "p";
    this.paragraph.parentElement = this.body;
    this.paragraph.rect = { left: 20, top: 40, width: 260, height: 30 };
    this.paragraphText.nodeType = 3;
    this.paragraphText.parentElement = this.paragraph;
    this.paragraphText.nodeValue = "hello world example";
    this.paragraph.firstChild = this.paragraphText;

    this.input.localName = "input";
    this.input.type = "text";
    this.input.value = "alpha beta";
    this.input.selectionStart = 0;
    this.input.selectionEnd = 0;
    this.input.parentElement = this.body;
    this.input.rect = { left: 20, top: 100, width: 240, height: 32 };
    this.input.onFocus = (el) => {
      this.activeElement = el;
    };

    this.link.localName = "a";
    this.link.href = "https://example.com/article";
    this.link.attributes = { href: "https://example.com/article" };
    this.link.innerText = "Read Article";
    this.link.textContent = "Read Article";
    this.link.parentElement = this.body;
    this.link.rect = { left: 20, top: 160, width: 160, height: 24 };
    this.linkTextNode.nodeType = 3;
    this.linkTextNode.parentElement = this.link;
    this.linkTextNode.nodeValue = "Read Article";

    this.image.localName = "img";
    this.image.src = "https://example.com/pic.png";
    this.image.currentSrc = "https://example.com/pic.png";
    this.image.parentElement = this.body;
    this.image.rect = { left: 20, top: 220, width: 120, height: 80 };

    this.activeElement = this.body;
    this.hitResolver = (x, y) => {
      const over = this.layerAt(x, y);
      if (over !== undefined) return over;
      if (y >= 220 && y <= 300) return this.image;
      if (y >= 160 && y <= 184) return this.link;
      if (y >= 100 && y <= 132) return this.input;
      return this.paragraph;
    };

    this.session = new BrowserDebugSession({
      webContents: this.webContents,
      onDetached: () => undefined,
      interceptFileChooser: () => false,
      isPageChanging: () => this.pageChanging,
    });
    Object.defineProperty(this.webContents, "mainFrame", {
      value: {
        processId: 1,
        isDestroyed: () => false,
        framesInSubtree: [{ processId: 1, isDestroyed: () => false }],
      },
    });
    const sink: DesktopTouchGesturesObserverSink = {
      touchGesture: (report) => {
        this.gestureEvents.push(report);
      },
      touchGlide: (active) => {
        this.glideEvents.push(active);
      },
    };
    this.unsubGestures = this.session.subscribeTouchGestures(sink);
    this.session.setLongPressContextMenuDispatcher(
      async (clientX, clientY, issuedAt) => {
        this.contextMenuClicks.push({ clientX, clientY, issuedAt });
        const target = this.hitResolver(clientX, clientY);
        if (this.contextClickSelectsLink && target === this.link) {
          this.selectLinkText();
        }
        this.emitGuestEvent("contextmenu", {
          target,
          path: [target, this.body, this.html],
        });
      },
    );
    this.webContents.debugger.sendCommand = async (
      method,
      params,
      sessionId,
    ) => {
      const answer = await this.handleSendCommand(method, params, sessionId);
      const held = this.heldAnswer;
      if (held !== null && held.matches({ method, params, sessionId })) {
        this.heldAnswer = null;
        held.reached();
        await held.released;
      }
      return answer;
    };
  }

  private layerAt(x: number, y: number): FakeNode | undefined {
    return this.layers.findLast(
      ({ rect }) =>
        x >= rect.left &&
        x < rect.left + rect.width &&
        y >= rect.top &&
        y < rect.top + rect.height,
    );
  }

  /** The page draws `count` frames, 16 ms apart. */
  advanceFrames(count: number): void {
    for (let i = 0; i < count; i += 1) {
      this.frameTime += 16;
      const asked = this.frames;
      this.frames = [];
      for (const callback of asked) callback(this.frameTime);
    }
  }

  /** The page runs the first matching evaluation at once; its answer waits for `release`. */
  holdEvaluationAnswer(expressionPart: string) {
    return this.holdAnswer(
      ({ method, params }) =>
        method === "Runtime.evaluate" &&
        String(params["expression"]).includes(expressionPart),
    );
  }

  /** The first matching command runs at once; its answer waits for `release`. */
  holdAnswer(matches: (command: RecordedCommand) => boolean): {
    readonly reached: Promise<void>;
    readonly release: () => void;
  } {
    const reached = Promise.withResolvers<void>();
    const released = Promise.withResolvers<void>();
    this.heldAnswer = {
      matches,
      reached: reached.resolve,
      released: released.promise,
    };
    return { reached: reached.promise, release: released.resolve };
  }

  /** A new document's own script reports its world; returns that world's context id. */
  reportNewDocumentReady(): number {
    const contextId = this.nextContextId++;
    this.gestureContextId = contextId;
    this.webContents.debugger.emitMessage(
      "Runtime.bindingCalled",
      {
        name: this.bindingName,
        payload: JSON.stringify({ type: "ready" }),
        executionContextId: contextId,
      },
      undefined,
    );
    return contextId;
  }

  /** The viewer this harness subscribed leaves; its session stays. */
  unsubscribeGestures(): void {
    this.unsubGestures?.();
  }

  /** Contexts before this one died with an attachment the debugger lost. */
  private firstLiveContextId = 0;

  /** Chromium takes the debugger away, and the isolated worlds with it. */
  loseDebugger(): void {
    this.firstLiveContextId = this.nextContextId;
    this.webContents.debugger.emitDetach("target closed");
  }

  async ready(): Promise<() => void> {
    const lease = this.session.acquire();
    await lease.ready();
    await this.session.setTouchEmulation(true);
    return () => {
      this.unsubGestures?.();
      lease.release();
    };
  }

  touchEventsSent(): readonly RecordedCommand[] {
    return this.webContents.debugger.commands.filter(
      (cmd) => cmd.method === "Input.dispatchTouchEvent",
    );
  }

  emitGuestEvent(
    type: string,
    options:
      | {
          readonly touchCount?: number;
          readonly fingers?: readonly FingerPlace[];
          readonly target?: FakeNode;
          readonly path?: readonly FakeNode[];
          readonly detail?: number;
          readonly pointerType?: "touch" | "mouse";
          readonly isTrusted?: boolean;
        }
      | undefined,
  ): {
    readonly preventDefault: () => void;
    readonly defaultPrevented: boolean;
  } {
    const scope = this.ensureVm();
    const dispatch = scope["__emitGuestEvent"] as (
      evType: string,
      opts: {
        readonly touches: readonly GuestTouch[];
        readonly target: FakeNode;
        readonly path: readonly FakeNode[];
        readonly detail: number;
        readonly pointerType: "touch" | "mouse";
        readonly isTrusted: boolean;
      },
    ) => {
      readonly preventDefault: () => void;
      readonly defaultPrevented: boolean;
    };
    return dispatch(type, {
      touches: Array.from(
        options?.fingers ??
          Array.from({ length: options?.touchCount ?? 0 }, () => ({
            x: 0,
            y: 0,
          })),
        ({ x, y }) => ({
          clientX: x - (this.embed?.left ?? 0),
          clientY: y - (this.embed?.top ?? 0),
        }),
      ),
      target: options?.target ?? this.body,
      path: options?.path ?? [
        options?.target ?? this.body,
        this.body,
        this.html,
      ],
      detail: options?.detail ?? 0,
      // A click of this page is the one a finger's tap makes.
      pointerType: options?.pointerType ?? "touch",
      isTrusted: options?.isTrusted ?? true,
    });
  }

  /** As the app does with a closed root the debugger resolved. */
  enterClosedRoot(root: FakeNode): void {
    const scope = this.ensureVm();
    scope["closedRoot"] = root;
    runInNewContext("traycerTouchGesture.enterClosedRoot(closedRoot)", scope);
  }

  /** A report from the script of a document this harness does not run. */
  report(
    payload: Record<string, unknown>,
    contextId: number,
    sessionId: string | undefined,
  ): void {
    this.webContents.debugger.emitMessage(
      "Runtime.bindingCalled",
      {
        name: this.bindingName,
        payload: JSON.stringify(payload),
        executionContextId: contextId,
      },
      sessionId,
    );
  }

  /**
   * Puts this page in a frame that fills `outer`'s, as documents of one origin
   * whose scripts reach each other. Set `embed` before `ready` on this one.
   */
  frameIn(outer: TouchGesturesVmHarness): void {
    const scope = this.ensureVm();
    const around = outer.ensureVm();
    const frame = new FakeNode();
    frame.localName = "iframe";
    frame.offsetWidth = frame.rect.width;
    frame.offsetHeight = frame.rect.height;
    frame.clientWidth = frame.rect.width;
    frame.clientHeight = frame.rect.height;
    frame.ownerDocument = { defaultView: around };
    frame.contentWindow = scope;
    outer.layers = [frame];
    scope["frameElement"] = frame;
    scope["parent"] = around;
  }

  /** Where "Open" taps the link of this embed's menu `id`, or null. */
  embeddedLinkPoint(id: number): unknown {
    return runInNewContext(
      `traycerTouchGesture.embeddedLinkPoint(${id}, false)`,
      this.ensureVm(),
    );
  }

  /** The true ends before the viewer hides any that are clipped. */
  readSelection(): unknown {
    return runInNewContext("traycerTouchGesture.read()", this.ensureVm());
  }

  /** How the page's script says the embed of `frame` is shown. */
  viewOfEmbed(frame: FakeNode): unknown {
    const scope = this.ensureVm();
    scope["frameElementAsked"] = frame;
    return runInNewContext(
      "traycerTouchGesture.embedOf(frameElementAsked).view",
      scope,
    );
  }

  setRangeSelection(start: number, end: number): void {
    this.activeElement = this.body;
    this.selAnchorNode = this.paragraphText;
    this.selAnchorOffset = start;
    this.selFocusNode = this.paragraphText;
    this.selFocusOffset = end;
    this.emitGuestEvent("selectionchange", undefined);
  }

  clearRangeSelection(): void {
    this.selAnchorNode = null;
    this.selAnchorOffset = 0;
    this.selFocusNode = null;
    this.selFocusOffset = 0;
    this.emitGuestEvent("selectionchange", undefined);
  }

  selectionEnds() {
    return {
      anchorNode: this.selAnchorNode,
      anchorOffset: this.selAnchorOffset,
      focusNode: this.selFocusNode,
      focusOffset: this.selFocusOffset,
    };
  }

  private selectLinkText(): void {
    this.selAnchorNode = this.linkTextNode;
    this.selAnchorOffset = 0;
    this.selFocusNode = this.linkTextNode;
    this.selFocusOffset = (this.linkTextNode.nodeValue ?? "").length;
    this.emitGuestEvent("selectionchange", undefined);
  }

  private buildSelectionObject(): {
    readonly rangeCount: number;
    readonly isCollapsed: boolean;
    readonly anchorNode: FakeNode | null;
    readonly anchorOffset: number;
    readonly focusNode: FakeNode | null;
    readonly focusOffset: number;
    readonly getRangeAt: () => unknown;
    readonly getComposedRanges: () => readonly never[];
    readonly setBaseAndExtent: (
      aNode: FakeNode,
      aOff: number,
      fNode: FakeNode,
      fOff: number,
    ) => void;
    readonly modify: (
      alter: string,
      direction: string,
      granularity: string,
    ) => void;
    readonly collapse: (node: FakeNode, offset: number) => void;
    readonly removeAllRanges: () => void;
    readonly toString: () => string;
  } {
    const self = this;
    const isCollapsed = (): boolean =>
      self.selAnchorNode === null ||
      self.selFocusNode === null ||
      (self.selAnchorNode === self.selFocusNode &&
        self.selAnchorOffset === self.selFocusOffset);
    const orderedRange = () => {
      const startNode = self.selAnchorNode ?? self.paragraphText;
      const endNode = self.selFocusNode ?? startNode;
      const startOffset = Math.min(self.selAnchorOffset, self.selFocusOffset);
      const endOffset = Math.max(self.selAnchorOffset, self.selFocusOffset);
      const makeRect = (offset: number): FakeRect =>
        self.drawnText?.offsetNode === startNode
          ? caretInRows(
              self.drawnText.rows,
              self.drawnText.element.rect,
              offset,
            )
          : { left: 20 + offset * 8, top: 44, width: 8, height: 18 };
      return {
        startContainer: startNode,
        startOffset,
        endContainer: endNode,
        endOffset,
        commonAncestorContainer: startNode.parentElement ?? self.paragraph,
        cloneRange: () => {
          let collapsedOffset: number | null = null;
          return {
            startContainer: startNode,
            startOffset,
            collapse: (toStart: boolean) => {
              collapsedOffset = toStart ? startOffset : endOffset;
            },
            getClientRects: () => {
              if (collapsedOffset !== null) {
                return [makeRect(collapsedOffset)];
              }
              return [
                {
                  left: 20 + startOffset * 8,
                  top: 44,
                  right: 20 + endOffset * 8,
                  width: (endOffset - startOffset) * 8,
                  height: 18,
                },
              ];
            },
          };
        },
        getClientRects: () => [
          {
            left: 20 + startOffset * 8,
            top: 44,
            right: 20 + endOffset * 8,
            width: (endOffset - startOffset) * 8,
            height: 18,
          },
        ],
        getBoundingClientRect: (): FakeRect =>
          self.drawnText?.offsetNode === startNode
            ? boxAroundRows(
                self.drawnText.rows,
                self.drawnText.element.rect,
                startOffset,
                endOffset,
              )
            : {
                left: 20 + startOffset * 8,
                top: 44,
                width: Math.max(1, (endOffset - startOffset) * 8),
                height: 18,
              },
        isPointInRange: (node: FakeNode, offset: number) =>
          node === startNode && offset >= startOffset && offset <= endOffset,
      };
    };
    return {
      get rangeCount() {
        return self.selAnchorNode !== null && self.selFocusNode !== null
          ? 1
          : 0;
      },
      get isCollapsed() {
        return isCollapsed();
      },
      get anchorNode() {
        return self.selAnchorNode;
      },
      get anchorOffset() {
        return self.selAnchorOffset;
      },
      get focusNode() {
        return self.selFocusNode;
      },
      get focusOffset() {
        return self.selFocusOffset;
      },
      getRangeAt: () => orderedRange(),
      // None, so the page's script reads the mark from `getRangeAt`.
      getComposedRanges: () => [],
      setBaseAndExtent: (
        aNode: FakeNode,
        aOff: number,
        fNode: FakeNode,
        fOff: number,
      ) => {
        self.selAnchorNode = aNode;
        self.selAnchorOffset = aOff;
        self.selFocusNode = fNode;
        self.selFocusOffset = fOff;
        self.emitGuestEvent("selectionchange", undefined);
      },
      modify: (alter: string, direction: string, granularity: string) => {
        const text = self.selAnchorNode?.nodeValue ?? "";
        if (alter === "move" && granularity === "character") {
          const i = Math.min(text.length, self.selAnchorOffset + 1);
          self.selAnchorOffset = i;
          self.selFocusOffset = i;
        } else if (alter === "move" && direction === "backward") {
          let i = self.selAnchorOffset;
          // From a word's start, Chrome goes to the start of the word before.
          while (i > 0 && /\s/.test(text[i - 1] ?? "")) i -= 1;
          while (i > 0 && !/\s/.test(text[i - 1] ?? "")) i -= 1;
          self.selAnchorOffset = i;
          self.selFocusOffset = i;
        } else if (alter === "extend" && direction === "forward") {
          let i = self.selFocusOffset;
          while (i < text.length && !/\s/.test(text[i] ?? "")) i += 1;
          self.selFocusOffset = i;
        }
        self.emitGuestEvent("selectionchange", undefined);
      },
      collapse: (node: FakeNode, offset: number) => {
        self.selAnchorNode = node;
        self.selAnchorOffset = offset;
        self.selFocusNode = node;
        self.selFocusOffset = offset;
        self.emitGuestEvent("selectionchange", undefined);
      },
      removeAllRanges: () => self.clearRangeSelection(),
      toString: () => {
        if (isCollapsed()) return "";
        const text = self.selAnchorNode?.nodeValue ?? "";
        const s = Math.min(self.selAnchorOffset, self.selFocusOffset);
        const e = Math.max(self.selAnchorOffset, self.selFocusOffset);
        return text.slice(s, e);
      },
    };
  }

  private ensureVm(): Record<string, unknown> {
    if (this.vmScope !== null) return this.vmScope;
    const winListeners = new Map<
      string,
      Array<(event: Record<string, unknown>) => void>
    >();
    const docListeners = new Map<
      string,
      Array<(event: Record<string, unknown>) => void>
    >();
    const fontListeners = new Map<
      string,
      Array<(event: Record<string, unknown>) => void>
    >();
    const self = this;
    const selectionObj = this.buildSelectionObject();

    class FakeDataTransfer {
      private readonly data = new Map<string, string>();
      setData(format: string, value: string): void {
        this.data.set(format, value);
      }
      getData(format: string): string {
        return this.data.get(format) ?? "";
      }
    }

    class FakeClipboardEvent {
      readonly type: string;
      readonly clipboardData: FakeDataTransfer | null;
      defaultPrevented = false;
      isTrusted = true;
      constructor(
        type: string,
        init: { readonly clipboardData?: FakeDataTransfer | null } | undefined,
      ) {
        this.type = type;
        this.clipboardData = init?.clipboardData ?? null;
      }
      preventDefault(): void {
        this.defaultPrevented = true;
      }
    }

    const scope: Record<string, unknown> = {
      Date,
      performance: { now: () => Date.now() },
      setTimeout: (fn: (...args: unknown[]) => void, ms: number | undefined) =>
        setTimeout(fn, ms ?? 0),
      clearTimeout: (id: NodeJS.Timeout) => clearTimeout(id),
      requestAnimationFrame: (callback: (now: number) => void) =>
        this.frames.push(callback),
      innerWidth: 390,
      innerHeight: 844,
      DataTransfer: FakeDataTransfer,
      ClipboardEvent: FakeClipboardEvent,
      OffscreenCanvas: class {
        getContext() {
          return {
            font: "",
            measureText: (text: string) => ({
              width: text.length * self.charWidth,
            }),
          };
        }
      },
      visualViewport: {
        scale: 1,
        offsetLeft: 0,
        offsetTop: 0,
        width: 390,
        height: 844,
        get pageTop() {
          return self.html.scrollTop;
        },
        addEventListener: () => undefined,
        removeEventListener: () => undefined,
      },
      getSelection: () => selectionObj,
      getComputedStyle: (el: FakeNode) => ({
        userSelect: el.style.userSelect,
        fontStyle: "normal",
        fontWeight: "400",
        fontSize: "16px",
        fontFamily: "sans-serif",
        paddingLeft: el.style.paddingLeft,
        paddingTop: el.style.paddingTop,
        paddingRight: el.style.paddingRight,
        paddingBottom: el.style.paddingBottom,
        borderLeftWidth: el.style.borderLeftWidth,
        borderTopWidth: el.style.borderTopWidth,
        borderBottomWidth: el.style.borderBottomWidth,
        lineHeight: el.style.lineHeight,
        whiteSpace: el.style.whiteSpace,
        direction: el.rightToLeft ? "rtl" : "ltr",
        textAlign: el.style.textAlign,
        unicodeBidi: el.style.unicodeBidi,
        webkitTextSecurity: el.style.webkitTextSecurity,
        letterSpacing: el.style.letterSpacing,
        boxSizing: el.style.boxSizing,
        height: el.style.height,
        overflowY: el.style.overflowY,
        overscrollBehaviorY: el.style.overscrollBehaviorY,
        position: el.style.position,
        top: el.style.top,
        bottom: el.style.bottom,
      }),
      addEventListener: (
        type: string,
        fn: (event: Record<string, unknown>) => void,
      ) => {
        const list = winListeners.get(type) ?? [];
        list.push(fn);
        winListeners.set(type, list);
      },
      document: {
        documentElement: this.html,
        scrollingElement: this.html,
        body: this.body,
        designMode: "off",
        fonts: {
          addEventListener: (
            type: string,
            fn: (event: Record<string, unknown>) => void,
          ) => {
            const list = fontListeners.get(type) ?? [];
            list.push(fn);
            fontListeners.set(type, list);
          },
        },
        get activeElement() {
          return self.activeElement;
        },
        addEventListener: (
          type: string,
          fn: (event: Record<string, unknown>) => void,
        ) => {
          const list = docListeners.get(type) ?? [];
          list.push(fn);
          docListeners.set(type, list);
        },
        elementFromPoint: (x: number, y: number) => self.hitResolver(x, y),
        caretPositionFromPoint: (
          x: number,
          y: number,
          options: { readonly shadowRoots: readonly unknown[] } | undefined,
        ) => {
          self.caretShadowRoots = options?.shadowRoots ?? [];
          self.caretAsks += 1;
          if (self.caretUnderPoint !== undefined) return self.caretUnderPoint;
          if (x >= self.coveredFromX) {
            return { offsetNode: self.paragraphText, offset: 0 };
          }
          if (self.drawnText !== null) {
            const { offsetNode, element, rows } = self.drawnText;
            const over = self.layerAt(x, y);
            if (over !== undefined && !over.draws(offsetNode)) {
              return { offsetNode: over, offset: 0 };
            }
            const { rect, scrollLeft, scrollTop } = element;
            // The text starts inside the border and the padding.
            const textLeft =
              rect.left +
              element.clientLeft +
              parseFloat(element.style.paddingLeft);
            const across = x - textLeft + scrollLeft;
            const offset =
              offsetNode.nodeType === 3 && y < rect.top
                ? 0
                : offsetInRows(
                    rows,
                    element.rightToLeft ? element.clientWidth - across : across,
                    y - rect.top + scrollTop,
                  );
            return offsetNode.nodeType === 3
              ? {
                  offsetNode,
                  offset,
                  getClientRect: () => caretInRows(rows, rect, offset),
                }
              : { offsetNode, offset };
          }
          const hit = self.hitResolver(x, y);
          if (hit === self.input) {
            const offset = Math.max(
              0,
              Math.min(self.input.value.length, Math.round((x - 20) / 8)),
            );
            return { offsetNode: self.input, offset };
          }
          const text = self.paragraphText.nodeValue ?? "";
          const offset = Math.max(
            0,
            Math.min(text.length, Math.round((x - 20) / 8)),
          );
          return { offsetNode: self.paragraphText, offset };
        },
        execCommand: (
          cmd: string,
          _ui: boolean | undefined,
          arg: string | undefined,
        ) => {
          if (cmd === "selectAll") {
            if (self.activeElement === self.input) {
              self.input.setSelectionRange(
                0,
                self.input.value.length,
                "forward",
              );
            } else {
              const len = (self.paragraphText.nodeValue ?? "").length;
              selectionObj.setBaseAndExtent(
                self.paragraphText,
                0,
                self.paragraphText,
                len,
              );
            }
            return true;
          }
          if (cmd === "delete") {
            if (self.activeElement === self.input) {
              const s = self.input.selectionStart ?? 0;
              const e = self.input.selectionEnd ?? 0;
              if (s === e) return false;
              self.input.value =
                self.input.value.slice(0, s) + self.input.value.slice(e);
              self.input.setSelectionRange(s, s, "forward");
              return true;
            }
            return false;
          }
          if (cmd === "insertText" && typeof arg === "string") {
            if (self.activeElement === self.input) {
              const s = self.input.selectionStart ?? 0;
              const e = self.input.selectionEnd ?? 0;
              self.input.value =
                self.input.value.slice(0, s) + arg + self.input.value.slice(e);
              self.input.setSelectionRange(
                s + arg.length,
                s + arg.length,
                "forward",
              );
              return true;
            }
            return false;
          }
          return false;
        },
      },
      __emitGuestEvent: (
        evType: string,
        opts: {
          readonly touches: readonly GuestTouch[];
          readonly target: FakeNode;
          readonly path: readonly FakeNode[];
          readonly detail: number;
          readonly pointerType: "touch" | "mouse";
          readonly isTrusted: boolean;
        },
      ) => {
        let prevented = false;
        const ev = {
          type: evType,
          isTrusted: opts.isTrusted,
          detail: opts.detail,
          pointerType: opts.pointerType,
          stopImmediatePropagation: () => undefined,
          touches: opts.touches,
          target: opts.target,
          composedPath: () => opts.path,
          get defaultPrevented() {
            return prevented;
          },
          preventDefault: () => {
            prevented = true;
          },
        };
        for (const fn of docListeners.get(evType) ?? []) fn(ev);
        for (const fn of winListeners.get(evType) ?? []) fn(ev);
        for (const fn of fontListeners.get(evType) ?? []) fn(ev);
        return ev;
      },
    };
    scope["window"] = scope;
    scope["top"] = this.embed === null ? scope : {};
    scope["globalThis"] = scope;
    if (this.bindingName !== null) {
      const name = this.bindingName;
      scope[name] = (payload: string) => {
        this.webContents.debugger.emitMessage(
          "Runtime.bindingCalled",
          {
            name,
            payload,
            executionContextId: this.reportingContextId(),
          },
          undefined,
        );
      };
    }
    this.vmScope = scope;
    return scope;
  }

  private reportingContextId(): number {
    return this.embed?.contextId ?? this.gestureContextId ?? this.nextContextId;
  }

  private async handleSendCommand(
    method: string,
    params: Record<string, unknown>,
    sessionId: string | undefined,
  ): Promise<unknown> {
    const command: RecordedCommand = { method, params, sessionId };
    this.webContents.debugger.commands.push(command);
    this.webContents.debugger.onSendCommand?.(command);
    const scripted = this.scripted?.(command);
    if (scripted !== undefined) return scripted;

    if (method === "Page.getFrameTree") {
      return {
        frameTree: { frame: { id: "root", url: "https://example.test/" } },
      };
    }
    if (method === "Page.getLayoutMetrics") {
      return {
        cssVisualViewport: {
          pageX: 0,
          pageY: 0,
          offsetX: 0,
          offsetY: 0,
          scale: 1,
          clientWidth: 390,
          clientHeight: 844,
        },
        cssContentSize: { width: 390, height: 844 },
      };
    }
    if (method === "Runtime.addBinding") {
      const name = params["name"];
      if (typeof name === "string" && name.includes("TouchGesture")) {
        this.bindingName = name;
      }
      return {};
    }
    if (method === "Page.addScriptToEvaluateOnNewDocument") {
      return { identifier: "gesture-script-1" };
    }
    if (method === "Page.createIsolatedWorld") {
      const id = this.nextContextId++;
      if (params["worldName"] === "traycerTouchGesture") {
        this.gestureContextId = id;
      }
      return { executionContextId: id };
    }
    if (method === "Runtime.evaluate") {
      const contextId = params["contextId"];
      if (
        typeof contextId === "number" &&
        contextId < this.firstLiveContextId
      ) {
        throw new Error("Cannot find context with specified id");
      }
      const expression = params["expression"];
      if (
        this.closedHosts !== null &&
        String(expression).includes("?.closedHost()")
      ) {
        const objectId = this.closedHosts.shift();
        return {
          result: objectId === undefined ? { value: null } : { objectId },
        };
      }
      if (
        typeof expression === "string" &&
        (expression.includes("traycerTouchGesture") ||
          expression.includes("traycerTouchGestureReport"))
      ) {
        const scope = this.ensureVm();
        if (
          this.bindingName !== null &&
          scope[this.bindingName] === undefined
        ) {
          const name = this.bindingName;
          scope[name] = (payload: string) => {
            this.webContents.debugger.emitMessage(
              "Runtime.bindingCalled",
              {
                name,
                payload,
                executionContextId: this.reportingContextId(),
              },
              undefined,
            );
          };
        }
        const raw = runInNewContext(expression, scope);
        const value = params["awaitPromise"] === true ? await raw : raw;
        return { result: { value } };
      }
      return { result: { value: null } };
    }
    if (method === "DOM.describeNode" && this.closedHosts !== null) {
      return {
        node: {
          shadowRoots: [{ shadowRootType: "closed", backendNodeId: 7 }],
        },
      };
    }
    if (method === "DOM.resolveNode" && this.closedHosts !== null) {
      return { object: { objectId: "closed-root" } };
    }
    if (method === "Input.dispatchTouchEvent") {
      const type = String(params["type"] ?? "");
      const pts = Array.isArray(params["touchPoints"])
        ? params["touchPoints"]
        : [];
      if (type === "touchStart") {
        this.emitGuestEvent("touchstart", { fingers: pts });
      } else if (type === "touchMove") {
        this.emitGuestEvent("touchmove", { fingers: pts });
      } else if (type === "touchEnd") {
        this.emitGuestEvent("touchend", { touchCount: pts.length });
      } else if (type === "touchCancel") {
        this.emitGuestEvent("touchcancel", { touchCount: 0 });
      }
      return {};
    }
    return {};
  }
}

class TouchViewportWebContents extends FakeWebContents {
  readonly visualZoomLimits: Array<readonly [number, number]> = [];
  readonly embedderZoomLimits: Array<readonly [number, number]> = [];
  readonly zoomFactorCalls: number[] = [];
  rejectZoomLimits = false;
  /** Settles when the window's visual zoom is locked, the last call of a sync. */
  readonly embedderLocked = Promise.withResolvers<void>();
  readonly windowWebContents = {
    setVisualZoomLevelLimits: (min: number, max: number): Promise<void> => {
      this.embedderZoomLimits.push([min, max]);
      this.embedderLocked.resolve();
      return Promise.resolve();
    },
  };
  private zoomFactor = 1;
  private geometry: BrowserViewportGeometry;

  constructor(geometry: BrowserViewportGeometry) {
    super();
    this.geometry = geometry;
  }

  present(width: number, height: number, dpr: number): void {
    this.geometry = { width, height, dpr };
  }

  executeJavaScript(_script: string, _userGesture: boolean): Promise<unknown> {
    return Promise.resolve(this.geometry);
  }

  getZoomFactor(): number {
    return this.zoomFactor;
  }

  setZoomFactor(factor: number): void {
    this.zoomFactorCalls.push(factor);
    this.zoomFactor = factor;
  }

  setVisualZoomLevelLimits(
    minimumLevel: number,
    maximumLevel: number,
  ): Promise<void> {
    this.visualZoomLimits.push([minimumLevel, maximumLevel]);
    if (this.rejectZoomLimits) {
      return Promise.reject(
        new Error("RenderFrame replaced during setVisualZoomLevelLimits"),
      );
    }
    return Promise.resolve();
  }
}

function createViewportEntry(
  webContents: TouchViewportWebContents,
): BrowserViewEntry {
  const capability: BrowserViewNativeTabCapability = {
    hostId: "host-1",
    sessionId: "session-1",
    tabId: "tab-1",
    registrationId: "registration-1",
  };
  const lifecycle = new NativeBrowserViewLifecycle();
  lifecycle.completeProvisioning(capability, null);
  lifecycle.accept();
  return {
    surface: {
      windowId: "window-1",
      viewTabId: "view-tab-1",
      paneId: "pane-1",
      tileInstanceId: "tile-1",
      pageSessionId: "page-1",
    },
    surfaceBindingId: "binding-1",
    guestKey: "guest-1",
    identity: {
      key: capability,
      ...capability,
      lifecycleWindowId: "window-1",
      ensuredOnConnectionId: null,
      lifecycle,
    },
    profile: "primary",
    partition: "persist:traycer-browser",
    webContents,
    listeners: {},
    desiredVisible: true,
    requestedUrl: "https://example.test/",
    currentUrl: "https://example.test/",
    currentTitle: "Example",
    status: "ready",
    statusReason: null,
    navigationAttempt: 0,
    findState: {
      appRequestId: 0,
      query: "",
      matchCase: false,
      sessionsByElectronRequestId: new Map(),
    },
    certificateError: null,
    debugSession: null,
    seedLease: null,
    agentCdpLease: null,
    annotationSession: null,
    devToolsWindow: null,
    rendererResetPending: false,
    internalNavigation: false,
    succeededByReplacement: false,
    closePromise: null,
  };
}

function createViewportHarness(initialGeometry: BrowserViewportGeometry) {
  const entries = new BrowserViewEntryRegistry<BrowserViewEntry>();
  const debugSessions = new BrowserViewDebugSessions({
    onDetached: () => undefined,
    isOnScreen: () => false,
    isPageChanging: () => false,
  });
  const annotations = new BrowserViewAnnotationHost({
    entries,
    debugSessions,
    send: () => false,
    drawHolds: new BrowserViewDrawHolds(() => false),
  });
  const webContents = new TouchViewportWebContents(initialGeometry);
  let viewport!: BrowserViewViewport;
  viewport = new BrowserViewViewport(
    entries,
    annotations,
    new BrowserViewDrawHolds(() => false),
    (windowId, channel, payload) => {
      if (
        channel === RunnerHostEvent.browserViewGuestViewportRequested &&
        isRecord(payload) &&
        typeof payload["requestId"] === "string" &&
        typeof payload["registrationId"] === "string" &&
        typeof payload["revision"] === "number" &&
        typeof payload["width"] === "number" &&
        typeof payload["height"] === "number"
      ) {
        const k =
          typeof payload["densityScale"] === "number"
            ? payload["densityScale"]
            : 1;
        webContents.present(
          Math.round(payload["width"] / k),
          Math.round(payload["height"] / k),
          k > 1 ? 2.5 : initialGeometry.dpr,
        );
        const requestId = payload["requestId"];
        const registrationId = payload["registrationId"];
        const revision = payload["revision"];
        queueMicrotask(() => {
          viewport.reportPresentation(windowId, {
            requestId,
            registrationId,
            revision,
            applied: true,
            squeeze: 1,
            corner: { x: 0, y: 0 },
          });
        });
      }
      return true;
    },
    () => false,
    () => false,
    () => ({ release: () => undefined }),
  );
  viewport.attachDebugSessions(debugSessions);
  viewport.configureEmbedderZoomLock(() => webContents.windowWebContents);
  const entry = createViewportEntry(webContents);
  entries.register(entry);
  return { entry, webContents, viewport, debugSessions };
}

type TouchCommand = Parameters<BrowserDebugSession["touchArrived"]>[0];

function touchCommand(
  type: TouchCommand["type"],
  touchPoints: ReadonlyArray<{
    readonly id: number;
    readonly x: number;
    readonly y: number;
  }>,
): TouchCommand {
  return {
    kind: "cdpDispatchTouchEvent",
    type,
    touchPoints: [...touchPoints],
    modifiers: null,
    timestamp: null,
    frameDocument: null,
  };
}

/** One step that has its turn as soon as it arrives. */
function dispatchTouch(
  session: BrowserDebugSession,
  type: TouchCommand["type"],
  touchPoints: Parameters<typeof touchCommand>[1],
) {
  const command = touchCommand(type, touchPoints);
  session.touchArrived(command, false);
  return session.dispatch(ROOT_TARGET, command);
}

/** The page finished loading, and its gesture script runs. */
async function settlePage(harness: TouchGesturesVmHarness): Promise<void> {
  harness.session.notifyTouchNavigationSettled();
  await vi.advanceTimersByTimeAsync(0);
}

/** A finger flicks up and lifts; the page's scrolls that follow are its glide. */
async function flick(harness: TouchGesturesVmHarness): Promise<void> {
  await dispatchTouch(harness.session, "touchStart", [
    { id: 4, x: 200, y: 400 },
  ]);
  await dispatchTouch(harness.session, "touchMove", [
    { id: 4, x: 200, y: 300 },
  ]);
  await dispatchTouch(harness.session, "touchEnd", []);
}

/** The page's second scroll after a lift is what tells a glide from a settle. */
function coast(harness: TouchGesturesVmHarness): void {
  harness.emitGuestEvent("scroll", undefined);
  harness.emitGuestEvent("scroll", undefined);
}

/** As the tab's commit is told: the old page took touches until now. */
function commitNavigation(harness: TouchGesturesVmHarness): void {
  harness.session.notifyTouchNavigationStarted();
  harness.session.notifyDocumentCommitted();
}

describe("DesktopTouchGestures", () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  it("triggers long-press context menu after 500 ms, cancels on >10 px move or 2nd finger, and sends synthetic touchCancel on lift after menu opens", async () => {
    vi.useFakeTimers();
    const harness = new TouchGesturesVmHarness();
    const release = await harness.ready();
    harness.webContents.debugger.commands.length = 0;

    // 1. Move past 10 px slop (15 px) cancels long press before 500 ms.
    await dispatchTouch(harness.session, "touchStart", [
      { id: 1, x: 40, y: 170 },
    ]);
    await dispatchTouch(harness.session, "touchMove", [
      { id: 1, x: 55, y: 170 },
    ]);
    await vi.advanceTimersByTimeAsync(500);
    expect(harness.contextMenuClicks).toEqual([]);
    await dispatchTouch(harness.session, "touchEnd", []);

    // 2. Adding a 2nd finger cancels long press before 500 ms.
    await dispatchTouch(harness.session, "touchStart", [
      { id: 2, x: 40, y: 170 },
    ]);
    await dispatchTouch(harness.session, "touchStart", [
      { id: 2, x: 40, y: 170 },
      { id: 3, x: 140, y: 170 },
    ]);
    await vi.advanceTimersByTimeAsync(500);
    expect(harness.contextMenuClicks).toEqual([]);
    await dispatchTouch(harness.session, "touchEnd", []);

    // 3. Hold with tiny jitter (4 px <= slop) fires at 500 ms, opens touchContextMenu, and converts lift to touchCancel.
    await dispatchTouch(harness.session, "touchStart", [
      { id: 4, x: 40, y: 170 },
    ]);
    await dispatchTouch(harness.session, "touchMove", [
      { id: 4, x: 44, y: 170 },
    ]);
    await vi.advanceTimersByTimeAsync(499);
    expect(harness.contextMenuClicks).toEqual([]);

    await vi.advanceTimersByTimeAsync(1);
    await vi.advanceTimersByTimeAsync(1);
    expect(harness.contextMenuClicks).toEqual([
      {
        clientX: 44,
        clientY: 170,
        issuedAt: harness.session.inputResetCount(),
      },
    ]);
    expect(harness.gestureEvents).toContainEqual({
      kind: "touchContextMenu",
      menu: {
        target: "link",
        href: "https://example.com/article",
        linkText: "Read Article",
        src: null,
        rect: { x: 20, y: 160, width: 160, height: 24 },
      },
    });

    const eventsBeforeLift = harness.touchEventsSent().length;
    await expect(
      dispatchTouch(harness.session, "touchEnd", []),
    ).resolves.toEqual({ kind: "cdpDispatchTouchEvent", ok: true });
    expect(
      harness
        .touchEventsSent()
        .slice(eventsBeforeLift)
        .map((c) => c.params["type"]),
    ).toEqual(["touchCancel"]);

    // 4. Subsequent touchStart dismisses menu with null menu report.
    await dispatchTouch(harness.session, "touchStart", [
      { id: 5, x: 10, y: 10 },
    ]);
    expect(harness.gestureEvents.at(-1)).toEqual({
      kind: "touchContextMenu",
      menu: null,
    });
    await dispatchTouch(harness.session, "touchEnd", []);

    release();
  });

  const LINK_POINT = { id: 1, x: 40, y: 170 };

  /** Sends one step the tab accepts, and returns the types the page got. */
  function pageGets(
    harness: TouchGesturesVmHarness,
    type: "touchStart" | "touchMove" | "touchEnd",
    touchPoints: Parameters<typeof touchCommand>[1],
  ): Promise<unknown[]> {
    return pageGetsAt(harness, type, touchPoints, null);
  }

  /** The same for a step with the finger's own time, in seconds. */
  async function pageGetsAt(
    harness: TouchGesturesVmHarness,
    type: "touchStart" | "touchMove" | "touchEnd",
    touchPoints: Parameters<typeof touchCommand>[1],
    timestamp: number | null,
  ): Promise<unknown[]> {
    const before = harness.touchEventsSent().length;
    const command = { ...touchCommand(type, touchPoints), timestamp };
    harness.session.touchArrived(command, false);
    await expect(
      harness.session.dispatch(ROOT_TARGET, command),
    ).resolves.toEqual({ kind: "cdpDispatchTouchEvent", ok: true });
    return harness
      .touchEventsSent()
      .slice(before)
      .map((sent) => sent.params["type"]);
  }

  it.each([
    { target: "link", point: LINK_POINT },
    { target: "image", point: { id: 1, x: 40, y: 250 } },
  ])(
    "takes a finger that moves on from the page once a $target menu is open",
    async ({ target, point }) => {
      vi.useFakeTimers();
      const harness = new TouchGesturesVmHarness();
      const release = await harness.ready();
      await dispatchTouch(harness.session, "touchStart", [point]);
      await vi.advanceTimersByTimeAsync(501);
      expect(harness.gestureEvents).toContainEqual({
        kind: "touchContextMenu",
        menu: expect.objectContaining({ target }),
      });

      const moved = { ...point, y: point.y - 40 };
      expect(await pageGets(harness, "touchMove", [moved])).toEqual([
        "touchCancel",
      ]);
      expect(
        await pageGets(harness, "touchMove", [{ ...moved, y: moved.y - 40 }]),
      ).toEqual([]);
      expect(await pageGets(harness, "touchEnd", [])).toEqual([]);
      expect(
        await pageGets(harness, "touchStart", [{ ...point, id: 2 }]),
      ).toEqual(["touchStart"]);
      release();
    },
  );

  const WORD_POINT = { id: 1, x: 40, y: 55 };
  const FIELD_POINT = { id: 1, x: 40, y: 115 };

  /** Every report since `from`, as its menu's target, or null for no menu. */
  function menusSince(
    harness: TouchGesturesVmHarness,
    from: number,
  ): (string | null)[] {
    return harness.gestureEvents
      .slice(from)
      .flatMap((event) =>
        event.kind === "touchContextMenu" ? [event.menu?.target ?? null] : [],
      );
  }

  it("marks on with a finger that moves before the viewer has heard of the marked text", async () => {
    vi.useFakeTimers();
    const harness = new TouchGesturesVmHarness();
    const release = await harness.ready();
    await dispatchTouch(harness.session, "touchStart", [WORD_POINT]);
    await vi.advanceTimersByTimeAsync(501);
    expect(harness.selectionEnds()).toMatchObject({
      anchorOffset: 0,
      focusOffset: 5,
    });
    const from = harness.gestureEvents.length;

    // As far as the viewer can take it before it drags a handle itself.
    expect(
      await pageGets(harness, "touchMove", [{ ...WORD_POINT, x: 48 }]),
    ).toEqual(["touchMove"]);
    expect(
      await pageGets(harness, "touchMove", [{ ...WORD_POINT, x: 80 }]),
    ).toEqual(["touchCancel"]);
    await vi.advanceTimersByTimeAsync(1);
    // 40 px on from the end of "hello", 8 px a letter.
    expect(harness.selectionEnds()).toMatchObject({
      anchorOffset: 0,
      focusOffset: 10,
    });
    expect(
      await pageGets(harness, "touchMove", [{ ...WORD_POINT, x: 104 }]),
    ).toEqual([]);
    await vi.advanceTimersByTimeAsync(1);
    expect(harness.selectionEnds()).toMatchObject({
      anchorOffset: 0,
      focusOffset: 13,
    });
    expect(menusSince(harness, from)).toEqual([null]);

    expect(await pageGets(harness, "touchEnd", [])).toEqual([]);
    await vi.advanceTimersByTimeAsync(1);
    expect(menusSince(harness, from)).toEqual([null, "text"]);
    expect(harness.selectionEnds()).toMatchObject({
      anchorOffset: 0,
      focusOffset: 13,
    });
    release();
  });

  it.each([
    { field: "without focus", focused: false, page: ["touchCancel"], end: 10 },
    { field: "that has the focus", focused: true, page: ["touchMove"], end: 5 },
  ])(
    "leaves a finger held in a field $field as a phone does",
    async ({ focused, page, end }) => {
      vi.useFakeTimers();
      const harness = new TouchGesturesVmHarness();
      const release = await harness.ready();
      if (focused) harness.activeElement = harness.input;
      await dispatchTouch(harness.session, "touchStart", [FIELD_POINT]);
      await vi.advanceTimersByTimeAsync(501);
      expect(harness.input.selectionEnd).toBe(5);

      expect(
        await pageGets(harness, "touchMove", [{ ...FIELD_POINT, x: 80 }]),
      ).toEqual(page);
      await vi.advanceTimersByTimeAsync(1);
      expect(harness.input.selectionStart).toBe(0);
      expect(harness.input.selectionEnd).toBe(end);
      release();
    },
  );

  it.each([
    { focus: "without focus", focused: false, page: ["touchCancel"], end: 10 },
    { focus: "that has the focus", focused: true, page: ["touchMove"], end: 5 },
  ])(
    "leaves a finger held on a paragraph of an editor $focus as a phone does",
    async ({ focused, page, end }) => {
      vi.useFakeTimers();
      const harness = new TouchGesturesVmHarness();
      const release = await harness.ready();
      const editor = new FakeNode();
      editor.isContentEditable = true;
      editor.parentElement = harness.body;
      harness.paragraph.isContentEditable = true;
      harness.paragraph.parentElement = editor;
      if (focused) harness.activeElement = editor;
      await dispatchTouch(harness.session, "touchStart", [WORD_POINT]);
      await vi.advanceTimersByTimeAsync(501);
      expect(harness.selectionEnds()).toMatchObject({
        anchorOffset: 0,
        focusOffset: 5,
      });

      expect(
        await pageGets(harness, "touchMove", [{ ...WORD_POINT, x: 80 }]),
      ).toEqual(page);
      await vi.advanceTimersByTimeAsync(1);
      expect(harness.selectionEnds()).toMatchObject({
        anchorOffset: 0,
        focusOffset: end,
      });
      release();
    },
  );

  /** A finger on "hello" in an embed of the page's own site. */
  async function heldInEmbed() {
    vi.useFakeTimers();
    const harness = new TouchGesturesVmHarness();
    harness.embed = { contextId: 77, left: 100, top: 200 };
    const release = await harness.ready();
    const point = { id: 1, x: 140, y: 255 };
    await dispatchTouch(harness.session, "touchStart", [point]);
    return { harness, release, point };
  }

  it("long-presses the word under the finger in an embed, and tells the viewer nothing", async () => {
    const { harness, release, point } = await heldInEmbed();
    await vi.advanceTimersByTimeAsync(501);

    expect(harness.selectionEnds()).toMatchObject({
      anchorOffset: 0,
      focusOffset: 5,
    });
    expect(harness.contextMenuClicks).toMatchObject([
      { clientX: point.x, clientY: point.y },
    ]);
    expect(harness.gestureEvents).toEqual([]);
    expect(await pageGets(harness, "touchEnd", [])).toEqual(["touchCancel"]);
    release();
  });

  it("leaves a finger to an embed that stops its touch", async () => {
    const { harness, release } = await heldInEmbed();
    harness.emitGuestEvent("touchmove", { touchCount: 1 }).preventDefault();
    await vi.advanceTimersByTimeAsync(501);

    expect(harness.contextMenuClicks).toEqual([]);
    expect(await pageGets(harness, "touchEnd", [])).toEqual(["touchEnd"]);
    release();
  });

  it("leaves an embed the lift of a finger that moved on after its long press", async () => {
    const { harness, release, point } = await heldInEmbed();
    await vi.advanceTimersByTimeAsync(501);
    expect(harness.contextMenuClicks).toHaveLength(1);

    expect(
      await pageGets(harness, "touchMove", [{ ...point, y: point.y - 10 }]),
    ).toEqual(["touchMove"]);
    expect(
      await pageGets(harness, "touchMove", [{ ...point, y: point.y - 40 }]),
    ).toEqual(["touchMove"]);
    expect(await pageGets(harness, "touchEnd", [])).toEqual(["touchEnd"]);
    release();
  });

  const FLICK_STEPS = [16, 32, 48];

  it.each([
    { on: "a link", point: LINK_POINT, menus: ["link", null] },
    { on: "text", point: WORD_POINT, menus: ["text"] },
    { on: "a field", point: FIELD_POINT, menus: ["editable"] },
  ])(
    "leaves the page a flick on $on that comes after its menu",
    async ({ point, menus }) => {
      vi.useFakeTimers();
      const harness = new TouchGesturesVmHarness();
      const release = await harness.ready();
      await pageGetsAt(harness, "touchStart", [point], 100);
      const from = harness.gestureEvents.length;
      await vi.advanceTimersByTimeAsync(501);

      // Its finger rested 0.3 s; the steps come in 0.25 s late.
      const got: unknown[] = [];
      for (const ms of FLICK_STEPS) {
        await vi.advanceTimersByTimeAsync(16);
        const step = { ...point, y: point.y - ms * 2 };
        got.push(
          ...(await pageGetsAt(
            harness,
            "touchMove",
            [step],
            100.3 + ms / 1000,
          )),
        );
      }
      got.push(...(await pageGetsAt(harness, "touchEnd", [], 100.35)));
      expect(got).toEqual(["touchMove", "touchMove", "touchMove", "touchEnd"]);
      expect(menusSince(harness, from)).toEqual(menus);
      release();
    },
  );

  it.each([
    { on: "a link", point: LINK_POINT, slip: 10 },
    { on: "text", point: WORD_POINT, slip: 6 },
  ])(
    "leaves the page a tap on $on whose finger slipped a little, all of it late",
    async ({ point, slip }) => {
      vi.useFakeTimers();
      const harness = new TouchGesturesVmHarness();
      const release = await harness.ready();
      await pageGetsAt(harness, "touchStart", [point], 100);
      const landed = harness.touchEventsSent().at(-1)?.params["touchPoints"];
      await vi.advanceTimersByTimeAsync(501);
      const slipped = { ...point, y: point.y - slip };
      expect(await pageGetsAt(harness, "touchMove", [slipped], 100.3)).toEqual([
        "touchMove",
      ]);
      // It stands where it landed: a zoomed page would scroll and tap nothing.
      expect(harness.touchEventsSent().at(-1)?.params["touchPoints"]).toEqual(
        landed,
      );
      expect(await pageGetsAt(harness, "touchEnd", [], 100.32)).toEqual([
        "touchEnd",
      ]);
      expect(menusSince(harness, 0).at(-1)).toBeNull();
      release();
    },
  );

  it("takes a finger that rested on a link though a slip of it came late", async () => {
    vi.useFakeTimers();
    const harness = new TouchGesturesVmHarness();
    const release = await harness.ready();
    await pageGetsAt(harness, "touchStart", [LINK_POINT], 100);
    await vi.advanceTimersByTimeAsync(501);
    // On time, a finger that slips so little still gets its menu.
    expect(
      await pageGetsAt(
        harness,
        "touchMove",
        [{ ...LINK_POINT, y: LINK_POINT.y - 10 }],
        100.4,
      ),
    ).toEqual(["touchMove"]);
    expect(
      await pageGetsAt(
        harness,
        "touchMove",
        [{ ...LINK_POINT, y: LINK_POINT.y - 30 }],
        100.7,
      ),
    ).toEqual(["touchCancel"]);
    release();
  });

  it.each([
    { on: "a link", point: LINK_POINT, target: "link" },
    { on: "text", point: WORD_POINT, target: "text" },
  ])(
    "leaves the page a tap on $on whose lift comes after its menu",
    async ({ point, target }) => {
      vi.useFakeTimers();
      const harness = new TouchGesturesVmHarness();
      const release = await harness.ready();
      await pageGetsAt(harness, "touchStart", [point], 100);
      const from = harness.gestureEvents.length;
      await vi.advanceTimersByTimeAsync(501);
      expect(await pageGetsAt(harness, "touchEnd", [], 100.2)).toEqual([
        "touchEnd",
      ]);
      expect(menusSince(harness, from)).toEqual([target, null]);
      release();
    },
  );

  it("leaves the page a finger that crept past the viewer's slop before the menu came", async () => {
    vi.useFakeTimers();
    const harness = new TouchGesturesVmHarness();
    const release = await harness.ready();
    await dispatchTouch(harness.session, "touchStart", [WORD_POINT]);
    await vi.advanceTimersByTimeAsync(480);
    await pageGets(harness, "touchMove", [{ ...WORD_POINT, x: 50 }]);
    await vi.advanceTimersByTimeAsync(21);
    expect(menusSince(harness, 0)).toEqual(["text"]);
    expect(
      await pageGets(harness, "touchMove", [{ ...WORD_POINT, x: 80 }]),
    ).toEqual(["touchMove"]);
    release();
  });

  it("leaves the page a finger that was already scrolling it when the menu came", async () => {
    vi.useFakeTimers();
    const harness = new TouchGesturesVmHarness();
    const release = await harness.ready();
    const prepared = harness.holdEvaluationAnswer("?.prepareLongPress(");
    await dispatchTouch(harness.session, "touchStart", [WORD_POINT]);
    await vi.advanceTimersByTimeAsync(500);
    await prepared.reached;
    expect(
      await pageGets(harness, "touchMove", [{ ...WORD_POINT, x: 80 }]),
    ).toEqual(["touchMove"]);
    prepared.release();
    await vi.advanceTimersByTimeAsync(1);

    expect(
      await pageGets(harness, "touchMove", [{ ...WORD_POINT, x: 104 }]),
    ).toEqual(["touchMove"]);
    release();
  });

  it.each([
    {
      change: "the tab was handed back",
      stop: async (session: BrowserDebugSession) => {
        await session.resetTouchViewport();
        await session.setTouchEmulation(true);
      },
    },
    {
      change: "the viewer lost its hold on the handles",
      stop: (session: BrowserDebugSession) =>
        session.dispatch(ROOT_TARGET, { kind: "cdpDropTouchSelectionHandle" }),
    },
  ])("marks no more and shows no menu once $change", async ({ stop }) => {
    vi.useFakeTimers();
    const harness = new TouchGesturesVmHarness();
    const release = await harness.ready();
    await dispatchTouch(harness.session, "touchStart", [WORD_POINT]);
    await vi.advanceTimersByTimeAsync(501);
    await dispatchTouch(harness.session, "touchMove", [
      { ...WORD_POINT, x: 80 },
    ]);
    await vi.advanceTimersByTimeAsync(1);
    const marked = harness.selectionEnds();
    const from = harness.gestureEvents.length;

    await stop(harness.session);
    await dispatchTouch(harness.session, "touchMove", [
      { ...WORD_POINT, x: 104 },
    ]);
    await dispatchTouch(harness.session, "touchEnd", []);
    await vi.advanceTimersByTimeAsync(1);
    expect(harness.selectionEnds()).toEqual(marked);
    expect(menusSince(harness, from)).not.toContain("text");
    release();
  });

  it.each([
    {
      after: "moves again",
      steps: [
        {
          type: "touchMove" as const,
          points: [{ id: 1, x: 40, y: 90 }],
          expected: ["touchCancel"],
        },
        {
          type: "touchMove" as const,
          points: [{ id: 1, x: 40, y: 50 }],
          expected: [],
        },
        { type: "touchEnd" as const, points: [], expected: [] },
      ],
    },
    {
      after: "lifts right away and the next finger taps",
      steps: [
        { type: "touchEnd" as const, points: [], expected: ["touchCancel"] },
        {
          type: "touchStart" as const,
          points: [{ id: 2, x: 40, y: 170 }],
          expected: ["touchStart"],
        },
        { type: "touchEnd" as const, points: [], expected: ["touchEnd"] },
      ],
    },
  ])(
    "retries taking the finger from the page after a failed cancel when it $after",
    async ({ steps }) => {
      vi.useFakeTimers();
      const harness = new TouchGesturesVmHarness();
      const release = await harness.ready();
      await dispatchTouch(harness.session, "touchStart", [LINK_POINT]);
      await vi.advanceTimersByTimeAsync(501);
      const send = harness.webContents.debugger.sendCommand;
      let failCancel = true;
      harness.webContents.debugger.sendCommand = async (
        method,
        params,
        sessionId,
      ) => {
        if (
          failCancel &&
          method === "Input.dispatchTouchEvent" &&
          params["type"] === "touchCancel"
        ) {
          failCancel = false;
          throw new Error("cdp fault");
        }
        return send(method, params, sessionId);
      };
      const afterStart = harness.touchEventsSent().length;

      await expect(
        dispatchTouch(harness.session, "touchMove", [
          { ...LINK_POINT, y: 130 },
        ]),
      ).resolves.toMatchObject({ ok: false });
      expect(harness.touchEventsSent().slice(afterStart)).toEqual([]);

      for (const { type, points, expected } of steps)
        expect(await pageGets(harness, type, points)).toEqual(expected);
      release();
    },
  );

  it("keeps an ordinary lift as touchEnd after an earlier move failed without a menu", async () => {
    vi.useFakeTimers();
    const harness = new TouchGesturesVmHarness();
    const release = await harness.ready();
    await dispatchTouch(harness.session, "touchStart", [LINK_POINT]);
    const send = harness.webContents.debugger.sendCommand;
    let failMove = true;
    harness.webContents.debugger.sendCommand = async (
      method,
      params,
      sessionId,
    ) => {
      if (
        failMove &&
        method === "Input.dispatchTouchEvent" &&
        params["type"] === "touchMove"
      ) {
        failMove = false;
        throw new Error("cdp fault");
      }
      return send(method, params, sessionId);
    };

    await expect(
      dispatchTouch(harness.session, "touchMove", [{ ...LINK_POINT, y: 168 }]),
    ).resolves.toMatchObject({ ok: false });

    expect(await pageGets(harness, "touchEnd", [])).toEqual(["touchEnd"]);
    release();
  });

  it.each([
    { marked: "nothing marked", isMarked: false, x: 200, y: 340 },
    { marked: "a word still marked above it", isMarked: true, x: 40, y: 340 },
    { marked: "a word still marked beside it", isMarked: true, x: 200, y: 55 },
  ])(
    "leaves a moving finger to the page under the menu of a long press on an empty spot, with $marked",
    async ({ isMarked, x, y }) => {
      vi.useFakeTimers();
      const harness = new TouchGesturesVmHarness();
      harness.caretUnderPoint = null;
      const release = await harness.ready();
      if (isMarked) harness.setRangeSelection(0, 5);
      const point = { id: 1, x, y };
      await dispatchTouch(harness.session, "touchStart", [point]);
      await vi.advanceTimersByTimeAsync(501);
      expect(harness.gestureEvents).toContainEqual({
        kind: "touchContextMenu",
        menu: expect.objectContaining({ target: "text" }),
      });

      expect(
        await pageGets(harness, "touchMove", [{ ...point, y: y - 30 }]),
      ).toEqual(["touchMove"]);
      release();
    },
  );

  it.each([
    {
      cancel: "the page takes the cancel",
      isRefusedOnce: false,
      expected: [
        { ok: true, page: ["touchCancel"] },
        { ok: true, page: [] },
        { ok: true, page: ["touchStart"] },
      ],
    },
    {
      cancel: "the page refuses the cancel once",
      isRefusedOnce: true,
      expected: [
        { ok: false, page: [] },
        { ok: true, page: ["touchCancel"] },
        { ok: true, page: ["touchStart"] },
      ],
    },
  ])(
    "keeps a finger's late move under a link's menu from the page when the next finger has landed, and that one taps: $cancel",
    async ({ isRefusedOnce, expected }) => {
      vi.useFakeTimers();
      const harness = new TouchGesturesVmHarness();
      const release = await harness.ready();
      await dispatchTouch(harness.session, "touchStart", [LINK_POINT]);
      await vi.advanceTimersByTimeAsync(501);
      expect(harness.gestureEvents).toContainEqual({
        kind: "touchContextMenu",
        menu: expect.objectContaining({ target: "link" }),
      });
      const send = harness.webContents.debugger.sendCommand;
      let failCancel = isRefusedOnce;
      harness.webContents.debugger.sendCommand = async (
        method,
        params,
        sessionId,
      ) => {
        if (
          failCancel &&
          method === "Input.dispatchTouchEvent" &&
          params["type"] === "touchCancel"
        ) {
          failCancel = false;
          throw new Error("cdp fault");
        }
        return send(method, params, sessionId);
      };

      // All three arrive before the page is done with the first.
      const waiting = [
        touchCommand("touchMove", [{ ...LINK_POINT, y: 130 }]),
        touchCommand("touchEnd", []),
        touchCommand("touchStart", [{ ...LINK_POINT, id: 2 }]),
      ];
      for (const command of waiting)
        harness.session.touchArrived(command, false);
      const got: unknown[] = [];
      for (const command of waiting) {
        const before = harness.touchEventsSent().length;
        const { ok } = await harness.session.dispatch(ROOT_TARGET, command);
        const sent = harness.touchEventsSent().slice(before);
        got.push({ ok, page: sent.map(({ params }) => params["type"]) });
      }
      expect(got).toEqual(expected);
      expect(await pageGets(harness, "touchEnd", [])).toEqual(["touchEnd"]);
      release();
    },
  );

  it.each([
    { scale: 1, movedTo: 130 },
    // 8 px of this page are 16 on the tile, past the slop.
    { scale: 2, movedTo: 162 },
  ])(
    "goes on scrolling a finger that had moved past the slop when a link's menu came, at page scale $scale",
    async ({ scale, movedTo }) => {
      vi.useFakeTimers();
      const harness = new TouchGesturesVmHarness();
      const answer = harness.webContents.debugger.sendCommand.bind(
        harness.webContents.debugger,
      );
      harness.webContents.debugger.sendCommand = async (
        method,
        params,
        sessionId,
      ) => {
        const sent = await answer(method, params, sessionId);
        return method === "Page.getLayoutMetrics"
          ? {
              cssVisualViewport: {
                pageX: 0,
                pageY: 0,
                offsetX: 0,
                offsetY: 0,
                scale,
                clientWidth: 390,
                clientHeight: 844,
              },
              cssContentSize: { width: 390, height: 844 },
            }
          : sent;
      };
      const release = await harness.ready();
      // The page answers the context click only after the finger has moved.
      harness.session.setLongPressContextMenuDispatcher(() =>
        Promise.resolve(),
      );
      await dispatchTouch(harness.session, "touchStart", [LINK_POINT]);
      await vi.advanceTimersByTimeAsync(501);
      await dispatchTouch(harness.session, "touchMove", [
        { ...LINK_POINT, y: movedTo },
      ]);
      harness.emitGuestEvent("contextmenu", { target: harness.link });
      await vi.advanceTimersByTimeAsync(1);
      expect(harness.gestureEvents).toContainEqual({
        kind: "touchContextMenu",
        menu: expect.objectContaining({ target: "link" }),
      });

      expect(
        await pageGets(harness, "touchMove", [
          { ...LINK_POINT, y: movedTo - 40 },
        ]),
      ).toEqual(["touchMove"]);
      release();
    },
  );

  it("ends a pinch joined to a long press, so that a later pan is not pulled back", async () => {
    vi.useFakeTimers();
    const harness = new TouchGesturesVmHarness();
    const scales: Array<{ readonly ended: boolean }> = [];
    harness.session.subscribeTouchZoom({
      pageScale: (_factor, ended) => scales.push({ ended }),
      tapSettled: () => undefined,
    });
    /** Where the page says its view has settled; null while it does not say. */
    let settled: {
      readonly ox: number;
      readonly oy: number;
      readonly scale: number;
    } | null = null;
    const answer = harness.webContents.debugger.sendCommand.bind(
      harness.webContents.debugger,
    );
    harness.webContents.debugger.sendCommand = async (
      method,
      params,
      sessionId,
    ) => {
      const sent = await answer(method, params, sessionId);
      const expression = String(params["expression"]);
      if (expression.includes("?.pinchPolicy(")) {
        return {
          result: {
            value: { allowed: true, isKept: false, minScale: 1, maxScale: 5 },
          },
        };
      }
      return expression.includes("?.settledVisualOffset()")
        ? { result: { value: settled } }
        : sent;
    };
    const release = await harness.ready();

    await dispatchTouch(harness.session, "touchStart", [
      { id: 1, x: 40, y: 170 },
    ]);
    await vi.advanceTimersByTimeAsync(501);
    expect(harness.contextMenuClicks).toHaveLength(1);
    await dispatchTouch(harness.session, "touchStart", [
      { id: 1, x: 40, y: 170 },
      { id: 2, x: 240, y: 170 },
    ]);
    await dispatchTouch(harness.session, "touchMove", [
      { id: 1, x: 20, y: 170 },
      { id: 2, x: 300, y: 170 },
    ]);
    await dispatchTouch(harness.session, "touchEnd", []);

    expect(scales.at(-1)).toEqual({ ended: true });

    // The page's view is elsewhere than the pinch left it, as after a pan.
    settled = { ox: 40, oy: 60, scale: 1.4 };
    harness.webContents.debugger.commands.length = 0;
    await dispatchTouch(harness.session, "touchStart", [
      { id: 3, x: 100, y: 400 },
    ]);
    await dispatchTouch(harness.session, "touchMove", [
      { id: 3, x: 100, y: 340 },
    ]);
    await dispatchTouch(harness.session, "touchEnd", []);

    expect(
      harness.webContents.debugger.commands.filter(
        (command) => command.method === "Input.dispatchMouseEvent",
      ),
    ).toEqual([]);
    release();
  });

  it("starts no long press from a finger that met a page load, one that ended without a new page too, and starts one from the next", async () => {
    vi.useFakeTimers();
    const harness = new TouchGesturesVmHarness();
    const release = await harness.ready();
    harness.pageChanging = true;
    harness.session.notifyTouchNavigationStarted();
    await dispatchTouch(harness.session, "touchStart", [
      { id: 1, x: 40, y: 170 },
    ]);
    // A download, or a 204: the load stops and the page stays.
    harness.pageChanging = false;
    await dispatchTouch(harness.session, "touchMove", [
      { id: 1, x: 42, y: 170 },
    ]);

    await vi.advanceTimersByTimeAsync(1_000);

    expect(harness.contextMenuClicks).toEqual([]);
    await dispatchTouch(harness.session, "touchEnd", []);
    await dispatchTouch(harness.session, "touchStart", [
      { id: 2, x: 40, y: 170 },
    ]);
    await vi.advanceTimersByTimeAsync(501);
    expect(harness.contextMenuClicks).toHaveLength(1);
    release();
  });

  it.each([
    { name: "no selection", selected: null },
    { name: "a paragraph selection", selected: { start: 0, end: 5 } },
  ])(
    "keeps $name through a long press on a link whose context click selects the link",
    async ({ selected }) => {
      vi.useFakeTimers();
      const harness = new TouchGesturesVmHarness();
      harness.contextClickSelectsLink = true;
      const release = await harness.ready();
      if (selected !== null) {
        harness.setRangeSelection(selected.start, selected.end);
      }

      await dispatchTouch(harness.session, "touchStart", [
        { id: 1, x: 40, y: 170 },
      ]);
      await vi.advanceTimersByTimeAsync(501);

      expect(harness.gestureEvents).toContainEqual({
        kind: "touchContextMenu",
        menu: expect.objectContaining({
          target: "link",
          href: "https://example.com/article",
        }),
      });
      const node = selected === null ? null : harness.paragraphText;
      const ends = harness.selectionEnds();
      expect(ends.anchorNode).toBe(node);
      expect(ends.focusNode).toBe(node);
      expect([ends.anchorOffset, ends.focusOffset]).toEqual([
        selected?.start ?? 0,
        selected?.end ?? 0,
      ]);

      await dispatchTouch(harness.session, "touchEnd", []);
      release();
    },
  );

  it("sends no context click when the finger lifts while the page is asked about the press", async () => {
    vi.useFakeTimers();
    const harness = new TouchGesturesVmHarness();
    const release = await harness.ready();
    const asked = harness.holdEvaluationAnswer("?.prepareLongPress(");

    await dispatchTouch(harness.session, "touchStart", [
      { id: 1, x: 40, y: 170 },
    ]);
    await vi.advanceTimersByTimeAsync(500);
    await asked.reached;
    await dispatchTouch(harness.session, "touchEnd", []);
    asked.release();
    await vi.advanceTimersByTimeAsync(1);

    expect(harness.contextMenuClicks).toEqual([]);
    expect(harness.touchEventsSent().map((c) => c.params["type"])).toEqual([
      "touchStart",
      "touchEnd",
    ]);
    release();
  });

  it("sends no context click when the only viewer leaves under the finger", async () => {
    vi.useFakeTimers();
    const harness = new TouchGesturesVmHarness();
    const release = await harness.ready();

    await dispatchTouch(harness.session, "touchStart", [
      { id: 1, x: 40, y: 170 },
    ]);
    await vi.advanceTimersByTimeAsync(499);
    harness.unsubscribeGestures();
    await vi.advanceTimersByTimeAsync(2);

    expect(harness.contextMenuClicks).toEqual([]);
    await dispatchTouch(harness.session, "touchEnd", []);
    release();
  });

  it("still opens the menu for a viewer who stays when another leaves", async () => {
    vi.useFakeTimers();
    const harness = new TouchGesturesVmHarness();
    const release = await harness.ready();
    const reports: NativeCaptureTouchGestureReport[] = [];
    const leave = harness.session.subscribeTouchGestures({
      touchGesture: (report) => {
        reports.push(report);
      },
      touchGlide: () => undefined,
    });

    await dispatchTouch(harness.session, "touchStart", [
      { id: 1, x: 40, y: 170 },
    ]);
    await vi.advanceTimersByTimeAsync(499);
    harness.unsubscribeGestures();
    await vi.advanceTimersByTimeAsync(2);

    expect(harness.contextMenuClicks).toHaveLength(1);
    expect(reports).toContainEqual({
      kind: "touchContextMenu",
      menu: expect.objectContaining({ target: "link" }),
    });
    await dispatchTouch(harness.session, "touchEnd", []);
    leave();
    release();
  });

  it("holds the long press until a closed root under the finger is open to the page's script", async () => {
    vi.useFakeTimers();
    const harness = new TouchGesturesVmHarness();
    const release = await harness.ready();
    harness.closedHosts = ["closed-host"];
    const { commands } = harness.webContents.debugger;
    commands.length = 0;
    const described = harness.holdAnswer(
      ({ method }) => method === "DOM.describeNode",
    );

    await dispatchTouch(harness.session, "touchStart", [
      { id: 1, x: 40, y: 50 },
    ]);
    await vi.advanceTimersByTimeAsync(500);
    await described.reached;
    expect(harness.contextMenuClicks).toEqual([]);

    described.release();
    await vi.advanceTimersByTimeAsync(1);

    expect(harness.contextMenuClicks).toHaveLength(1);
    const prepare = commands.findIndex(({ params }) =>
      String(params["expression"]).includes("?.prepareLongPress("),
    );
    const handed = commands.findIndex(
      ({ method }) => method === "Runtime.callFunctionOn",
    );
    expect(handed).toBeGreaterThan(-1);
    expect(handed).toBeLessThan(prepare);
    expect(commands[handed]?.params).toMatchObject({
      objectId: "closed-root",
      functionDeclaration: expect.stringContaining("?.enterClosedRoot(this)"),
    });
    expect(
      commands.find(({ method }) => method === "DOM.resolveNode")?.params,
    ).toMatchObject({
      executionContextId: commands[prepare]?.params["contextId"],
    });
    expect(
      commands
        .filter(({ method }) => method === "Runtime.releaseObject")
        .map(({ params }) => params["objectId"]),
    ).toEqual(["closed-host", "closed-root"]);
    await dispatchTouch(harness.session, "touchEnd", []);
    release();
  });

  it("still opens the long press's menu when the debugger fails to open a closed root", async () => {
    vi.useFakeTimers();
    const harness = new TouchGesturesVmHarness();
    const release = await harness.ready();
    harness.closedHosts = ["closed-host"];
    let failures = 0;
    harness.webContents.debugger.onSendCommand = ({ method }) => {
      if (method !== "DOM.describeNode") return;
      failures += 1;
      throw new Error("No node with given id found");
    };

    await dispatchTouch(harness.session, "touchStart", [
      { id: 1, x: 40, y: 50 },
    ]);
    await vi.advanceTimersByTimeAsync(500);

    expect(failures).toBe(1);
    expect(harness.contextMenuClicks).toHaveLength(1);
    await dispatchTouch(harness.session, "touchEnd", []);
    release();
  });

  it("sends the context click under the reset count its finger went down with", async () => {
    vi.useFakeTimers();
    const harness = new TouchGesturesVmHarness();
    // Attached before the session, so a renewal raises the count and leaves
    // the hold alone.
    harness.webContents.debugger.attach("1.3");
    const release = await harness.ready();

    await dispatchTouch(harness.session, "touchStart", [
      { id: 1, x: 40, y: 170 },
    ]);
    const before = harness.session.inputResetCount();
    harness.session.renewAttachment();
    expect(harness.session.inputResetCount()).not.toBe(before);
    await vi.advanceTimersByTimeAsync(500);

    expect(harness.contextMenuClicks).toEqual([
      { clientX: 40, clientY: 170, issuedAt: before },
    ]);
    await dispatchTouch(harness.session, "touchEnd", []);
    release();
  });

  it("keeps the reset count a press was issued under when the reset lands while its finger-down is being sent", async () => {
    vi.useFakeTimers();
    const harness = new TouchGesturesVmHarness();
    harness.webContents.debugger.attach("1.3");
    const release = await harness.ready();
    const sent = harness.holdAnswer(
      ({ method }) => method === "Input.dispatchTouchEvent",
    );

    const before = harness.session.inputResetCount();
    const fingerDown = dispatchTouch(harness.session, "touchStart", [
      { id: 1, x: 40, y: 170 },
    ]);
    await sent.reached;
    harness.session.renewAttachment();
    expect(harness.session.inputResetCount()).not.toBe(before);
    sent.release();
    await fingerDown;
    await vi.advanceTimersByTimeAsync(500);

    expect(harness.contextMenuClicks).toEqual([
      { clientX: 40, clientY: 170, issuedAt: before },
    ]);
    await dispatchTouch(harness.session, "touchEnd", []);
    release();
  });

  it.each([
    {
      change: "the tab was handed back and taken again",
      interrupt: async (harness: TouchGesturesVmHarness): Promise<void> => {
        await harness.session.resetTouchViewport();
        await harness.session.setTouchEmulation(true);
      },
    },
    {
      change: "a navigation started",
      interrupt: (harness: TouchGesturesVmHarness): Promise<void> => {
        harness.session.notifyTouchNavigationStarted();
        return Promise.resolve();
      },
    },
  ])(
    "does not ask the page about a finger whose start was still being sent when $change",
    async ({ interrupt }) => {
      vi.useFakeTimers();
      const harness = new TouchGesturesVmHarness();
      const release = await harness.ready();
      const sent = harness.holdAnswer(
        ({ method }) => method === "Input.dispatchTouchEvent",
      );
      const fingerDown = dispatchTouch(harness.session, "touchStart", [
        { id: 1, x: 40, y: 170 },
      ]);
      await sent.reached;

      await interrupt(harness);
      sent.release();
      await fingerDown;
      await vi.advanceTimersByTimeAsync(500);

      expect(
        harness.webContents.debugger.commands.filter((command) =>
          String(command.params["expression"]).includes("?.prepareLongPress("),
        ),
      ).toEqual([]);
      expect(harness.contextMenuClicks).toEqual([]);
      release();
    },
  );

  /** A finger held on the link long enough to open its menu, then lifted. */
  async function longPressLink(harness: TouchGesturesVmHarness): Promise<void> {
    await dispatchTouch(harness.session, "touchStart", [
      { id: 1, x: 40, y: 170 },
    ]);
    // The page's report of the menu lands a timer later.
    await vi.advanceTimersByTimeAsync(501);
    await dispatchTouch(harness.session, "touchEnd", []);
  }

  function menuReports(harness: TouchGesturesVmHarness) {
    return harness.gestureEvents.flatMap((report) =>
      report.kind === "touchContextMenu" ? [report.menu] : [],
    );
  }

  it("tells the viewer once that the menu is gone when a navigation starts", async () => {
    vi.useFakeTimers();
    const harness = new TouchGesturesVmHarness();
    const release = await harness.ready();
    await longPressLink(harness);
    const open = expect.objectContaining({ target: "link" });
    expect(menuReports(harness)).toEqual([open]);

    harness.session.notifyTouchNavigationStarted();
    harness.session.notifyTouchNavigationStarted();

    expect(menuReports(harness)).toEqual([open, null]);
    release();
  });

  it("says nothing of a menu when a navigation starts with none open", async () => {
    const harness = new TouchGesturesVmHarness();
    const release = await harness.ready();

    harness.session.notifyTouchNavigationStarted();

    expect(menuReports(harness)).toEqual([]);
    release();
  });

  it("reports a glide that begins while the next page loads", async () => {
    vi.useFakeTimers();
    const harness = new TouchGesturesVmHarness();
    const release = await harness.ready();
    await settlePage(harness);
    harness.pageChanging = true;
    harness.session.notifyTouchNavigationStarted();

    await flick(harness);
    coast(harness);
    expect(harness.glideEvents).toEqual([true]);
    harness.emitGuestEvent("scrollend", undefined);
    expect(harness.glideEvents).toEqual([true, false]);
    release();
  });

  it("does not report a running glide as ended when a navigation starts", async () => {
    vi.useFakeTimers();
    const harness = new TouchGesturesVmHarness();
    const release = await harness.ready();
    await settlePage(harness);
    await flick(harness);
    coast(harness);

    harness.pageChanging = true;
    harness.session.notifyTouchNavigationStarted();
    expect(harness.glideEvents).toEqual([true]);

    // The old page is still the one on screen, and says when it came to rest.
    harness.emitGuestEvent("scrollend", undefined);
    expect(harness.glideEvents).toEqual([true, false]);
    release();
  });

  it("ends a running glide once when the next page commits", async () => {
    vi.useFakeTimers();
    const harness = new TouchGesturesVmHarness();
    const release = await harness.ready();
    await settlePage(harness);
    await flick(harness);
    coast(harness);
    harness.pageChanging = true;
    harness.session.notifyTouchNavigationStarted();
    expect(harness.glideEvents).toEqual([true]);

    harness.pageChanging = false;
    commitNavigation(harness);
    expect(harness.glideEvents).toEqual([true, false]);
    harness.emitGuestEvent("scrollend", undefined);
    expect(harness.glideEvents).toEqual([true, false]);
    release();
  });

  it("takes no glide report from the old page once the next one committed", async () => {
    vi.useFakeTimers();
    const harness = new TouchGesturesVmHarness();
    const release = await harness.ready();
    await settlePage(harness);
    harness.pageChanging = true;
    harness.session.notifyTouchNavigationStarted();
    await flick(harness);

    harness.pageChanging = false;
    commitNavigation(harness);
    coast(harness);

    expect(harness.glideEvents).toEqual([]);
    release();
  });

  it("reports the page's glides after a load that stopped without a new page, before and after its script is installed again", async () => {
    vi.useFakeTimers();
    const harness = new TouchGesturesVmHarness();
    const release = await harness.ready();
    await settlePage(harness);
    harness.pageChanging = true;
    harness.session.notifyTouchNavigationStarted();
    await flick(harness);

    // A download, or a 204: the load stops and the page stays.
    harness.pageChanging = false;
    const install = harness.holdAnswer(
      ({ method, params }) =>
        method === "Runtime.addBinding" &&
        String(params["name"]).includes("TouchGesture"),
    );
    harness.session.notifyTouchNavigationSettled();
    await install.reached;
    coast(harness);
    harness.emitGuestEvent("scrollend", undefined);
    expect(harness.glideEvents).toEqual([true, false]);

    install.release();
    await vi.advanceTimersByTimeAsync(0);
    await flick(harness);
    coast(harness);
    expect(harness.glideEvents).toEqual([true, false, true]);
    release();
  });

  it("shows no menu the page reports after the tab was handed back, and the next one still", async () => {
    vi.useFakeTimers();
    const harness = new TouchGesturesVmHarness();
    const release = await harness.ready();
    await dispatchTouch(harness.session, "touchStart", [
      { id: 1, x: 40, y: 170 },
    ]);
    // The right click is sent now; the page reports its menu a timer later.
    await vi.advanceTimersByTimeAsync(500);
    expect(harness.contextMenuClicks).toHaveLength(1);
    expect(menuReports(harness)).toEqual([]);

    await harness.session.resetTouchViewport();
    await harness.session.setTouchEmulation(true);
    await vi.advanceTimersByTimeAsync(1);
    expect(menuReports(harness)).toEqual([]);

    // The next finger, whose "contact" the page reports before its menu.
    await longPressLink(harness);
    expect(menuReports(harness)).toEqual([
      expect.objectContaining({ target: "link" }),
    ]);
    release();
  });

  it("opens the menu again on the same page after the debugger was detached", async () => {
    vi.useFakeTimers();
    const harness = new TouchGesturesVmHarness();
    const release = await harness.ready();
    await longPressLink(harness);
    expect(harness.contextMenuClicks).toHaveLength(1);

    harness.loseDebugger();
    const releaseAgain = await harness.ready();
    await longPressLink(harness);

    expect(harness.contextMenuClicks).toHaveLength(2);
    expect(menuReports(harness).at(-1)).toMatchObject({ target: "link" });
    releaseAgain();
    release();
  });

  it("asks the new document about a press when a navigation interrupted the install", async () => {
    vi.useFakeTimers();
    const harness = new TouchGesturesVmHarness();
    const release = await harness.ready();
    const install = harness.holdEvaluationAnswer("prepareLongPress: (");
    harness.session.notifyTouchNavigationSettled();
    await install.reached;

    harness.session.notifyTouchNavigationStarted();
    const newContextId = harness.reportNewDocumentReady();
    install.release();
    await vi.advanceTimersByTimeAsync(0);

    await dispatchTouch(harness.session, "touchStart", [
      { id: 1, x: 40, y: 170 },
    ]);
    await vi.advanceTimersByTimeAsync(500);
    expect(
      harness.webContents.debugger.commands
        .filter((c) =>
          String(c.params["expression"]).includes("?.prepareLongPress("),
        )
        .map((c) => c.params["contextId"]),
    ).toEqual([newContextId]);

    await dispatchTouch(harness.session, "touchEnd", []);
    release();
  });

  it.each([
    {
      name: "the tab is handed back",
      interrupt: (harness: TouchGesturesVmHarness) =>
        harness.session.resetTouchViewport(),
    },
    {
      name: "another navigation starts",
      interrupt: async (harness: TouchGesturesVmHarness) => {
        harness.session.notifyTouchNavigationStarted();
        harness.reportNewDocumentReady();
      },
    },
  ])(
    "drops a menu action waiting for the install when $name",
    async ({ interrupt }) => {
      vi.useFakeTimers();
      const harness = new TouchGesturesVmHarness();
      const release = await harness.ready();
      // The first touch installs the script; a navigation makes it install again.
      await dispatchTouch(harness.session, "touchStart", [
        { id: 1, x: 40, y: 55 },
      ]);
      await dispatchTouch(harness.session, "touchEnd", []);
      harness.session.notifyTouchNavigationStarted();
      const install = harness.holdEvaluationAnswer("prepareLongPress: (");
      harness.session.notifyTouchNavigationSettled();
      await install.reached;

      const action = harness.session.dispatch(ROOT_TARGET, {
        kind: "cdpTouchMenuAction",
        frameDocument: null,
        action: "clearSelection",
        text: null,
      });
      await vi.advanceTimersByTimeAsync(0);
      await interrupt(harness);
      install.release();
      await action;

      expect(
        harness.webContents.debugger.commands.filter((c) =>
          String(c.params["expression"]).includes('?.edit("clearSelection")'),
        ),
      ).toEqual([]);
      release();
    },
  );

  it.each([
    {
      name: "on the pressed line of a textarea",
      localName: "textarea",
      value: "alpha\nbeta",
      caretOffset: 7,
      x: 36,
    },
    {
      name: "at the measured column when the page finds no caret in an input",
      localName: "input",
      value: "alpha beta",
      caretOffset: null,
      x: 84,
    },
  ])(
    "a long press selects the word $name",
    async ({ localName, value, caretOffset, x }) => {
      vi.useFakeTimers();
      const harness = new TouchGesturesVmHarness();
      harness.input.localName = localName;
      harness.input.value = value;
      harness.caretUnderPoint =
        caretOffset === null
          ? null
          : { offsetNode: harness.input, offset: caretOffset };
      const release = await harness.ready();

      await dispatchTouch(harness.session, "touchStart", [
        { id: 1, x, y: 125 },
      ]);
      await vi.advanceTimersByTimeAsync(500);

      expect([
        harness.input.selectionStart,
        harness.input.selectionEnd,
      ]).toEqual([6, 10]);
      await dispatchTouch(harness.session, "touchEnd", []);
      release();
    },
  );

  it("a long press selects the word at the measured column in an input whose clientLeft holds its padding too", async () => {
    vi.useFakeTimers();
    const harness = new TouchGesturesVmHarness();
    const box = harness.input;
    box.value = "alpha beta";
    box.style.borderLeftWidth = "2px";
    box.style.paddingLeft = "8px";
    box.clientLeft = 10;
    harness.caretUnderPoint = null;
    const release = await harness.ready();

    await dispatchTouch(harness.session, "touchStart", [
      { id: 1, x: 80, y: 125 },
    ]);
    await vi.advanceTimersByTimeAsync(500);

    expect([box.selectionStart, box.selectionEnd]).toEqual([6, 10]);
    await dispatchTouch(harness.session, "touchEnd", []);
    release();
  });

  it.each([
    {
      name: "selects the pressed word over a selection elsewhere in the input",
      selected: { start: 0, end: 5 },
      x: 84,
      expected: [6, 10],
    },
    {
      name: "keeps a selection that covers the pressed word",
      selected: { start: 0, end: 10 },
      x: 36,
      expected: [0, 10],
    },
  ])("a long press $name", async ({ selected, x, expected }) => {
    vi.useFakeTimers();
    const harness = new TouchGesturesVmHarness();
    const release = await harness.ready();
    harness.input.focus();
    harness.input.setSelectionRange(selected.start, selected.end, "forward");

    await dispatchTouch(harness.session, "touchStart", [{ id: 1, x, y: 115 }]);
    await vi.advanceTimersByTimeAsync(501);

    expect([harness.input.selectionStart, harness.input.selectionEnd]).toEqual(
      expected,
    );
    await dispatchTouch(harness.session, "touchEnd", []);
    release();
  });

  it.each([
    {
      name: "were showing",
      selected: null,
      firstPress: { x: 40, y: 55 },
    },
    {
      name: "were not showing for a link's menu",
      selected: { start: 0, end: 5 },
      firstPress: { x: 40, y: 170 },
    },
  ])(
    "shows the handles for a still selected word after a hand-back when they $name",
    async ({ selected, firstPress }) => {
      vi.useFakeTimers();
      const harness = new TouchGesturesVmHarness();
      const release = await harness.ready();
      const longPress = async (point: {
        readonly x: number;
        readonly y: number;
      }) => {
        await dispatchTouch(harness.session, "touchStart", [
          { id: 1, ...point },
        ]);
        await vi.advanceTimersByTimeAsync(501);
        await dispatchTouch(harness.session, "touchEnd", []);
      };
      if (selected !== null) {
        harness.setRangeSelection(selected.start, selected.end);
      }
      await longPress(firstPress);

      await harness.session.resetTouchViewport();
      await harness.session.setTouchEmulation(true);
      const afterHandBack = harness.gestureEvents.length;
      await longPress({ x: 40, y: 55 });

      expect(harness.gestureEvents.slice(afterHandBack)).toContainEqual({
        kind: "touchSelection",
        selection: expect.anything(),
      });
      release();
    },
  );

  it.each([
    { name: "lifts", type: "touchEnd", points: [], clicks: 0 },
    { name: "is cancelled", type: "touchCancel", points: [], clicks: 0 },
    {
      name: "moves past the slop",
      type: "touchMove",
      points: [{ id: 1, x: 40, y: 190 }],
      clicks: 0,
    },
    {
      name: "is joined by a second one",
      type: "touchStart",
      points: [
        { id: 1, x: 40, y: 170 },
        { id: 2, x: 140, y: 170 },
      ],
      clicks: 0,
    },
    {
      name: "moves within the slop",
      type: "touchMove",
      points: [{ id: 1, x: 43, y: 170 }],
      clicks: 1,
    },
  ] as const)(
    "sends $clicks long-press clicks when the finger $name while a busy page has not answered",
    async ({ type, points, clicks }) => {
      vi.useFakeTimers();
      const harness = new TouchGesturesVmHarness();
      const release = await harness.ready();
      await dispatchTouch(harness.session, "touchStart", [
        { id: 1, x: 40, y: 170 },
      ]);

      const busy = harness.holdAnswer(
        ({ method }) => method === "Page.getLayoutMetrics",
      );
      const step = dispatchTouch(harness.session, type, points);
      await busy.reached;
      await vi.advanceTimersByTimeAsync(501);
      busy.release();
      await step;

      expect(harness.contextMenuClicks).toHaveLength(clicks);
      release();
    },
  );

  it.each([
    {
      name: "is refused after a hand-back",
      interrupt: async (session: BrowserDebugSession) => {
        await session.resetTouchViewport();
        await session.setTouchEmulation(true);
      },
      refused: expect.any(String),
    },
    {
      name: "is refused after a navigation starts",
      interrupt: async (session: BrowserDebugSession) =>
        session.notifyTouchNavigationStarted(),
      refused: expect.any(String),
    },
    {
      name: "is refused after touch is turned off",
      interrupt: (session: BrowserDebugSession) =>
        session.setTouchEmulation(false),
      refused: expect.any(String),
    },
    {
      name: "is still allowed after the finger lifts",
      interrupt: (session: BrowserDebugSession) =>
        dispatchTouch(session, "touchEnd", []),
      refused: null,
    },
  ])("a long press's waiting click $name", async ({ interrupt, refused }) => {
    vi.useFakeTimers();
    const harness = new TouchGesturesVmHarness();
    const release = await harness.ready();
    const refusals: Array<() => string | null> = [];
    harness.session.setLongPressContextMenuDispatcher(
      async (_clientX, _clientY, _issuedAt, refusal) => {
        refusals.push(refusal);
      },
    );
    await dispatchTouch(harness.session, "touchStart", [
      { id: 1, x: 40, y: 55 },
    ]);
    await vi.advanceTimersByTimeAsync(501);
    expect(refusals.map((refusal) => refusal())).toEqual([null]);

    await interrupt(harness.session);

    expect(refusals.map((refusal) => refusal())).toEqual([refused]);
    release();
  });

  it.each(["touchend", "touchcancel"])(
    "long presses again after a removed element was the only one to get %s",
    async (end) => {
      vi.useFakeTimers();
      const harness = new TouchGesturesVmHarness();
      const release = await harness.ready();
      // A first tap puts the script on the page.
      await dispatchTouch(harness.session, "touchStart", [
        { id: 1, x: 40, y: 55 },
      ]);
      await dispatchTouch(harness.session, "touchEnd", []);
      harness
        .emitGuestEvent("touchstart", {
          touchCount: 1,
          target: harness.paragraph,
          path: [harness.paragraph, harness.body, harness.html],
        })
        .preventDefault();
      await vi.advanceTimersByTimeAsync(0);
      harness.paragraph.dispatchEvent({
        type: end,
        isTrusted: true,
        touches: { length: 0 },
      });

      await dispatchTouch(harness.session, "touchStart", [
        { id: 2, x: 40, y: 170 },
      ]);
      await vi.advanceTimersByTimeAsync(501);

      expect(harness.contextMenuClicks).toHaveLength(1);
      release();
    },
  );

  it.each([
    {
      name: "a navigation starts",
      interrupt: async (session: BrowserDebugSession) =>
        session.notifyTouchNavigationStarted(),
    },
    {
      name: "touch is handed back",
      interrupt: (session: BrowserDebugSession) =>
        session.setTouchEmulation(false),
    },
  ])(
    "open link taps nothing when $name while the page scale is read",
    async ({ interrupt }) => {
      vi.useFakeTimers();
      const harness = new TouchGesturesVmHarness();
      const release = await harness.ready();
      await dispatchTouch(harness.session, "touchStart", [
        { id: 1, x: 40, y: 170 },
      ]);
      await vi.advanceTimersByTimeAsync(501);
      await dispatchTouch(harness.session, "touchEnd", []);

      const scaleRead = harness.holdAnswer(
        ({ method }) => method === "Page.getLayoutMetrics",
      );
      const touchesBefore = harness.touchEventsSent().length;
      const opening = harness.session.dispatch(ROOT_TARGET, {
        kind: "cdpTouchMenuAction",
        frameDocument: null,
        action: "openLink",
        text: null,
      });
      await scaleRead.reached;
      await interrupt(harness.session);
      scaleRead.release();
      await opening;

      expect(harness.touchEventsSent().slice(touchesBefore)).toEqual([]);
      release();
    },
  );

  it.each([
    {
      read: "the page scale",
      hold: (harness: TouchGesturesVmHarness) =>
        harness.holdAnswer(({ method }) => method === "Page.getLayoutMetrics"),
    },
    {
      read: "the link's point",
      hold: (harness: TouchGesturesVmHarness) =>
        harness.holdEvaluationAnswer("openLinkPoint("),
    },
  ])(
    "leaves the next tap alone after open link gave up on a tab handed back while $read was read",
    async ({ hold }) => {
      vi.useFakeTimers();
      const harness = new TouchGesturesVmHarness();
      const release = await harness.ready();
      await dispatchTouch(harness.session, "touchStart", [
        { id: 1, x: 40, y: 170 },
      ]);
      await vi.advanceTimersByTimeAsync(501);
      await dispatchTouch(harness.session, "touchEnd", []);

      const read = hold(harness);
      const opening = harness.session.dispatch(ROOT_TARGET, {
        kind: "cdpTouchMenuAction",
        frameDocument: null,
        action: "openLink",
        text: null,
      });
      await read.reached;
      await harness.session.setTouchEmulation(false);
      read.release();
      await opening;
      await harness.session.setTouchEmulation(true);

      const told = vi.spyOn(harness.webContents.debugger, "emitMessage");
      await dispatchTouch(harness.session, "touchStart", [
        { id: 2, x: 40, y: 55 },
      ]);
      await dispatchTouch(harness.session, "touchEnd", []);
      const click = harness.emitGuestEvent("click", {
        target: harness.paragraph,
      });

      expect(click.defaultPrevented).toBe(false);
      expect(told).not.toHaveBeenCalledWith(
        "Runtime.bindingCalled",
        expect.objectContaining({
          payload: expect.stringContaining("openMissed"),
        }),
        undefined,
      );
      release();
    },
  );

  it.each([
    { where: "right before its first letter", offset: 6 },
    { where: "right after its last letter", offset: 11 },
  ])(
    "selects the word a long press lands on, with the caret $where",
    async ({ offset }) => {
      vi.useFakeTimers();
      const harness = new TouchGesturesVmHarness();
      harness.paragraphText.nodeValue = "alpha bravo delta";
      harness.caretUnderPoint = { offsetNode: harness.paragraphText, offset };
      const release = await harness.ready();

      await dispatchTouch(harness.session, "touchStart", [
        { id: 1, x: 100, y: 50 },
      ]);
      await vi.advanceTimersByTimeAsync(501);
      await dispatchTouch(harness.session, "touchEnd", []);

      const { anchorOffset, focusOffset } = harness.selectionEnds();
      expect([anchorOffset, focusOffset]).toEqual([6, 11]);
      release();
    },
  );

  it("supports isolated-world selection handles, drop handle, refresh selection, and copy/cut/paste/openInNewTab/openLink actions plus touchGlide", async () => {
    vi.useFakeTimers();
    const harness = new TouchGesturesVmHarness();
    const release = await harness.ready();
    harness.webContents.debugger.commands.length = 0;

    // Long-press on paragraph text ("hello world example") opens text menu and shows selection handles.
    await dispatchTouch(harness.session, "touchStart", [
      { id: 1, x: 40, y: 55 },
    ]);
    await vi.advanceTimersByTimeAsync(500);
    await vi.advanceTimersByTimeAsync(1);
    await dispatchTouch(harness.session, "touchEnd", []);

    expect(harness.gestureEvents).toContainEqual({
      kind: "touchContextMenu",
      menu: {
        target: "text",
        href: null,
        linkText: null,
        src: null,
        rect: expect.objectContaining({ y: 44, height: 18 }),
      },
    });
    expect(
      harness.gestureEvents.some((ev) => ev.kind === "touchSelection"),
    ).toBe(true);

    // Drag end handle -> selection widens from "hello" (0..5) to "hello world" (0..11) and emits touchSelection.
    const countBeforeDrag = harness.gestureEvents.length;
    await expect(
      harness.session.dispatch(ROOT_TARGET, {
        kind: "cdpTouchSelectionHandle",
        frameDocument: null,
        which: "end",
        phase: "start",
        x: 60,
        y: 53,
        armEpoch: 1,
        viewportEpoch: 1,
      }),
    ).resolves.toEqual({ kind: "cdpTouchSelectionHandle", ok: true });
    await expect(
      harness.session.dispatch(ROOT_TARGET, {
        kind: "cdpTouchSelectionHandle",
        frameDocument: null,
        which: "end",
        phase: "move",
        x: 108,
        y: 53,
        armEpoch: 1,
        viewportEpoch: 1,
      }),
    ).resolves.toEqual({ kind: "cdpTouchSelectionHandle", ok: true });
    await vi.advanceTimersByTimeAsync(20);
    expect(
      harness.gestureEvents
        .slice(countBeforeDrag)
        .some((ev) => ev.kind === "touchSelection" && ev.selection !== null),
    ).toBe(true);

    // cdpDropTouchSelectionHandle cancels active drag so subsequent move does nothing.
    await expect(
      harness.session.dispatch(ROOT_TARGET, {
        kind: "cdpDropTouchSelectionHandle",
      }),
    ).resolves.toEqual({ kind: "cdpDropTouchSelectionHandle", ok: true });
    const countBeforeDroppedMove = harness.gestureEvents.length;
    await harness.session.dispatch(ROOT_TARGET, {
      kind: "cdpTouchSelectionHandle",
      frameDocument: null,
      which: "end",
      phase: "move",
      x: 150,
      y: 53,
      armEpoch: 1,
      viewportEpoch: 1,
    });
    await vi.advanceTimersByTimeAsync(20);
    expect(harness.gestureEvents.slice(countBeforeDroppedMove)).toEqual([]);

    // copy reads current selection ("hello world").
    await expect(
      harness.session.dispatch(ROOT_TARGET, {
        kind: "cdpTouchMenuAction",
        frameDocument: null,
        action: "copy",
        text: null,
      }),
    ).resolves.toEqual({
      kind: "cdpTouchMenuAction",
      ok: true,
      outcome: { kind: "clipboard", text: "hello world" },
    });

    // External selection change -> cdpRefreshTouchSelection re-reads and pushes updated rect.
    harness.setRangeSelection(6, 11);
    const beforeRefresh = harness.gestureEvents.length;
    await expect(
      harness.session.dispatch(ROOT_TARGET, {
        kind: "cdpRefreshTouchSelection",
      }),
    ).resolves.toEqual({ kind: "cdpRefreshTouchSelection", ok: true });
    expect(harness.gestureEvents.slice(beforeRefresh)).toEqual([
      {
        kind: "touchSelection",
        selection: {
          start: { x: 68, y: 44, width: 0, height: 18 },
          end: { x: 108, y: 44, width: 0, height: 18 },
          editable: false,
        },
      },
    ]);

    // Editable input ("alpha beta"): long-press -> cut + paste.
    harness.input.focus();
    harness.input.setSelectionRange(0, 5, "forward");
    await dispatchTouch(harness.session, "touchStart", [
      { id: 2, x: 40, y: 115 },
    ]);
    await vi.advanceTimersByTimeAsync(500);
    await vi.advanceTimersByTimeAsync(1);
    await dispatchTouch(harness.session, "touchEnd", []);

    await expect(
      harness.session.dispatch(ROOT_TARGET, {
        kind: "cdpTouchMenuAction",
        frameDocument: null,
        action: "cut",
        text: null,
      }),
    ).resolves.toEqual({
      kind: "cdpTouchMenuAction",
      ok: true,
      outcome: { kind: "clipboard", text: "alpha" },
    });
    expect(harness.input.value).toBe(" beta");

    await expect(
      harness.session.dispatch(ROOT_TARGET, {
        kind: "cdpTouchMenuAction",
        frameDocument: null,
        action: "paste",
        text: "omega",
      }),
    ).resolves.toEqual({
      kind: "cdpTouchMenuAction",
      ok: true,
      outcome: null,
    });
    expect(harness.input.value).toBe("omega beta");

    // Link long-press -> openInNewTab returns openTab outcome; openLink dispatches touch tap on link point.
    await dispatchTouch(harness.session, "touchStart", [
      { id: 3, x: 60, y: 170 },
    ]);
    await vi.advanceTimersByTimeAsync(500);
    await vi.advanceTimersByTimeAsync(1);
    await dispatchTouch(harness.session, "touchEnd", []);

    await expect(
      harness.session.dispatch(ROOT_TARGET, {
        kind: "cdpTouchMenuAction",
        frameDocument: null,
        action: "openInNewTab",
        text: null,
      }),
    ).resolves.toEqual({
      kind: "cdpTouchMenuAction",
      ok: true,
      outcome: { kind: "openTab", url: "https://example.com/article" },
    });

    const touchCountBeforeOpenLink = harness.touchEventsSent().length;
    await expect(
      harness.session.dispatch(ROOT_TARGET, {
        kind: "cdpTouchMenuAction",
        frameDocument: null,
        action: "openLink",
        text: null,
      }),
    ).resolves.toEqual({
      kind: "cdpTouchMenuAction",
      ok: true,
      outcome: null,
    });
    expect(
      harness
        .touchEventsSent()
        .slice(touchCountBeforeOpenLink)
        .map((c) => ({
          type: c.params["type"],
          touchPoints: c.params["touchPoints"],
        })),
    ).toEqual([
      { type: "touchStart", touchPoints: [{ id: 0, x: 100, y: 172 }] },
      { type: "touchEnd", touchPoints: [] },
    ]);

    // Momentum scroll after moving swipe emits touchGlide(true) then touchGlide(false) on scrollend.
    await dispatchTouch(harness.session, "touchStart", [
      { id: 4, x: 200, y: 400 },
    ]);
    await dispatchTouch(harness.session, "touchMove", [
      { id: 4, x: 200, y: 300 },
    ]);
    await dispatchTouch(harness.session, "touchEnd", []);
    harness.emitGuestEvent("scroll", undefined);
    harness.emitGuestEvent("scroll", undefined);
    expect(harness.glideEvents).toEqual([true]);
    harness.emitGuestEvent("scrollend", undefined);
    expect(harness.glideEvents).toEqual([true, false]);

    release();
  });

  it("BrowserViewViewport touch lease confirms touch: true with bare lease when geometry does not resize, and restores mouse + scale 1 + zoom limits (1, 1) + desktop zoom without reloading on hand-back", async () => {
    const geometry: BrowserViewportGeometry = {
      width: 390,
      height: 844,
      dpr: 1,
    };
    const scenarios = [
      { name: "remote release (touch: false)", remoteHolder: true },
      { name: "desktop takeover", remoteHolder: false },
    ] as const;

    for (const scenario of scenarios) {
      const h = createViewportHarness(geometry);
      const baseInput: BrowserViewElectronViewport = {
        hostId: "host-1",
        sessionId: "session-1",
        tabId: "tab-1",
        registrationId: "registration-1",
        connectionId: "conn-1",
        revision: 1,
        intent: { mode: "fit" },
        geometry,
        touch: false,
        remoteHolder: true,
      };

      // Initial non-touch viewport leaves debugger detached.
      await expect(h.viewport.apply(h.entry, baseInput)).resolves.toEqual(
        geometry,
      );
      expect(h.viewport.isTouchConfirmed(h.entry)).toBe(false);
      expect(h.webContents.debugger.attached).toBe(false);

      // Flipping touch: true at the EXACT SAME geometry acquires a bare lease,
      // enables touch emulation + visual zoom limits (1, 5), and confirms touch: true.
      await expect(
        h.viewport.apply(h.entry, {
          ...baseInput,
          revision: 2,
          touch: true,
        }),
      ).resolves.toEqual(geometry);
      expect(h.webContents.debugger.attached).toBe(true);
      expect(
        h.webContents.debugger.commands.some(
          (cmd) => cmd.method === "Page.enable",
        ),
      ).toBe(false);
      expect(h.webContents.debugger.commands).toContainEqual({
        method: "Emulation.setTouchEmulationEnabled",
        params: { enabled: true, maxTouchPoints: 5 },
        sessionId: undefined,
      });
      expect(h.webContents.visualZoomLimits).toEqual([[1, 5]]);
      expect(h.viewport.isTouchConfirmed(h.entry)).toBe(true);

      // Hand-back (touch: false or desktop takeover) resets scale 1, restores mouse emulation,
      // restores zoom limits (1, 1), releases bare touch lease, and allows desktop zoom with zero reloads.
      h.webContents.debugger.commands.length = 0;
      await expect(
        h.viewport.apply(h.entry, {
          ...baseInput,
          revision: 3,
          touch: false,
          remoteHolder: scenario.remoteHolder,
        }),
      ).resolves.toEqual(geometry);

      expect(h.viewport.isTouchConfirmed(h.entry), scenario.name).toBe(false);
      expect(h.webContents.debugger.commands, scenario.name).toContainEqual({
        method: "Emulation.setPageScaleFactor",
        params: { pageScaleFactor: 1 },
        sessionId: undefined,
      });
      expect(h.webContents.debugger.commands, scenario.name).toContainEqual({
        method: "Emulation.setTouchEmulationEnabled",
        params: { enabled: false },
        sessionId: undefined,
      });
      expect(h.webContents.visualZoomLimits, scenario.name).toEqual([
        [1, 5],
        [1, 1],
      ]);
      expect(h.webContents.debugger.attached, scenario.name).toBe(false);

      await expect(
        h.viewport.setZoom(h.entry, 1.5),
        scenario.name,
      ).resolves.toBeUndefined();
      expect(h.webContents.getZoomFactor(), scenario.name).toBe(1.5);
      expect(h.webContents.reloads, scenario.name).toEqual([]);
    }
  });

  it("skips guest setVisualZoomLevelLimits when k > 1, re-locks the window to (1, 1) when k = 1, syncs across refreshDisplayScale, and tolerates frame-swap rejections", async () => {
    const geometry: BrowserViewportGeometry = {
      width: 390,
      height: 844,
      dpr: 2.5,
    };
    let embedderDpr = 1;
    const h = createViewportHarness(geometry);
    h.viewport.configurePhoneDensity({
      ensureDebugSession: (e) => h.debugSessions.ensure(e),
      displayScaleFactor: () => embedderDpr,
      windowZoom: () => 1,
      isWindowFocused: () => true,
      pointerScreenPoint: () => ({ x: 0, y: 0 }),
      windowPage: () => null,
      windowScreenPoint: (_windowId, point) => point,
      onRescaled: () => undefined,
      onPressDropped: () => undefined,
      onLayoutLost: () => undefined,
    });

    await h.viewport.apply(h.entry, {
      hostId: "host-1",
      sessionId: "session-1",
      tabId: "tab-1",
      registrationId: "registration-1",
      connectionId: "conn-1",
      revision: 1,
      intent: { mode: "fit" },
      geometry,
      touch: true,
      remoteHolder: true,
      phoneDensity: true,
    });
    expect(h.viewport.isTouchConfirmed(h.entry)).toBe(true);
    expect(h.webContents.visualZoomLimits).toEqual([]);
    expect(h.webContents.embedderZoomLimits).toEqual([]);

    embedderDpr = 2.5;
    h.viewport.refreshDisplayScale();
    await h.webContents.embedderLocked.promise;
    expect(h.webContents.visualZoomLimits).toEqual([[1, 5]]);
    expect(h.webContents.embedderZoomLimits).toEqual([[1, 1]]);

    h.webContents.rejectZoomLimits = true;
    await expect(
      h.viewport.apply(h.entry, {
        hostId: "host-1",
        sessionId: "session-1",
        tabId: "tab-1",
        registrationId: "registration-1",
        connectionId: "conn-1",
        revision: 2,
        intent: { mode: "fit" },
        geometry: { width: 390, height: 844, dpr: 1 },
        touch: false,
        remoteHolder: false,
        phoneDensity: false,
      }),
    ).resolves.toEqual({ width: 390, height: 844, dpr: 2.5 });
    expect(h.webContents.visualZoomLimits).toEqual([
      [1, 5],
      [1, 1],
    ]);
    expect(h.webContents.embedderZoomLimits).toEqual([
      [1, 1],
      [1, 1],
    ]);
  });

  interface Textarea {
    readonly rows: readonly string[];
    readonly width: number;
    readonly height: number;
  }

  /** The harness's text box as a textarea with `rows` drawn in it. */
  function drawTextarea(
    harness: TouchGesturesVmHarness,
    { rows, width, height }: Textarea,
  ): void {
    const box = harness.input;
    box.localName = "textarea";
    box.value = rows.join("");
    box.rect = { left: 20, top: 100, width, height };
    box.clientWidth = width;
    box.offsetWidth = width;
    box.clientHeight = height;
    box.offsetHeight = height;
    box.scrollHeight = Math.max(height, rows.length * ROW_HEIGHT);
    harness.drawnText = { offsetNode: box, element: box, rows };
  }

  /** Selects in the textarea and long presses inside the selection. */
  async function pressSelection(
    harness: TouchGesturesVmHarness,
    [start, end]: readonly [number, number],
    press: { readonly x: number; readonly y: number },
  ): Promise<() => void> {
    const release = await harness.ready();
    harness.input.focus();
    harness.input.setSelectionRange(start, end, "forward");
    await dispatchTouch(harness.session, "touchStart", [{ id: 1, ...press }]);
    await vi.advanceTimersByTimeAsync(501);
    await dispatchTouch(harness.session, "touchEnd", []);
    expect([harness.input.selectionStart, harness.input.selectionEnd]).toEqual([
      start,
      end,
    ]);
    return release;
  }

  async function readAgain(harness: TouchGesturesVmHarness): Promise<void> {
    await harness.session.dispatch(ROOT_TARGET, {
      kind: "cdpRefreshTouchSelection",
    });
    // One sent right after another waits for its frame.
    await vi.advanceTimersByTimeAsync(100);
  }

  function selections(harness: TouchGesturesVmHarness) {
    return harness.gestureEvents.flatMap((report) =>
      report.kind === "touchSelection" ? [report.selection] : [],
    );
  }

  /** The two handles the phone gets, by their corners. */
  function handles(startX: number, startY: number, endX: number, endY: number) {
    const size = { width: 0, height: ROW_HEIGHT };
    return {
      start: { x: startX, y: startY, ...size },
      end: { x: endX, y: endY, ...size },
      editable: true,
    };
  }

  /**
   * Where a text box draws its letters: for each row, from the left, the offset
   * of the unit in each 8 px column, `null` for a blank one. A unit in no column
   * shows nothing.
   */
  type Drawing = readonly (readonly (number | readonly number[] | null)[])[];

  /**
   * How far a letter's top lies below its row's, how high it is, and how far
   * apart the rows are drawn.
   */
  interface LetterSize {
    readonly below: number;
    readonly height: number;
    readonly pitch: number;
  }

  /** Half the spare room of a 20 px row, on a screen with 3 pixels to the px. */
  const LETTERS_OF_A_3X_SCREEN = {
    below: 7 / 3,
    height: 46 / 3,
    pitch: ROW_HEIGHT,
  };

  /** Gives `box` the ranges over its value that a newer Chrome has. */
  function drawLetters(box: FakeNode, drawing: Drawing) {
    // Lower than its row, as a font's letters are.
    return drawLettersOfSize(box, drawing, {
      below: 1,
      height: 17,
      pitch: ROW_HEIGHT,
    });
  }

  function drawLettersOfSize(
    box: FakeNode,
    drawing: Drawing,
    { below, height, pitch }: LetterSize,
  ) {
    let drawn = drawing;
    let asked = 0;
    let open = 0;
    const starts: number[] = [];
    Object.assign(box, {
      createValueRange: (from: number, to: number) => {
        asked += 1;
        starts.push(from);
        open += 1;
        const rects = drawn.flatMap((row, line) =>
          row.flatMap((units, column) => {
            const here = [units]
              .flat()
              .some(
                (offset) => offset !== null && offset >= from && offset < to,
              );
            if (!here) return [];
            const left = box.rect.left + 8 * column;
            const top = box.rect.top - box.scrollTop + pitch * line + below;
            return [{ left, right: left + 8, top, width: 8, height }];
          }),
        );
        return {
          getClientRects: () => rects,
          disconnect: () => {
            open -= 1;
          },
        };
      },
    });
    return {
      move: (next: Drawing): void => {
        drawn = next;
      },
      asked: () => asked,
      /** How often the range of this one unit was asked for. */
      askedFor: (unit: number): number =>
        starts.filter((from) => from === unit).length,
      open: () => open,
    };
  }

  describe("a mark dragged to the edge of what scrolls", () => {
    const ROW = "hello there\n";
    const ROWS = Array.from({ length: 100 }, () => ROW);
    const TEXT_HEIGHT = ROWS.length * ROW_HEIGHT;
    /** Offsets of the ends of a row's "hello". */
    const helloStart = (row: number): number => row * ROW.length;
    const helloEnd = (row: number): number => row * ROW.length + 5;
    /** Where the handles of a "hello" stand. */
    const HANDLE_X = { start: 20, end: 60 };
    /** 10 px from an edge, a page of 844 px scrolls 675 px a second. */
    const NEAR_TOP = 10;
    const NEAR_BOTTOM = 834;

    /** A page of 100 rows, scrolled down by `scrolled`. */
    function longPage(scrolled: number): TouchGesturesVmHarness {
      const harness = new TouchGesturesVmHarness();
      const { html, paragraph, paragraphText } = harness;
      paragraphText.nodeValue = ROWS.join("");
      paragraph.rect = {
        left: 20,
        top: 40 - scrolled,
        width: 260,
        height: TEXT_HEIGHT,
      };
      harness.drawnText = {
        offsetNode: paragraphText,
        element: paragraph,
        rows: ROWS,
      };
      harness.layers = [paragraph];
      html.scrollTop = scrolled;
      html.scrollEnd = 5_000;
      html.scrolled = [paragraph];
      return harness;
    }

    /** Puts the page's text in a box of its own from `top`, 400 px high and scrolled. */
    function putInList(
      harness: TouchGesturesVmHarness,
      top: number,
      scrolled: number,
    ): FakeNode {
      const { html, body, paragraph } = harness;
      const list = new FakeNode();
      list.style.overflowY = "auto";
      list.parentElement = body;
      list.rect = { left: 0, top, width: 390, height: 400 };
      list.scrolled = [paragraph];
      paragraph.parentElement = list;
      list.scrollTop = scrolled;
      paragraph.rect = { ...paragraph.rect, top: top - scrolled };
      html.scrolled = [list, paragraph];
      return list;
    }

    /** The middle of a row, where a handle's caret has its own. */
    function rowY(harness: TouchGesturesVmHarness, row: number): number {
      const text = harness.drawnText?.element ?? harness.paragraph;
      return text.rect.top - text.scrollTop + (row + 0.5) * ROW_HEIGHT;
    }

    /** A finger rests on the row's "hello" until its menu is open. */
    async function holdRow(
      harness: TouchGesturesVmHarness,
      row: number,
    ): Promise<{
      readonly id: number;
      readonly x: number;
      readonly y: number;
    }> {
      const point = { id: 1, x: 40, y: rowY(harness, row) };
      await pageGetsAt(harness, "touchStart", [point], 100);
      await vi.advanceTimersByTimeAsync(501);
      return point;
    }

    /** One step of a handle the viewer drags. */
    async function moveHandle(
      harness: TouchGesturesVmHarness,
      which: "start" | "end",
      phase: "start" | "move" | "end",
      y: number,
    ): Promise<void> {
      await expect(
        harness.session.dispatch(ROOT_TARGET, {
          kind: "cdpTouchSelectionHandle",
          frameDocument: null,
          which,
          phase,
          x: HANDLE_X[which],
          y,
          armEpoch: 1,
          viewportEpoch: 1,
        }),
      ).resolves.toEqual({ kind: "cdpTouchSelectionHandle", ok: true });
    }

    /** Marks the row's "hello" and drags one of its handles from there to `toY`. */
    async function dragHandle(
      harness: TouchGesturesVmHarness,
      which: "start" | "end",
      row: number,
      toY: number,
    ): Promise<() => void> {
      vi.useFakeTimers();
      const release = await harness.ready();
      await holdRow(harness, row);
      await dispatchTouch(harness.session, "touchEnd", []);
      await moveHandle(harness, which, "start", rowY(harness, row));
      await moveHandle(harness, which, "move", toY);
      return release;
    }

    /** Where the dragged end of the page's mark is. */
    const markedTo = (harness: TouchGesturesVmHarness): number =>
      harness.selectionEnds().focusOffset;

    const dropsSent = (harness: TouchGesturesVmHarness): number =>
      harness.webContents.debugger.commands.filter(
        ({ method, params }) =>
          method === "Runtime.evaluate" &&
          String(params["expression"]).includes("?.dropHandle("),
      ).length;

    it("scrolls the page down with each frame while the finger rests near the bottom, and marks with it until it lifts", async () => {
      const harness = longPage(0);
      const release = await dragHandle(harness, "end", 2, NEAR_BOTTOM);
      expect(markedTo(harness)).toBe(helloEnd(39));

      // The first frame only starts the clock.
      harness.advanceFrames(2);
      expect(harness.html.scrollTop).toBe(10);
      expect(markedTo(harness)).toBe(helloEnd(40));
      harness.advanceFrames(2);
      expect(harness.html.scrollTop).toBe(32);
      expect(markedTo(harness)).toBe(helloEnd(41));
      expect(harness.selectionEnds().anchorOffset).toBe(helloStart(2));

      await moveHandle(harness, "end", "end", NEAR_BOTTOM);
      harness.advanceFrames(5);
      expect(harness.html.scrollTop).toBe(32);
      expect(markedTo(harness)).toBe(helloEnd(41));
      release();
    });

    it("scrolls the page up with each frame while the finger rests near the top, and marks with it until it lifts", async () => {
      const harness = longPage(400);
      const release = await dragHandle(harness, "start", 40, NEAR_TOP);
      expect(markedTo(harness)).toBe(helloStart(18));

      harness.advanceFrames(4);
      expect(harness.html.scrollTop).toBe(368);
      expect(markedTo(harness)).toBe(helloStart(16));
      expect(harness.selectionEnds().anchorOffset).toBe(helloEnd(40));

      await moveHandle(harness, "start", "end", NEAR_TOP);
      harness.advanceFrames(5);
      expect(harness.html.scrollTop).toBe(368);
      expect(markedTo(harness)).toBe(helloStart(16));
      release();
    });

    it.each([
      { name: "nothing for 7 px toward the edge", by: 7, scrolled: 0 },
      { name: "the page from 8 px on", by: 8, scrolled: 12 },
      { name: "nothing for a way off from the edge", by: -20, scrolled: 0 },
    ])(
      "scrolls $name for a finger that landed near it",
      async ({ by, scrolled }) => {
        const harness = longPage(0);
        // Row 39 stands 14 px from the bottom.
        const release = await dragHandle(harness, "end", 39, 830 + by);
        harness.advanceFrames(2);
        expect(harness.html.scrollTop).toBe(scrolled);
        release();
      },
    );

    it("scrolls a list around the text first, and the page on once that is at its end", async () => {
      const harness = longPage(0);
      const list = putInList(harness, 444, 0);
      list.scrollEnd = 20;
      const release = await dragHandle(harness, "end", 2, NEAR_BOTTOM);

      harness.advanceFrames(3);
      expect(list.scrollTop).toBe(20);
      expect(harness.html.scrollTop).toBe(0);
      expect(markedTo(harness)).toBe(helloEnd(20));

      harness.advanceFrames(2);
      expect(list.scrollTop).toBe(20);
      expect(harness.html.scrollTop).toBeGreaterThan(0);
      release();
    });

    it("scrolls a list at full speed for a finger past its end, and marks to its last row", async () => {
      const harness = longPage(0);
      const list = putInList(harness, 100, 0);
      list.scrollEnd = 1_000;
      const release = await dragHandle(harness, "end", 2, 700);

      harness.advanceFrames(2);

      // 900 px a second; the list ends at y 500.
      expect(list.scrollTop).toBe(14);
      expect(markedTo(harness)).toBe(helloEnd(20));
      release();
    });

    it("keeps the mark at a list's last row for a finger past its end that moves a little or lifts, while the list scrolls", async () => {
      const harness = longPage(0);
      const list = putInList(harness, 100, 0);
      list.scrollEnd = 1_000;
      const release = await dragHandle(harness, "end", 2, 700);
      harness.advanceFrames(2);
      expect(markedTo(harness)).toBe(helloEnd(20));

      await moveHandle(harness, "end", "move", 702);
      expect(markedTo(harness)).toBe(helloEnd(20));
      await moveHandle(harness, "end", "end", 703);
      expect(markedTo(harness)).toBe(helloEnd(20));
      release();
    });

    it("marks where a finger past a list's end is once the list has scrolled to it", async () => {
      const harness = longPage(0);
      const list = putInList(harness, 100, 0);
      list.scrollEnd = 14;
      const release = await dragHandle(harness, "end", 2, 700);
      harness.advanceFrames(3);
      expect(list.scrollTop).toBe(14);

      await moveHandle(harness, "end", "end", 720);
      expect(markedTo(harness)).toBe(helloEnd(31));
      release();
    });

    it("scrolls a list in a fixed panel to its end, and never the page behind", async () => {
      const harness = longPage(0);
      const list = putInList(harness, 444, 0);
      list.scrollEnd = 20;
      const panel = new FakeNode();
      panel.style.position = "fixed";
      panel.parentElement = harness.body;
      list.parentElement = panel;
      const release = await dragHandle(harness, "end", 2, NEAR_BOTTOM);

      harness.advanceFrames(10);

      expect(list.scrollTop).toBe(20);
      expect(markedTo(harness)).toBe(helloEnd(20));
      expect(harness.html.scrollTop).toBe(0);
      release();
    });

    it("scrolls nothing for text in a fixed panel that does not scroll", async () => {
      const harness = longPage(0);
      const panel = new FakeNode();
      panel.style.position = "fixed";
      panel.parentElement = harness.body;
      harness.paragraph.parentElement = panel;
      const release = await dragHandle(harness, "end", 2, NEAR_BOTTOM);

      harness.advanceFrames(10);

      expect(harness.html.scrollTop).toBe(0);
      expect(markedTo(harness)).toBe(helloEnd(39));
      release();
    });

    it.each(["contain", "none"])(
      "leaves the page where it is at the end of a list whose overscroll-behavior is %s",
      async (overscroll) => {
        const harness = longPage(0);
        const list = putInList(harness, 444, 0);
        list.style.overscrollBehaviorY = overscroll;
        list.scrollEnd = 20;
        const release = await dragHandle(harness, "end", 2, NEAR_BOTTOM);

        harness.advanceFrames(10);

        expect(list.scrollTop).toBe(20);
        expect(harness.html.scrollTop).toBe(0);
        release();
      },
    );

    it("scrolls the page on past text whose own box keeps no scroll, for all its overscroll-behavior", async () => {
      const harness = longPage(0);
      harness.paragraph.style.overscrollBehaviorY = "contain";
      const release = await dragHandle(harness, "end", 2, NEAR_BOTTOM);
      harness.advanceFrames(2);
      expect(harness.html.scrollTop).toBe(10);
      release();
    });

    it("scrolls the page while a sticky panel moves with it, and puts it back once when the panel stands still", async () => {
      const harness = longPage(0);
      const { html, paragraph } = harness;
      const panel = new FakeNode();
      panel.style = { ...panel.style, position: "sticky", top: "0px" };
      panel.parentElement = harness.body;
      paragraph.parentElement = panel;
      html.scrolled = [panel, paragraph];
      const release = await dragHandle(harness, "end", 2, NEAR_BOTTOM);
      harness.advanceFrames(3);
      expect(html.scrollTop).toBe(21);
      expect(markedTo(harness)).toBe(helloEnd(40));

      html.scrolled = [];
      const scrollBy = vi.spyOn(html, "scrollBy");
      harness.advanceFrames(5);
      await moveHandle(harness, "end", "move", NEAR_BOTTOM + 1);
      harness.advanceFrames(5);
      expect(scrollBy.mock.calls.map(([{ top }]) => top)).toEqual([11, -11]);
      expect(html.scrollTop).toBe(21);
      release();
    });

    it("puts the page back to where it was when a sticky panel stands still at the page's very end", async () => {
      const harness = longPage(400);
      const panel = new FakeNode();
      panel.style = { ...panel.style, position: "sticky", top: "0px" };
      panel.parentElement = harness.body;
      harness.paragraph.parentElement = panel;
      harness.html.scrolled = [];
      harness.html.scrollEnd = 404;
      const release = await dragHandle(harness, "end", 22, NEAR_BOTTOM);
      harness.advanceFrames(5);
      expect(harness.html.scrollTop).toBe(400);
      release();
    });

    it.each([
      { name: "in a sticky panel", isOwn: false },
      { name: "that is sticky itself", isOwn: true },
    ])(
      "scrolls a list $name to its end first, and leaves the page where it was",
      async ({ isOwn }) => {
        const harness = longPage(0);
        const list = putInList(harness, 444, 0);
        list.scrollEnd = 20;
        const panel = new FakeNode();
        panel.parentElement = harness.body;
        list.parentElement = panel;
        (isOwn ? list : panel).style.position = "sticky";
        harness.html.scrolled = [];
        const scrollBy = vi.spyOn(harness.html, "scrollBy");
        const release = await dragHandle(harness, "end", 2, NEAR_BOTTOM);

        harness.advanceFrames(3);
        expect(list.scrollTop).toBe(20);
        expect(scrollBy).not.toHaveBeenCalled();
        harness.advanceFrames(10);
        expect(scrollBy).toHaveBeenCalledTimes(2);
        expect(harness.html.scrollTop).toBe(0);
        expect(markedTo(harness)).toBe(helloEnd(20));
        release();
      },
    );

    it.each([
      { root: "hidden", body: "visible", scrolled: 0 },
      { root: "visible", body: "hidden", scrolled: 0 },
      { root: "auto", body: "hidden", scrolled: 10 },
    ])(
      "scrolls a page by $scrolled px whose root's overflow is $root and whose body's is $body",
      async ({ root, body, scrolled }) => {
        const harness = longPage(0);
        harness.html.style.overflowY = root;
        harness.body.style.overflowY = body;
        const release = await dragHandle(harness, "end", 2, NEAR_BOTTOM);
        harness.advanceFrames(2);
        expect(harness.html.scrollTop).toBe(scrolled);
        release();
      },
    );

    it("scrolls a textarea and marks its own text", async () => {
      const harness = longPage(0);
      const { input } = harness;
      drawTextarea(harness, { rows: ROWS, width: 200, height: 400 });
      input.rect = { ...input.rect, top: 444 };
      input.scrollEnd = TEXT_HEIGHT - 400;
      harness.layers = [input];
      const release = await dragHandle(harness, "end", 2, NEAR_BOTTOM);
      expect(input.selectionEnd).toBe(helloEnd(19));

      harness.advanceFrames(2);

      expect(input.scrollTop).toBe(10);
      expect(input.selectionEnd).toBe(helloEnd(20));
      expect(input.selectionStart).toBe(helloStart(2));
      expect(harness.html.scrollTop).toBe(0);
      release();
    });

    it.each(["fixed", "sticky"])(
      "ends the mark at the inner edge of a %s bar, on a plain step and as the page scrolls",
      async (position) => {
        const bar = new FakeNode();
        bar.style = { ...bar.style, position, top: "0px", bottom: "0px" };

        const below = longPage(0);
        bar.parentElement = below.body;
        bar.rect = { left: 0, top: 784, width: 390, height: 60 };
        below.layers = [below.paragraph, bar];
        const releaseBelow = await dragHandle(below, "end", 2, NEAR_BOTTOM);
        // At y 783: above the bar.
        expect(markedTo(below)).toBe(helloEnd(37));
        below.advanceFrames(4);
        expect(markedTo(below)).toBe(helloEnd(38));
        releaseBelow();

        const above = longPage(400);
        bar.parentElement = above.body;
        bar.rect = { left: 0, top: 0, width: 390, height: 56 };
        above.layers = [above.paragraph, bar];
        const releaseAbove = await dragHandle(above, "start", 40, NEAR_TOP);
        // At y 57: below the bar.
        expect(markedTo(above)).toBe(helloStart(20));
        above.advanceFrames(4);
        expect(markedTo(above)).toBe(helloStart(19));
        releaseAbove();
      },
    );

    it.each([
      {
        name: "below a list's sticky header in the lower half of the screen",
        list: { top: 444, scrolled: 400, border: "0px", padding: "0px" },
        bar: { top: 444, height: 40 },
        at: { top: "0px", bottom: "auto" },
        drag: { which: "start", row: 30, toY: 460 },
        // At y 485.
        markedAt: helloStart(22),
      },
      {
        name: "above a list's sticky footer in the upper half of the screen",
        list: { top: 0, scrolled: 0, border: "0px", padding: "0px" },
        bar: { top: 360, height: 40 },
        at: { top: "auto", bottom: "0px" },
        drag: { which: "end", row: 2, toY: 390 },
        // At y 359.
        markedAt: helloEnd(17),
      },
      {
        name: "below a sticky header inside its list's border and padding",
        list: { top: 444, scrolled: 400, border: "3px", padding: "12px" },
        bar: { top: 459, height: 40 },
        at: { top: "0px", bottom: "auto" },
        drag: { which: "start", row: 30, toY: 470 },
        // At y 500.
        markedAt: helloStart(22),
      },
      {
        name: "above a sticky footer inside its list's border and padding",
        list: { top: 0, scrolled: 0, border: "3px", padding: "12px" },
        bar: { top: 345, height: 40 },
        at: { top: "auto", bottom: "0px" },
        drag: { which: "end", row: 2, toY: 380 },
        // At y 344.
        markedAt: helloEnd(17),
      },
      {
        name: "below a list's sticky header that stands under another bar",
        list: { top: 444, scrolled: 400, border: "0px", padding: "0px" },
        bar: { top: 492, height: 40 },
        at: { top: "48px", bottom: "auto" },
        drag: { which: "start", row: 30, toY: 500 },
        // At y 533.
        markedAt: helloStart(24),
      },
      {
        name: "above a list's sticky footer that stands over another bar",
        list: { top: 0, scrolled: 0, border: "0px", padding: "0px" },
        bar: { top: 312, height: 40 },
        at: { top: "auto", bottom: "48px" },
        drag: { which: "end", row: 2, toY: 340 },
        // At y 311.
        markedAt: helloEnd(15),
      },
    ] as const)(
      "ends the mark $name, and at the finger's height once that has left its edge",
      async ({ list, bar, at, drag, markedAt }) => {
        const harness = longPage(0);
        const box = putInList(harness, list.top, list.scrolled);
        box.style.borderTopWidth = list.border;
        box.style.borderBottomWidth = list.border;
        box.style.paddingTop = list.padding;
        box.style.paddingBottom = list.padding;
        const sticky = new FakeNode();
        sticky.style = { ...sticky.style, position: "sticky", ...at };
        sticky.parentElement = box;
        sticky.rect = { left: 0, width: 390, ...bar };
        harness.layers = [harness.paragraph, sticky];
        const release = await dragHandle(
          harness,
          drag.which,
          drag.row,
          drag.toY,
        );
        expect(markedTo(harness)).toBe(markedAt);

        const inward = drag.which === "start" ? 2 : -2;
        sticky.rect = { ...sticky.rect, top: bar.top + inward };
        await moveHandle(harness, drag.which, "move", drag.toY + inward);
        expect(harness.selectionEnds().focusNode).toBe(sticky);
        release();
      },
    );

    it.each([
      {
        name: "heading below the page's top",
        at: { top: "0px", bottom: "auto" },
        stands: 0,
        scrollsAlong: 300,
        toY: 20,
        // At y 41.
        markedAt: helloEnd(20),
      },
      {
        name: "heading below the place it takes under another bar",
        at: { top: "48px", bottom: "auto" },
        stands: 48.6,
        scrollsAlong: 300,
        toY: 60,
        // At y 89.6.
        markedAt: helloEnd(22),
      },
      {
        name: "footer above the page's bottom",
        at: { top: "auto", bottom: "0px" },
        stands: 803.4,
        scrollsAlong: 500,
        toY: 820,
        // At y 802.4.
        markedAt: helloEnd(58),
      },
    ])(
      "marks to a sticky $name as to any text, and beside it once it stands there",
      async ({ at, stands, scrollsAlong, toY, markedAt }) => {
        const harness = longPage(400);
        const sticky = new FakeNode();
        sticky.style = { ...sticky.style, position: "sticky", ...at };
        sticky.parentElement = harness.body;
        sticky.rect = { left: 0, top: scrollsAlong, width: 390, height: 40 };
        harness.layers = [harness.paragraph, sticky];
        const release = await dragHandle(harness, "end", 19, scrollsAlong + 20);
        expect(harness.selectionEnds().focusNode).toBe(sticky);

        sticky.rect = { ...sticky.rect, top: stands };
        await moveHandle(harness, "end", "move", toY);
        expect(harness.selectionEnds().focusNode).toBe(harness.paragraphText);
        expect(markedTo(harness)).toBe(markedAt);
        release();
      },
    );

    it.each([
      {
        name: "itself",
        hold: (bar: FakeNode, text: FakeNode): void => {
          text.parentElement = bar;
        },
      },
      {
        name: "in its shadow root",
        hold: (bar: FakeNode, text: FakeNode): void => {
          const root = new FakeNode();
          root.nodeType = 11;
          root.host = bar;
          text.parentElement = root;
        },
      },
      {
        name: "in a slot",
        hold: (bar: FakeNode, text: FakeNode): void => {
          const slot = new FakeNode();
          slot.parentElement = bar;
          text.assignedSlot = slot;
        },
      },
    ])(
      "takes no fixed box for a bar that holds the marked text $name",
      async ({ hold }) => {
        const harness = longPage(0);
        const dialog = new FakeNode();
        dialog.style.position = "fixed";
        dialog.parentElement = harness.body;
        hold(dialog, harness.paragraph);
        harness.layers = [dialog];
        const release = await dragHandle(harness, "end", 2, NEAR_BOTTOM);
        expect(markedTo(harness)).toBe(helloEnd(39));
        release();
      },
    );

    it("has the page give up a dropped handle: it scrolls no further", async () => {
      const harness = longPage(0);
      const release = await dragHandle(harness, "end", 2, NEAR_BOTTOM);
      harness.advanceFrames(2);
      expect(dropsSent(harness)).toBe(0);

      await harness.session.dispatch(ROOT_TARGET, {
        kind: "cdpDropTouchSelectionHandle",
      });
      await vi.advanceTimersByTimeAsync(0);

      expect(dropsSent(harness)).toBe(1);
      harness.advanceFrames(5);
      expect(harness.html.scrollTop).toBe(10);
      release();
    });

    it("has the page give up a held finger's mark that is dropped: it scrolls no further", async () => {
      vi.useFakeTimers();
      const harness = longPage(0);
      const release = await harness.ready();
      const point = await holdRow(harness, 2);
      const moved = [{ ...point, y: NEAR_BOTTOM }];
      await pageGetsAt(harness, "touchMove", moved, 100.7);
      await vi.advanceTimersByTimeAsync(1);
      harness.advanceFrames(2);
      expect(harness.html.scrollTop).toBe(10);

      await harness.session.dispatch(ROOT_TARGET, {
        kind: "cdpDropTouchSelectionHandle",
      });
      await vi.advanceTimersByTimeAsync(0);

      expect(dropsSent(harness)).toBe(1);
      harness.advanceFrames(5);
      expect(harness.html.scrollTop).toBe(10);
      release();
    });

    it("tells the page of no drop while nothing is dragged", async () => {
      vi.useFakeTimers();
      const harness = longPage(0);
      const release = await harness.ready();
      await holdRow(harness, 2);

      await harness.session.dispatch(ROOT_TARGET, {
        kind: "cdpDropTouchSelectionHandle",
      });
      await vi.advanceTimersByTimeAsync(0);

      expect(dropsSent(harness)).toBe(0);
      release();
    });

    /** What ends a drag without the viewer's word. */
    const ENDINGS = [
      {
        name: "a navigation starts",
        end: (harness: TouchGesturesVmHarness): void => {
          harness.session.notifyTouchNavigationStarted();
        },
      },
      {
        name: "the attachment is renewed",
        end: (harness: TouchGesturesVmHarness): void => {
          harness.session.renewAttachment();
        },
      },
      {
        name: "the session is disposed",
        end: (harness: TouchGesturesVmHarness): void => {
          harness.session.dispose();
        },
      },
      {
        name: "the page's selection goes",
        end: (harness: TouchGesturesVmHarness): void => {
          harness.clearRangeSelection();
        },
      },
      {
        name: "the viewer gives the tab back",
        end: (harness: TouchGesturesVmHarness): void => {
          void harness.session.resetTouchViewport();
        },
      },
    ];

    /** The contexts of the evaluations with `part` in them, in order. */
    const contextsAsked = (
      harness: TouchGesturesVmHarness,
      part: string,
    ): readonly unknown[] =>
      harness.webContents.debugger.commands
        .filter(({ params }) => String(params["expression"]).includes(part))
        .map(({ params }) => params["contextId"]);

    it.each(ENDINGS)(
      "tells the page a handle drags in of its drop once, when $name",
      async ({ end }) => {
        const harness = longPage(0);
        const release = await dragHandle(harness, "end", 2, NEAR_BOTTOM);
        const [context] = contextsAsked(harness, '?.moveHandle("end", "start"');
        expect(context).toBeTypeOf("number");

        end(harness);
        await vi.advanceTimersByTimeAsync(1);

        expect(contextsAsked(harness, "?.dropHandle(")).toEqual([context]);
        harness.advanceFrames(5);
        expect(harness.html.scrollTop).toBe(0);
        release();
      },
    );

    it.each(ENDINGS)(
      "tells the page a held finger marks in of its drop, when $name",
      async ({ end }) => {
        vi.useFakeTimers();
        const harness = longPage(0);
        const release = await harness.ready();
        const point = await holdRow(harness, 2);
        const moved = [{ ...point, y: NEAR_BOTTOM }];
        await pageGetsAt(harness, "touchMove", moved, 100.7);
        await vi.advanceTimersByTimeAsync(1);
        const [context] = contextsAsked(harness, '?.moveHandle("end", "start"');

        end(harness);
        await vi.advanceTimersByTimeAsync(1);

        expect(new Set(contextsAsked(harness, "?.dropHandle("))).toEqual(
          new Set([context]),
        );
        release();
      },
    );

    it.each(ENDINGS)(
      "tells the page of no drop while nothing is dragged, when $name",
      async ({ end }) => {
        vi.useFakeTimers();
        const harness = longPage(0);
        const release = await harness.ready();
        await holdRow(harness, 2);

        end(harness);
        await vi.advanceTimersByTimeAsync(1);

        expect(dropsSent(harness)).toBe(0);
        release();
      },
    );

    it("makes no world in a new page to tell it of a drop", async () => {
      vi.useFakeTimers();
      const harness = longPage(0);
      const release = await harness.ready();
      const point = await holdRow(harness, 2);
      const moved = [{ ...point, y: NEAR_BOTTOM }];
      await pageGetsAt(harness, "touchMove", moved, 100.7);
      await vi.advanceTimersByTimeAsync(1);
      harness.session.notifyTouchNavigationStarted();
      harness.pageChanging = true;
      await vi.advanceTimersByTimeAsync(1);
      harness.pageChanging = false;
      const from = harness.webContents.debugger.commands.length;

      await harness.session.dispatch(ROOT_TARGET, {
        kind: "cdpDropTouchSelectionHandle",
      });
      await vi.advanceTimersByTimeAsync(1);

      expect(harness.webContents.debugger.commands.slice(from)).toEqual([]);
      release();
    });

    it("tells the page of a handle's drop once, when the attachment is renewed with a touch it has not answered", async () => {
      const harness = longPage(0);
      const release = await dragHandle(harness, "end", 2, NEAR_BOTTOM);
      const [context] = contextsAsked(harness, '?.moveHandle("end", "start"');
      const step = harness.holdAnswer(
        ({ method }) => method === "Input.dispatchTouchEvent",
      );
      const touch = dispatchTouch(harness.session, "touchStart", [
        { id: 2, x: 200, y: 300 },
      ]).catch(() => undefined);
      await step.reached;
      expect(dropsSent(harness)).toBe(0);

      harness.session.renewAttachment();
      await vi.advanceTimersByTimeAsync(1);

      expect(contextsAsked(harness, "?.dropHandle(")).toEqual([context]);
      step.release();
      await touch;
      release();
    });

    it("scrolls no further once the page's selection is watched no more", async () => {
      const harness = longPage(0);
      const release = await dragHandle(harness, "end", 2, NEAR_BOTTOM);
      harness.advanceFrames(2);

      await harness.webContents.debugger.sendCommand(
        "Runtime.evaluate",
        { expression: "globalThis.traycerTouchGesture.watch(false)" },
        undefined,
      );

      harness.advanceFrames(5);
      expect(harness.html.scrollTop).toBe(10);
      release();
    });

    it("scrolls on as well for a finger that marks from where it was held, until its lift", async () => {
      vi.useFakeTimers();
      const harness = longPage(0);
      const release = await harness.ready();
      const point = await holdRow(harness, 2);
      const from = harness.gestureEvents.length;
      const moved = [{ ...point, y: NEAR_BOTTOM }];

      expect(await pageGetsAt(harness, "touchMove", moved, 100.7)).toEqual([
        "touchCancel",
      ]);
      await vi.advanceTimersByTimeAsync(1);
      expect(markedTo(harness)).toBe(helloEnd(39));
      harness.advanceFrames(4);
      expect(harness.html.scrollTop).toBe(32);
      expect(markedTo(harness)).toBe(helloEnd(41));

      expect(await pageGetsAt(harness, "touchEnd", [], 101)).toEqual([]);
      await vi.advanceTimersByTimeAsync(1);
      harness.advanceFrames(5);
      expect(harness.html.scrollTop).toBe(32);
      expect(markedTo(harness)).toBe(helloEnd(41));
      expect(menusSince(harness, from)).toEqual([null, "text"]);
      release();
    });

    it("scrolls no further once the scroll has left the component that holds the mark", async () => {
      // The component's last row ends 46 px below the screen.
      const harness = longPage(1150);
      const { html, body, paragraph, paragraphText } = harness;
      const component = new FakeNode();
      component.parentElement = body;
      const root = new FakeNode();
      root.nodeType = 11;
      root.host = component;
      paragraph.parentElement = root;
      paragraph.getRootNode = () => root;
      paragraphText.getRootNode = () => root;
      const after = new FakeNode();
      after.parentElement = body;
      after.rect = { left: 0, top: 890, width: 390, height: 2_000 };
      harness.layers = [paragraph, after];
      html.scrolled = [paragraph, after];
      const release = await dragHandle(harness, "end", 60, NEAR_BOTTOM);
      expect(markedTo(harness)).toBe(helloEnd(97));

      harness.advanceFrames(6);
      expect(html.scrollTop).toBe(1204);
      expect(markedTo(harness)).toBe(helloEnd(99));

      // The next step would put the text below the component under the finger.
      harness.advanceFrames(10);
      expect(html.scrollTop).toBe(1204);
      expect(harness.selectionEnds().focusNode).toBe(paragraphText);
      expect(markedTo(harness)).toBe(helloEnd(99));
      expect(harness.selectionEnds().anchorOffset).toBe(helloStart(60));
      release();
    });
  });

  describe("the report of a held finger", () => {
    async function onComponent() {
      vi.useFakeTimers();
      const harness = new TouchGesturesVmHarness();
      const release = await harness.ready();
      // Every report taken asks the page for a host once; there is none.
      harness.closedHosts = [];
      // A first tap puts the script on the page; past DOUBLE_TAP_MS it is forgotten.
      await dispatchTouch(harness.session, "touchStart", [
        { id: 1, x: 40, y: 55 },
      ]);
      await dispatchTouch(harness.session, "touchEnd", []);
      await vi.advanceTimersByTimeAsync(600);
      harness.webContents.debugger.commands.length = 0;
      const component = new FakeNode();
      component.localName = "x-box";
      component.parentElement = harness.body;
      const land = (target: FakeNode): void => {
        harness.emitGuestEvent("touchstart", {
          touchCount: 1,
          target,
          path: [target, harness.body, harness.html],
        });
      };
      const lift = (): void => {
        harness.emitGuestEvent("touchend", { touchCount: 0 });
      };
      const asked = (): number =>
        harness.webContents.debugger.commands.filter(({ params }) =>
          String(params["expression"]).includes("?.closedHost()"),
        ).length;
      return { harness, release, component, land, lift, asked };
    }

    it("is not sent for a tap that lifts within 250 ms", async () => {
      const { release, component, land, lift, asked } = await onComponent();
      land(component);
      await vi.advanceTimersByTimeAsync(249);
      lift();
      await vi.advanceTimersByTimeAsync(1_000);

      expect(asked()).toBe(0);
      release();
    });

    it("is sent once for a finger that rests 250 ms on what may hold a closed root", async () => {
      const { release, component, land, asked } = await onComponent();
      land(component);
      await vi.advanceTimersByTimeAsync(249);
      expect(asked()).toBe(0);
      await vi.advanceTimersByTimeAsync(1);
      expect(asked()).toBe(1);
      await vi.advanceTimersByTimeAsync(1_000);

      expect(asked()).toBe(1);
      release();
    });

    it("is not sent for a finger that another one followed within 250 ms", async () => {
      const { harness, release, component, land, lift, asked } =
        await onComponent();
      land(component);
      await vi.advanceTimersByTimeAsync(100);
      lift();
      land(harness.link);
      await vi.advanceTimersByTimeAsync(1_000);

      expect(asked()).toBe(0);
      release();
    });
  });

  it.each([
    { where: "in the document", inside: false },
    { where: "in that root", inside: true },
  ])(
    "names an opened closed root to the caret lookup of a dragged handle only for a mark $where",
    async ({ inside }) => {
      vi.useFakeTimers();
      const harness = new TouchGesturesVmHarness();
      const release = await harness.ready();
      // A first tap puts the script on the page.
      await dispatchTouch(harness.session, "touchStart", [
        { id: 1, x: 40, y: 55 },
      ]);
      await dispatchTouch(harness.session, "touchEnd", []);
      const { body, paragraph, paragraphText } = harness;
      const component = new FakeNode();
      component.parentElement = body;
      const root = new FakeNode();
      root.nodeType = 11;
      root.host = component;
      if (inside) {
        paragraph.parentElement = root;
        paragraph.getRootNode = () => root;
        paragraphText.getRootNode = () => root;
      }
      harness.setRangeSelection(0, 5);
      harness.enterClosedRoot(root);
      const move = (phase: "start" | "move", x: number) =>
        harness.webContents.debugger.sendCommand(
          "Runtime.evaluate",
          {
            expression: `globalThis.traycerTouchGesture.moveHandle("end", "${phase}", ${x}, 53)`,
          },
          undefined,
        );

      // The end handle stands after "hello"; 48 px on is after "world".
      await move("start", 60);
      await move("move", 108);

      expect(harness.selectionEnds().focusOffset).toBe(11);
      expect(harness.caretShadowRoots).toEqual(inside ? [root] : []);
      release();
    },
  );

  it("keeps a rightward end extension when the caret lookup lands above its row", async () => {
    vi.useFakeTimers();
    const harness = new TouchGesturesVmHarness();
    const release = await harness.ready();
    await dispatchTouch(harness.session, "touchStart", [
      { id: 1, x: 40, y: 55 },
    ]);
    await dispatchTouch(harness.session, "touchEnd", []);
    const rows = ["alpha beta gamma"];
    harness.paragraphText.nodeValue = rows[0];
    harness.drawnText = {
      offsetNode: harness.paragraphText,
      element: harness.paragraph,
      rows,
    };
    const root = {
      nodeType: 9,
      host: null,
      elementFromPoint: () => harness.paragraph,
    };
    harness.paragraphText.getRootNode = () => root;
    harness.setRangeSelection(6, 10);

    const move = (phase: "start" | "move" | "end", x: number, y: number) =>
      harness.webContents.debugger.sendCommand(
        "Runtime.evaluate",
        {
          expression: `globalThis.traycerTouchGesture.moveHandle("end", "${phase}", ${x}, ${y})`,
        },
        undefined,
      );

    await move("start", 100, 50);
    await move("move", 132, 50);
    expect(harness.selectionEnds()).toMatchObject({
      anchorOffset: 6,
      focusOffset: 14,
    });

    await move("move", 140, 39.5);
    expect(harness.selectionEnds()).toMatchObject({
      anchorOffset: 6,
      focusOffset: 15,
    });
    await move("end", 140, 39.5);
    expect(harness.selectionEnds()).toMatchObject({
      anchorOffset: 6,
      focusOffset: 15,
    });
    release();
  });

  it("brings the menu back only with the new finger's lift when a slow page still ends the old one's mark", async () => {
    vi.useFakeTimers();
    const harness = new TouchGesturesVmHarness();
    const release = await harness.ready();
    await dispatchTouch(harness.session, "touchStart", [WORD_POINT]);
    await vi.advanceTimersByTimeAsync(501);
    await pageGets(harness, "touchMove", [{ ...WORD_POINT, x: 80 }]);
    await vi.advanceTimersByTimeAsync(1);
    const ending = harness.holdEvaluationAnswer('moveHandle("end", "end"');
    await pageGets(harness, "touchEnd", []);
    await ending.reached;

    await dispatchTouch(harness.session, "touchStart", [
      { ...WORD_POINT, id: 2 },
    ]);
    await vi.advanceTimersByTimeAsync(501);
    expect(menusSince(harness, 0).at(-1)).toBe("text");
    await pageGets(harness, "touchMove", [{ ...WORD_POINT, id: 2, x: 104 }]);
    const from = harness.gestureEvents.length;
    ending.release();
    await vi.advanceTimersByTimeAsync(1);
    expect(menusSince(harness, from)).toEqual([]);

    await pageGets(harness, "touchEnd", []);
    await vi.advanceTimersByTimeAsync(1);
    expect(menusSince(harness, from)).toEqual(["text"]);
    release();
  });

  describe("selection handles in a textarea, by the rows it drew", () => {
    const WRAPPED: Textarea = {
      rows: ["hello there ", "wonderful world"],
      width: 120,
      height: 40,
    };

    it.each([
      {
        name: "on the row of the word, for the first word of a wrapped row",
        textarea: WRAPPED,
        selected: [12, 21],
        press: { x: 36, y: 130 },
        expected: handles(20, 120, 92, 120),
      },
      {
        name: "on the first and last rows of a long word broken over three",
        textarea: {
          rows: ["see ", "abcdefghij", "klmnopqrst", "uvwxyz"],
          width: 80,
          height: 80,
        },
        selected: [4, 30],
        press: { x: 28, y: 130 },
        expected: handles(20, 120, 68, 160),
      },
      {
        name: "at the end of the upper row, for a selection ending at a break",
        textarea: {
          rows: ["abcdefghij", "klmnopqrst", "uvwxyz"],
          width: 80,
          height: 60,
        },
        selected: [0, 20],
        press: { x: 36, y: 110 },
        expected: handles(20, 100, 100, 120),
      },
      {
        name: "on the row of Japanese text broken between two characters",
        textarea: {
          rows: ["今日は良い", "天気ですね", "。"],
          width: 40,
          height: 60,
        },
        selected: [5, 7],
        press: { x: 28, y: 130 },
        expected: handles(20, 120, 36, 120),
      },
      {
        name: "where they were computed, for text on one row",
        textarea: { rows: ["alpha beta"], width: 200, height: 32 },
        selected: [6, 10],
        press: { x: 84, y: 110 },
        expected: handles(68, 100, 100, 100),
      },
    ] as const)(
      "puts them $name",
      async ({ textarea, selected, press, expected }) => {
        vi.useFakeTimers();
        const harness = new TouchGesturesVmHarness();
        drawTextarea(harness, textarea);

        const release = await pressSelection(harness, selected, press);

        expect(selections(harness).at(-1)).toEqual(expected);
        release();
      },
    );

    it("keeps a line longer than an unwrapping textarea on one row", async () => {
      vi.useFakeTimers();
      const harness = new TouchGesturesVmHarness();
      drawTextarea(harness, {
        rows: ["the quick brown fox jumps"],
        width: 80,
        height: 32,
      });
      harness.input.style.whiteSpace = "pre";
      harness.input.scrollLeft = 96;

      const release = await pressSelection(harness, [16, 19], {
        x: 60,
        y: 110,
      });

      expect(selections(harness).at(-1)).toEqual(handles(52, 100, 76, 100));
      release();
    });

    it("puts them where they are computed while the textarea is covered, and on its rows once it is not", async () => {
      vi.useFakeTimers();
      const harness = new TouchGesturesVmHarness();
      drawTextarea(harness, WRAPPED);
      harness.caretUnderPoint = {
        offsetNode: harness.paragraphText,
        offset: 0,
      };

      const release = await pressSelection(harness, [12, 21], {
        x: 128,
        y: 130,
      });
      expect(selections(harness).at(-1)).toEqual(handles(116, 100, 92, 120));

      harness.caretUnderPoint = undefined;
      await readAgain(harness);

      expect(selections(harness).at(-1)).toEqual(handles(20, 120, 92, 120));
      release();
    });

    it("asks for no caret again until the textarea scrolls", async () => {
      vi.useFakeTimers();
      const harness = new TouchGesturesVmHarness();
      drawTextarea(harness, {
        rows: ["hello there ", "wonderful world ", "and more"],
        width: 120,
        height: 40,
      });
      const release = await pressSelection(harness, [12, 21], {
        x: 36,
        y: 130,
      });
      const asked = harness.caretAsks;
      const sent = selections(harness).length;

      await readAgain(harness);
      expect(selections(harness).slice(sent)).toEqual([
        handles(20, 120, 92, 120),
      ]);
      expect(harness.caretAsks).toBe(asked);

      harness.input.scrollTop = ROW_HEIGHT;
      await readAgain(harness);
      expect(harness.caretAsks).toBeGreaterThan(asked);
      expect(selections(harness).at(-1)).toEqual(handles(20, 100, 92, 100));
      release();
    });

    it("copies the entire word while both ends are outside the textarea", async () => {
      vi.useFakeTimers();
      const harness = new TouchGesturesVmHarness();
      drawTextarea(harness, {
        rows: ["first row", "second row", "third row"],
        width: 120,
        height: 20,
      });
      const release = await pressSelection(harness, [0, 5], {
        x: 28,
        y: 110,
      });

      harness.input.scrollTop = 40;
      await readAgain(harness);

      expect(selections(harness).at(-1)).toEqual(
        handles(-10_000, 60, 10_000, 60),
      );
      await expect(
        harness.session.dispatch(ROOT_TARGET, {
          kind: "cdpTouchMenuAction",
          frameDocument: null,
          action: "copy",
          text: null,
        }),
      ).resolves.toEqual({
        kind: "cdpTouchMenuAction",
        ok: true,
        outcome: { kind: "clipboard", text: "first" },
      });
      release();
    });

    it("restores a field end when it scrolls back into view", async () => {
      vi.useFakeTimers();
      const harness = new TouchGesturesVmHarness();
      drawTextarea(harness, {
        rows: ["hello there ", "wonderful world", "and more"],
        width: 120,
        height: 40,
      });
      const release = await pressSelection(harness, [0, 15], {
        x: 28,
        y: 110,
      });
      await harness.session.setViewportDensityOverride({
        width: 160,
        height: 400,
        deviceScaleFactor: 1,
        scale: 1,
        boxScale: 1,
      });

      harness.input.scrollTop = ROW_HEIGHT;
      await readAgain(harness);
      expect(selections(harness).at(-1)).toEqual({
        start: { x: -10_000, y: 100, width: 0, height: ROW_HEIGHT },
        end: { x: 44, y: 100, width: 0, height: ROW_HEIGHT },
        editable: true,
      });

      harness.input.scrollTop = 0;
      await readAgain(harness);
      expect(selections(harness).at(-1)).toEqual(handles(20, 100, 44, 120));
      release();
    });

    it.each([
      {
        what: "padding",
        drawn: (box: FakeNode): void => {
          box.style.paddingRight = "8px";
        },
        moved: (box: FakeNode): void => {
          box.style.paddingLeft = "8px";
          box.style.paddingRight = "0px";
        },
      },
      {
        what: "border",
        drawn: (): void => undefined,
        moved: (box: FakeNode): void => {
          box.clientLeft = 8;
        },
      },
    ])(
      "moves them with the text when $what goes from the right side to the left",
      async ({ drawn, moved }) => {
        vi.useFakeTimers();
        const harness = new TouchGesturesVmHarness();
        drawTextarea(harness, WRAPPED);
        drawn(harness.input);
        const release = await pressSelection(harness, [12, 21], {
          x: 36,
          y: 130,
        });
        expect(selections(harness).at(-1)).toEqual(handles(20, 120, 92, 120));

        moved(harness.input);
        await readAgain(harness);

        expect(selections(harness).at(-1)).toEqual(handles(28, 120, 100, 120));
        release();
      },
    );

    it.each([
      { holds: "its border alone", clientLeft: 2 },
      { holds: "its padding too", clientLeft: 10 },
    ])(
      "puts them on the text of a one-line field whose clientLeft holds $holds",
      async ({ clientLeft }) => {
        vi.useFakeTimers();
        const harness = new TouchGesturesVmHarness();
        drawTextarea(harness, {
          rows: ["hello there"],
          width: 200,
          height: 36,
        });
        const box = harness.input;
        box.localName = "input";
        box.style.borderLeftWidth = "2px";
        box.style.paddingLeft = "8px";
        box.clientLeft = clientLeft;
        const release = await pressSelection(harness, [6, 11], {
          x: 100,
          y: 118,
        });

        expect(selections(harness).at(-1)).toEqual(handles(78, 108, 118, 108));
        release();
      },
    );

    it("puts them in the middle of a one-line field with less room than its line", async () => {
      vi.useFakeTimers();
      const harness = new TouchGesturesVmHarness();
      drawTextarea(harness, { rows: ["hello there"], width: 200, height: 12 });
      harness.input.localName = "input";
      const release = await pressSelection(harness, [0, 5], { x: 36, y: 106 });

      expect(selections(harness).at(-1)).toEqual(handles(20, 96, 60, 96));
      release();
    });

    // Only the first row shows: the end is on it, or hidden below the box.
    it.each([
      {
        name: "hides the end handle below the textarea when a blank line follows the visible row",
        rows: ["a\n", "\n", "b"],
        width: 120,
        selected: [0, 3],
        press: { x: 28, y: 110 },
        expected: handles(20, 100, 20, 140),
        shown: false,
      },
      {
        name: "hides the end handle below the textarea when a line break and a space follow the visible row",
        rows: ["abc\n", " def"],
        width: 120,
        selected: [0, 5],
        press: { x: 36, y: 110 },
        expected: handles(20, 100, 28, 120),
        shown: false,
      },
      {
        name: "keeps the end handle on the visible row when only its line break follows",
        rows: ["abc\n", "def"],
        width: 120,
        selected: [0, 4],
        press: { x: 36, y: 110 },
        expected: handles(20, 100, 52, 100),
        shown: true,
      },
      {
        // The space hangs past the box's right edge.
        name: "hides the end beyond the right edge when a space and its line break follow",
        rows: ["abc \n", "def"],
        width: 24,
        selected: [0, 5],
        press: { x: 36, y: 110 },
        expected: handles(20, 100, 60, 100),
        shown: false,
      },
    ] as const)(
      "$name",
      async ({ rows, width, selected, press, expected, shown }) => {
        vi.useFakeTimers();
        const harness = new TouchGesturesVmHarness();
        drawTextarea(harness, { rows, width, height: ROW_HEIGHT });

        const release = await pressSelection(harness, selected, press);

        expect(harness.readSelection()).toMatchObject(expected);
        expect(selections(harness).at(-1)).toEqual(
          shown ? expected : handles(20, 100, 10_000, 100),
        );
        release();
      },
    );

    it("measures again once a font has loaded", async () => {
      vi.useFakeTimers();
      const harness = new TouchGesturesVmHarness();
      drawTextarea(harness, {
        rows: ["alpha beta"],
        width: 200,
        height: 32,
      });
      const release = await pressSelection(harness, [6, 10], {
        x: 84,
        y: 110,
      });
      expect(selections(harness).at(-1)).toEqual(handles(68, 100, 100, 100));

      harness.charWidth = 10;
      harness.emitGuestEvent("loadingdone", undefined);
      await readAgain(harness);

      expect(selections(harness).at(-1)).toEqual(handles(80, 100, 120, 100));
      release();
    });

    it("counts the rows once the textarea's direction turns right to left", async () => {
      vi.useFakeTimers();
      const harness = new TouchGesturesVmHarness();
      drawTextarea(harness, {
        rows: ["abcdefghij", "klm"],
        width: 80,
        height: 40,
      });
      const release = await pressSelection(harness, [10, 13], {
        x: 28,
        y: 130,
      });
      expect(selections(harness).at(-1)).toEqual(handles(20, 120, 44, 120));

      harness.input.rightToLeft = true;
      await readAgain(harness);

      expect(harness.readSelection()).toMatchObject(
        handles(100, 100, 124, 100),
      );
      expect(selections(harness).at(-1)).toEqual(
        handles(100, 100, 10_000, 100),
      );
      release();
    });

    it.each([
      {
        name: "keeps the handles of a right-to-left row on that row",
        textarea: { rows: ["alpha beta"], width: 200, height: 32 },
        selected: [6, 10],
        press: { x: 156, y: 110 },
        top: 100,
      },
      {
        name: "puts the handles on the second of three right-to-left rows",
        textarea: { rows: ["abc\n", "def\n", "ghi"], width: 120, height: 60 },
        selected: [5, 7],
        press: { x: 124, y: 130 },
        top: 120,
      },
      {
        name: "puts the handles on the last visible of three right-to-left rows",
        textarea: { rows: ["abc\n", "def\n", "ghi"], width: 120, height: 40 },
        selected: [5, 7],
        press: { x: 124, y: 130 },
        top: 120,
      },
    ] as const)("$name", async ({ textarea, selected, press, top }) => {
      vi.useFakeTimers();
      const harness = new TouchGesturesVmHarness();
      drawTextarea(harness, textarea);
      harness.input.rightToLeft = true;

      const release = await pressSelection(harness, selected, press);

      expect(selections(harness).at(-1)).toMatchObject({
        start: { y: top },
        end: { y: top },
      });
      release();
    });

    it("keeps them on the drawn rows when only a left-to-right textarea's right edge is covered", async () => {
      vi.useFakeTimers();
      const harness = new TouchGesturesVmHarness();
      drawTextarea(harness, WRAPPED);
      harness.coveredFromX = 136;

      const release = await pressSelection(harness, [12, 21], {
        x: 36,
        y: 130,
      });

      expect(selections(harness).at(-1)).toEqual(handles(20, 120, 92, 120));
      release();
    });

    it("counts the rows of a textarea that holds right-to-left letters", async () => {
      vi.useFakeTimers();
      const harness = new TouchGesturesVmHarness();
      drawTextarea(harness, {
        rows: [
          "\u05d0\u05d1\u05d2\u05d3\u05d4\u05d5\u05d6\u05d7\u05d8\u05d9",
          "\u05da\u05db\u05dc",
        ],
        width: 80,
        height: 40,
      });

      const release = await pressSelection(harness, [10, 13], {
        x: 28,
        y: 130,
      });

      expect(harness.readSelection()).toMatchObject(
        handles(100, 100, 124, 100),
      );
      expect(selections(harness).at(-1)).toEqual(
        handles(100, 100, 10_000, 100),
      );
      release();
    });

    it("reads the drawn rows of left-to-right text that holds a byte order mark", async () => {
      vi.useFakeTimers();
      const harness = new TouchGesturesVmHarness();
      drawTextarea(harness, {
        rows: ["abcdefghij", "klm\n", "\uFEFF"],
        width: 80,
        height: 60,
      });

      const release = await pressSelection(harness, [10, 13], {
        x: 28,
        y: 130,
      });

      expect(selections(harness).at(-1)).toEqual(handles(20, 120, 44, 120));
      release();
    });
  });

  it.each([
    {
      name: "around a word in the middle of a centred one",
      value: "hello",
      expected: handles(60, 100, 100, 100),
    },
    {
      name: "around signs that no table gives a direction",
      value: "\u17db\u17db",
      expected: handles(60, 100, 76, 100),
    },
  ])(
    "puts the selection handles of a one-line field $name",
    async ({ value, expected }) => {
      vi.useFakeTimers();
      const harness = new TouchGesturesVmHarness();
      drawTextarea(harness, { rows: [value], width: 120, height: 20 });
      harness.input.localName = "input";
      const letters = Array.from(value, (_, offset) => offset);
      drawLetters(harness.input, [[null, null, null, null, null, ...letters]]);

      const release = await pressSelection(harness, [0, value.length], {
        x: 24,
        y: 110,
      });

      expect(selections(harness).at(-1)).toEqual(expected);
      release();
    },
  );

  it("puts the handles of a one-line field exactly on its row on a 3x screen", async () => {
    vi.useFakeTimers();
    const harness = new TouchGesturesVmHarness();
    drawTextarea(harness, { rows: ["hello"], width: 120, height: 20 });
    harness.input.localName = "input";
    drawLettersOfSize(harness.input, [[0, 1, 2, 3, 4]], LETTERS_OF_A_3X_SCREEN);

    const release = await pressSelection(harness, [0, 5], { x: 24, y: 110 });

    expect(selections(harness).at(-1)).toEqual(handles(20, 100, 60, 100));
    release();
  });

  it("puts the handles of a one-line field on its row past a border of 1.5 px and uneven padding", async () => {
    vi.useFakeTimers();
    const harness = new TouchGesturesVmHarness();
    drawTextarea(harness, { rows: ["hello"], width: 120, height: 40 });
    const field = harness.input;
    field.localName = "input";
    Object.assign(field.style, {
      borderTopWidth: "1.5px",
      paddingTop: "3.3px",
      paddingBottom: "9.7px",
      lineHeight: "22.4px",
    });
    // Chrome tells these in whole pixels.
    field.clientTop = 2;
    field.clientHeight = 38;
    // The row is in the middle of the room inside the padding, and Chrome
    // rounds the room above its letters down to a third of a pixel.
    const row = 1.5 + 3.3 + (40 - 1.5 - 3.3 - 9.7 - 22.4) / 2;
    const height = 46 / 3;
    const above = Math.floor(((22.4 - height) / 2) * 3) / 3;
    drawLettersOfSize(field, [[0, 1, 2, 3, 4]], {
      below: row + above,
      height,
      pitch: ROW_HEIGHT,
    });

    const release = await pressSelection(harness, [0, 5], { x: 24, y: 110 });

    const y = expect.closeTo(100 + row, 1);
    expect(selections(harness).at(-1)).toMatchObject({
      start: { y },
      end: { y },
    });
    release();
  });

  describe("selection handles in a text box, by its letters", () => {
    /** The harness's text box, and a point on the first unit selected. */
    function textBox(
      value: string,
      rightToLeft: boolean,
      [start]: readonly [number, number],
    ) {
      const harness = new TouchGesturesVmHarness();
      drawTextarea(harness, {
        rows: value.split(/(?<=\n)/),
        width: 200,
        height: 60,
      });
      const box = harness.input;
      box.rightToLeft = rightToLeft;
      // The drawing starts at the left edge. A border there would clip
      // the first two pixels of its letters.
      box.style.paddingLeft = "10px";
      box.style.paddingRight = "2px";
      const before = value.slice(0, start).split("\n");
      const across = 8 * before[before.length - 1].length;
      const press = {
        x: 30 + (rightToLeft ? box.clientWidth - across : across),
        y: 110 + ROW_HEIGHT * (before.length - 1),
      };
      return { harness, box, press };
    }

    it.each([
      {
        name: "start at the right edge of a Hebrew word in a right-to-left box",
        value: "\u05d0\u05d1\u05d2",
        rightToLeft: true,
        selected: [0, 3],
        drawing: [[2, 1, 0]],
        expected: handles(44, 100, 20, 100),
      },
      {
        name: "run left to right over a digit between Hebrew words",
        value: "\u05d0\u05d1 7 \u05d2\u05d3",
        rightToLeft: true,
        selected: [3, 4],
        drawing: [[6, 5, 4, 3, 2, 1, 0]],
        expected: handles(44, 100, 52, 100),
      },
      {
        name: "run left to right over an English word in Hebrew text",
        value: "\u05d0\u05d1 cat \u05d2\u05d3",
        rightToLeft: false,
        selected: [3, 6],
        drawing: [[null, 1, 0, 2, 3, 4, 5, 6, 8, 7]],
        expected: handles(52, 100, 76, 100),
      },
      {
        name: "start at the first digit selected, with a Hebrew word drawn further left",
        value: "\u05d0 45 \u05d1 cat",
        rightToLeft: false,
        selected: [3, 10],
        drawing: [[5, 4, 2, 3, 1, 0, 6, 7, 8, 9]],
        expected: handles(44, 100, 100, 100),
      },
      {
        name: "run a sign as the Hebrew letter it touches",
        value: "\u05d0-5",
        rightToLeft: false,
        selected: [1, 2],
        drawing: [[2, 1, 0]],
        expected: handles(36, 100, 28, 100),
      },
      {
        name: "run a space that touches neither number as the next letter's side",
        value: "\u05d0 12 34",
        rightToLeft: false,
        selected: [4, 5],
        drawing: [[5, 6, 4, 2, 3, 1, 0]],
        expected: handles(44, 100, 36, 100),
      },
      {
        name: "run a sign as the letter it touches, not the next one across a gap",
        value: "\u05d0-5",
        rightToLeft: false,
        selected: [1, 2],
        drawing: [[null, 1, 0, null, 2]],
        expected: handles(36, 100, 28, 100),
      },
      {
        name: "run a sign by the box when its only neighbour is on another row",
        value: "-\u05d0",
        rightToLeft: false,
        selected: [0, 1],
        drawing: [[null, 0], [1]],
        expected: handles(28, 100, 36, 100),
      },
      {
        name: "run a sign alone in a right-to-left box as the box does",
        value: "-",
        rightToLeft: true,
        selected: [0, 1],
        drawing: [[0]],
        expected: handles(28, 100, 20, 100),
      },
      {
        name: "run a sign alone on its row of a left-to-right box as the box does",
        value: "-\n\u05d0",
        rightToLeft: false,
        selected: [0, 1],
        drawing: [[null, 0], [2]],
        expected: handles(28, 100, 36, 100),
      },
      {
        name: "run left to right over a flag between Hebrew words",
        value: "\u05d0 \ud83c\uddee\ud83c\uddf1 \u05d1",
        rightToLeft: true,
        selected: [2, 6],
        drawing: [[7, 6, [2, 3, 4, 5], 1, 0]],
        expected: handles(36, 100, 44, 100),
      },
      {
        name: "run a fraction between Hebrew words as they do",
        value: "\u05d0 \u00bd \u05d1",
        rightToLeft: true,
        selected: [2, 3],
        drawing: [[4, 3, 2, 1, 0]],
        expected: handles(44, 100, 36, 100),
      },
      {
        name: "run a circled number between Hebrew words as they do",
        value: "\u05d0 \u2460 \u05d1",
        rightToLeft: true,
        selected: [2, 3],
        drawing: [[4, 3, 2, 1, 0]],
        expected: handles(44, 100, 36, 100),
      },
      {
        name: "run left to right over a circled letter between Hebrew words",
        value: "\u05d0 \u24b6 \u05d1",
        rightToLeft: true,
        selected: [2, 3],
        drawing: [[4, 3, 2, 1, 0]],
        expected: handles(36, 100, 44, 100),
      },
      {
        name: "run left to right over a square metre sign between Hebrew words",
        value: "\u05d0 \u33a1 \u05d1",
        rightToLeft: true,
        selected: [2, 3],
        drawing: [[4, 3, 2, 1, 0]],
        expected: handles(36, 100, 44, 100),
      },
      {
        name: "run a N'Ko digit between Hebrew words from right to left",
        value: "\u05d0 \u07c1 \u05d1",
        rightToLeft: true,
        selected: [2, 3],
        drawing: [[4, 3, 2, 1, 0]],
        expected: handles(44, 100, 36, 100),
      },
      {
        name: "run left to right over a Hindi mark with room of its own",
        value: "\u05d0 \u0903 \u05d1",
        rightToLeft: true,
        selected: [2, 3],
        drawing: [[4, 3, 2, 1, 0]],
        expected: handles(36, 100, 44, 100),
      },
      {
        name: "run an emoji with a variation mark as the Hebrew words beside it",
        value: "\u05d0 \u2764\ufe0f \u05d1",
        rightToLeft: true,
        selected: [2, 4],
        drawing: [[5, 4, [2, 3], 1, 0]],
        expected: handles(44, 100, 36, 100),
      },
      {
        name: "pass over a first unit that shows nothing",
        value: "\u200F\u05d0\u05d1",
        rightToLeft: true,
        selected: [0, 3],
        drawing: [[2, 1]],
        expected: handles(36, 100, 20, 100),
      },
      {
        name: "pass over a last unit that shows nothing",
        value: "\u05d0\u05d1\u200F",
        rightToLeft: true,
        selected: [0, 3],
        drawing: [[1, 0]],
        expected: handles(36, 100, 20, 100),
      },
      {
        name: "end a selection of a line break where the text before it ends",
        value: "\u05d0\u05d1\n\u05d2",
        rightToLeft: true,
        selected: [0, 3],
        drawing: [[1, 0], [3]],
        expected: handles(36, 100, 20, 100),
      },
      {
        name: "start a selection of a line break where the text before it ends",
        value: "\u05d0\u05d1\n\u05d2",
        rightToLeft: true,
        selected: [2, 4],
        drawing: [[1, 0], [3]],
        expected: handles(20, 100, 20, 120),
      },
      {
        name: "end on an empty line at the right edge of a right-to-left box",
        value: "\u05d0\u05d1\n\n",
        rightToLeft: true,
        selected: [0, 4],
        drawing: [[1, 0]],
        expected: handles(36, 100, 218, 120),
      },
      {
        name: "end on an empty line at the left edge of a left-to-right box",
        value: "\u05d0\u05d1\n\n",
        rightToLeft: false,
        selected: [0, 4],
        drawing: [[1, 0]],
        expected: handles(36, 100, 30, 120),
      },
      {
        name: "are on the row the word is drawn on",
        value: "\u05d0\u05d1 \u05d2\u05d3",
        rightToLeft: true,
        selected: [3, 5],
        drawing: [
          [1, 0],
          [4, 3],
        ],
        expected: handles(36, 120, 20, 120),
      },
    ] as const)(
      "has them $name",
      async ({ value, rightToLeft, selected, drawing, expected }) => {
        vi.useFakeTimers();
        const { harness, box, press } = textBox(value, rightToLeft, selected);
        drawLetters(box, drawing);

        const release = await pressSelection(harness, selected, press);

        expect(selections(harness).at(-1)).toEqual(expected);
        release();
      },
    );

    it.each([
      {
        name: "the left inner edge when it runs from left to right by itself",
        style: { unicodeBidi: "plaintext" },
        endX: 30,
      },
      {
        name: "the middle of the inner width when it is centred",
        style: { textAlign: "center" },
        endX: 124,
      },
    ] as const)(
      "end on an empty line of a right-to-left box at $name",
      async ({ style, endX }) => {
        vi.useFakeTimers();
        const { harness, box, press } = textBox(
          "\u05d0\u05d1\n\n",
          true,
          [0, 4],
        );
        Object.assign(box.style, style);
        drawLetters(box, [[1, 0]]);

        const release = await pressSelection(harness, [0, 4], press);

        expect(selections(harness).at(-1)).toEqual(handles(36, 100, endX, 120));
        release();
      },
    );

    it.each([
      {
        name: "left to right when its own line holds no letter",
        value: "\u05d0\n-\n\u05d1",
        rightToLeft: true,
        selected: [2, 3],
        drawing: [[0], [2], [4]],
        expected: handles(20, 120, 28, 120),
      },
      {
        name: "left to right when its paragraph starts with a flag",
        value: "\ud83c\uddee\ud83c\uddf1 \u05d0 -",
        rightToLeft: false,
        selected: [7, 8],
        drawing: [[[0, 1, 2, 3], null, 5], [7]],
        expected: handles(20, 120, 28, 120),
      },
      {
        name: "right to left when its paragraph starts with a Hebrew letter",
        value: "ab\n\u05d0 -",
        rightToLeft: false,
        selected: [5, 6],
        drawing: [[0, 1], [3], [5]],
        expected: handles(28, 140, 20, 140),
      },
      {
        name: "right to left when its paragraph starts with a number before a Hebrew letter",
        value: "ab\n7 \u05d0 -",
        rightToLeft: false,
        selected: [7, 8],
        drawing: [[0, 1], [3, null, 5], [7]],
        expected: handles(28, 140, 20, 140),
      },
      {
        name: "right to left when its paragraph starts with a right-to-left mark",
        value: "ab\n\u200F-",
        rightToLeft: false,
        selected: [4, 5],
        drawing: [[0, 1], [4]],
        expected: handles(28, 120, 20, 120),
      },
    ] as const)(
      'run a sign alone on its row of a dir="auto" box $name',
      async ({ value, rightToLeft, selected, drawing, expected }) => {
        vi.useFakeTimers();
        const { harness, box, press } = textBox(value, rightToLeft, selected);
        box.style.unicodeBidi = "plaintext";
        drawLetters(box, drawing);

        const release = await pressSelection(harness, selected, press);

        expect(selections(harness).at(-1)).toEqual(expected);
        release();
      },
    );

    it("ends at the right edge of an emoji of two units with one place", async () => {
      vi.useFakeTimers();
      const { harness, box, press } = textBox(
        "\u05d0\n1 \ud83d\ude00",
        true,
        [2, 6],
      );
      box.style.unicodeBidi = "plaintext";
      drawLetters(box, [[0], [2, 3, [4, 5]]]);

      const release = await pressSelection(harness, [2, 6], press);

      expect(selections(harness).at(-1)).toEqual(handles(20, 120, 44, 120));
      release();
    });

    it("follows letters that move while the box and its text stay", async () => {
      vi.useFakeTimers();
      const { harness, box, press } = textBox(
        "\u05d0\u05d1\u05d2",
        true,
        [0, 3],
      );
      const letters = drawLetters(box, [[2, 1, 0]]);
      const release = await pressSelection(harness, [0, 3], press);
      expect(selections(harness).at(-1)).toEqual(handles(44, 100, 20, 100));

      letters.move([[null, null, 2, 1, 0]]);
      await readAgain(harness);

      expect(selections(harness).at(-1)).toEqual(handles(60, 100, 36, 100));
      release();
    });

    it("leaves no range open after a read", async () => {
      vi.useFakeTimers();
      const { harness, box, press } = textBox(
        "\u05d0\u05d1\u05d2",
        true,
        [0, 3],
      );
      const letters = drawLetters(box, [[2, 1, 0]]);

      const release = await pressSelection(harness, [0, 3], press);

      expect(letters.asked()).toBeGreaterThan(0);
      expect(letters.open()).toBe(0);
      release();
    });

    it("reads left-to-right English text off its letters", async () => {
      vi.useFakeTimers();
      const { harness, box, press } = textBox("alpha beta", false, [6, 10]);
      const letters = drawLetters(box, [[0, 1, 2, 3, 4, 5, 6, 7, 8, 9]]);

      const release = await pressSelection(harness, [6, 10], press);

      expect(selections(harness).at(-1)).toEqual(handles(68, 100, 100, 100));
      expect(letters.asked()).toBeGreaterThan(0);
      release();
    });

    it("reports no selection in a right-to-left password box", async () => {
      vi.useFakeTimers();
      const { harness, box, press } = textBox(
        "\u05d0\u05d1\u05d2",
        true,
        [0, 3],
      );
      drawLetters(box, [[2, 1, 0]]);
      // A read is only asked for again while handles show.
      const release = await pressSelection(harness, [0, 3], press);
      expect(selections(harness).at(-1)).toEqual(handles(44, 100, 20, 100));

      box.localName = "input";
      box.type = "password";

      await readAgain(harness);

      expect(selections(harness).at(-1)).toBeNull();
      release();
    });

    it("shows no handles for a box with no height", async () => {
      vi.useFakeTimers();
      const { harness, box, press } = textBox(
        "\u05d0\u05d1\u05d2",
        true,
        [0, 3],
      );
      const letters = drawLetters(box, [[2, 1, 0]]);
      // A read is only asked for again while handles show.
      const release = await pressSelection(harness, [0, 3], press);
      expect(selections(harness).at(-1)).toEqual(handles(44, 100, 20, 100));

      const asked = letters.asked();
      box.offsetHeight = 0;
      box.rect = { ...box.rect, height: 0 };

      await readAgain(harness);

      expect(selections(harness).at(-1)).toBeNull();
      expect(letters.asked()).toBe(asked);
      release();
    });

    it("leaves the start handle as computed after a long run of signs that show nothing", async () => {
      vi.useFakeTimers();
      const value = `${"\u200F".repeat(60)}\u05d0\u05d1`;
      const without = textBox(value, true, [0, 62]);
      const releaseWithout = await pressSelection(
        without.harness,
        [0, 62],
        without.press,
      );
      const computed = selections(without.harness).at(-1);
      releaseWithout();
      const { harness, box, press } = textBox(value, true, [0, 62]);
      const letters = drawLetters(box, [[61, 60]]);

      const release = await pressSelection(harness, [0, 62], press);

      expect(computed).toBeDefined();
      expect(selections(harness).at(-1)?.start).toEqual(computed?.start);
      // Only a read of the start handle gets as far as the third unit, and it
      // asks 13 times at most. A read of the end handle asks for its one letter
      // and the first two signs.
      expect(letters.askedFor(2)).toBeGreaterThan(0);
      expect(letters.asked()).toBeLessThanOrEqual(
        13 * letters.askedFor(2) + 3 * letters.askedFor(61),
      );
      release();
    });

    it("asks once for a start that the browser can't tell, and again for another selection", async () => {
      vi.useFakeTimers();
      const value = `${"\u200F".repeat(60)}\u05d0\u05d1`;
      const { harness, box, press } = textBox(value, true, [0, 62]);
      const letters = drawLetters(box, [[61, 60]]);
      const release = await pressSelection(harness, [0, 62], press);
      const asked = { start: letters.askedFor(2), end: letters.askedFor(61) };

      await readAgain(harness);
      expect(letters.askedFor(61)).toBeGreaterThan(asked.end);
      expect(letters.askedFor(2)).toBe(asked.start);

      box.setSelectionRange(60, 62, "forward");
      await readAgain(harness);
      expect(selections(harness).at(-1)).toEqual(handles(36, 100, 20, 100));
      release();
    });

    it.each([
      {
        name: "a box that forces its direction",
        value: "\u05d0\u05d1\u05d2",
        style: { unicodeBidi: "bidi-override" },
        selected: [0, 3],
        drawing: [[0, 1, 2]],
        expected: handles(30, 100, 54, 100),
      },
      {
        name: "a text that forces its direction",
        value: "\u202d\u05d0\u05d1\u05d2",
        style: {},
        selected: [1, 4],
        drawing: [[1, 2, 3]],
        expected: handles(38, 100, 62, 100),
      },
      {
        name: "a sign whose direction isn't sure",
        value: "\u05d0 \u17db \u05d1",
        style: {},
        selected: [2, 3],
        drawing: [[4, 3, 2, 1, 0]],
        expected: handles(46, 100, 54, 100),
      },
      {
        name: "a paragraph that starts with a sign whose direction isn't sure",
        value: "\u05d0\n\u17db -",
        style: { unicodeBidi: "plaintext" },
        selected: [4, 5],
        drawing: [[0], [2], [4]],
        expected: handles(46, 120, 54, 120),
      },
      {
        name: "a paragraph with no letter in its first 10,000 characters",
        value: `ab\n${"-".repeat(10_000)}\u05d0`,
        style: { unicodeBidi: "plaintext" },
        selected: [3, 4],
        drawing: [[0, 1], [3]],
        expected: handles(30, 120, 38, 120),
      },
      {
        name: "a text that sets the direction of a part",
        value: "\u2067\u05d0\u05d1\u05d2\u2069",
        style: {},
        selected: [1, 4],
        drawing: [[3, 2, 1]],
        expected: handles(38, 100, 62, 100),
      },
    ] as const)(
      "keeps the computed handles in $name",
      async ({ value, style, selected, drawing, expected }) => {
        vi.useFakeTimers();
        const { harness, box, press } = textBox(value, false, selected);
        Object.assign(box.style, style);
        drawLetters(box, drawing);

        const release = await pressSelection(harness, selected, press);

        expect(selections(harness).at(-1)).toEqual(expected);
        release();
      },
    );

    it.each([
      {
        name: "for right-to-left letters",
        value: "\u05d0\u05d1\u05d2",
        unicodeBidi: "isolate",
        drawing: [[2, 1, 0]],
        expected: handles(44, 100, 20, 100),
      },
      {
        name: "for other letters",
        value: "abc",
        unicodeBidi: "isolate",
        drawing: [[2, 1, 0]],
        expected: handles(44, 100, 20, 100),
      },
      {
        name: 'for right-to-left letters with dir="auto"',
        value: "\u05d0\u05d1\u05d2",
        unicodeBidi: "plaintext",
        drawing: [[0, 1, 2]],
        expected: handles(20, 100, 44, 100),
      },
    ] as const)(
      "puts them at the dots a right-to-left text box shows $name",
      async ({ value, unicodeBidi, drawing, expected }) => {
        vi.useFakeTimers();
        const { harness, box, press } = textBox(value, true, [0, 3]);
        Object.assign(box.style, { unicodeBidi, webkitTextSecurity: "disc" });
        drawLetters(box, drawing);

        const release = await pressSelection(harness, [0, 3], press);

        expect(selections(harness).at(-1)).toEqual(expected);
        release();
      },
    );

    it.each([
      {
        name: "forces its direction",
        change: { unicodeBidi: "bidi-override" },
        value: "\u05d0\u05d1\u05d2",
        drawing: [[2, 1, 0]],
        usual: handles(44, 100, 20, 100),
        changed: handles(30, 100, 54, 100),
      },
      {
        name: "shows dots",
        change: { webkitTextSecurity: "disc" },
        value: "\u05d0\u05d1\u05d2",
        drawing: [[2, 1, 0]],
        usual: handles(44, 100, 20, 100),
        changed: handles(36, 100, 28, 100),
      },
    ] as const)(
      "follows a selected box that $name, and back",
      async ({ change, value, drawing, usual, changed }) => {
        vi.useFakeTimers();
        const { harness, box, press } = textBox(value, false, [0, 3]);
        drawLetters(box, drawing);
        const before = { ...box.style };
        const release = await pressSelection(harness, [0, 3], press);
        expect(selections(harness).at(-1)).toEqual(usual);

        Object.assign(box.style, change);
        await readAgain(harness);
        expect(selections(harness).at(-1)).toEqual(changed);

        Object.assign(box.style, before);
        await readAgain(harness);
        expect(selections(harness).at(-1)).toEqual(usual);
        release();
      },
    );

    it.each([
      {
        row: "the first row",
        value: "\u05d0\u05d1\u05d2",
        selected: [0, 3],
        drawing: [[2, 1, 0]],
        expected: handles(44, 100, 20, 100),
      },
      {
        row: "a later row",
        value: "\u05d0\u05d1 \u05d2\u05d3",
        selected: [3, 5],
        drawing: [
          [1, 0],
          [4, 3],
        ],
        expected: handles(36, 120, 20, 120),
      },
    ] as const)(
      "has them exactly on $row on a 3x screen",
      async ({ value, selected, drawing, expected }) => {
        vi.useFakeTimers();
        const { harness, box, press } = textBox(value, true, selected);
        drawLettersOfSize(box, drawing, LETTERS_OF_A_3X_SCREEN);

        const release = await pressSelection(harness, selected, press);

        expect(selections(harness).at(-1)).toEqual(expected);
        release();
      },
    );

    it("puts the handles of a far row where it is drawn, above its multiple of the line height", async () => {
      vi.useFakeTimers();
      const value = `\u05d0${"\n".repeat(100)}\u05d0\u05d1`;
      const { harness, box, press } = textBox(value, true, [101, 103]);
      // Scrolled so that row 100 is the box's second.
      box.scrollTop = 99 * ROW_HEIGHT;
      drawLettersOfSize(box, [[0], ...Array(99).fill([]), [102, 101]], {
        ...LETTERS_OF_A_3X_SCREEN,
        pitch: ROW_HEIGHT - 0.004,
      });

      const release = await pressSelection(harness, [101, 103], {
        x: press.x,
        y: 130,
      });

      const y = expect.closeTo(119.6, 5);
      expect(selections(harness).at(-1)).toEqual(handles(36, y, 20, y));
      release();
    });

    it("takes the letters' own top and height where the line height is normal", async () => {
      vi.useFakeTimers();
      const { harness, box, press } = textBox(
        "\u05d0\u05d1\u05d2",
        true,
        [0, 3],
      );
      box.style.lineHeight = "normal";
      drawLettersOfSize(box, [[2, 1, 0]], {
        below: 5 / 3,
        height: 16,
        pitch: ROW_HEIGHT,
      });

      const release = await pressSelection(harness, [0, 3], press);

      const handle = {
        y: expect.closeTo(100 + 5 / 3, 5),
        height: expect.closeTo(16, 5),
      };
      expect(selections(harness).at(-1)).toMatchObject({
        start: handle,
        end: handle,
      });
      release();
    });

    it("puts the handles of left-to-right text at its letters, not where counting puts them", async () => {
      vi.useFakeTimers();
      const { harness, box, press } = textBox("hello", false, [0, 5]);
      box.style.textAlign = "center";
      drawLetters(box, [[null, null, null, null, null, 0, 1, 2, 3, 4]]);

      const release = await pressSelection(harness, [0, 5], press);

      expect(selections(harness).at(-1)).toEqual(handles(60, 100, 100, 100));
      release();
    });

    it("puts the handles of a far left-to-right row where it is drawn", async () => {
      vi.useFakeTimers();
      const value = `a${"\n".repeat(100)}ab`;
      const { harness, box, press } = textBox(value, false, [101, 103]);
      // Scrolled so that row 100 is the box's second.
      box.scrollTop = 99 * ROW_HEIGHT;
      drawLettersOfSize(box, [[0], ...Array(99).fill([]), [101, 102]], {
        ...LETTERS_OF_A_3X_SCREEN,
        pitch: ROW_HEIGHT - 0.004,
      });

      const release = await pressSelection(harness, [101, 103], {
        x: press.x,
        y: 130,
      });

      const y = expect.closeTo(119.6, 5);
      expect(selections(harness).at(-1)).toEqual(handles(20, y, 36, y));
      release();
    });

    it.each([
      {
        name: "a space past the last letter",
        value: "ab\ncd",
        selected: [0, 3],
        drawing: [
          [0, 1],
          [3, 4],
        ],
        style: {},
        expected: handles(20, 100, 44, 100),
      },
      {
        name: "a space and its letter spacing past the last letter",
        value: "ab\ncd",
        selected: [0, 3],
        drawing: [
          [0, 1],
          [3, 4],
        ],
        style: { letterSpacing: "3px" },
        expected: handles(20, 100, 47, 100),
      },
      {
        name: "no further than the box's edge",
        value: "ab\ncd",
        selected: [0, 3],
        // The last letter ends at the edge.
        drawing: [
          [...Array<null>(23).fill(null), 0, 1],
          [3, 4],
        ],
        style: {},
        expected: handles(204, 100, 220, 100),
      },
      {
        name: "a space past where an empty row begins",
        value: "ab\n\ncd",
        selected: [0, 4],
        drawing: [[0, 1], [], [4, 5]],
        style: {},
        expected: handles(20, 100, 38, 120),
      },
      {
        name: "no space for the start handle",
        value: "ab\ncd",
        selected: [2, 5],
        drawing: [
          [0, 1],
          [3, 4],
        ],
        style: {},
        expected: handles(36, 100, 36, 120),
      },
      {
        name: "no space in a box with right-to-left letters",
        value: "\u05d0\u05d1\n\u05d2\u05d3",
        selected: [0, 3],
        drawing: [
          [1, 0],
          [4, 3],
        ],
        style: {},
        expected: handles(36, 100, 20, 100),
      },
    ] as const)(
      "ends a selected line break with $name",
      async ({ value, selected, drawing, style, expected }) => {
        vi.useFakeTimers();
        const { harness, box, press } = textBox(value, false, selected);
        Object.assign(box.style, style);
        drawLetters(box, drawing);

        const release = await pressSelection(harness, selected, press);

        expect(selections(harness).at(-1)).toEqual(expected);
        release();
      },
    );

    /** A field 23.5 px high, which `offsetHeight` rounds to 24, drawn `by` times as large. */
    function unevenField(
      sizing: { readonly boxSizing: string; readonly height: string },
      by: number,
    ) {
      const page = textBox("abc", false, [0, 3]);
      page.box.localName = "input";
      Object.assign(page.box.style, sizing, {
        borderTopWidth: "1px",
        paddingTop: "2px",
        paddingBottom: "2px",
        borderBottomWidth: "1px",
        lineHeight: "16px",
      });
      page.box.rect = { ...page.box.rect, height: 23.5 * by };
      page.box.offsetHeight = 24;
      return page;
    }

    it.each([
      { boxSizing: "border-box", height: "23.5px", by: 1 },
      { boxSizing: "content-box", height: "17.5px", by: 1 },
      { boxSizing: "border-box", height: "23.5px", by: 1.2 },
      { boxSizing: "content-box", height: "17.5px", by: 1.2 },
    ])(
      "gives the handles of a $boxSizing field of 23.5 px, drawn $by times as large, their exact top and height",
      async ({ boxSizing, height, by }) => {
        vi.useFakeTimers();
        const { harness, box, press } = unevenField({ boxSizing, height }, by);
        drawLettersOfSize(box, [[0, 1, 2]], {
          below: 4.75 * by,
          height: 14 * by,
          pitch: ROW_HEIGHT,
        });

        const release = await pressSelection(harness, [0, 3], press);

        const handle = {
          y: expect.closeTo(100 + 3.75 * by, 5),
          height: expect.closeTo(16 * by, 5),
        };
        expect(selections(harness).at(-1)).toMatchObject({
          start: handle,
          end: handle,
        });
        release();
      },
    );

    it("gives the counted handles of a field of 23.5 px their exact height", async () => {
      vi.useFakeTimers();
      const { harness, press } = unevenField(
        { boxSizing: "border-box", height: "23.5px" },
        1,
      );

      const release = await pressSelection(harness, [0, 3], press);

      const handle = { height: expect.closeTo(16, 5) };
      expect(selections(harness).at(-1)).toMatchObject({
        start: handle,
        end: handle,
      });
      release();
    });

    it.each([
      {
        name: "holds a selected space that ends past the right edge at that edge",
        value: "ab cd",
        rightToLeft: false,
        selected: [0, 3],
        style: {},
        // The space ends 13 px past the edge.
        inner: { clientLeft: 2, clientWidth: 193 },
        drawing: [[...Array<null>(23).fill(null), 0, 1, 2]],
        expected: handles(204, 100, 215, 100),
        shown: true,
      },
      {
        name: "holds a selected space that ends past the left edge of a right-to-left box",
        value: "\u05d0\u05d1 \u05d2\u05d3",
        rightToLeft: true,
        selected: [0, 3],
        style: {},
        inner: { clientLeft: 13, clientWidth: 200 },
        drawing: [[2, 1, 0]],
        expected: handles(44, 100, 33, 100),
        shown: true,
      },
      {
        name: "leaves a selected space past the edge of a box that doesn't wrap",
        value: "ab cd",
        rightToLeft: false,
        selected: [0, 3],
        style: { whiteSpace: "pre" },
        inner: { clientLeft: 2, clientWidth: 193 },
        drawing: [[...Array<null>(23).fill(null), 0, 1, 2]],
        expected: handles(204, 100, 228, 100),
        shown: false,
      },
      {
        name: "leaves a letter that isn't a space past the edge",
        value: "abc",
        rightToLeft: false,
        selected: [0, 3],
        style: {},
        inner: { clientLeft: 2, clientWidth: 193 },
        drawing: [[...Array<null>(23).fill(null), 0, 1, 2]],
        expected: handles(204, 100, 228, 100),
        shown: false,
      },
      {
        name: "doesn't pull a selected break back to the edge from a line that ends past it",
        value: "ab\ncd",
        rightToLeft: false,
        selected: [0, 3],
        style: { whiteSpace: "pre" },
        inner: { clientLeft: 2, clientWidth: 200 },
        drawing: [
          [...Array<null>(25).fill(null), 0, 1],
          [3, 4],
        ],
        expected: handles(220, 100, 236, 100),
        shown: false,
      },
    ] as const)(
      "$name",
      async ({
        value,
        rightToLeft,
        selected,
        style,
        inner,
        drawing,
        expected,
        shown,
      }) => {
        vi.useFakeTimers();
        const { harness, box, press } = textBox(value, rightToLeft, selected);
        Object.assign(box.style, style);
        Object.assign(box, inner);
        drawLetters(box, drawing);

        const release = await pressSelection(harness, selected, press);

        expect(harness.readSelection()).toMatchObject(expected);
        expect(selections(harness).at(-1)).toEqual(
          shown ? expected : handles(expected.start.x, 100, 10_000, 100),
        );
        release();
      },
    );

    it("measures the place of a one-line field past borders of 1.5 px exactly", async () => {
      vi.useFakeTimers();
      const { harness, box, press } = textBox("abc", false, [0, 3]);
      box.localName = "input";
      Object.assign(box.style, {
        borderTopWidth: "1.5px",
        borderBottomWidth: "1.5px",
        borderLeftWidth: "1.5px",
        paddingLeft: "8px",
        paddingTop: "3.3px",
        paddingBottom: "9.7px",
        lineHeight: "16px",
        boxSizing: "border-box",
        height: "40.5px",
      });
      box.rect = { ...box.rect, height: 40.5 };
      // What Chrome rounds to whole pixels.
      Object.assign(box, {
        offsetHeight: 41,
        clientTop: 2,
        clientLeft: 2,
        clientHeight: 38,
      });

      const release = await pressSelection(harness, [0, 3], press);

      // The row is in the middle of the room inside borders and padding.
      const handle = {
        y: expect.closeTo(100 + 1.5 + 3.3 + (40.5 - 3 - 13 - 16) / 2, 5),
        height: expect.closeTo(16, 5),
      };
      expect(selections(harness).at(-1)).toMatchObject({
        start: { x: expect.closeTo(29.5, 5), ...handle },
        end: { x: expect.closeTo(53.5, 5), ...handle },
      });
      release();
    });

    it("keeps the computed handles when the browser's ranges throw", async () => {
      vi.useFakeTimers();
      const { harness, box, press } = textBox(
        "\u05d0\u05d1\u05d2",
        true,
        [0, 3],
      );
      Object.assign(box, {
        createValueRange: () => {
          throw new Error("InvalidStateError");
        },
      });

      const release = await pressSelection(harness, [0, 3], press);

      expect(selections(harness).at(-1)).toEqual(handles(30, 100, 54, 100));
      release();
    });
  });

  // Selected from "charlie", ending the upper row, to "delta", starting the lower.
  it.each([
    {
      name: "selects an unselected word of the upper row",
      press: { x: 36, y: 50 },
      expected: [0, 5],
    },
    {
      name: "selects an unselected word of the lower row",
      press: { x: 124, y: 70 },
      expected: [31, 35],
    },
    {
      name: "keeps the selection at a selected word of the upper row",
      press: { x: 140, y: 50 },
      expected: [12, 25],
    },
    {
      name: "keeps the selection at a selected word of the lower row",
      press: { x: 36, y: 70 },
      expected: [12, 25],
    },
  ])(
    "a long press on text selected over two rows $name",
    async ({ press, expected }) => {
      vi.useFakeTimers();
      const harness = new TouchGesturesVmHarness();
      const rows = ["alpha bravo charlie ", "delta echo golf"];
      harness.paragraphText.nodeValue = rows.join("");
      harness.drawnText = {
        offsetNode: harness.paragraphText,
        element: harness.paragraph,
        rows,
      };
      const release = await harness.ready();
      harness.setRangeSelection(12, 25);

      await dispatchTouch(harness.session, "touchStart", [{ id: 1, ...press }]);
      await vi.advanceTimersByTimeAsync(501);
      await dispatchTouch(harness.session, "touchEnd", []);

      const { anchorOffset, focusOffset } = harness.selectionEnds();
      expect([anchorOffset, focusOffset]).toEqual(expected);
      release();
    },
  );

  describe("a touch double tap's menu", () => {
    it("reports one editable menu and a selection, and both again after Clear selection", async () => {
      vi.useFakeTimers();
      const harness = new TouchGesturesVmHarness();
      const release = await harness.ready();
      harness.input.focus();
      const target = harness.input;
      const tap = async () => {
        await dispatchTouch(harness.session, "touchStart", [
          { id: 1, x: 84, y: 115 },
        ]);
        await dispatchTouch(harness.session, "touchEnd", []);
      };
      const doubleTap = async () => {
        await tap();
        harness.emitGuestEvent("mousedown", { target, detail: 1 });
        harness.input.setSelectionRange(6, 6, "forward");
        harness.emitGuestEvent("selectionchange", undefined);
        harness.emitGuestEvent("click", { target, detail: 1 });
        await tap();
        harness.emitGuestEvent("mousedown", { target, detail: 2 });
        harness.input.setSelectionRange(6, 10, "forward");
        harness.emitGuestEvent("selectionchange", undefined);
        harness.emitGuestEvent("contextmenu", { target });
        harness.emitGuestEvent("click", { target, detail: 2 });
        // Past the menu's own timer, and a selection report held for a frame.
        await vi.advanceTimersByTimeAsync(100);
      };
      const open = expect.objectContaining({ target: "editable" });
      const selected = {
        kind: "touchSelection",
        selection: expect.objectContaining({ editable: true }),
      };

      await doubleTap();
      expect(menuReports(harness)).toEqual([open]);
      expect(harness.gestureEvents).toContainEqual(selected);

      await harness.session.dispatch(ROOT_TARGET, {
        kind: "cdpTouchMenuAction",
        frameDocument: null,
        action: "clearSelection",
        text: null,
      });
      const afterClear = harness.gestureEvents.length;
      await doubleTap();

      expect(menuReports(harness)).toEqual([open, open]);
      expect(harness.gestureEvents.slice(afterClear)).toContainEqual(selected);
      release();
    });

    it.each([
      "a single tap",
      "a mouse's double click",
      "an untrusted click",
      "a cancelled click",
      "a cancelled second mousedown",
      "a cancelled contextmenu after the lift",
      "a selection the double tap didn't change",
      "no selection at all",
      "a new touch right after the click",
    ] as const)("reports no menu for %s", async (scenario) => {
      vi.useFakeTimers();
      const harness = new TouchGesturesVmHarness();
      const release = await harness.ready();
      harness.input.focus();
      if (scenario === "a selection the double tap didn't change") {
        harness.input.setSelectionRange(6, 10, "forward");
      }
      const target = harness.input;
      const pointerType =
        scenario === "a mouse's double click" ? "mouse" : "touch";
      const tap = async () => {
        await dispatchTouch(harness.session, "touchStart", [
          { id: 1, x: 84, y: 115 },
        ]);
        await dispatchTouch(harness.session, "touchEnd", []);
      };

      await tap();
      if (scenario !== "a single tap") {
        harness.emitGuestEvent("mousedown", { target, detail: 1 });
        if (scenario !== "a selection the double tap didn't change") {
          harness.input.setSelectionRange(6, 6, "forward");
          harness.emitGuestEvent("selectionchange", undefined);
        }
        harness.emitGuestEvent("click", { target, detail: 1, pointerType });
        await tap();
      }
      const detail = scenario === "a single tap" ? 1 : 2;
      const press = harness.emitGuestEvent("mousedown", { target, detail });
      if (scenario === "a cancelled second mousedown") press.preventDefault();
      if (
        scenario !== "a selection the double tap didn't change" &&
        scenario !== "no selection at all"
      ) {
        harness.input.setSelectionRange(6, 10, "forward");
        harness.emitGuestEvent("selectionchange", undefined);
      }
      const menu = harness.emitGuestEvent("contextmenu", { target });
      if (scenario === "a cancelled contextmenu after the lift") {
        menu.preventDefault();
      }
      const click = harness.emitGuestEvent("click", {
        target,
        detail,
        pointerType,
        isTrusted: scenario !== "an untrusted click",
      });
      if (scenario === "a cancelled click") click.preventDefault();
      if (scenario === "a new touch right after the click") {
        await dispatchTouch(harness.session, "touchStart", [
          { id: 1, x: 84, y: 115 },
        ]);
      }
      await vi.advanceTimersByTimeAsync(100);

      expect(menuReports(harness)).toEqual([]);
      release();
    });
  });
});

/** The frames of a case as elements, each in the window of the next one. */
function frameElements(
  frames: readonly FrameBoxCase[],
  viewport: object,
): FakeNode {
  let around: object = { frameElement: null, visualViewport: viewport };
  let element: FakeNode | null = null;
  for (const frame of frames.toReversed()) {
    element = new FakeNode();
    element.localName = "iframe";
    element.rect = frame.rect;
    element.offsetWidth = frame.offsetWidth;
    element.offsetHeight = frame.offsetHeight;
    element.clientLeft = frame.clientLeft;
    element.clientTop = frame.clientTop;
    element.clientWidth = frame.clientWidth;
    element.clientHeight = frame.clientHeight;
    element.style = {
      ...element.style,
      paddingLeft: `${frame.padding.left}px`,
      paddingTop: `${frame.padding.top}px`,
      paddingRight: `${frame.padding.right}px`,
      paddingBottom: `${frame.padding.bottom}px`,
    };
    element.ownerDocument = { defaultView: around };
    around = { frameElement: element };
  }
  if (element === null) throw new Error("A case needs a frame.");
  return element;
}

describe("how the page's script says an embed is shown", () => {
  it.each(FRAME_VIEW_CASES)(
    "answers for $name",
    async ({ frames, viewport, expected }) => {
      const harness = new TouchGesturesVmHarness();
      const release = await harness.ready();
      await dispatchTouch(harness.session, "touchStart", [
        { id: 1, x: 10, y: 10 },
      ]);
      await dispatchTouch(harness.session, "touchEnd", []);

      expect(harness.viewOfEmbed(frameElements(frames, viewport))).toEqual(
        expected,
      );
      release();
    },
  );
});

describe("the menu of a finger held in an embed", () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  /** Where the page shows the embed: at 100,200 of the tile, full size. */
  const SHOWN: FrameView = { x: 100, y: 200, scale: 1, zoom: 1, clip: null };
  const OWN: FrameView = { x: 0, y: 0, scale: 1, zoom: 1, clip: null };
  /** The finger's place in the tile, and in the embed's own px. */
  const FINGER = { id: 1, x: 140, y: 250 };
  const PRESSED = { x: 40, y: 50 };
  /** The worlds of the embed's document and of the one that shows it. */
  const EMBED_CONTEXT = 500;
  const OUTER_CONTEXT = 600;
  const SCOPE = { armEpoch: 1, viewportEpoch: 1 };

  type Process = "the page's own process" | "another process";

  interface Embed {
    /** How the document around it says it is shown. */
    shown: FrameView | null;
    /** What that document answers to whether a tap lands in it. */
    faces: boolean;
  }

  async function onEmbed(where: Process) {
    vi.useFakeTimers();
    const harness = new TouchGesturesVmHarness();
    const release = await harness.ready();
    await dispatchTouch(harness.session, "touchStart", [
      { id: 9, x: 10, y: 10 },
    ]);
    await dispatchTouch(harness.session, "touchEnd", []);
    harness.webContents.debugger.commands.length = 0;
    harness.gestureEvents.length = 0;
    const sessionId = where === "another process" ? "child" : undefined;
    const embed: Embed = { shown: SHOWN, faces: true };
    const answer = (value: unknown) => ({ result: { value } });
    const node = (objectId: string) => ({ result: { objectId } });
    harness.scripted = ({ method, params }) => {
      const objectId = params["objectId"];
      if (method === "Runtime.evaluate") {
        const contextId = params["contextId"];
        if (contextId !== EMBED_CONTEXT && contextId !== OUTER_CONTEXT)
          return undefined;
        const expression = String(params["expression"]);
        if (expression.includes("outermostElement()"))
          return contextId === EMBED_CONTEXT
            ? node("embed-root")
            : answer(null);
        if (expression.includes("embedView(")) return answer(embed.shown);
        if (expression.includes("facesEmbed(")) return answer(embed.faces);
        if (expression.includes("embeddedLinkPoint("))
          return answer({ ...PRESSED, view: OWN });
        return answer(null);
      }
      if (method === "DOM.describeNode")
        return {
          node: {
            frameId: objectId === "embed-root" ? "embed-frame" : "root",
          },
        };
      if (method === "DOM.getFrameOwner") return { backendNodeId: 11 };
      if (method === "DOM.resolveNode")
        return {
          object: {
            objectId:
              params["executionContextId"] === undefined
                ? "iframe"
                : "iframe-in-world",
          },
        };
      if (method === "Runtime.callFunctionOn")
        return objectId === "iframe"
          ? node("outer-root")
          : answer({ number: 1, view: embed.shown });
      if (method === "Page.createIsolatedWorld")
        return { executionContextId: OUTER_CONTEXT };
      return undefined;
    };

    const gestures = harness.session["touchGestures"];
    const plan = (
      previousContactCount: number,
      nextContactCount: number,
    ): DesktopTouchPlan => ({
      recipient: { kind: "top" },
      sessionId,
      numbers: new Map(),
      pageScale: 1,
      viewport: null,
      localPoints: null,
      under: null,
      rootFrameId: sessionId === undefined ? null : "embed-frame",
      outerFrames:
        sessionId === undefined
          ? []
          : [{ sessionId: undefined, ownerNodeId: 11, rootFrameId: null }],
      previousContactCount,
      nextContactCount,
      isPlain: false,
      isPaired: false,
      commit: () => undefined,
      rollback: () => undefined,
    });
    const step = async (
      type: TouchCommand["type"],
      points: Parameters<typeof touchCommand>[1],
      contacts: readonly [number, number],
    ): Promise<void> => {
      const command = touchCommand(type, points);
      gestures.touchArrived(command, null);
      await gestures.beforeTouchDispatch(command, plan(...contacts), null);
    };
    const tell = (payload: Record<string, unknown>): void => {
      harness.report(payload, EMBED_CONTEXT, sessionId);
    };
    /** The finger lands in the embed, whose script then raises its menu. */
    const hold = async (
      target: "text" | "link",
      at: { readonly x: number; readonly y: number },
    ): Promise<void> => {
      await step("touchStart", [FINGER], [0, 1]);
      tell({ type: "contact" });
      tell({
        type: "menu",
        id: 1,
        target,
        href: target === "link" ? "https://example.test/a" : null,
        linkText: target === "link" ? "A link" : null,
        src: null,
        rect: { x: 30, y: 40, width: 40, height: 20 },
        view: OWN,
        at,
      });
      await vi.advanceTimersByTimeAsync(0);
    };
    type Cut = {
      readonly start: boolean;
      readonly end: boolean;
      readonly moving: "start" | "end" | null;
    };
    const mark = async (cut: Cut | undefined): Promise<void> => {
      const caret = { y: 40, width: 0, height: 20 };
      tell({
        type: "selection",
        selection: {
          start: { x: 30, ...caret },
          end: { x: 70, ...caret },
          editable: false,
          view: OWN,
          ...(cut === undefined ? {} : { cut }),
        },
      });
      await vi.advanceTimersByTimeAsync(0);
    };
    const menus = (): (string | null)[] =>
      harness.gestureEvents.flatMap((event) =>
        event.kind === "touchContextMenu" ? [event.menu?.target ?? null] : [],
      );
    const lastMarked = () =>
      harness.gestureEvents.findLast(({ kind }) => kind === "touchSelection");
    /** The documents asked for `call`, as their session and context. */
    const askedIn = (call: string) =>
      harness.webContents.debugger.commands
        .filter(({ params }) => String(params["expression"]).includes(call))
        .map(({ sessionId: session, params }) => [
          session,
          params["contextId"],
        ]);
    return {
      harness,
      release,
      embed,
      gestures,
      step,
      hold,
      tell,
      mark,
      menus,
      lastMarked,
      askedIn,
    };
  }

  const SHOWN_MARK = {
    kind: "touchSelection",
    selection: {
      start: { x: 130, y: 240, width: 0, height: 20 },
      end: { x: 170, y: 240, width: 0, height: 20 },
      editable: false,
    },
  };

  it("keeps crossed and held ends visible, then puts cut ends beside the picture on release", async () => {
    const { harness, release, gestures, hold, mark, lastMarked } =
      await onEmbed("another process");
    await harness.session.setViewportDensityOverride({
      width: 320,
      height: 400,
      deviceScaleFactor: 1,
      scale: 1,
      boxScale: 1,
    });
    await hold("text", PRESSED);
    await mark(undefined);
    await gestures.moveHandle("end", "start", 170, 250, SCOPE);
    await mark({ start: true, end: true, moving: "start" });
    await vi.advanceTimersByTimeAsync(20);
    expect(lastMarked()).toEqual(SHOWN_MARK);

    await gestures.moveHandle("end", "end", 170, 250, SCOPE);
    await gestures.moveHandle("end", "start", 170, 250, SCOPE);
    await mark({ start: true, end: true, moving: "end" });
    await vi.advanceTimersByTimeAsync(20);
    expect(lastMarked()).toEqual({
      kind: "touchSelection",
      selection: {
        start: { x: 10_000, y: 240, width: 0, height: 20 },
        end: { x: 170, y: 240, width: 0, height: 20 },
        editable: false,
      },
    });

    await gestures.moveHandle("end", "end", 170, 250, SCOPE);
    await mark({ start: true, end: true, moving: null });
    await vi.advanceTimersByTimeAsync(20);
    expect(lastMarked()).toEqual({
      kind: "touchSelection",
      selection: {
        start: { x: -10_000, y: 240, width: 0, height: 20 },
        end: { x: 10_000, y: 240, width: 0, height: 20 },
        editable: false,
      },
    });
    release();
  });

  describe.each([false, true])("with the other end cut: %s", (peerCut) => {
    // Edge, distance, true position, held position, hidden after lift, side of a hidden peer.
    it.each([
      ["left", 0, 0, 60, 0, 60, false, -10_000],
      ["left", 1, -1, 60, 0, 60, false, -10_000],
      ["left", 2, -2, 60, 0, 60, true, -10_000],
      ["left", 400, -400, 60, 0, 60, true, -10_000],
      ["right", 0, 300, 60, 300, 60, false, 10_000],
      ["right", 1, 301, 60, 300, 60, false, 10_000],
      ["right", 2, 302, 60, 300, 60, true, 10_000],
      ["right", 400, 700, 60, 300, 60, true, 10_000],
      ["top", 0, 80, -19, 80, -19, false, -10_000],
      ["top", 1, 80, -20, 80, -19, false, -10_000],
      ["top", 2, 80, -21, 80, -19, true, -10_000],
      ["top", 400, 80, -419, 80, -19, true, -10_000],
      ["bottom", 0, 80, 200, 80, 200, false, -10_000],
      ["bottom", 1, 80, 201, 80, 200, false, -10_000],
      ["bottom", 2, 80, 202, 80, 200, true, -10_000],
      ["bottom", 400, 80, 600, 80, 200, true, -10_000],
    ] as const)(
      "keeps a drag at the %s edge %i px out, even after crossing",
      async (_edge, _distance, rawX, rawY, x, y, hidden, besideX) => {
        const view = {
          ...OWN,
          clip: { left: 0, top: 0, right: 300, bottom: 200 },
        };
        const {
          release,
          harness,
          hold,
          embed,
          mark,
          gestures,
          lastMarked,
          tell,
        } = await onEmbed("another process");
        await harness.session.setViewportDensityOverride({
          width: 390,
          height: 600,
          deviceScaleFactor: 1,
          scale: 1,
          boxScale: 1,
        });
        await hold("text", PRESSED);
        await mark(undefined);
        embed.shown = view;
        harness.report(
          { type: "frameMoved", frame: 1, view },
          OUTER_CONTEXT,
          undefined,
        );
        const size = { width: 0, height: 19 };
        const peer = { ...size, x: 40, y: peerCut ? -40 : 80 };
        const raw = { ...size, x: rawX, y: rawY };
        const clamped = { ...size, x, y };
        const report = (start: typeof peer, end: typeof peer) => ({
          kind: "touchSelection",
          selection: { start, end, editable: false },
        });
        const markEnds = async (moving: "start" | "end" | null) => {
          const start = moving === "start" ? raw : peer;
          const end = moving === "start" ? peer : raw;
          harness.gestureEvents.length = 0;
          tell({
            type: "selection",
            selection: {
              start,
              end,
              editable: false,
              view: OWN,
              ...(moving === null
                ? {}
                : { cut: { start: false, end: false, moving } }),
            },
          });
          await vi.advanceTimersByTimeAsync(20);
        };
        await gestures.moveHandle("end", "start", 170, 250, SCOPE);
        await markEnds("end");
        expect(lastMarked()).toEqual(
          report(peerCut ? { ...clamped, x: besideX } : peer, clamped),
        );

        await markEnds("start");
        expect(lastMarked()).toEqual(
          report(clamped, peerCut ? { ...peer, y: -19 } : peer),
        );

        await gestures.moveHandle("end", "end", 170, 250, SCOPE);
        await markEnds(null);
        const after = hidden
          ? peerCut
            ? report({ ...peer, x: -10_000 }, { ...raw, x: 10_000 })
            : report(peer, { ...peer, x: -10_000 })
          : report(peerCut ? { ...raw, x: besideX } : peer, raw);
        expect(lastMarked()).toEqual(after);
        release();
      },
    );
  });
  it("puts an end beside the picture when its embed frame cuts it off", async () => {
    const { harness, release, embed, hold, mark, lastMarked } =
      await onEmbed("another process");
    await harness.session.setViewportDensityOverride({
      width: 320,
      height: 400,
      deviceScaleFactor: 1,
      scale: 1,
      boxScale: 1,
    });
    embed.shown = {
      ...SHOWN,
      clip: { left: 135, top: 200, right: 320, bottom: 400 },
    };
    await hold("text", PRESSED);
    await mark(undefined);

    expect(lastMarked()).toEqual({
      kind: "touchSelection",
      selection: {
        start: { x: 10_000, y: 240, width: 0, height: 20 },
        end: { x: 170, y: 240, width: 0, height: 20 },
        editable: false,
      },
    });
    release();
  });

  type Sent = readonly [string, Record<string, unknown>, string | undefined];

  it.each<{
    readonly ending: string;
    readonly where: Process;
    readonly gone: Sent;
    readonly others: readonly Sent[];
  }>([
    {
      ending: "its context is destroyed",
      where: "another process",
      gone: [
        "Runtime.executionContextDestroyed",
        { executionContextId: EMBED_CONTEXT },
        "child",
      ],
      others: [
        [
          "Runtime.executionContextDestroyed",
          { executionContextId: 501 },
          "child",
        ],
        [
          "Runtime.executionContextDestroyed",
          { executionContextId: EMBED_CONTEXT },
          "other",
        ],
      ],
    },
    {
      ending: "its session's contexts are cleared",
      where: "another process",
      gone: ["Runtime.executionContextsCleared", {}, "child"],
      others: [["Runtime.executionContextsCleared", {}, "other"]],
    },
    {
      ending: "its session is detached",
      where: "another process",
      gone: ["Target.detachedFromTarget", { sessionId: "child" }, undefined],
      others: [
        ["Target.detachedFromTarget", { sessionId: "other" }, undefined],
      ],
    },
    {
      ending: "its context is destroyed",
      where: "the page's own process",
      gone: [
        "Runtime.executionContextDestroyed",
        { executionContextId: EMBED_CONTEXT },
        undefined,
      ],
      others: [
        [
          "Runtime.executionContextDestroyed",
          { executionContextId: 501 },
          undefined,
        ],
      ],
    },
  ])(
    "takes the menu and handles back when $ending, in $where",
    async ({ where, gone, others }) => {
      const { harness, release, hold, mark, menus, lastMarked } =
        await onEmbed(where);
      await hold("text", PRESSED);
      await mark(undefined);
      expect(menus()).toEqual(["text"]);
      expect(lastMarked()).toEqual(SHOWN_MARK);

      for (const other of others)
        harness.webContents.debugger.emitMessage(...other);
      await vi.advanceTimersByTimeAsync(0);
      expect(menus()).toEqual(["text"]);
      expect(lastMarked()).toEqual(SHOWN_MARK);

      harness.webContents.debugger.emitMessage(...gone);
      await vi.advanceTimersByTimeAsync(0);
      expect(menus()).toEqual(["text", null]);
      expect(lastMarked()).toEqual({ kind: "touchSelection", selection: null });
      release();
    },
  );

  const world = { frameId: "root", worldName: "traycerTouchGesture" };

  it.each<{
    readonly where: Process;
    readonly asked: readonly Sent[];
  }>([
    {
      where: "the page's own process",
      asked: [
        ["DOM.describeNode", { objectId: "embed-root" }, undefined],
        ["DOM.getFrameOwner", { frameId: "embed-frame" }, undefined],
        ["DOM.resolveNode", { backendNodeId: 11 }, undefined],
        ["DOM.describeNode", { objectId: "outer-root" }, undefined],
        ["Page.createIsolatedWorld", world, undefined],
        [
          "DOM.resolveNode",
          { backendNodeId: 11, executionContextId: OUTER_CONTEXT },
          undefined,
        ],
      ],
    },
    {
      where: "another process",
      asked: [
        ["DOM.describeNode", { objectId: "embed-root" }, "child"],
        ["DOM.resolveNode", { backendNodeId: 11 }, undefined],
        ["DOM.describeNode", { objectId: "outer-root" }, undefined],
        ["Page.createIsolatedWorld", world, undefined],
        [
          "DOM.resolveNode",
          { backendNodeId: 11, executionContextId: OUTER_CONTEXT },
          undefined,
        ],
      ],
    },
  ])(
    "finds the embed by its document's frame and shows the menu there, in $where",
    async ({ where, asked }) => {
      const { harness, release, hold } = await onEmbed(where);
      const from = harness.webContents.debugger.commands.length;
      await hold("text", PRESSED);

      expect(
        harness.webContents.debugger.commands
          .slice(from)
          .filter(({ method }) =>
            /^(DOM\.|Page\.createIsolatedWorld)/.test(method),
          )
          .map(({ method, params, sessionId }) => [method, params, sessionId]),
      ).toEqual(asked);
      expect(
        harness.gestureEvents.find(({ kind }) => kind === "touchContextMenu"),
      ).toMatchObject({
        menu: { rect: { x: 130, y: 240, width: 40, height: 20 } },
      });
      release();
    },
  );

  type StepFn = (
    type: TouchCommand["type"],
    points: Parameters<typeof touchCommand>[1],
    contacts: readonly [number, number],
  ) => Promise<void>;

  it.each<{
    readonly meanwhile: string;
    readonly run: (rig: { readonly step: StepFn }) => Promise<void>;
    readonly shown: readonly string[];
  }>([
    {
      meanwhile: "the finger has lifted",
      run: ({ step }) => step("touchEnd", [], [1, 0]),
      shown: ["text"],
    },
    {
      meanwhile: "another finger has landed",
      run: async ({ step }) => {
        await step("touchEnd", [], [1, 0]);
        await step("touchStart", [{ ...FINGER, id: 2 }], [0, 1]);
      },
      shown: [],
    },
    {
      meanwhile: "the finger has moved 12 px",
      run: ({ step }) =>
        step("touchMove", [{ ...FINGER, x: FINGER.x + 12 }], [1, 1]),
      shown: ["text"],
    },
    {
      meanwhile: "the finger has moved 13 px",
      run: ({ step }) =>
        step("touchMove", [{ ...FINGER, x: FINGER.x + 13 }], [1, 1]),
      shown: [],
    },
    {
      meanwhile: "1000 ms have passed",
      run: async () => {
        await vi.advanceTimersByTimeAsync(1_000);
      },
      shown: ["text"],
    },
    {
      meanwhile: "1001 ms have passed",
      run: async () => {
        await vi.advanceTimersByTimeAsync(1_001);
      },
      shown: [],
    },
  ])(
    "shows a menu that waited for the embed's place, or not, once $meanwhile",
    async ({ run, shown }) => {
      const rig = await onEmbed("another process");
      const place = rig.harness.holdAnswer(
        ({ method }) => method === "Page.createIsolatedWorld",
      );
      await rig.hold("text", PRESSED);
      await place.reached;
      expect(rig.menus()).toEqual([]);

      await run(rig);
      place.release();
      await vi.advanceTimersByTimeAsync(0);

      expect(rig.menus()).toEqual(shown);
      rig.release();
    },
  );

  it.each([
    { place: "24 px from the finger", x: 64, view: SHOWN, shown: ["text"] },
    { place: "25 px from the finger", x: 65, view: SHOWN, shown: [] },
    { place: "that nothing tells", x: 40, view: null, shown: [] },
  ])(
    "shows the menu of a place $place only if it is under the finger",
    async ({ x, view, shown }) => {
      const { release, embed, hold, menus } = await onEmbed("another process");
      embed.shown = view;
      await hold("text", { x, y: PRESSED.y });

      expect(menus()).toEqual(shown);
      release();
    },
  );

  it("has the embed's page give up a dropped handle, not the tab's", async () => {
    const { release, gestures, hold, mark, askedIn } =
      await onEmbed("another process");
    await hold("text", PRESSED);
    await mark(undefined);
    await gestures.moveHandle("end", "start", 170, 250, SCOPE);
    expect(askedIn('?.moveHandle("end", "start"')).toEqual([
      ["child", EMBED_CONTEXT],
    ]);

    gestures.dropHandleDrag();
    await vi.advanceTimersByTimeAsync(0);

    expect(askedIn("?.dropHandle(")).toEqual([["child", EMBED_CONTEXT]]);
    release();
  });

  interface Opened {
    readonly harness: TouchGesturesVmHarness;
    readonly gestures: BrowserDebugSession["touchGestures"];
  }

  async function pressOpen(faces: boolean, stillValid: () => boolean) {
    const rig = await onEmbed("another process");
    const { harness, embed, gestures, hold } = rig;
    embed.faces = faces;
    await hold("link", PRESSED);
    vi.spyOn(harness.session["frameRoutes"], "pageOf").mockReturnValue(
      "embed-page",
    );
    const sent = vi.spyOn(harness.session["touchFrames"], "sendTapStep");
    const opened = gestures.menuAction("openLink", null, stillValid);
    await vi.advanceTimersByTimeAsync(2_000);
    await opened;
    return { ...rig, sent };
  }

  it("taps a link in an embed on that embed's own page", async () => {
    const { release, sent, askedIn } = await pressOpen(true, () => true);

    expect(askedIn("?.facesEmbed(1, 140, 250, 1)")).toEqual([
      [undefined, OUTER_CONTEXT],
    ]);
    expect(
      sent.mock.calls.map(([params, sessionId, page]) => [
        params["type"],
        sessionId,
        page,
      ]),
    ).toEqual([
      ["touchStart", "child", "embed-page"],
      ["touchEnd", "child", "embed-page"],
    ]);
    release();
  });

  it("taps nothing when the embed is covered where its link is, and ends the guards", async () => {
    const { release, sent, askedIn } = await pressOpen(false, () => true);

    expect(sent).not.toHaveBeenCalled();
    expect(askedIn("?.dropOpenGuard(1)")).toEqual([
      [undefined, OUTER_CONTEXT],
      ["child", EMBED_CONTEXT],
    ]);
    release();
  });

  it.each<{
    readonly ending: string;
    readonly end: (rig: Opened, invalidate: () => void) => void;
  }>([
    {
      ending: "the embed goes to another page",
      end: ({ harness }) => {
        harness.webContents.debugger.emitMessage(
          "Runtime.executionContextDestroyed",
          { executionContextId: EMBED_CONTEXT },
          "child",
        );
      },
    },
    {
      ending: "the gestures are reset",
      end: ({ gestures }) => {
        gestures.reset();
      },
    },
    {
      ending: "Open is no longer valid when it aims again",
      end: ({ harness }, invalidate) => {
        invalidate();
        harness.report(
          { type: "openMissed", id: 1, around: true },
          OUTER_CONTEXT,
          undefined,
        );
      },
    },
  ])(
    "ends the guards around the embed, with no new finger, once $ending",
    async ({ end }) => {
      let valid = true;
      const rig = await pressOpen(true, () => valid);
      rig.harness.webContents.debugger.commands.length = 0;

      end(rig, () => {
        valid = false;
      });
      await vi.advanceTimersByTimeAsync(0);

      expect(rig.askedIn("?.dropOpenGuard(1)")).toEqual([
        [undefined, OUTER_CONTEXT],
        ["child", EMBED_CONTEXT],
      ]);
      rig.release();
    },
  );
});

describe("the guards Open leaves around a link in an embed of the page's own site", () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  interface Aimed {
    readonly clickLink: () => { readonly defaultPrevented: boolean };
    readonly leaveEmbed: () => void;
  }

  /** A link's menu in the embed, and "Open" aimed at it: every page is guarded. */
  async function aimedAtEmbeddedLink() {
    vi.useFakeTimers();
    const outer = new TouchGesturesVmHarness();
    const inner = new TouchGesturesVmHarness();
    inner.embed = { contextId: 77, left: 0, top: 0 };
    const releaseOuter = await outer.ready();
    const releaseInner = await inner.ready();
    // The first finger brings the script into each page.
    for (const { session } of [outer, inner]) {
      await dispatchTouch(session, "touchStart", [{ id: 9, x: 10, y: 10 }]);
      await dispatchTouch(session, "touchEnd", []);
    }
    inner.frameIn(outer);
    const onLink = {
      target: inner.link,
      path: [inner.link, inner.body, inner.html],
    };
    inner.emitGuestEvent("touchstart", { ...onLink, touchCount: 1 });
    inner.emitGuestEvent("contextmenu", onLink);
    await vi.advanceTimersByTimeAsync(0);
    inner.emitGuestEvent("touchend", { touchCount: 0 });
    expect(inner.embeddedLinkPoint(1)).not.toBeNull();
    const told = vi.spyOn(outer.webContents.debugger, "emitMessage");
    return {
      clickLink: () => inner.emitGuestEvent("click", onLink),
      leaveEmbed: () => inner.emitGuestEvent("pagehide", undefined),
      /** A person's tap on the page around: whether it lost its click. */
      clickAround: () =>
        outer.emitGuestEvent("click", { target: outer.paragraph })
          .defaultPrevented,
      told,
      release: () => {
        releaseInner();
        releaseOuter();
      },
    };
  }

  const MISSED_AROUND = [
    "Runtime.bindingCalled",
    expect.objectContaining({
      payload: JSON.stringify({ type: "openMissed", id: 1, around: true }),
    }),
    undefined,
  ] as const;

  it("takes a click on the page around until one of them is ended", async () => {
    const { clickAround, told, release } = await aimedAtEmbeddedLink();

    expect(clickAround()).toBe(true);
    expect(told).toHaveBeenCalledWith(...MISSED_AROUND);
    release();
  });

  it.each<{
    readonly ending: string;
    readonly end: (rig: Aimed) => void;
  }>([
    {
      ending: "the tap lands on the link",
      end: ({ clickLink }) => {
        expect(clickLink().defaultPrevented).toBe(false);
      },
    },
    {
      ending: "the embed's page is left",
      end: ({ leaveEmbed }) => {
        leaveEmbed();
      },
    },
  ])(
    "leaves the next click on the page around alone once $ending",
    async ({ end }) => {
      const rig = await aimedAtEmbeddedLink();
      end(rig);

      expect(rig.clickAround()).toBe(false);
      expect(rig.told).not.toHaveBeenCalledWith(...MISSED_AROUND);
      rig.release();
    },
  );
});

describe("two fingers from a host that sends both in one step", () => {
  function dispatchTouch(
    session: BrowserDebugSession,
    type: "touchStart" | "touchMove" | "touchEnd" | "touchCancel",
    touchPoints: ReadonlyArray<{
      readonly id: number;
      readonly x: number;
      readonly y: number;
    }>,
    timestamp: number | null,
    sendsFingerPairs: boolean,
  ) {
    const command: Parameters<BrowserDebugSession["touchArrived"]>[0] = {
      kind: "cdpDispatchTouchEvent",
      type,
      touchPoints: [...touchPoints],
      modifiers: null,
      timestamp,
      frameDocument: null,
    };
    session.touchArrived(command, sendsFingerPairs);
    return session.dispatch(ROOT_TARGET, command);
  }

  async function landPair(
    session: BrowserDebugSession,
    sendsFingerPairs: boolean,
    secondAt: number,
  ): Promise<void> {
    await dispatchTouch(
      session,
      "touchStart",
      [{ id: 1, x: 100, y: 400 }],
      secondAt - 0.03125,
      sendsFingerPairs,
    );
    await dispatchTouch(
      session,
      "touchStart",
      [
        { id: 1, x: 100, y: 400 },
        { id: 2, x: 180, y: 400 },
      ],
      secondAt,
      sendsFingerPairs,
    );
  }

  function touchMoveCommands(
    harness: TouchGesturesVmHarness,
  ): ReadonlyArray<Record<string, unknown>> {
    return harness
      .touchEventsSent()
      .filter((cmd) => cmd.params["type"] === "touchMove")
      .map((cmd) => cmd.params);
  }

  it("splits a 60 px paired two-finger step into three even parts and timestamps ending at the step's own", async () => {
    const harness = new TouchGesturesVmHarness();
    const release = await harness.ready();
    await landPair(harness.session, true, 1);
    harness.webContents.debugger.commands.length = 0;

    await expect(
      dispatchTouch(
        harness.session,
        "touchMove",
        [
          { id: 1, x: 136, y: 352 },
          { id: 2, x: 216, y: 352 },
        ],
        1.09375,
        true,
      ),
    ).resolves.toEqual({ kind: "cdpDispatchTouchEvent", ok: true });

    // x is held to 18 px, then comes back bit by bit: the way leans only a little.
    expect(harness.touchEventsSent().map((cmd) => cmd.params)).toEqual([
      {
        type: "touchMove",
        touchPoints: [
          { id: 0, x: 100, y: 384 },
          { id: 1, x: 180, y: 384 },
        ],
        timestamp: 1.03125,
      },
      {
        type: "touchMove",
        touchPoints: [
          { id: 0, x: 100, y: 368 },
          { id: 1, x: 180, y: 368 },
        ],
        timestamp: 1.0625,
      },
      {
        type: "touchMove",
        touchPoints: [
          { id: 0, x: 114, y: 352 },
          { id: 1, x: 194, y: 352 },
        ],
        timestamp: 1.09375,
      },
    ]);
    release();
  });

  it("cuts a short paired step that comes 125 ms after the last one into parts 31.25 ms apart", async () => {
    const harness = new TouchGesturesVmHarness();
    const release = await harness.ready();
    await landPair(harness.session, true, 1);
    harness.webContents.debugger.commands.length = 0;

    await expect(
      dispatchTouch(
        harness.session,
        "touchMove",
        [
          { id: 1, x: 100, y: 380 },
          { id: 2, x: 180, y: 380 },
        ],
        1.125,
        true,
      ),
    ).resolves.toEqual({ kind: "cdpDispatchTouchEvent", ok: true });

    expect(harness.touchEventsSent().map((cmd) => cmd.params)).toEqual(
      [1, 2, 3, 4].map((part) => ({
        type: "touchMove",
        touchPoints: [
          { id: 0, x: 100, y: 400 - 5 * part },
          { id: 1, x: 180, y: 400 - 5 * part },
        ],
        timestamp: 1 + 0.03125 * part,
      })),
    );
    release();
  });

  it("sends one command for the same 60 px step from an older host", async () => {
    const harness = new TouchGesturesVmHarness();
    const release = await harness.ready();
    await landPair(harness.session, false, 1);
    harness.webContents.debugger.commands.length = 0;

    await expect(
      dispatchTouch(
        harness.session,
        "touchMove",
        [
          { id: 1, x: 136, y: 352 },
          { id: 2, x: 216, y: 352 },
        ],
        1.09375,
        false,
      ),
    ).resolves.toEqual({ kind: "cdpDispatchTouchEvent", ok: true });

    expect(harness.touchEventsSent().map((cmd) => cmd.params)).toEqual([
      {
        type: "touchMove",
        touchPoints: [
          { id: 0, x: 136, y: 352 },
          { id: 1, x: 216, y: 352 },
        ],
        timestamp: 1.09375,
      },
    ]);
    release();
  });

  it.each([
    { atLanding: true, later: false, moves: 3 },
    { atLanding: false, later: true, moves: 1 },
  ])(
    "takes $atLanding from the landing itself when a later touch says $later while the landing waits for the page",
    async ({ atLanding, later, moves }) => {
      const harness = new TouchGesturesVmHarness();
      const release = await harness.ready();
      const move: Parameters<BrowserDebugSession["touchArrived"]>[0] = {
        kind: "cdpDispatchTouchEvent",
        type: "touchMove",
        touchPoints: [
          { id: 1, x: 100, y: 340 },
          { id: 2, x: 180, y: 340 },
        ],
        modifiers: null,
        timestamp: 1.09375,
        frameDocument: null,
      };

      const first = { id: 1, x: 100, y: 400 };
      await dispatchTouch(
        harness.session,
        "touchStart",
        [first],
        0.96875,
        atLanding,
      );
      const landed = dispatchTouch(
        harness.session,
        "touchStart",
        [first, { id: 2, x: 180, y: 400 }],
        1,
        atLanding,
      );
      harness.session.touchArrived(move, later);
      await landed;
      harness.webContents.debugger.commands.length = 0;
      await harness.session.dispatch(ROOT_TARGET, move);

      expect(touchMoveCommands(harness)).toHaveLength(moves);
      release();
    },
  );

  it.each([
    { atLanding: false, atMove: true, firstMoves: 1, nextMoves: 3 },
    { atLanding: true, atMove: false, firstMoves: 3, nextMoves: 1 },
  ])(
    "keeps $atLanding from the landing when the answer flips to $atMove before the move, and takes $atMove on the next gesture",
    async ({ atLanding, atMove, firstMoves, nextMoves }) => {
      const harness = new TouchGesturesVmHarness();
      const release = await harness.ready();

      await landPair(harness.session, atLanding, 1);
      harness.webContents.debugger.commands.length = 0;
      await dispatchTouch(
        harness.session,
        "touchMove",
        [
          { id: 1, x: 100, y: 340 },
          { id: 2, x: 180, y: 340 },
        ],
        1.09375,
        atMove,
      );
      const duringGesture = touchMoveCommands(harness).length;
      await dispatchTouch(harness.session, "touchEnd", [], 1.125, atMove);

      await landPair(harness.session, atMove, 2);
      harness.webContents.debugger.commands.length = 0;
      await dispatchTouch(
        harness.session,
        "touchMove",
        [
          { id: 1, x: 100, y: 340 },
          { id: 2, x: 180, y: 340 },
        ],
        2.09375,
        atMove,
      );
      const onNextGesture = touchMoveCommands(harness).length;

      expect([duringGesture, onNextGesture]).toEqual([firstMoves, nextMoves]);
      release();
    },
  );

  it("starts the next step's parts from the places and time before a step whose command Chromium refused", async () => {
    const harness = new TouchGesturesVmHarness();
    const release = await harness.ready();
    await landPair(harness.session, true, 1);

    let failSecondPart = true;
    harness.webContents.debugger.onSendCommand = (command) => {
      if (
        !failSecondPart ||
        command.method !== "Input.dispatchTouchEvent" ||
        command.params["type"] !== "touchMove"
      ) {
        return;
      }
      const points = command.params["touchPoints"];
      const first = Array.isArray(points) ? points[0] : undefined;
      if (isRecord(first) && first["y"] === 360) {
        failSecondPart = false;
        throw new Error("Invalid parameters");
      }
    };

    await expect(
      dispatchTouch(
        harness.session,
        "touchMove",
        [
          { id: 1, x: 100, y: 340 },
          { id: 2, x: 180, y: 340 },
        ],
        1.09375,
        true,
      ),
    ).resolves.toMatchObject({ kind: "cdpDispatchTouchEvent", ok: false });

    harness.webContents.debugger.onSendCommand = null;
    harness.webContents.debugger.commands.length = 0;

    await expect(
      dispatchTouch(
        harness.session,
        "touchMove",
        [
          { id: 1, x: 100, y: 328 },
          { id: 2, x: 180, y: 328 },
        ],
        1.1875,
        true,
      ),
    ).resolves.toEqual({ kind: "cdpDispatchTouchEvent", ok: true });

    // Six parts, as 187.5 ms passed since the landing.
    expect(harness.touchEventsSent().map((cmd) => cmd.params)).toEqual(
      [1, 2, 3, 4, 5, 6].map((part) => ({
        type: "touchMove",
        touchPoints: [
          { id: 0, x: 100, y: 400 - 12 * part },
          { id: 1, x: 180, y: 400 - 12 * part },
        ],
        timestamp: 1 + 0.03125 * part,
      })),
    );
    release();
  });

  it.each([
    {
      interruption: "a touchCancel",
      interrupt: async (harness: TouchGesturesVmHarness) => {
        await dispatchTouch(
          harness.session,
          "touchMove",
          [
            { id: 1, x: 100, y: 340 },
            { id: 2, x: 180, y: 340 },
          ],
          1.09375,
          true,
        );
        expect(touchMoveCommands(harness)).toHaveLength(3);
        await dispatchTouch(harness.session, "touchCancel", [], 1.125, true);
      },
    },
    {
      interruption: "a page load in the middle of the gesture",
      interrupt: async (harness: TouchGesturesVmHarness) => {
        const held = harness.holdAnswer(
          ({ method, params }) =>
            method === "Input.dispatchTouchEvent" &&
            params["type"] === "touchMove",
        );
        const moving = dispatchTouch(
          harness.session,
          "touchMove",
          [
            { id: 1, x: 100, y: 340 },
            { id: 2, x: 180, y: 340 },
          ],
          1.09375,
          true,
        );
        await held.reached;
        commitNavigation(harness);
        await expect(moving).resolves.toMatchObject({ ok: false });
        held.release();
      },
    },
    {
      interruption: "the phone giving the tab back in the middle of it",
      interrupt: async (harness: TouchGesturesVmHarness) => {
        await dispatchTouch(
          harness.session,
          "touchMove",
          [
            { id: 1, x: 100, y: 340 },
            { id: 2, x: 180, y: 340 },
          ],
          1.09375,
          true,
        );
        expect(touchMoveCommands(harness)).toHaveLength(3);
        await harness.session.resetTouchViewport();
        await harness.session.setTouchEmulation(true);
      },
    },
  ])(
    "sends one command per step on the next gesture from an older host after $interruption",
    async ({ interrupt }) => {
      const harness = new TouchGesturesVmHarness();
      const release = await harness.ready();
      await landPair(harness.session, true, 1);
      harness.webContents.debugger.commands.length = 0;

      await interrupt(harness);

      await dispatchTouch(
        harness.session,
        "touchStart",
        [
          { id: 3, x: 100, y: 400 },
          { id: 4, x: 180, y: 400 },
        ],
        2,
        false,
      );
      harness.webContents.debugger.commands.length = 0;
      await dispatchTouch(
        harness.session,
        "touchMove",
        [
          { id: 3, x: 100, y: 340 },
          { id: 4, x: 180, y: 340 },
        ],
        2.09375,
        false,
      );
      await dispatchTouch(
        harness.session,
        "touchMove",
        [
          { id: 3, x: 100, y: 280 },
          { id: 4, x: 180, y: 280 },
        ],
        2.1875,
        false,
      );

      expect(touchMoveCommands(harness)).toHaveLength(2);
      release();
    },
  );

  it("sends one command when one of the two fingers lifts and the other goes on 60 px in one step", async () => {
    const harness = new TouchGesturesVmHarness();
    const release = await harness.ready();
    await landPair(harness.session, true, 1);
    harness.webContents.debugger.commands.length = 0;
    await dispatchTouch(
      harness.session,
      "touchMove",
      [
        { id: 1, x: 100, y: 340 },
        { id: 2, x: 180, y: 340 },
      ],
      1.09375,
      true,
    );
    expect(touchMoveCommands(harness)).toHaveLength(3);

    await dispatchTouch(
      harness.session,
      "touchEnd",
      [{ id: 2, x: 180, y: 340 }],
      1.125,
      true,
    );
    harness.webContents.debugger.commands.length = 0;

    await expect(
      dispatchTouch(
        harness.session,
        "touchMove",
        [{ id: 1, x: 100, y: 280 }],
        1.21875,
        true,
      ),
    ).resolves.toEqual({ kind: "cdpDispatchTouchEvent", ok: true });

    expect(harness.touchEventsSent().map((cmd) => cmd.params)).toEqual([
      {
        type: "touchMove",
        touchPoints: [{ id: 0, x: 100, y: 280 }],
        timestamp: 1.21875,
      },
    ]);
    release();
  });
});
