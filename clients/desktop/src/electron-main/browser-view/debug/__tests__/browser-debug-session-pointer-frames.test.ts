import { describe, expect, it, vi } from "vitest";
import type { MouseInputEvent } from "electron";
import type {
  BrowserCdpCommand,
  BrowserCdpTarget,
} from "@traycer/protocol/host/browser/contracts";
import { NATIVE_POINTER_DOCUMENT_CHANGED_MESSAGE } from "@traycer/protocol/host/browser/cdp-contracts";
import {
  GUEST_EMBED_ANSWER_CHANNEL,
  GUEST_EMBED_QUESTION_CHANNEL,
  type GuestEmbedQuestion,
} from "../../../../ipc-contracts/guest-embed-channel";
import { BrowserDebugSession } from "../browser-debug-session";
import type { DesktopTouchPoint } from "../desktop-touch-frames";
import {
  FakeWebContents,
  type RecordedCommand,
} from "./browser-debug-session-test-support";

const ROOT_TARGET: BrowserCdpTarget = { kind: "root" };

interface Rect {
  readonly left: number;
  readonly top: number;
  readonly width: number;
  readonly height: number;
}

interface AffineTransform {
  readonly scaleX: number;
  readonly scaleY: number;
  readonly rotateRad: number;
}

interface FrameNode {
  readonly kind: "iframe";
  readonly backendNodeId: number;
  readonly frameId: string;
  readonly borderBox: Rect;
  readonly inset: number;
  readonly transform: AffineTransform | null;
  readonly pointerEventsNone: boolean;
  readonly shadowHosted: boolean;
}

interface ElementNode {
  readonly kind: "element";
  readonly backendNodeId: number;
  readonly rect: Rect;
  readonly pointerEventsNone: boolean;
}

type SceneNode = FrameNode | ElementNode;

interface DocumentScene {
  readonly frameId: string;
  readonly parentFrameId: string | null;
  readonly outOfProcess: boolean;
  scrollX: number;
  scrollY: number;
  scale: number;
  nodes: SceneNode[];
}

interface Point {
  readonly x: number;
  readonly y: number;
}

function transformPoint(
  origin: Point,
  local: Point,
  transform: AffineTransform | null,
): Point {
  if (transform === null) {
    return { x: origin.x + local.x, y: origin.y + local.y };
  }
  const sx = local.x * transform.scaleX;
  const sy = local.y * transform.scaleY;
  const cos = Math.cos(transform.rotateRad);
  const sin = Math.sin(transform.rotateRad);
  return {
    x: origin.x + sx * cos - sy * sin,
    y: origin.y + sx * sin + sy * cos,
  };
}

function boxQuad(
  origin: Point,
  offsetX: number,
  offsetY: number,
  width: number,
  height: number,
  transform: AffineTransform | null,
): readonly number[] {
  const tl = transformPoint(origin, { x: offsetX, y: offsetY }, transform);
  const tr = transformPoint(
    origin,
    { x: offsetX + width, y: offsetY },
    transform,
  );
  const br = transformPoint(
    origin,
    { x: offsetX + width, y: offsetY + height },
    transform,
  );
  const bl = transformPoint(
    origin,
    { x: offsetX, y: offsetY + height },
    transform,
  );
  return [tl.x, tl.y, tr.x, tr.y, br.x, br.y, bl.x, bl.y];
}

function pointInQuad(quad: readonly number[], x: number, y: number): boolean {
  const ax = quad[2] - quad[0];
  const ay = quad[3] - quad[1];
  const bx = quad[6] - quad[0];
  const by = quad[7] - quad[1];
  const det = ax * by - ay * bx;
  if (det === 0) return false;
  const dx = x - quad[0];
  const dy = y - quad[1];
  const u = (dx * by - dy * bx) / det;
  const v = (ax * dy - ay * dx) / det;
  return u >= 0 && u < 1 && v >= 0 && v < 1;
}

/**
 * Frame-tree-driven debugger double for `BrowserDebugSession`: serves layout
 * metrics, hit-testing, box models, and child target attachments from live
 * document scenes so pointer routing is exercised at the real CDP dispatch seam.
 */
class FrameTreeHarness {
  readonly webContents = new FakeWebContents();
  readonly session: BrowserDebugSession;
  readonly documents = new Map<string, DocumentScene>();
  readonly sessionByFrameId = new Map<string, string>();
  readonly frameIdBySessionId = new Map<string, string>();
  private nextSessionSeq = 0;
  private failNextDispatchSession: string | null = null;
  private failNextMouseDispatchOnce = false;
  private failBoxModel = false;
  private failLayoutMetrics = false;
  private failNextLayoutMetricsOnce = false;
  private onBeforeHitTest: (() => void) | null = null;
  private hitTestGate: Promise<void> | null = null;
  private onNextHoverMove: (() => Promise<void>) | null = null;
  /** Whether the tab is on its way to another document. */
  private isPageChanging = false;
  /** What the guest's preload was asked. */
  readonly asked: GuestEmbedQuestion[] = [];
  private unanswered: {
    readonly matches: (command: RecordedCommand) => boolean;
    readonly reached: () => void;
  } | null = null;
  /** How far the view of the tab's page has moved, as under a pinch zoom. */
  viewOffset: Point = { x: 0, y: 0 };

  constructor(scenes: readonly DocumentScene[]) {
    for (const scene of scenes) {
      this.documents.set(scene.frameId, scene);
    }
    this.session = new BrowserDebugSession({
      webContents: this.webContents,
      onDetached: () => undefined,
      interceptFileChooser: () => false,
      isPageChanging: () => this.isPageChanging,
    });
    const fakeDebugger = this.webContents.debugger;
    fakeDebugger.sendCommand = (
      method: string,
      params: Record<string, unknown>,
      sessionId: string | undefined,
    ) => this.handleSendCommand(method, params, sessionId);
  }

  async ready(): Promise<() => void> {
    const lease = this.session.acquire();
    await lease.ready();
    return () => lease.release();
  }

  /**
   * Gives the tab a page of another process, and has its preload say whether
   * one is under a point.
   */
  embedAnotherProcess(): void {
    Object.defineProperty(this.webContents, "mainFrame", {
      value: {
        processId: 1,
        isDestroyed: () => false,
        frames: [{ processId: 2, frames: [], isDestroyed: () => false }],
        framesInSubtree: [
          { processId: 1, isDestroyed: () => false },
          { processId: 2, isDestroyed: () => false },
        ],
        send: (channel: string, question: GuestEmbedQuestion): void => {
          if (channel !== GUEST_EMBED_QUESTION_CHANNEL)
            throw new Error(`unexpected message ${channel}`);
          this.asked.push(question);
          this.webContents.emit("ipc-message", {}, GUEST_EMBED_ANSWER_CHANNEL, {
            id: question.id,
            isEmbed: this.isEmbeddedPageAt(question),
            place: null,
          });
        },
      },
    });
  }

  private isEmbeddedPageAt({ x, y }: Point): boolean {
    return this.documentForSession(undefined).nodes.some(
      (node) =>
        node.kind === "iframe" &&
        this.documents.get(node.frameId)?.outOfProcess === true &&
        x >= node.borderBox.left &&
        x < node.borderBox.left + node.borderBox.width &&
        y >= node.borderBox.top &&
        y < node.borderBox.top + node.borderBox.height,
    );
  }

  startNavigation(): void {
    this.isPageChanging = true;
    this.session.notifyTouchNavigationStarted();
  }

  commitNavigation(): void {
    this.isPageChanging = false;
    this.session.notifyTouchNavigationStarted();
    this.session.notifyDocumentCommitted();
  }

  /** A load ends with the old document still there, as after a 204. */
  stopNavigation(): void {
    this.isPageChanging = false;
    this.session.notifyTouchNavigationSettled();
  }

  /**
   * Never answers the next command that matches, as a page that is gone does
   * not; resolves once that command is sent.
   */
  leaveUnanswered(
    matches: (command: RecordedCommand) => boolean,
  ): Promise<void> {
    return new Promise((reached) => {
      this.unanswered = { matches, reached };
    });
  }

  setBeforeHitTest(callback: (() => void) | null): void {
    this.onBeforeHitTest = callback;
  }

  setFailBoxModel(fail: boolean): void {
    this.failBoxModel = fail;
  }

  setFailLayoutMetrics(fail: boolean): void {
    this.failLayoutMetrics = fail;
  }

  /** Fails the next layout read, and answers those after it. */
  failNextLayoutMetrics(): void {
    this.failNextLayoutMetricsOnce = true;
  }

  deferNextHitTest(): () => void {
    let release!: () => void;
    this.hitTestGate = new Promise<void>((resolve) => {
      release = resolve;
    });
    return () => {
      this.hitTestGate = null;
      release();
    };
  }

  setOnNextHoverMove(handler: (() => Promise<void>) | null): void {
    this.onNextHoverMove = handler;
  }

  failNextDispatchAndDetach(frameId: string): void {
    const sid = this.sessionByFrameId.get(frameId);
    if (sid === undefined)
      throw new Error(`No session attached for ${frameId}`);
    this.failNextDispatchSession = sid;
  }

  hasPendingFailNextDispatch(): boolean {
    return this.failNextDispatchSession !== null;
  }

  failNextMouseDispatchTransient(): void {
    this.failNextMouseDispatchOnce = true;
  }

  removeFrame(frameId: string, parentFrameId: string): void {
    const parent = this.documents.get(parentFrameId);
    if (parent !== undefined) {
      parent.nodes = parent.nodes.filter(
        (node) => !(node.kind === "iframe" && node.frameId === frameId),
      );
    }
    this.documents.delete(frameId);
    const parentSession = this.sessionByFrameId.get(parentFrameId);
    this.webContents.debugger.emitMessage(
      "Page.frameDetached",
      { frameId },
      parentSession,
    );
    const childSession = this.sessionByFrameId.get(frameId);
    if (childSession !== undefined) {
      this.sessionByFrameId.delete(frameId);
      this.frameIdBySessionId.delete(childSession);
    }
  }

  swapFrameProcess(
    oldFrameId: string,
    replacement: DocumentScene,
    parentFrameId: string,
  ): void {
    const oldSession = this.sessionByFrameId.get(oldFrameId);
    const parent = this.documents.get(parentFrameId);
    if (parent !== undefined) {
      parent.nodes = parent.nodes.map((node) =>
        node.kind === "iframe" && node.frameId === oldFrameId
          ? { ...node, frameId: replacement.frameId }
          : node,
      );
    }
    this.documents.delete(oldFrameId);
    this.documents.set(replacement.frameId, replacement);
    if (oldSession !== undefined) {
      this.sessionByFrameId.delete(oldFrameId);
      this.frameIdBySessionId.delete(oldSession);
      this.webContents.debugger.emitMessage(
        "Target.detachedFromTarget",
        { sessionId: oldSession, targetId: oldFrameId },
        undefined,
      );
    }
  }

  navigateFrameSameOrigin(frameId: string, parentFrameId: string): void {
    const childSession = this.sessionByFrameId.get(frameId);
    this.webContents.debugger.emitMessage(
      "Page.frameNavigated",
      {
        frame: {
          id: frameId,
          parentId: parentFrameId,
          url: "https://frame.test/next",
        },
      },
      childSession,
    );
  }

  dispatchedMouseCommands(): readonly RecordedCommand[] {
    return this.webContents.debugger.commands.filter(
      (command) => command.method === "Input.dispatchMouseEvent",
    );
  }

  /** An embedded page's own view does not move. */
  private viewOffsetFor(sessionId: string | undefined): Point {
    return sessionId === undefined ? this.viewOffset : { x: 0, y: 0 };
  }

  private documentForSession(sessionId: string | undefined): DocumentScene {
    if (sessionId === undefined) {
      const root = [...this.documents.values()].find(
        (doc) => doc.parentFrameId === null,
      );
      if (root === undefined) throw new Error("Missing root document");
      return root;
    }
    const frameId = this.frameIdBySessionId.get(sessionId);
    if (frameId === undefined) {
      throw new Error(`Session ${sessionId} is detached`);
    }
    const doc = this.documents.get(frameId);
    if (doc === undefined) {
      throw new Error(`Document ${frameId} is gone`);
    }
    return doc;
  }

  private handleSendCommand(
    method: string,
    params: Record<string, unknown>,
    sessionId: string | undefined,
  ): Promise<unknown> {
    const command: RecordedCommand = { method, params, sessionId };
    this.webContents.debugger.commands.push(command);
    this.webContents.debugger.onSendCommand?.(command);

    if (this.unanswered?.matches(command) === true) {
      this.unanswered.reached();
      this.unanswered = null;
      return new Promise(() => undefined);
    }

    if (
      method === "Input.dispatchMouseEvent" &&
      sessionId !== undefined &&
      this.failNextDispatchSession === sessionId
    ) {
      this.failNextDispatchSession = null;
      const frameId = this.frameIdBySessionId.get(sessionId);
      if (frameId !== undefined) {
        this.sessionByFrameId.delete(frameId);
        this.frameIdBySessionId.delete(sessionId);
        this.documents.delete(frameId);
      }
      this.webContents.debugger.emitMessage(
        "Target.detachedFromTarget",
        { sessionId, targetId: frameId ?? "unknown" },
        undefined,
      );
      return Promise.reject(new Error("Target closed"));
    }

    if (
      method === "Input.dispatchMouseEvent" &&
      this.failNextMouseDispatchOnce
    ) {
      this.failNextMouseDispatchOnce = false;
      return Promise.reject(new Error("Transient mouse dispatch failure"));
    }

    if (method === "Input.dispatchMouseEvent") {
      if (sessionId !== undefined && !this.frameIdBySessionId.has(sessionId)) {
        return Promise.reject(new Error(`Session ${sessionId} is detached`));
      }
      if (params["type"] === "mouseMoved" && this.onNextHoverMove !== null) {
        const handler = this.onNextHoverMove;
        this.onNextHoverMove = null;
        return handler().then(() => ({}));
      }
      return Promise.resolve({});
    }

    if (method === "Page.getFrameTree") {
      const doc = this.documentForSession(sessionId);
      const childFrames = [...this.documents.values()]
        .filter(
          (child) => child.parentFrameId === doc.frameId && !child.outOfProcess,
        )
        .map((child) => ({
          frame: {
            id: child.frameId,
            parentId: child.parentFrameId,
            url: `https://example.test/${child.frameId}`,
            name: "",
          },
        }));
      return Promise.resolve({
        frameTree: {
          frame: {
            id: doc.frameId,
            url: `https://example.test/${doc.frameId}`,
            name: "",
          },
          childFrames,
        },
      });
    }

    if (method === "Target.getTargets") {
      const targetInfos = [...this.documents.values()]
        .filter((doc) => doc.outOfProcess)
        .map((doc) => ({
          targetId: doc.frameId,
          type: "iframe",
          url: `https://frame.test/${doc.frameId}`,
        }));
      return Promise.resolve({ targetInfos });
    }

    if (method === "Target.attachToTarget") {
      const targetId = String(params["targetId"] ?? "");
      const doc = this.documents.get(targetId);
      if (doc === undefined || !doc.outOfProcess) {
        return Promise.reject(new Error(`No iframe target ${targetId}`));
      }
      this.nextSessionSeq += 1;
      const newSessionId = `session-${targetId}-${this.nextSessionSeq}`;
      this.sessionByFrameId.set(targetId, newSessionId);
      this.frameIdBySessionId.set(newSessionId, targetId);
      return Promise.resolve({ sessionId: newSessionId });
    }

    if (method === "Target.detachFromTarget") {
      const sid = String(params["sessionId"] ?? "");
      const frameId = this.frameIdBySessionId.get(sid);
      if (frameId !== undefined) {
        this.frameIdBySessionId.delete(sid);
        if (this.sessionByFrameId.get(frameId) === sid) {
          this.sessionByFrameId.delete(frameId);
        }
      }
      return Promise.resolve({});
    }

    if (method === "Page.getLayoutMetrics") {
      if (this.failLayoutMetrics || this.failNextLayoutMetricsOnce) {
        this.failNextLayoutMetricsOnce = false;
        return Promise.reject(
          new Error("Transient layout metrics read failure"),
        );
      }
      const doc = this.documentForSession(sessionId);
      const offset = this.viewOffsetFor(sessionId);
      return Promise.resolve({
        cssVisualViewport: {
          pageX: doc.scrollX + offset.x,
          pageY: doc.scrollY + offset.y,
          offsetX: offset.x,
          offsetY: offset.y,
          scale: doc.scale,
        },
      });
    }

    if (method === "DOM.getNodeForLocation") {
      const gate = this.hitTestGate;
      if (gate !== null) {
        return gate.then(() => this.resolveHitTest(params, sessionId));
      }
      return this.resolveHitTest(params, sessionId);
    }

    if (method === "DOM.describeNode") {
      const doc = this.documentForSession(sessionId);
      const backendNodeId = Number(params["backendNodeId"]);
      const node = doc.nodes.find(
        (entry) => entry.backendNodeId === backendNodeId,
      );
      if (node === undefined) {
        return Promise.reject(new Error(`No node ${backendNodeId}`));
      }
      if (node.kind === "iframe") {
        return Promise.resolve({
          node: { nodeName: "IFRAME", frameId: node.frameId },
        });
      }
      return Promise.resolve({ node: { nodeName: "DIV" } });
    }

    if (method === "DOM.getBoxModel") {
      if (this.failBoxModel) {
        return Promise.reject(new Error("Could not compute box model."));
      }
      const doc = this.documentForSession(sessionId);
      const backendNodeId = Number(params["backendNodeId"]);
      const node = doc.nodes.find(
        (entry) => entry.backendNodeId === backendNodeId,
      );
      if (node === undefined || node.kind !== "iframe") {
        return Promise.reject(new Error(`No box model for ${backendNodeId}`));
      }
      // Chromium reports a box where the view shows it.
      const offset = this.viewOffsetFor(sessionId);
      const origin = {
        x: node.borderBox.left - doc.scrollX - offset.x,
        y: node.borderBox.top - doc.scrollY - offset.y,
      };
      const border = boxQuad(
        origin,
        0,
        0,
        node.borderBox.width,
        node.borderBox.height,
        node.transform,
      );
      const content = boxQuad(
        origin,
        node.inset,
        node.inset,
        node.borderBox.width - node.inset * 2,
        node.borderBox.height - node.inset * 2,
        node.transform,
      );
      return Promise.resolve({
        model: {
          border,
          content,
          width: node.borderBox.width,
          height: node.borderBox.height,
        },
      });
    }

    return Promise.resolve({});
  }

  private resolveHitTest(
    params: Record<string, unknown>,
    sessionId: string | undefined,
  ): Promise<unknown> {
    this.onBeforeHitTest?.();
    const doc = this.documentForSession(sessionId);
    const docX = Number(params["x"]);
    const docY = Number(params["y"]);
    const includeShadow = params["includeUserAgentShadowDOM"] === true;
    const viewX = docX - doc.scrollX;
    const viewY = docY - doc.scrollY;
    // Paint order: last node in `nodes` is drawn on top.
    for (let i = doc.nodes.length - 1; i >= 0; i -= 1) {
      const node = doc.nodes[i];
      if (node === undefined || node.pointerEventsNone) continue;
      if (node.kind === "iframe") {
        if (node.shadowHosted && !includeShadow) continue;
        const borderQuad = boxQuad(
          {
            x: node.borderBox.left - doc.scrollX,
            y: node.borderBox.top - doc.scrollY,
          },
          0,
          0,
          node.borderBox.width,
          node.borderBox.height,
          node.transform,
        );
        if (pointInQuad(borderQuad, viewX, viewY)) {
          return Promise.resolve({
            backendNodeId: node.backendNodeId,
            frameId: doc.frameId,
          });
        }
      } else {
        const left = node.rect.left - doc.scrollX;
        const top = node.rect.top - doc.scrollY;
        if (
          viewX >= left &&
          viewX < left + node.rect.width &&
          viewY >= top &&
          viewY < top + node.rect.height
        ) {
          return Promise.resolve({
            backendNodeId: node.backendNodeId,
            frameId: doc.frameId,
          });
        }
      }
    }
    return Promise.reject(new Error("No node found at given location"));
  }
}

function pointerCommand(
  type: "mouseMoved" | "mousePressed" | "mouseReleased" | "mouseWheel",
  x: number,
  y: number,
  extra: {
    readonly button: "none" | "left" | "right" | "middle";
    readonly buttons: number;
    readonly clickCount: number | null;
    readonly deltaX: number | null;
    readonly deltaY: number | null;
  },
): BrowserCdpCommand {
  return {
    kind: "cdpDispatchPointerEvent",
    type,
    x,
    y,
    button: extra.button,
    buttons: extra.buttons,
    modifiers: 0,
    clickCount: extra.clickCount,
    deltaX: extra.deltaX,
    deltaY: extra.deltaY,
    frameDocument: null,
  };
}

function mouseCommand(
  type: "mouseMoved" | "mousePressed" | "mouseReleased" | "mouseWheel",
  x: number,
  y: number,
): BrowserCdpCommand {
  return {
    kind: "cdpDispatchMouseEvent",
    type,
    x,
    y,
    button: type === "mouseMoved" || type === "mouseWheel" ? "none" : "left",
    clickCount: type === "mouseMoved" || type === "mouseWheel" ? null : 1,
    deltaX: type === "mouseWheel" ? 0 : null,
    deltaY: type === "mouseWheel" ? 120 : null,
  };
}

function simpleCrossOriginHarness(): FrameTreeHarness {
  return new FrameTreeHarness([
    {
      frameId: "root",
      parentFrameId: null,
      outOfProcess: false,
      scrollX: 0,
      scrollY: 0,
      scale: 1,
      nodes: [
        {
          kind: "element",
          backendNodeId: 10,
          rect: { left: 0, top: 0, width: 800, height: 600 },
          pointerEventsNone: false,
        },
        {
          kind: "iframe",
          backendNodeId: 20,
          frameId: "oopif-a",
          borderBox: { left: 40, top: 200, width: 340, height: 200 },
          inset: 0,
          transform: null,
          pointerEventsNone: false,
          shadowHosted: false,
        },
      ],
    },
    {
      frameId: "oopif-a",
      parentFrameId: "root",
      outOfProcess: true,
      scrollX: 0,
      scrollY: 0,
      scale: 1,
      nodes: [
        {
          kind: "element",
          backendNodeId: 101,
          rect: { left: 0, top: 0, width: 340, height: 200 },
          pointerEventsNone: false,
        },
      ],
    },
  ]);
}

describe("BrowserDebugSession OOPIF pointer routing", () => {
  it("routes remote pointer and agent mouse press/move/release into a cross-origin iframe at local coordinates", async () => {
    const harness = simpleCrossOriginHarness();
    const releaseLease = await harness.ready();

    const move = await harness.session.dispatch(
      ROOT_TARGET,
      pointerCommand("mouseMoved", 210, 250, {
        button: "none",
        buttons: 0,
        clickCount: null,
        deltaX: null,
        deltaY: null,
      }),
    );
    const press = await harness.session.dispatch(
      ROOT_TARGET,
      pointerCommand("mousePressed", 210, 250, {
        button: "left",
        buttons: 1,
        clickCount: 1,
        deltaX: null,
        deltaY: null,
      }),
    );
    const release = await harness.session.dispatch(
      ROOT_TARGET,
      pointerCommand("mouseReleased", 210, 250, {
        button: "left",
        buttons: 0,
        clickCount: 1,
        deltaX: null,
        deltaY: null,
      }),
    );
    const agentPress = await harness.session.dispatch(
      ROOT_TARGET,
      mouseCommand("mousePressed", 100, 260),
    );
    const agentRelease = await harness.session.dispatch(
      ROOT_TARGET,
      mouseCommand("mouseReleased", 100, 260),
    );

    expect(move).toEqual({ kind: "cdpDispatchPointerEvent", ok: true });
    expect(press).toEqual({ kind: "cdpDispatchPointerEvent", ok: true });
    expect(release).toEqual({ kind: "cdpDispatchPointerEvent", ok: true });
    expect(agentPress).toEqual({ kind: "cdpDispatchMouseEvent", ok: true });
    expect(agentRelease).toEqual({ kind: "cdpDispatchMouseEvent", ok: true });

    const oopifSession = harness.sessionByFrameId.get("oopif-a");
    expect(oopifSession).toBeTruthy();

    expect(
      harness.dispatchedMouseCommands().map((cmd) => ({
        sessionId: cmd.sessionId,
        type: cmd.params["type"],
        x: Math.round(Number(cmd.params["x"]) * 1000) / 1000,
        y: Math.round(Number(cmd.params["y"]) * 1000) / 1000,
      })),
    ).toEqual([
      // Root hover move before entering the OOPIF.
      { sessionId: undefined, type: "mouseMoved", x: 210, y: 250 },
      { sessionId: oopifSession, type: "mouseMoved", x: 170, y: 50 },
      { sessionId: oopifSession, type: "mousePressed", x: 170, y: 50 },
      { sessionId: oopifSession, type: "mouseReleased", x: 170, y: 50 },
      { sessionId: oopifSession, type: "mousePressed", x: 60, y: 60 },
      { sessionId: oopifSession, type: "mouseReleased", x: 60, y: 60 },
    ]);

    releaseLease();
  });

  it("routes through nested OOPIFs, shadow-hosted iframes, scrolled parents, and CSS transforms", async () => {
    const angle = (4 * Math.PI) / 180;
    const scale = 0.75;
    // Target point (170, 50) inside a scaled+rotated iframe at (420, 200).
    const transformedPoint = transformPoint(
      { x: 420, y: 200 },
      { x: 170, y: 50 },
      { scaleX: scale, scaleY: scale, rotateRad: angle },
    );

    const harness = new FrameTreeHarness([
      {
        frameId: "root",
        parentFrameId: null,
        outOfProcess: false,
        scrollX: 0,
        scrollY: 1000,
        scale: 1,
        nodes: [
          {
            kind: "iframe",
            backendNodeId: 21,
            frameId: "mid",
            borderBox: { left: 40, top: 1200, width: 340, height: 280 },
            inset: 0,
            transform: null,
            pointerEventsNone: false,
            shadowHosted: true,
          },
          {
            kind: "iframe",
            backendNodeId: 22,
            frameId: "xform",
            borderBox: { left: 420, top: 1200, width: 340, height: 200 },
            inset: 0,
            transform: { scaleX: scale, scaleY: scale, rotateRad: angle },
            pointerEventsNone: false,
            shadowHosted: false,
          },
        ],
      },
      {
        frameId: "mid",
        parentFrameId: "root",
        outOfProcess: true,
        scrollX: 0,
        scrollY: 50,
        scale: 1,
        nodes: [
          {
            kind: "iframe",
            backendNodeId: 31,
            frameId: "inner",
            borderBox: { left: 60, top: 110, width: 260, height: 160 },
            inset: 0,
            transform: null,
            pointerEventsNone: false,
            shadowHosted: false,
          },
        ],
      },
      {
        frameId: "inner",
        parentFrameId: "mid",
        outOfProcess: true,
        scrollX: 0,
        scrollY: 400,
        scale: 1,
        nodes: [
          {
            kind: "element",
            backendNodeId: 41,
            rect: { left: 0, top: 400, width: 260, height: 160 },
            pointerEventsNone: false,
          },
        ],
      },
      {
        frameId: "xform",
        parentFrameId: "root",
        outOfProcess: true,
        scrollX: 0,
        scrollY: 0,
        scale: 1,
        nodes: [
          {
            kind: "element",
            backendNodeId: 51,
            rect: { left: 0, top: 0, width: 340, height: 200 },
            pointerEventsNone: false,
          },
        ],
      },
    ]);
    const releaseLease = await harness.ready();

    // First hit the transformed iframe on top at (transformedPoint).
    await harness.session.dispatch(
      ROOT_TARGET,
      mouseCommand("mousePressed", transformedPoint.x, transformedPoint.y),
    );
    await harness.session.dispatch(
      ROOT_TARGET,
      mouseCommand("mouseReleased", transformedPoint.x, transformedPoint.y),
    );

    // Now hit a point only covered by the scrolled, shadow-hosted nested OOPIF:
    // viewport (230, 360) -> doc (230, 1360) -> mid local (190, 160) -> mid doc (190, 210)
    // -> inner border top in mid viewport is 110 - 50 = 60 -> inner local (130, 100).
    await harness.session.dispatch(
      ROOT_TARGET,
      mouseCommand("mousePressed", 230, 360),
    );
    await harness.session.dispatch(
      ROOT_TARGET,
      mouseCommand("mouseReleased", 230, 360),
    );

    const xformSession = harness.sessionByFrameId.get("xform");
    const innerSession = harness.sessionByFrameId.get("inner");
    expect(xformSession).toBeTruthy();
    expect(innerSession).toBeTruthy();

    const dispatched = harness.dispatchedMouseCommands();
    expect(dispatched[0]?.sessionId).toBe(xformSession);
    expect(Number(dispatched[0]?.params["x"])).toBeCloseTo(170, 5);
    expect(Number(dispatched[0]?.params["y"])).toBeCloseTo(50, 5);
    expect(dispatched[2]?.sessionId).toBe(innerSession);
    expect(dispatched[2]?.params["x"]).toBe(130);
    expect(dispatched[2]?.params["y"]).toBe(100);

    releaseLease();
  });

  it("matches native hit testing for overlays, pointer-events:none, borders, and same-process children", async () => {
    const harness = new FrameTreeHarness([
      {
        frameId: "root",
        parentFrameId: null,
        outOfProcess: false,
        scrollX: 0,
        scrollY: 0,
        scale: 1,
        nodes: [
          {
            kind: "element",
            backendNodeId: 10,
            rect: { left: 0, top: 0, width: 800, height: 600 },
            pointerEventsNone: false,
          },
          {
            kind: "iframe",
            backendNodeId: 20,
            frameId: "bordered",
            borderBox: { left: 40, top: 200, width: 376, height: 236 },
            inset: 18,
            transform: null,
            pointerEventsNone: false,
            shadowHosted: false,
          },
          {
            kind: "element",
            backendNodeId: 21,
            rect: { left: 40, top: 200, width: 170, height: 60 },
            pointerEventsNone: false,
          },
          {
            kind: "iframe",
            backendNodeId: 22,
            frameId: "penone",
            borderBox: { left: 450, top: 200, width: 200, height: 150 },
            inset: 0,
            transform: null,
            pointerEventsNone: true,
            shadowHosted: false,
          },
          {
            kind: "iframe",
            backendNodeId: 23,
            frameId: "inproc-root",
            borderBox: { left: 40, top: 460, width: 200, height: 100 },
            inset: 0,
            transform: null,
            pointerEventsNone: false,
            shadowHosted: false,
          },
        ],
      },
      {
        frameId: "bordered",
        parentFrameId: "root",
        outOfProcess: true,
        scrollX: 0,
        scrollY: 0,
        scale: 1,
        nodes: [
          {
            kind: "iframe",
            backendNodeId: 30,
            frameId: "inproc-in-oopif",
            borderBox: { left: 10, top: 10, width: 100, height: 80 },
            inset: 0,
            transform: null,
            pointerEventsNone: false,
            shadowHosted: false,
          },
        ],
      },
      {
        frameId: "inproc-in-oopif",
        parentFrameId: "bordered",
        outOfProcess: false,
        scrollX: 0,
        scrollY: 0,
        scale: 1,
        nodes: [],
      },
      {
        frameId: "penone",
        parentFrameId: "root",
        outOfProcess: true,
        scrollX: 0,
        scrollY: 0,
        scale: 1,
        nodes: [],
      },
      {
        frameId: "inproc-root",
        parentFrameId: "root",
        outOfProcess: false,
        scrollX: 0,
        scrollY: 0,
        scale: 1,
        nodes: [],
      },
    ]);
    const releaseLease = await harness.ready();

    // 1. Parent overlay over the top-left of `bordered`: stays on root.
    await harness.session.dispatch(
      ROOT_TARGET,
      mouseCommand("mousePressed", 100, 230),
    );
    await harness.session.dispatch(
      ROOT_TARGET,
      mouseCommand("mouseReleased", 100, 230),
    );
    // 2. Border/padding area of `bordered` (45, 290 is inside borderBox [40..416] but left of content [58..398]): stays on root.
    await harness.session.dispatch(
      ROOT_TARGET,
      mouseCommand("mousePressed", 45, 290),
    );
    await harness.session.dispatch(
      ROOT_TARGET,
      mouseCommand("mouseReleased", 45, 290),
    );
    // 3. `pointer-events: none` iframe: stays on root.
    await harness.session.dispatch(
      ROOT_TARGET,
      mouseCommand("mousePressed", 500, 250),
    );
    await harness.session.dispatch(
      ROOT_TARGET,
      mouseCommand("mouseReleased", 500, 250),
    );
    // 4. Same-process iframe under root: stays on root.
    await harness.session.dispatch(
      ROOT_TARGET,
      mouseCommand("mousePressed", 100, 500),
    );
    await harness.session.dispatch(
      ROOT_TARGET,
      mouseCommand("mouseReleased", 100, 500),
    );

    // None of the four above should attach any OOPIF session.
    expect(harness.sessionByFrameId.size).toBe(0);

    // 5. Inside `bordered`'s content box AND over its same-process child `inproc-in-oopif`:
    // viewport (108, 288) -> content box starts at (58, 218) -> `bordered` local (50, 70),
    // which stays on `bordered`'s session (not shifted into `inproc-in-oopif`).
    await harness.session.dispatch(
      ROOT_TARGET,
      mouseCommand("mousePressed", 108, 288),
    );
    await harness.session.dispatch(
      ROOT_TARGET,
      mouseCommand("mouseReleased", 108, 288),
    );

    const borderedSession = harness.sessionByFrameId.get("bordered");
    expect(borderedSession).toBeTruthy();

    const dispatched = harness.dispatchedMouseCommands().map((cmd) => ({
      sessionId: cmd.sessionId,
      type: cmd.params["type"],
      x: cmd.params["x"],
      y: cmd.params["y"],
    }));
    expect(dispatched).toEqual([
      { sessionId: undefined, type: "mousePressed", x: 100, y: 230 },
      { sessionId: undefined, type: "mouseReleased", x: 100, y: 230 },
      { sessionId: undefined, type: "mousePressed", x: 45, y: 290 },
      { sessionId: undefined, type: "mouseReleased", x: 45, y: 290 },
      { sessionId: undefined, type: "mousePressed", x: 500, y: 250 },
      { sessionId: undefined, type: "mouseReleased", x: 500, y: 250 },
      { sessionId: undefined, type: "mousePressed", x: 100, y: 500 },
      { sessionId: undefined, type: "mouseReleased", x: 100, y: 500 },
      { sessionId: borderedSession, type: "mousePressed", x: 50, y: 70 },
      { sessionId: borderedSession, type: "mouseReleased", x: 50, y: 70 },
    ]);

    releaseLease();
  });

  it("keeps the press owner across drag moves and release, then sends hover leave on the next unpressed move", async () => {
    const harness = simpleCrossOriginHarness();
    const releaseLease = await harness.ready();

    // Press inside the OOPIF, drag outside to the parent at (140, 70), and release there.
    await harness.session.dispatch(
      ROOT_TARGET,
      mouseCommand("mousePressed", 210, 250),
    );
    await harness.session.dispatch(
      ROOT_TARGET,
      mouseCommand("mouseMoved", 140, 70),
    );
    await harness.session.dispatch(
      ROOT_TARGET,
      mouseCommand("mouseReleased", 140, 70),
    );
    // First unpressed move after release tells the OOPIF the pointer left it, then moves on root.
    await harness.session.dispatch(
      ROOT_TARGET,
      mouseCommand("mouseMoved", 145, 75),
    );

    const oopifSession = harness.sessionByFrameId.get("oopif-a");
    expect(oopifSession).toBeTruthy();

    expect(
      harness.dispatchedMouseCommands().map((cmd) => ({
        sessionId: cmd.sessionId,
        type: cmd.params["type"],
        x: Math.round(Number(cmd.params["x"]) * 1000) / 1000,
        y: Math.round(Number(cmd.params["y"]) * 1000) / 1000,
      })),
    ).toEqual([
      { sessionId: oopifSession, type: "mousePressed", x: 170, y: 50 },
      { sessionId: oopifSession, type: "mouseMoved", x: 100, y: -130 },
      { sessionId: oopifSession, type: "mouseReleased", x: 100, y: -130 },
      { sessionId: oopifSession, type: "mouseMoved", x: 105, y: -125 },
      { sessionId: undefined, type: "mouseMoved", x: 145, y: 75 },
    ]);

    releaseLease();
  });

  it("releases once on the root and resolves the next press fresh when the frame is removed mid-press", async () => {
    const harness = simpleCrossOriginHarness();
    const releaseLease = await harness.ready();

    await harness.session.dispatch(
      ROOT_TARGET,
      mouseCommand("mousePressed", 210, 250),
    );
    const oopifSession = harness.sessionByFrameId.get("oopif-a");
    expect(oopifSession).toBeTruthy();

    harness.removeFrame("oopif-a", "root");

    const release = await harness.session.dispatch(
      ROOT_TARGET,
      mouseCommand("mouseReleased", 210, 250),
    );
    expect(release).toEqual({ kind: "cdpDispatchMouseEvent", ok: true });

    await harness.session.dispatch(
      ROOT_TARGET,
      mouseCommand("mousePressed", 210, 250),
    );
    await harness.session.dispatch(
      ROOT_TARGET,
      mouseCommand("mouseReleased", 210, 250),
    );

    expect(
      harness.dispatchedMouseCommands().map((cmd) => ({
        sessionId: cmd.sessionId,
        type: cmd.params["type"],
        x: Math.round(Number(cmd.params["x"]) * 1000) / 1000,
        y: Math.round(Number(cmd.params["y"]) * 1000) / 1000,
      })),
    ).toEqual([
      { sessionId: oopifSession, type: "mousePressed", x: 170, y: 50 },
      { sessionId: undefined, type: "mouseReleased", x: 210, y: 250 },
      { sessionId: undefined, type: "mousePressed", x: 210, y: 250 },
      { sessionId: undefined, type: "mouseReleased", x: 210, y: 250 },
    ]);

    releaseLease();
  });

  it("releases once on the root (never into a replacement frame) when the frame swaps process mid-press", async () => {
    const harness = simpleCrossOriginHarness();
    const releaseLease = await harness.ready();

    await harness.session.dispatch(
      ROOT_TARGET,
      mouseCommand("mousePressed", 210, 250),
    );
    const firstSession = harness.sessionByFrameId.get("oopif-a");
    expect(firstSession).toBeTruthy();

    harness.swapFrameProcess(
      "oopif-a",
      {
        frameId: "oopif-b",
        parentFrameId: "root",
        outOfProcess: true,
        scrollX: 0,
        scrollY: 0,
        scale: 1,
        nodes: [
          {
            kind: "element",
            backendNodeId: 201,
            rect: { left: 0, top: 0, width: 340, height: 200 },
            pointerEventsNone: false,
          },
        ],
      },
      "root",
    );

    const release = await harness.session.dispatch(
      ROOT_TARGET,
      mouseCommand("mouseReleased", 210, 250),
    );
    expect(release).toEqual({ kind: "cdpDispatchMouseEvent", ok: true });

    // Next press resolves fresh into the replacement frame.
    await harness.session.dispatch(
      ROOT_TARGET,
      mouseCommand("mousePressed", 210, 250),
    );
    await harness.session.dispatch(
      ROOT_TARGET,
      mouseCommand("mouseReleased", 210, 250),
    );

    const secondSession = harness.sessionByFrameId.get("oopif-b");
    expect(secondSession).toBeTruthy();
    expect(secondSession).not.toBe(firstSession);

    expect(
      harness.dispatchedMouseCommands().map((cmd) => ({
        sessionId: cmd.sessionId,
        type: cmd.params["type"],
        x: Math.round(Number(cmd.params["x"]) * 1000) / 1000,
        y: Math.round(Number(cmd.params["y"]) * 1000) / 1000,
      })),
    ).toEqual([
      { sessionId: firstSession, type: "mousePressed", x: 170, y: 50 },
      { sessionId: undefined, type: "mouseReleased", x: 210, y: 250 },
      { sessionId: secondSession, type: "mousePressed", x: 170, y: 50 },
      { sessionId: secondSession, type: "mouseReleased", x: 170, y: 50 },
    ]);

    releaseLease();
  });

  it("releases once on the root when the frame navigates same-origin mid-press or detaches in flight", async () => {
    const harness = simpleCrossOriginHarness();
    const releaseLease = await harness.ready();

    // Case A: same-origin navigation between press and release.
    await harness.session.dispatch(
      ROOT_TARGET,
      mouseCommand("mousePressed", 210, 250),
    );
    const sessionA = harness.sessionByFrameId.get("oopif-a");
    expect(sessionA).toBeTruthy();

    harness.navigateFrameSameOrigin("oopif-a", "root");

    const releaseAfterNav = await harness.session.dispatch(
      ROOT_TARGET,
      mouseCommand("mouseReleased", 210, 250),
    );
    expect(releaseAfterNav).toEqual({
      kind: "cdpDispatchMouseEvent",
      ok: true,
    });

    // Case B: press resolves fresh again, then the child target detaches while release is in flight.
    await harness.session.dispatch(
      ROOT_TARGET,
      mouseCommand("mousePressed", 210, 250),
    );
    harness.failNextDispatchAndDetach("oopif-a");
    const releaseAfterInFlightDetach = await harness.session.dispatch(
      ROOT_TARGET,
      mouseCommand("mouseReleased", 210, 250),
    );
    expect(releaseAfterInFlightDetach).toEqual({
      kind: "cdpDispatchMouseEvent",
      ok: true,
    });

    expect(
      harness.dispatchedMouseCommands().map((cmd) => ({
        sessionId: cmd.sessionId,
        type: cmd.params["type"],
        x: Math.round(Number(cmd.params["x"]) * 1000) / 1000,
        y: Math.round(Number(cmd.params["y"]) * 1000) / 1000,
      })),
    ).toEqual([
      { sessionId: sessionA, type: "mousePressed", x: 170, y: 50 },
      { sessionId: undefined, type: "mouseReleased", x: 210, y: 250 },
      { sessionId: sessionA, type: "mousePressed", x: 170, y: 50 },
      // Failed in-flight attempt on detached sessionA, followed by single root fallback.
      { sessionId: sessionA, type: "mouseReleased", x: 170, y: 50 },
      { sessionId: undefined, type: "mouseReleased", x: 210, y: 250 },
    ]);

    releaseLease();
  });

  it("routes wheel events to the OOPIF at local coordinates with guestScale preserved, and keeps top-document drags on root", async () => {
    const harness = simpleCrossOriginHarness();
    const releaseLease = await harness.ready();

    const wheel = await harness.session.dispatchAround(
      ROOT_TARGET,
      pointerCommand("mouseWheel", 210, 250, {
        button: "none",
        buttons: 0,
        clickCount: null,
        deltaX: 10,
        deltaY: 120,
      }),
      harness.session.inputResetCount(),
      (send) => send(2),
      () => null,
    );
    expect(wheel).toEqual({ kind: "cdpDispatchPointerEvent", ok: true });

    // Top-document press at (140, 70), dragged over the OOPIF at (210, 250), released there:
    // stays on root byte-for-byte with no extra OOPIF routing.
    await harness.session.dispatch(
      ROOT_TARGET,
      mouseCommand("mousePressed", 140, 70),
    );
    await harness.session.dispatch(
      ROOT_TARGET,
      mouseCommand("mouseMoved", 210, 250),
    );
    await harness.session.dispatch(
      ROOT_TARGET,
      mouseCommand("mouseReleased", 210, 250),
    );

    const oopifSession = harness.sessionByFrameId.get("oopif-a");
    expect(oopifSession).toBeTruthy();

    expect(
      harness.dispatchedMouseCommands().map((cmd) => ({
        sessionId: cmd.sessionId,
        type: cmd.params["type"],
        x: cmd.params["x"],
        y: cmd.params["y"],
        deltaX: cmd.params["deltaX"],
        deltaY: cmd.params["deltaY"],
      })),
    ).toEqual([
      {
        sessionId: oopifSession,
        type: "mouseWheel",
        x: 170,
        y: 50,
        deltaX: 20,
        deltaY: 240,
      },
      {
        sessionId: undefined,
        type: "mousePressed",
        x: 140,
        y: 70,
        deltaX: undefined,
        deltaY: undefined,
      },
      {
        sessionId: undefined,
        type: "mouseMoved",
        x: 210,
        y: 250,
        deltaX: undefined,
        deltaY: undefined,
      },
      {
        sessionId: undefined,
        type: "mouseReleased",
        x: 210,
        y: 250,
        deltaX: undefined,
        deltaY: undefined,
      },
    ]);

    releaseLease();
  });

  it("does not leave a press held when a refusal fires during frame lookup", async () => {
    const harness = simpleCrossOriginHarness();
    const releaseLease = await harness.ready();
    let refusal: string | null = null;
    harness.setBeforeHitTest(() => {
      refusal = "the page navigated";
      harness.setBeforeHitTest(null);
    });

    const refused = await harness.session.dispatchAround(
      ROOT_TARGET,
      mouseCommand("mousePressed", 210, 250),
      harness.session.inputResetCount(),
      (send) => send(1),
      () => refusal,
    );
    expect(refused).toEqual({
      kind: "cdpDispatchMouseEvent",
      ok: false,
      error: {
        kind: "cdp_error",
        message: "the page navigated",
        code: null,
      },
    });

    // A later move on top document resolves to root with no stuck capture or spurious leave move.
    await harness.session.dispatch(
      ROOT_TARGET,
      mouseCommand("mouseMoved", 140, 70),
    );
    expect(
      harness.dispatchedMouseCommands().map((cmd) => ({
        sessionId: cmd.sessionId,
        type: cmd.params["type"],
        x: Math.round(Number(cmd.params["x"]) * 1000) / 1000,
        y: Math.round(Number(cmd.params["y"]) * 1000) / 1000,
      })),
    ).toEqual([{ sessionId: undefined, type: "mouseMoved", x: 140, y: 70 }]);

    releaseLease();
  });

  it("issues the CDP pointer command synchronously inside around's focus bracket after awaiting frame resolution", async () => {
    const harness = simpleCrossOriginHarness();
    const releaseLease = await harness.ready();
    const releaseHitTest = harness.deferNextHitTest();
    const timeline: string[] = [];

    harness.webContents.debugger.onSendCommand = (command) => {
      if (command.method === "Input.dispatchMouseEvent") {
        timeline.push(`send:${command.sessionId ?? "root"}`);
      }
    };

    const pending = harness.session.dispatchAround(
      ROOT_TARGET,
      mouseCommand("mousePressed", 210, 250),
      harness.session.inputResetCount(),
      (send) => {
        // Mirrors BrowserViewAgentFocus's synchronous marker -> send() -> hand-back queue.
        timeline.push("marker");
        const done = send(1);
        timeline.push("hand-back");
        return done;
      },
      () => null,
    );

    // Hit test is still pending: around must not have entered yet.
    await Promise.resolve();
    expect(timeline).toEqual([]);

    releaseHitTest();
    const result = await pending;
    expect(result).toEqual({ kind: "cdpDispatchMouseEvent", ok: true });

    const oopifSession = harness.sessionByFrameId.get("oopif-a");
    expect(oopifSession).toBeTruthy();
    expect(timeline).toEqual(["marker", `send:${oopifSession}`, "hand-back"]);

    releaseLease();
  });

  it("preserves off-page release sentinel (-1, -1) unchanged on a live OOPIF whose origin is negative", async () => {
    const harness = new FrameTreeHarness([
      {
        frameId: "root",
        parentFrameId: null,
        outOfProcess: false,
        scrollX: 0,
        scrollY: 0,
        scale: 2,
        nodes: [
          {
            kind: "iframe",
            backendNodeId: 20,
            frameId: "oopif-neg",
            borderBox: { left: -40, top: -20, width: 340, height: 200 },
            inset: 0,
            transform: null,
            pointerEventsNone: false,
            shadowHosted: false,
          },
        ],
      },
      {
        frameId: "oopif-neg",
        parentFrameId: "root",
        outOfProcess: true,
        scrollX: 0,
        scrollY: 0,
        scale: 1,
        nodes: [
          {
            kind: "element",
            backendNodeId: 101,
            rect: { left: 0, top: 0, width: 340, height: 200 },
            pointerEventsNone: false,
          },
        ],
      },
    ]);
    const releaseLease = await harness.ready();

    // Press inside the visible portion of the negatively-offset OOPIF: (50, 50)
    // is (90, 70) in it, sent divided by the zoom.
    await harness.session.dispatch(
      ROOT_TARGET,
      mouseCommand("mousePressed", 50, 50),
    );
    // Host sends off-page release sentinel (-1, -1): must stay (-1, -1), never remapped to (39, 19).
    const released = await harness.session.dispatch(
      ROOT_TARGET,
      mouseCommand("mouseReleased", -1, -1),
    );
    expect(released).toEqual({ kind: "cdpDispatchMouseEvent", ok: true });

    const oopifSession = harness.sessionByFrameId.get("oopif-neg");
    expect(oopifSession).toBeTruthy();
    expect(
      harness.dispatchedMouseCommands().map((cmd) => ({
        sessionId: cmd.sessionId,
        type: cmd.params["type"],
        x: Math.round(Number(cmd.params["x"]) * 1000) / 1000,
        y: Math.round(Number(cmd.params["y"]) * 1000) / 1000,
      })),
    ).toEqual([
      { sessionId: oopifSession, type: "mousePressed", x: 45, y: 35 },
      { sessionId: oopifSession, type: "mouseReleased", x: -1, y: -1 },
    ]);

    releaseLease();
  });

  it("releases off-page (-1, -1) on a still-live OOPIF when DOM.getBoxModel fails during release", async () => {
    const harness = simpleCrossOriginHarness();
    const root = harness.documents.get("root");
    if (root === undefined) throw new Error("Missing root document");
    root.scale = 2;
    const releaseLease = await harness.ready();

    await harness.session.dispatch(
      ROOT_TARGET,
      mouseCommand("mousePressed", 210, 250),
    );
    const oopifSession = harness.sessionByFrameId.get("oopif-a");
    expect(oopifSession).toBeTruthy();

    // Box read fails transiently while the OOPIF session is still live.
    harness.setFailBoxModel(true);
    const released = await harness.session.dispatch(
      ROOT_TARGET,
      mouseCommand("mouseReleased", 210, 250),
    );
    expect(released).toEqual({ kind: "cdpDispatchMouseEvent", ok: true });

    expect(
      harness.dispatchedMouseCommands().map((cmd) => ({
        sessionId: cmd.sessionId,
        type: cmd.params["type"],
        x: Math.round(Number(cmd.params["x"]) * 1000) / 1000,
        y: Math.round(Number(cmd.params["y"]) * 1000) / 1000,
      })),
    ).toEqual([
      { sessionId: oopifSession, type: "mousePressed", x: 85, y: 25 },
      { sessionId: oopifSession, type: "mouseReleased", x: -1, y: -1 },
    ]);

    releaseLease();
  });

  it("does not redirect an explicit same-process frame target into an overlapping OOPIF", async () => {
    const harness = new FrameTreeHarness([
      {
        frameId: "root",
        parentFrameId: null,
        outOfProcess: false,
        scrollX: 0,
        scrollY: 0,
        scale: 1,
        nodes: [
          {
            kind: "iframe",
            backendNodeId: 20,
            frameId: "oopif-a",
            borderBox: { left: 40, top: 200, width: 340, height: 200 },
            inset: 0,
            transform: null,
            pointerEventsNone: false,
            shadowHosted: false,
          },
        ],
      },
      {
        frameId: "same-proc",
        parentFrameId: "root",
        outOfProcess: false,
        scrollX: 0,
        scrollY: 0,
        scale: 1,
        nodes: [],
      },
      {
        frameId: "oopif-a",
        parentFrameId: "root",
        outOfProcess: true,
        scrollX: 0,
        scrollY: 0,
        scale: 1,
        nodes: [],
      },
    ]);
    const releaseLease = await harness.ready();

    // Record the root frame tree (which includes `same-proc`).
    const tree = await harness.session.dispatch(ROOT_TARGET, {
      kind: "cdpGetFrameTree",
    });
    expect(tree.ok).toBe(true);

    const sameProcTarget: BrowserCdpTarget = {
      kind: "frame",
      frameId: "same-proc",
      parentFrameId: "root",
    };
    const press = await harness.session.dispatch(
      sameProcTarget,
      mouseCommand("mousePressed", 210, 250),
    );
    const release = await harness.session.dispatch(
      sameProcTarget,
      mouseCommand("mouseReleased", 210, 250),
    );
    expect(press).toEqual({ kind: "cdpDispatchMouseEvent", ok: true });
    expect(release).toEqual({ kind: "cdpDispatchMouseEvent", ok: true });

    // `same-proc` inherits sessionId: null, but target.kind !== "root", so oopif-a is never attached or targeted.
    expect(harness.sessionByFrameId.size).toBe(0);
    expect(
      harness.dispatchedMouseCommands().map((cmd) => ({
        sessionId: cmd.sessionId,
        type: cmd.params["type"],
        x: cmd.params["x"],
        y: cmd.params["y"],
      })),
    ).toEqual([
      { sessionId: undefined, type: "mousePressed", x: 210, y: 250 },
      { sessionId: undefined, type: "mouseReleased", x: 210, y: 250 },
    ]);

    releaseLease();
  });

  it("retains OOPIF press ownership across multi-button chords until the last held button releases", async () => {
    const harness = simpleCrossOriginHarness();
    const releaseLease = await harness.ready();

    // Left down in OOPIF, right down in OOPIF, right up outside, move outside, then left up outside.
    await harness.session.dispatch(
      ROOT_TARGET,
      pointerCommand("mousePressed", 210, 250, {
        button: "left",
        buttons: 1,
        clickCount: 1,
        deltaX: null,
        deltaY: null,
      }),
    );
    await harness.session.dispatch(
      ROOT_TARGET,
      pointerCommand("mousePressed", 210, 250, {
        button: "right",
        buttons: 3,
        clickCount: 1,
        deltaX: null,
        deltaY: null,
      }),
    );
    await harness.session.dispatch(
      ROOT_TARGET,
      pointerCommand("mouseReleased", 140, 70, {
        button: "right",
        buttons: 1,
        clickCount: 1,
        deltaX: null,
        deltaY: null,
      }),
    );
    await harness.session.dispatch(
      ROOT_TARGET,
      pointerCommand("mouseMoved", 150, 80, {
        button: "none",
        buttons: 1,
        clickCount: null,
        deltaX: null,
        deltaY: null,
      }),
    );
    await harness.session.dispatch(
      ROOT_TARGET,
      pointerCommand("mouseReleased", 150, 80, {
        button: "left",
        buttons: 0,
        clickCount: 1,
        deltaX: null,
        deltaY: null,
      }),
    );
    // Unpressed move after the last button released sends leave move to OOPIF, then moves on root.
    await harness.session.dispatch(
      ROOT_TARGET,
      pointerCommand("mouseMoved", 155, 85, {
        button: "none",
        buttons: 0,
        clickCount: null,
        deltaX: null,
        deltaY: null,
      }),
    );

    const oopifSession = harness.sessionByFrameId.get("oopif-a");
    expect(oopifSession).toBeTruthy();

    expect(
      harness.dispatchedMouseCommands().map((cmd) => ({
        sessionId: cmd.sessionId,
        type: cmd.params["type"],
        button: cmd.params["button"],
        x: Math.round(Number(cmd.params["x"]) * 1000) / 1000,
        y: Math.round(Number(cmd.params["y"]) * 1000) / 1000,
      })),
    ).toEqual([
      {
        sessionId: oopifSession,
        type: "mousePressed",
        button: "left",
        x: 170,
        y: 50,
      },
      {
        sessionId: oopifSession,
        type: "mousePressed",
        button: "right",
        x: 170,
        y: 50,
      },
      {
        sessionId: oopifSession,
        type: "mouseReleased",
        button: "right",
        x: 100,
        y: -130,
      },
      {
        sessionId: oopifSession,
        type: "mouseMoved",
        button: "none",
        x: 110,
        y: -120,
      },
      {
        sessionId: oopifSession,
        type: "mouseReleased",
        button: "left",
        x: 110,
        y: -120,
      },
      {
        sessionId: oopifSession,
        type: "mouseMoved",
        button: "none",
        x: 115,
        y: -115,
      },
      {
        sessionId: undefined,
        type: "mouseMoved",
        button: "none",
        x: 155,
        y: 85,
      },
    ]);

    releaseLease();
  });

  it("re-checks child session liveness after around waits and sendability after awaited hover moves", async () => {
    const harness = simpleCrossOriginHarness();
    const releaseLease = await harness.ready();

    // Case 1: OOPIF detaches while `around` waits for its turn before calling `send()`.
    await harness.session.dispatch(
      ROOT_TARGET,
      mouseCommand("mousePressed", 210, 250),
    );
    const oopifSession = harness.sessionByFrameId.get("oopif-a");
    expect(oopifSession).toBeTruthy();

    let detachedOnce = false;
    const releaseAfterDetach = await harness.session.dispatchAround(
      ROOT_TARGET,
      mouseCommand("mouseReleased", 210, 250),
      harness.session.inputResetCount(),
      async (send) => {
        if (!detachedOnce) {
          detachedOnce = true;
          harness.removeFrame("oopif-a", "root");
        }
        return send(1);
      },
      () => null,
    );
    expect(releaseAfterDetach).toEqual({
      kind: "cdpDispatchMouseEvent",
      ok: true,
    });
    // The detached child session must never receive `mouseReleased`; the retry falls back once to root.
    expect(
      harness.dispatchedMouseCommands().map((cmd) => ({
        sessionId: cmd.sessionId,
        type: cmd.params["type"],
        x: Math.round(Number(cmd.params["x"]) * 1000) / 1000,
        y: Math.round(Number(cmd.params["y"]) * 1000) / 1000,
      })),
    ).toEqual([
      { sessionId: oopifSession, type: "mousePressed", x: 170, y: 50 },
      { sessionId: undefined, type: "mouseReleased", x: 210, y: 250 },
    ]);

    releaseLease();

    // Case 2: Refusal turns non-null while a hover move awaits before entering `around`.
    const hoverHarness = simpleCrossOriginHarness();
    const releaseHoverLease = await hoverHarness.ready();
    await hoverHarness.session.dispatch(
      ROOT_TARGET,
      mouseCommand("mouseMoved", 210, 250),
    );
    const beforeCount = hoverHarness.dispatchedMouseCommands().length;

    let refusal: string | null = null;
    hoverHarness.setOnNextHoverMove(async () => {
      await Promise.resolve();
      refusal = "page navigated during hover leave";
    });
    const refusedMove = await hoverHarness.session.dispatchAround(
      ROOT_TARGET,
      mouseCommand("mouseMoved", 140, 70),
      hoverHarness.session.inputResetCount(),
      (send) => send(1),
      () => refusal,
    );
    expect(refusedMove).toEqual({
      kind: "cdpDispatchMouseEvent",
      ok: false,
      error: {
        kind: "cdp_error",
        message: "page navigated during hover leave",
        code: null,
      },
    });
    // Only the leave hover move ran; the main root move at (140, 70) was refused unsent.
    expect(
      hoverHarness
        .dispatchedMouseCommands()
        .slice(beforeCount)
        .map((cmd) => ({
          sessionId: cmd.sessionId,
          type: cmd.params["type"],
          x: Math.round(Number(cmd.params["x"]) * 1000) / 1000,
          y: Math.round(Number(cmd.params["y"]) * 1000) / 1000,
        })),
    ).toEqual([
      {
        sessionId: hoverHarness.sessionByFrameId.get("oopif-a"),
        type: "mouseMoved",
        x: 100,
        y: -130,
      },
    ]);

    releaseHoverLease();
  });

  it("takes the visual viewport scale out of a point once, at the send to an embedded page, and scales wheel deltas without mutating across retries", async () => {
    const harness = new FrameTreeHarness([
      {
        frameId: "root",
        parentFrameId: null,
        outOfProcess: false,
        scrollX: 20,
        scrollY: 100,
        scale: 1.5,
        nodes: [
          {
            kind: "iframe",
            backendNodeId: 20,
            frameId: "oopif-scaled",
            borderBox: { left: 40, top: 200, width: 340, height: 200 },
            inset: 0,
            transform: null,
            pointerEventsNone: false,
            shadowHosted: false,
          },
        ],
      },
      {
        frameId: "oopif-scaled",
        parentFrameId: "root",
        outOfProcess: true,
        scrollX: 0,
        scrollY: 0,
        scale: 1,
        nodes: [],
      },
    ]);
    const releaseLease = await harness.ready();

    // Point (210, 270) of the view, the visual scale of 1.5 already out of it:
    // DOM.getNodeForLocation receives the page's (20 + 210, 100 + 270) = (230, 370),
    // inside the iframe. Its content quad starts in the view at
    // (40 - 20, 200 - 100) = (20, 100), so child-local is (190, 170), and the
    // child session is sent that divided by 1.5.
    const wheel = await harness.session.dispatchAround(
      ROOT_TARGET,
      pointerCommand("mouseWheel", 210, 270, {
        button: "none",
        buttons: 0,
        clickCount: null,
        deltaX: 10,
        deltaY: 80,
      }),
      harness.session.inputResetCount(),
      (send) => send(1.5),
      () => null,
    );
    expect(wheel).toEqual({ kind: "cdpDispatchPointerEvent", ok: true });
    const firstScaledSession = harness.sessionByFrameId.get("oopif-scaled");
    expect(firstScaledSession).toBeTruthy();

    const hitTestCalls = harness.webContents.debugger.commands.filter(
      (cmd) =>
        cmd.method === "DOM.getNodeForLocation" && cmd.sessionId === undefined,
    );
    expect(hitTestCalls[0]?.params["x"]).toBe(230);
    expect(hitTestCalls[0]?.params["y"]).toBe(370);

    // Trigger an in-flight detach retry on a second wheel at guestScale = 2:
    // the retried root fallback must carry single-scaled deltas (20, 160), never double-scaled (40, 320).
    harness.failNextDispatchAndDetach("oopif-scaled");
    const retriedWheel = await harness.session.dispatchAround(
      ROOT_TARGET,
      pointerCommand("mouseWheel", 210, 270, {
        button: "none",
        buttons: 0,
        clickCount: null,
        deltaX: 10,
        deltaY: 80,
      }),
      harness.session.inputResetCount(),
      (send) => send(2),
      () => null,
    );
    expect(retriedWheel).toEqual({ kind: "cdpDispatchPointerEvent", ok: true });

    const dispatched = harness.dispatchedMouseCommands();
    expect(dispatched[0]?.sessionId).toBe(firstScaledSession);
    expect(Math.round(Number(dispatched[0]?.params["x"]) * 1000) / 1000).toBe(
      126.667,
    );
    expect(Math.round(Number(dispatched[0]?.params["y"]) * 1000) / 1000).toBe(
      113.333,
    );
    expect(dispatched[0]?.params["deltaX"]).toBe(15);
    expect(dispatched[0]?.params["deltaY"]).toBe(120);
    // Final retried fallback on root has single-scaled deltas (20, 160).
    const last = dispatched[dispatched.length - 1];
    expect(last?.sessionId).toBeUndefined();
    expect(last?.params["deltaX"]).toBe(20);
    expect(last?.params["deltaY"]).toBe(160);

    releaseLease();
  });

  it("refuses a chorded second-button press when the live owner's box read fails without dropping the first button's ownership", async () => {
    const harness = simpleCrossOriginHarness();
    const releaseLease = await harness.ready();

    // Left down inside OOPIF A.
    await harness.session.dispatch(
      ROOT_TARGET,
      pointerCommand("mousePressed", 210, 250, {
        button: "left",
        buttons: 1,
        clickCount: 1,
        deltaX: null,
        deltaY: null,
      }),
    );
    const oopifSession = harness.sessionByFrameId.get("oopif-a");
    expect(oopifSession).toBeTruthy();

    // Transient box-read failure on live owner A when right button presses over root:
    // must refuse ONLY the right press and keep left owned by A.
    harness.setFailBoxModel(true);
    const secondPress = await harness.session.dispatch(
      ROOT_TARGET,
      pointerCommand("mousePressed", 140, 70, {
        button: "right",
        buttons: 3,
        clickCount: 1,
        deltaX: null,
        deltaY: null,
      }),
    );
    expect(secondPress.ok).toBe(false);

    // Restore box reads; releasing right (never accepted) + left must still deliver to A, never root.
    harness.setFailBoxModel(false);
    await harness.session.dispatch(
      ROOT_TARGET,
      pointerCommand("mouseReleased", 140, 70, {
        button: "right",
        buttons: 1,
        clickCount: 1,
        deltaX: null,
        deltaY: null,
      }),
    );
    await harness.session.dispatch(
      ROOT_TARGET,
      pointerCommand("mouseReleased", 140, 70, {
        button: "left",
        buttons: 0,
        clickCount: 1,
        deltaX: null,
        deltaY: null,
      }),
    );

    expect(
      harness.dispatchedMouseCommands().map((cmd) => ({
        sessionId: cmd.sessionId,
        type: cmd.params["type"],
        button: cmd.params["button"],
        x: Math.round(Number(cmd.params["x"]) * 1000) / 1000,
        y: Math.round(Number(cmd.params["y"]) * 1000) / 1000,
      })),
    ).toEqual([
      {
        sessionId: oopifSession,
        type: "mousePressed",
        button: "left",
        x: 170,
        y: 50,
      },
      {
        sessionId: oopifSession,
        type: "mouseReleased",
        button: "right",
        x: 100,
        y: -130,
      },
      {
        sessionId: oopifSession,
        type: "mouseReleased",
        button: "left",
        x: 100,
        y: -130,
      },
    ]);

    releaseLease();
  });

  it("preserves an active press owner in frame A when an unrelated wheel over frame B retries after B detaches", async () => {
    const harness = new FrameTreeHarness([
      {
        frameId: "root",
        parentFrameId: null,
        outOfProcess: false,
        scrollX: 0,
        scrollY: 0,
        scale: 1,
        nodes: [
          {
            kind: "iframe",
            backendNodeId: 20,
            frameId: "oopif-a",
            borderBox: { left: 40, top: 200, width: 300, height: 200 },
            inset: 0,
            transform: null,
            pointerEventsNone: false,
            shadowHosted: false,
          },
          {
            kind: "iframe",
            backendNodeId: 21,
            frameId: "oopif-b",
            borderBox: { left: 400, top: 200, width: 300, height: 200 },
            inset: 0,
            transform: null,
            pointerEventsNone: false,
            shadowHosted: false,
          },
        ],
      },
      {
        frameId: "oopif-a",
        parentFrameId: "root",
        outOfProcess: true,
        scrollX: 0,
        scrollY: 0,
        scale: 1,
        nodes: [],
      },
      {
        frameId: "oopif-b",
        parentFrameId: "root",
        outOfProcess: true,
        scrollX: 0,
        scrollY: 0,
        scale: 1,
        nodes: [],
      },
    ]);
    const releaseLease = await harness.ready();

    // Left down in frame A.
    await harness.session.dispatch(
      ROOT_TARGET,
      pointerCommand("mousePressed", 100, 250, {
        button: "left",
        buttons: 1,
        clickCount: 1,
        deltaX: null,
        deltaY: null,
      }),
    );
    const sessionA = harness.sessionByFrameId.get("oopif-a");
    expect(sessionA).toBeTruthy();

    // Prime frame B's session with a wheel, then fail+detach frame B on the next wheel so it retries.
    await harness.session.dispatch(
      ROOT_TARGET,
      pointerCommand("mouseWheel", 500, 250, {
        button: "none",
        buttons: 1,
        clickCount: null,
        deltaX: 0,
        deltaY: 60,
      }),
    );
    const sessionB = harness.sessionByFrameId.get("oopif-b");
    expect(sessionB).toBeTruthy();

    const beforeRetryCount = harness.dispatchedMouseCommands().length;
    harness.failNextDispatchAndDetach("oopif-b");
    expect(harness.hasPendingFailNextDispatch()).toBe(true);
    const retriedWheel = await harness.session.dispatch(
      ROOT_TARGET,
      pointerCommand("mouseWheel", 500, 250, {
        button: "none",
        buttons: 1,
        clickCount: null,
        deltaX: 0,
        deltaY: 60,
      }),
    );
    expect(retriedWheel.ok).toBe(true);
    expect(harness.hasPendingFailNextDispatch()).toBe(false);
    expect(harness.sessionByFrameId.has("oopif-b")).toBe(false);
    expect(
      harness
        .dispatchedMouseCommands()
        .slice(beforeRetryCount)
        .map((cmd) => ({
          sessionId: cmd.sessionId,
          type: cmd.params["type"],
        })),
    ).toEqual([
      { sessionId: sessionB, type: "mouseWheel" },
      { sessionId: undefined, type: "mouseWheel" },
    ]);

    // Drag move and left release outside frame A must STILL go to live owner A!
    await harness.session.dispatch(
      ROOT_TARGET,
      pointerCommand("mouseMoved", 20, 50, {
        button: "none",
        buttons: 1,
        clickCount: null,
        deltaX: null,
        deltaY: null,
      }),
    );
    await harness.session.dispatch(
      ROOT_TARGET,
      pointerCommand("mouseReleased", 20, 50, {
        button: "left",
        buttons: 0,
        clickCount: 1,
        deltaX: null,
        deltaY: null,
      }),
    );

    const tail = harness.dispatchedMouseCommands().slice(-2);
    expect(
      tail.map((cmd) => ({
        sessionId: cmd.sessionId,
        type: cmd.params["type"],
        x: Math.round(Number(cmd.params["x"]) * 1000) / 1000,
        y: Math.round(Number(cmd.params["y"]) * 1000) / 1000,
      })),
    ).toEqual([
      { sessionId: sessionA, type: "mouseMoved", x: -20, y: -150 },
      { sessionId: sessionA, type: "mouseReleased", x: -20, y: -150 },
    ]);

    releaseLease();
  });

  it("aborts remaining hover moves in a sibling-crossing batch when refused during the first leave move", async () => {
    const harness = new FrameTreeHarness([
      {
        frameId: "root",
        parentFrameId: null,
        outOfProcess: false,
        scrollX: 0,
        scrollY: 0,
        scale: 1,
        nodes: [
          {
            kind: "iframe",
            backendNodeId: 20,
            frameId: "oopif-a",
            borderBox: { left: 40, top: 200, width: 300, height: 200 },
            inset: 0,
            transform: null,
            pointerEventsNone: false,
            shadowHosted: false,
          },
          {
            kind: "iframe",
            backendNodeId: 21,
            frameId: "oopif-b",
            borderBox: { left: 400, top: 200, width: 300, height: 200 },
            inset: 0,
            transform: null,
            pointerEventsNone: false,
            shadowHosted: false,
          },
        ],
      },
      {
        frameId: "oopif-a",
        parentFrameId: "root",
        outOfProcess: true,
        scrollX: 0,
        scrollY: 0,
        scale: 1,
        nodes: [],
      },
      {
        frameId: "oopif-b",
        parentFrameId: "root",
        outOfProcess: true,
        scrollX: 0,
        scrollY: 0,
        scale: 1,
        nodes: [],
      },
    ]);
    const releaseLease = await harness.ready();

    // Hover into sibling A first.
    await harness.session.dispatch(
      ROOT_TARGET,
      mouseCommand("mouseMoved", 100, 250),
    );
    const sessionA = harness.sessionByFrameId.get("oopif-a");
    expect(sessionA).toBeTruthy();
    const beforeCount = harness.dispatchedMouseCommands().length;

    // Crossing from sibling A into sibling B queues two hover moves:
    // [0] leave A on sessionA, [1] common-parent move on root at (500, 250), then main move on sessionB.
    // Refuse during [0] so [1] and main move are never sent.
    let refusal: string | null = null;
    harness.setOnNextHoverMove(async () => {
      await Promise.resolve();
      refusal = "refused mid-hover-batch";
    });

    const crossed = await harness.session.dispatchAround(
      ROOT_TARGET,
      mouseCommand("mouseMoved", 500, 250),
      harness.session.inputResetCount(),
      (send) => send(1),
      () => refusal,
    );
    expect(crossed).toEqual({
      kind: "cdpDispatchMouseEvent",
      ok: false,
      error: {
        kind: "cdp_error",
        message: "refused mid-hover-batch",
        code: null,
      },
    });

    expect(
      harness
        .dispatchedMouseCommands()
        .slice(beforeCount)
        .map((cmd) => ({
          sessionId: cmd.sessionId,
          type: cmd.params["type"],
          x: Math.round(Number(cmd.params["x"]) * 1000) / 1000,
          y: Math.round(Number(cmd.params["y"]) * 1000) / 1000,
        })),
    ).toEqual([{ sessionId: sessionA, type: "mouseMoved", x: 460, y: 50 }]);

    releaseLease();
  });

  it("refuses an unmappable drag move when layout metrics or box reads fail on a live press owner without sending root mouseMoved or dropping ownership", async () => {
    const harness = simpleCrossOriginHarness();
    const releaseLease = await harness.ready();

    // Left down inside OOPIF A.
    await harness.session.dispatch(
      ROOT_TARGET,
      pointerCommand("mousePressed", 210, 250, {
        button: "left",
        buttons: 1,
        clickCount: 1,
        deltaX: null,
        deltaY: null,
      }),
    );
    const oopifSession = harness.sessionByFrameId.get("oopif-a");
    expect(oopifSession).toBeTruthy();

    // Failed Page.getLayoutMetrics during drag move: refuse without sending root mouseMoved.
    harness.setFailLayoutMetrics(true);
    const failedMetricsDrag = await harness.session.dispatch(
      ROOT_TARGET,
      pointerCommand("mouseMoved", 140, 70, {
        button: "none",
        buttons: 1,
        clickCount: null,
        deltaX: null,
        deltaY: null,
      }),
    );
    expect(failedMetricsDrag.ok).toBe(false);

    // Failed DOM.getBoxModel during drag move: also refuse without sending root mouseMoved.
    harness.setFailLayoutMetrics(false);
    harness.setFailBoxModel(true);
    const failedBoxDrag = await harness.session.dispatch(
      ROOT_TARGET,
      pointerCommand("mouseMoved", 140, 70, {
        button: "none",
        buttons: 1,
        clickCount: null,
        deltaX: null,
        deltaY: null,
      }),
    );
    expect(failedBoxDrag.ok).toBe(false);

    // Restored reads: subsequent release must still land on live owner A, with zero root mouseMoved sent.
    harness.setFailBoxModel(false);
    const release = await harness.session.dispatch(
      ROOT_TARGET,
      pointerCommand("mouseReleased", 140, 70, {
        button: "left",
        buttons: 0,
        clickCount: 1,
        deltaX: null,
        deltaY: null,
      }),
    );
    expect(release).toEqual({ kind: "cdpDispatchPointerEvent", ok: true });

    expect(
      harness.dispatchedMouseCommands().map((cmd) => ({
        sessionId: cmd.sessionId,
        type: cmd.params["type"],
        button: cmd.params["button"],
        x: Math.round(Number(cmd.params["x"]) * 1000) / 1000,
        y: Math.round(Number(cmd.params["y"]) * 1000) / 1000,
      })),
    ).toEqual([
      {
        sessionId: oopifSession,
        type: "mousePressed",
        button: "left",
        x: 170,
        y: 50,
      },
      {
        sessionId: oopifSession,
        type: "mouseReleased",
        button: "left",
        x: 100,
        y: -130,
      },
    ]);

    releaseLease();
  });

  it("preserves live press owner A when a buttonless mousePressed (button: none) arrives over B and succeeds or fails", async () => {
    const harness = new FrameTreeHarness([
      {
        frameId: "root",
        parentFrameId: null,
        outOfProcess: false,
        scrollX: 0,
        scrollY: 0,
        scale: 1,
        nodes: [
          {
            kind: "iframe",
            backendNodeId: 101,
            frameId: "oopif-a",
            borderBox: { left: 40, top: 200, width: 300, height: 200 },
            inset: 0,
            transform: null,
            pointerEventsNone: false,
            shadowHosted: false,
          },
          {
            kind: "iframe",
            backendNodeId: 102,
            frameId: "oopif-b",
            borderBox: { left: 400, top: 200, width: 300, height: 200 },
            inset: 0,
            transform: null,
            pointerEventsNone: false,
            shadowHosted: false,
          },
        ],
      },
      {
        frameId: "oopif-a",
        parentFrameId: "root",
        outOfProcess: true,
        scrollX: 0,
        scrollY: 0,
        scale: 1,
        nodes: [],
      },
      {
        frameId: "oopif-b",
        parentFrameId: "root",
        outOfProcess: true,
        scrollX: 0,
        scrollY: 0,
        scale: 1,
        nodes: [],
      },
    ]);
    const releaseLease = await harness.ready();

    // Left down in frame A.
    const leftDown = await harness.session.dispatch(
      ROOT_TARGET,
      pointerCommand("mousePressed", 100, 250, {
        button: "left",
        buttons: 1,
        clickCount: 1,
        deltaX: null,
        deltaY: null,
      }),
    );
    expect(leftDown.ok).toBe(true);
    const sessionA = harness.sessionByFrameId.get("oopif-a");
    expect(sessionA).toBeTruthy();

    // Succeeding button: "none" mousePressed over frame B must stay on live owner A.
    const okNonePress = await harness.session.dispatch(
      ROOT_TARGET,
      pointerCommand("mousePressed", 500, 250, {
        button: "none",
        buttons: 1,
        clickCount: 1,
        deltaX: null,
        deltaY: null,
      }),
    );
    expect(okNonePress.ok).toBe(true);

    // Failing button: "none" mousePressed over frame B triggers rollbackPress("none")
    // and must NOT wipe heldButtons or pressed owner A.
    harness.failNextMouseDispatchTransient();
    const failedNonePress = await harness.session.dispatch(
      ROOT_TARGET,
      pointerCommand("mousePressed", 500, 250, {
        button: "none",
        buttons: 1,
        clickCount: 1,
        deltaX: null,
        deltaY: null,
      }),
    );
    expect(failedNonePress.ok).toBe(false);

    // Subsequent left release over frame B must still land on live owner A.
    const leftUp = await harness.session.dispatch(
      ROOT_TARGET,
      pointerCommand("mouseReleased", 500, 250, {
        button: "left",
        buttons: 0,
        clickCount: 1,
        deltaX: null,
        deltaY: null,
      }),
    );
    expect(leftUp).toEqual({ kind: "cdpDispatchPointerEvent", ok: true });
    expect(harness.sessionByFrameId.has("oopif-b")).toBe(false);

    expect(
      harness.dispatchedMouseCommands().map((cmd) => ({
        sessionId: cmd.sessionId,
        type: cmd.params["type"],
        button: cmd.params["button"],
        x: Math.round(Number(cmd.params["x"]) * 1000) / 1000,
        y: Math.round(Number(cmd.params["y"]) * 1000) / 1000,
      })),
    ).toEqual([
      {
        sessionId: sessionA,
        type: "mousePressed",
        button: "left",
        x: 60,
        y: 50,
      },
      {
        sessionId: sessionA,
        type: "mousePressed",
        button: "none",
        x: 460,
        y: 50,
      },
      {
        sessionId: sessionA,
        type: "mousePressed",
        button: "none",
        x: 460,
        y: 50,
      },
      {
        sessionId: sessionA,
        type: "mouseReleased",
        button: "left",
        x: 460,
        y: 50,
      },
    ]);

    releaseLease();
  });
});

describe("BrowserDebugSession phone viewport density override", () => {
  const DENSITY_OVERRIDE = {
    width: 390,
    height: 844,
    deviceScaleFactor: 2.5,
    scale: 2.5,
    boxScale: 2.5,
  } as const;

  it("replays Emulation.setDeviceMetricsOverride across detach for acquireBare and enableWhileLeased, and clears on null", async () => {
    const harness = simpleCrossOriginHarness();
    const bareLease = harness.session.acquireBare();
    await bareLease.ready();

    await harness.session.setViewportDensityOverride(DENSITY_OVERRIDE);
    expect(
      harness.webContents.debugger.commands.filter(
        (cmd) => cmd.method === "Emulation.setDeviceMetricsOverride",
      ),
    ).toEqual([
      {
        method: "Emulation.setDeviceMetricsOverride",
        params: {
          width: 390,
          height: 844,
          deviceScaleFactor: 2.5,
          mobile: true,
          scale: 2.5,
        },
        sessionId: undefined,
      },
    ]);

    // Bare lease re-attach replays Emulation.setDeviceMetricsOverride.
    harness.webContents.debugger.commands.length = 0;
    harness.webContents.debugger.emitDetach("target closed");
    await bareLease.ready();
    expect(
      harness.webContents.debugger.commands.filter(
        (cmd) => cmd.method === "Emulation.setDeviceMetricsOverride",
      ),
    ).toEqual([
      {
        method: "Emulation.setDeviceMetricsOverride",
        params: {
          width: 390,
          height: 844,
          deviceScaleFactor: 2.5,
          mobile: true,
          scale: 2.5,
        },
        sessionId: undefined,
      },
    ]);

    // Full lease re-enable (enableWhileLeased) replays Emulation.setDeviceMetricsOverride.
    const fullLease = harness.session.acquire();
    await fullLease.ready();
    harness.webContents.debugger.commands.length = 0;
    harness.webContents.debugger.emitDetach("target closed");
    await fullLease.ready();
    expect(
      harness.webContents.debugger.commands.filter(
        (cmd) => cmd.method === "Emulation.setDeviceMetricsOverride",
      ),
    ).toEqual([
      {
        method: "Emulation.setDeviceMetricsOverride",
        params: {
          width: 390,
          height: 844,
          deviceScaleFactor: 2.5,
          mobile: true,
          scale: 2.5,
        },
        sessionId: undefined,
      },
    ]);

    harness.webContents.debugger.commands.length = 0;
    await harness.session.setViewportDensityOverride(null);
    expect(
      harness.webContents.debugger.commands.filter(
        (cmd) => cmd.method === "Emulation.clearDeviceMetricsOverride",
      ),
    ).toEqual([
      {
        method: "Emulation.clearDeviceMetricsOverride",
        params: {},
        sessionId: undefined,
      },
    ]);

    fullLease.release();
    bareLease.release();
  });

  it("scales root Input.dispatchMouseEvent by 2.5 while keeping DOM.getNodeForLocation, (-1, -1) sentinels, and OOPIF coords unscaled", async () => {
    const harness = simpleCrossOriginHarness();
    const releaseLease = await harness.ready();
    await harness.session.setViewportDensityOverride(DENSITY_OVERRIDE);
    harness.webContents.debugger.commands.length = 0;

    // Root move + press + release at CSS (10, 20).
    await harness.session.dispatch(
      ROOT_TARGET,
      pointerCommand("mouseMoved", 10, 20, {
        button: "none",
        buttons: 0,
        clickCount: null,
        deltaX: null,
        deltaY: null,
      }),
    );
    // Hover-clear sentinel (-1, -1) on root must stay (-1, -1).
    await harness.session.dispatch(
      ROOT_TARGET,
      pointerCommand("mouseMoved", -1, -1, {
        button: "none",
        buttons: 0,
        clickCount: null,
        deltaX: null,
        deltaY: null,
      }),
    );
    // Pointer moving into OOPIF at CSS (210, 250) -> OOPIF local (170, 50).
    await harness.session.dispatch(
      ROOT_TARGET,
      pointerCommand("mouseMoved", 210, 250, {
        button: "none",
        buttons: 0,
        clickCount: null,
        deltaX: null,
        deltaY: null,
      }),
    );
    await harness.session.dispatch(
      ROOT_TARGET,
      pointerCommand("mousePressed", 210, 250, {
        button: "left",
        buttons: 1,
        clickCount: 1,
        deltaX: null,
        deltaY: null,
      }),
    );

    const oopifSession = harness.sessionByFrameId.get("oopif-a");
    expect(oopifSession).toBeTruthy();

    const hitTests = harness.webContents.debugger.commands
      .filter(
        (cmd) =>
          cmd.method === "DOM.getNodeForLocation" &&
          cmd.sessionId === undefined,
      )
      .map((cmd) => ({ x: cmd.params["x"], y: cmd.params["y"] }));
    expect(hitTests).toEqual([
      { x: 10, y: 20 },
      { x: -1, y: -1 },
      { x: 210, y: 250 },
      { x: 210, y: 250 },
    ]);

    expect(
      harness.dispatchedMouseCommands().map((cmd) => ({
        sessionId: cmd.sessionId,
        type: cmd.params["type"],
        x: cmd.params["x"],
        y: cmd.params["y"],
      })),
    ).toEqual([
      { sessionId: undefined, type: "mouseMoved", x: 25, y: 50 },
      { sessionId: undefined, type: "mouseMoved", x: -1, y: -1 },
      { sessionId: undefined, type: "mouseMoved", x: 525, y: 625 },
      { sessionId: oopifSession, type: "mouseMoved", x: 170, y: 50 },
      { sessionId: oopifSession, type: "mousePressed", x: 170, y: 50 },
    ]);

    await harness.session.setViewportDensityOverride(null);
    releaseLease();
  });

  it("scales a wheel by a quarter where the window draws the page smaller than that", async () => {
    const harness = simpleCrossOriginHarness();
    const releaseLease = await harness.ready();

    await harness.session.dispatchAround(
      ROOT_TARGET,
      pointerCommand("mouseWheel", 10, 20, {
        button: "none",
        buttons: 0,
        clickCount: null,
        deltaX: 20,
        deltaY: -100,
      }),
      harness.session.inputResetCount(),
      (send) => send(0.2),
      () => null,
    );

    expect(harness.dispatchedMouseCommands().at(-1)?.params).toMatchObject({
      type: "mouseWheel",
      deltaX: 5,
      deltaY: -25,
    });
    releaseLease();
  });

  it("scales mouseWheel deltas by 1 / 2.5 on unguarded session.dispatch", async () => {
    const harness = simpleCrossOriginHarness();
    const releaseLease = await harness.ready();
    await harness.session.setViewportDensityOverride(DENSITY_OVERRIDE);
    harness.webContents.debugger.commands.length = 0;

    const rootWheel = await harness.session.dispatch(
      ROOT_TARGET,
      pointerCommand("mouseWheel", 10, 20, {
        button: "none",
        buttons: 0,
        clickCount: null,
        deltaX: 25,
        deltaY: -100,
      }),
    );
    const oopifWheel = await harness.session.dispatch(
      ROOT_TARGET,
      mouseCommand("mouseWheel", 210, 250),
    );
    expect(rootWheel).toEqual({ kind: "cdpDispatchPointerEvent", ok: true });
    expect(oopifWheel).toEqual({ kind: "cdpDispatchMouseEvent", ok: true });

    const oopifSession = harness.sessionByFrameId.get("oopif-a");
    expect(oopifSession).toBeTruthy();

    const wheels = harness
      .dispatchedMouseCommands()
      .filter((cmd) => cmd.params["type"] === "mouseWheel")
      .map((cmd) => ({
        sessionId: cmd.sessionId,
        x: cmd.params["x"],
        y: cmd.params["y"],
        deltaX: cmd.params["deltaX"],
        deltaY: cmd.params["deltaY"],
      }));
    expect(wheels).toEqual([
      {
        sessionId: undefined,
        x: 25,
        y: 50,
        deltaX: 10,
        deltaY: -40,
      },
      {
        sessionId: oopifSession,
        x: 170,
        y: 50,
        deltaX: 0,
        deltaY: 48,
      },
    ]);

    await harness.session.setViewportDensityOverride(null);
    releaseLease();
  });

  function toHundredths(value: unknown): number {
    return Math.round(Number(value) * 100) / 100;
  }

  /** Where a root finger put down at (24, 152) is sent to. */
  async function touchSentFrom(harness: FrameTreeHarness) {
    harness.webContents.debugger.commands.length = 0;
    for (const type of ["touchStart", "touchEnd"] as const) {
      await harness.session.dispatch(ROOT_TARGET, {
        kind: "cdpDispatchTouchEvent",
        type,
        touchPoints: type === "touchStart" ? [{ id: 1, x: 24, y: 152 }] : [],
        modifiers: null,
        timestamp: null,
        frameDocument: null,
      });
    }
    return harness.webContents.debugger.commands
      .filter(
        (cmd) =>
          cmd.method === "Input.dispatchTouchEvent" &&
          cmd.params["type"] === "touchStart",
      )
      .flatMap((cmd) => {
        const points = cmd.params["touchPoints"];
        if (!Array.isArray(points)) return [];
        return points.map((point: DesktopTouchPoint) => ({
          x: toHundredths(point.x),
          y: toHundredths(point.y),
        }));
      });
  }

  function mouseSent(harness: FrameTreeHarness) {
    return harness.dispatchedMouseCommands().map((cmd) => ({
      sessionId: cmd.sessionId,
      type: cmd.params["type"],
      x: toHundredths(cmd.params["x"]),
      y: toHundredths(cmd.params["y"]),
    }));
  }

  it.each([
    {
      label: "only the app window's zoom",
      override: { ...DENSITY_OVERRIDE, scale: 1.25, boxScale: 1 },
      zoom: 1.25,
      sent: { x: 24, y: 152 },
    },
    {
      label: "a zoom above the density's scale",
      override: { ...DENSITY_OVERRIDE, scale: 1.25, boxScale: 1.25 },
      zoom: 1.5,
      sent: { x: 20, y: 126.67 },
    },
    {
      label: "an unzoomed tab",
      override: { ...DENSITY_OVERRIDE, scale: 1.25, boxScale: 1.25 },
      zoom: 1,
      sent: { x: 30, y: 190 },
    },
    {
      label: "a zoomed tab and no density",
      override: null,
      zoom: 1.25,
      sent: { x: 24, y: 152 },
    },
  ])(
    "sends a root touch and a root press at the zoomed point, with $label",
    async ({ override, zoom, sent }) => {
      const harness = simpleCrossOriginHarness();
      vi.spyOn(harness.webContents, "getZoomFactor").mockReturnValue(zoom);
      const releaseLease = await harness.ready();
      await harness.session.setViewportDensityOverride(override);

      expect(await touchSentFrom(harness)).toEqual([sent]);
      harness.webContents.debugger.commands.length = 0;
      await harness.session.dispatch(
        ROOT_TARGET,
        mouseCommand("mousePressed", 24, 152),
      );
      expect(mouseSent(harness)).toEqual([
        { sessionId: undefined, type: "mousePressed", ...sent },
      ]);

      releaseLease();
    },
  );

  it("scales the hover move on the way into a frame by a scale below 1", async () => {
    const harness = simpleCrossOriginHarness();
    vi.spyOn(harness.webContents, "getZoomFactor").mockReturnValue(1.5);
    const releaseLease = await harness.ready();
    await harness.session.setViewportDensityOverride({
      ...DENSITY_OVERRIDE,
      scale: 1.25,
    });
    await harness.session.dispatch(
      ROOT_TARGET,
      mouseCommand("mouseMoved", 10, 20),
    );
    harness.webContents.debugger.commands.length = 0;

    await harness.session.dispatch(
      ROOT_TARGET,
      mouseCommand("mouseMoved", 210, 250),
    );

    expect(mouseSent(harness)).toEqual([
      { sessionId: undefined, type: "mouseMoved", x: 175, y: 208.33 },
      {
        sessionId: harness.sessionByFrameId.get("oopif-a"),
        type: "mouseMoved",
        x: 113.33,
        y: 33.33,
      },
    ]);

    releaseLease();
  });

  it("sends the next touch by the tab's new zoom while the density stays", async () => {
    const harness = simpleCrossOriginHarness();
    const zoom = vi.spyOn(harness.webContents, "getZoomFactor");
    const releaseLease = await harness.ready();
    await harness.session.setViewportDensityOverride({
      ...DENSITY_OVERRIDE,
      scale: 1.25,
    });
    expect(await touchSentFrom(harness)).toEqual([{ x: 30, y: 190 }]);

    zoom.mockReturnValue(1.25);

    expect(await touchSentFrom(harness)).toEqual([{ x: 24, y: 152 }]);
    releaseLease();
  });

  it.each([
    {
      label: "only the tab zoomed",
      override: { ...DENSITY_OVERRIDE, scale: 1.25, boxScale: 1.25 },
      zoom: 1.25,
      point: { x: 24, y: 152 },
      travel: 80,
    },
    {
      label: "only the app window zoomed",
      override: { ...DENSITY_OVERRIDE, scale: 1.25, boxScale: 1 },
      zoom: 1.25,
      point: { x: 24, y: 152 },
      travel: 100,
    },
    {
      label: "nothing zoomed",
      override: { ...DENSITY_OVERRIDE, scale: 1.25, boxScale: 1.25 },
      zoom: 1,
      point: { x: 30, y: 190 },
      travel: 80,
    },
    {
      label: "no density",
      override: null,
      zoom: 1.25,
      point: { x: 24, y: 152 },
      travel: 100,
    },
  ])(
    "sends a touch to its point and a wheel's travel by the box's scale, with $label",
    async ({ override, zoom, point, travel }) => {
      const harness = simpleCrossOriginHarness();
      vi.spyOn(harness.webContents, "getZoomFactor").mockReturnValue(zoom);
      const releaseLease = await harness.ready();
      await harness.session.setViewportDensityOverride(override);

      expect(await touchSentFrom(harness)).toEqual([point]);
      harness.webContents.debugger.commands.length = 0;
      await harness.session.dispatch(
        ROOT_TARGET,
        pointerCommand("mouseWheel", 24, 152, {
          button: "none",
          buttons: 0,
          clickCount: null,
          deltaX: 0,
          deltaY: 100,
        }),
      );
      expect(
        harness.dispatchedMouseCommands().map((cmd) => cmd.params),
      ).toEqual([expect.objectContaining({ ...point, deltaY: travel })]);

      releaseLease();
    },
  );
});

describe("BrowserDebugSession the person's mouse in an embedded page", () => {
  /** A point of the tab's page inside `oopif-a`, which counts it as 170,50. */
  const IN_FRAME = { x: 210, y: 250 };

  it.each([
    { button: "left", bit: 1, other: "right", otherBit: 2 },
    { button: "middle", bit: 4, other: "left", otherBit: 1 },
    { button: "right", bit: 2, other: "middle", otherBit: 4 },
  ] as const)(
    "sends the $button button with the buttons down, the click count and Shift and Cmd",
    async ({ button, bit, other, otherBit }) => {
      const harness = simpleCrossOriginHarness();
      const releaseLease = await harness.ready();
      const onSend = vi.fn();
      // With another button down, and each event naming its own as held.
      const press: MouseInputEvent = {
        type: "mouseDown",
        x: 0,
        y: 0,
        button,
        clickCount: 2,
        modifiers: [
          "shift",
          "cmd",
          `${other}buttondown`,
          `${button}buttondown`,
        ],
      };

      const pressed = await harness.session.sendPersonMouse(
        press,
        IN_FRAME,
        { point: IN_FRAME, isInFrame: false },
        () => true,
        onSend,
      );
      const released = await harness.session.sendPersonMouse(
        { ...press, type: "mouseUp" },
        IN_FRAME,
        { point: IN_FRAME, isInFrame: true },
        () => true,
        onSend,
      );

      expect([pressed, released]).toEqual(["sent", "sent"]);
      expect(onSend).toHaveBeenCalledTimes(2);
      const sessionId = harness.sessionByFrameId.get("oopif-a");
      const sent = {
        x: 170,
        y: 50,
        button,
        clickCount: 2,
        // CDP's Meta and Shift.
        modifiers: 4 + 8,
      };
      expect(
        harness
          .dispatchedMouseCommands()
          .map((command) => [command.sessionId, command.params]),
      ).toEqual([
        [sessionId, { ...sent, type: "mousePressed", buttons: bit + otherBit }],
        [sessionId, { ...sent, type: "mouseReleased", buttons: otherBit }],
      ]);

      releaseLease();
    },
  );
});

describe("a wheel turn on a tab whose next page is loading", () => {
  /** A point of the tab's own page, and one on the page of another process. */
  const BESIDE = { x: 100, y: 100 };
  const OVER = { x: 210, y: 250 };
  /** {@link OVER} as that page counts it. */
  const WITHIN = { x: 170, y: 50 };
  const VIEWER_OK = { kind: "cdpDispatchPointerEvent", ok: true };
  const AGENT_OK = { kind: "cdpDispatchMouseEvent", ok: true };

  function changed(kind: "cdpDispatchPointerEvent" | "cdpDispatchMouseEvent") {
    return {
      kind,
      ok: false,
      error: {
        kind: "cdp_error",
        message: NATIVE_POINTER_DOCUMENT_CHANGED_MESSAGE,
        code: null,
      },
    };
  }

  /** A viewer's turn names the picture it was made on. */
  function viewerWheel(at: Point): BrowserCdpCommand {
    return {
      kind: "cdpDispatchPointerEvent",
      type: "mouseWheel",
      x: at.x,
      y: at.y,
      button: "none",
      buttons: 0,
      modifiers: 0,
      clickCount: null,
      deltaX: 0,
      deltaY: 120,
      frameDocument: {
        captureGeneration: 1,
        navigationGeneration: 1,
        viewGeneration: null,
      },
    };
  }

  function agentWheel(at: Point): BrowserCdpCommand {
    return mouseCommand("mouseWheel", at.x, at.y);
  }

  /** The page that takes the embedded one's place, in a process of its own. */
  function nextEmbeddedPage(): DocumentScene {
    return {
      frameId: "oopif-next",
      parentFrameId: "root",
      outOfProcess: true,
      scrollX: 0,
      scrollY: 0,
      scale: 1,
      nodes: [],
    };
  }

  const isMouseDispatch = ({ method }: RecordedCommand): boolean =>
    method === "Input.dispatchMouseEvent";

  async function embeddingTab() {
    const harness = simpleCrossOriginHarness();
    harness.embedAnotherProcess();
    await harness.ready();
    harness.webContents.debugger.commands.length = 0;
    const turn = (command: BrowserCdpCommand) =>
      harness.session.dispatch(ROOT_TARGET, command);
    const sent = () =>
      harness.dispatchedMouseCommands().map(({ sessionId, params }) => ({
        sessionId,
        type: params["type"],
        x: params["x"],
        y: params["y"],
      }));
    return { harness, turn, sent };
  }

  it("sends a viewer's turn at its own point and asks the tab's page nothing", async () => {
    const tab = await embeddingTab();
    tab.harness.startNavigation();

    await expect(tab.turn(viewerWheel(BESIDE))).resolves.toEqual(VIEWER_OK);

    expect(tab.harness.webContents.debugger.commands).toEqual([
      {
        method: "Input.dispatchMouseEvent",
        params: expect.objectContaining({ type: "mouseWheel", ...BESIDE }),
        sessionId: undefined,
      },
    ]);
  });

  it("asks whether another process's page is under a viewer's turn at the turn's own point on a page zoomed to 2", async () => {
    const tab = await embeddingTab();
    vi.spyOn(tab.harness.webContents, "getZoomFactor").mockReturnValue(2);
    tab.harness.startNavigation();

    await expect(tab.turn(viewerWheel(BESIDE))).resolves.toEqual(VIEWER_OK);

    expect(tab.harness.asked).toEqual([
      {
        id: expect.any(String),
        ...BESIDE,
        hasNestedEmbed: false,
        again: null,
      },
    ]);
  });

  it("refuses a viewer's turn over an embedded page of another process, and sends the next one beside it", async () => {
    const tab = await embeddingTab();
    tab.harness.startNavigation();

    await expect(tab.turn(viewerWheel(OVER))).resolves.toEqual(
      changed("cdpDispatchPointerEvent"),
    );
    await expect(tab.turn(viewerWheel(BESIDE))).resolves.toEqual(VIEWER_OK);

    expect(tab.sent()).toEqual([
      { sessionId: undefined, type: "mouseWheel", ...BESIDE },
    ]);
  });

  it.each([
    {
      whose: "a viewer's",
      command: viewerWheel(BESIDE),
      refusal: changed("cdpDispatchPointerEvent"),
    },
    {
      whose: "an agent's",
      command: agentWheel(BESIDE),
      refusal: changed("cdpDispatchMouseEvent"),
    },
  ])(
    "fails $whose turn still unanswered at the commit, having sent it once, and sends the next input",
    async ({ command, refusal }) => {
      const tab = await embeddingTab();
      tab.harness.startNavigation();
      const reached = tab.harness.leaveUnanswered(isMouseDispatch);
      const answer = tab.turn(command);
      await reached;

      tab.harness.commitNavigation();

      await expect(answer).resolves.toEqual(refusal);
      await expect(
        tab.turn(mouseCommand("mousePressed", BESIDE.x, BESIDE.y)),
      ).resolves.toEqual(AGENT_OK);
      expect(tab.sent()).toEqual([
        { sessionId: undefined, type: "mouseWheel", ...BESIDE },
        { sessionId: undefined, type: "mousePressed", ...BESIDE },
      ]);
    },
  );

  it("fails a turn on an embedded page whose session goes before answering, without sending it to the page in its place", async () => {
    const tab = await embeddingTab();
    const reached = tab.harness.leaveUnanswered(isMouseDispatch);
    const answer = tab.turn(viewerWheel(OVER));
    await reached;
    const gone = tab.harness.sessionByFrameId.get("oopif-a");

    tab.harness.swapFrameProcess("oopif-a", nextEmbeddedPage(), "root");

    await expect(answer).resolves.toEqual(changed("cdpDispatchPointerEvent"));
    await expect(tab.turn(viewerWheel(OVER))).resolves.toEqual(VIEWER_OK);
    expect(tab.sent()).toEqual([
      { sessionId: gone, type: "mouseWheel", ...WITHIN },
      {
        sessionId: tab.harness.sessionByFrameId.get("oopif-next"),
        type: "mouseWheel",
        ...WITHIN,
      },
    ]);
  });

  it.each([
    {
      where: "beside",
      at: BESIDE,
      result: VIEWER_OK,
      expected: [{ sessionId: undefined, type: "mouseWheel", ...BESIDE }],
    },
    {
      where: "over",
      at: OVER,
      result: changed("cdpDispatchPointerEvent"),
      expected: [],
    },
  ])(
    "decides a viewer's turn $where an embedded page when the load begins between the two questions of its lookup",
    async ({ at, result, expected }) => {
      const tab = await embeddingTab();
      tab.harness.webContents.debugger.onSendCommand = ({ method }) => {
        if (method === "Page.getLayoutMetrics") tab.harness.startNavigation();
      };
      // A page on its way out does not answer the hit test.
      void tab.harness.leaveUnanswered(
        ({ method }) => method === "DOM.getNodeForLocation",
      );

      await expect(tab.turn(viewerWheel(at))).resolves.toEqual(result);

      expect(tab.sent()).toEqual(expected);
    },
  );

  it("ends a question to an embedded page whose session goes, and sends the turn to the page in its place", async () => {
    const tab = await embeddingTab();
    const reached = tab.harness.leaveUnanswered(
      ({ method, sessionId }) =>
        method === "DOM.getNodeForLocation" && sessionId !== undefined,
    );
    const answer = tab.turn(viewerWheel(OVER));
    await reached;

    tab.harness.swapFrameProcess("oopif-a", nextEmbeddedPage(), "root");

    await expect(answer).resolves.toEqual(VIEWER_OK);
    expect(tab.sent()).toEqual([
      {
        sessionId: tab.harness.sessionByFrameId.get("oopif-next"),
        type: "mouseWheel",
        ...WITHIN,
      },
    ]);
  });

  it("asks everything again after a load that stops without a new page", async () => {
    const tab = await embeddingTab();
    tab.harness.startNavigation();
    await expect(tab.turn(viewerWheel(OVER))).resolves.toEqual(
      changed("cdpDispatchPointerEvent"),
    );

    tab.harness.stopNavigation();

    await expect(tab.turn(viewerWheel(OVER))).resolves.toEqual(VIEWER_OK);
    expect(tab.sent()).toEqual([
      {
        sessionId: tab.harness.sessionByFrameId.get("oopif-a"),
        type: "mouseWheel",
        ...WITHIN,
      },
    ]);
  });

  it("looks up an agent's turn while the page loads, as at any other time", async () => {
    const tab = await embeddingTab();
    tab.harness.startNavigation();

    await expect(tab.turn(agentWheel(OVER))).resolves.toEqual(AGENT_OK);

    expect(tab.sent()).toEqual([
      {
        sessionId: tab.harness.sessionByFrameId.get("oopif-a"),
        type: "mouseWheel",
        ...WITHIN,
      },
    ]);
  });

  it("fails an agent's turn on an embedded frame of its own when that page goes unanswered, and sends the next input", async () => {
    const tab = await embeddingTab();
    await tab.turn({ kind: "cdpGetFrameTree" });
    // A frame tree leaves out a page in another process; this records it.
    tab.harness.webContents.debugger.emitMessage(
      "Page.frameAttached",
      { frameId: "oopif-a", parentFrameId: "root" },
      undefined,
    );
    const reached = tab.harness.leaveUnanswered(isMouseDispatch);
    const answer = tab.harness.session.dispatch(
      { kind: "frame", frameId: "oopif-a", parentFrameId: "root" },
      agentWheel(WITHIN),
    );
    await reached;
    const gone = tab.harness.sessionByFrameId.get("oopif-a");

    tab.harness.swapFrameProcess("oopif-a", nextEmbeddedPage(), "root");

    await expect(answer).resolves.toEqual(changed("cdpDispatchMouseEvent"));
    await expect(tab.turn(agentWheel(BESIDE))).resolves.toEqual(AGENT_OK);
    expect(tab.sent()).toEqual([
      { sessionId: gone, type: "mouseWheel", ...WITHIN },
      { sessionId: undefined, type: "mouseWheel", ...BESIDE },
    ]);
  });
});

/**
 * A page zoomed to 2, scrolled and with its view moved both ways, that embeds
 * another process's page, which embeds one more.
 */
function zoomedHarness(): FrameTreeHarness {
  const harness = new FrameTreeHarness([
    {
      frameId: "root",
      parentFrameId: null,
      outOfProcess: false,
      scrollX: 30,
      scrollY: 100,
      scale: 2,
      nodes: [
        {
          kind: "iframe",
          backendNodeId: 20,
          frameId: "embed",
          borderBox: { left: 200, top: 300, width: 300, height: 200 },
          inset: 0,
          transform: null,
          pointerEventsNone: false,
          shadowHosted: false,
        },
      ],
    },
    {
      frameId: "embed",
      parentFrameId: "root",
      outOfProcess: true,
      scrollX: 0,
      scrollY: 0,
      scale: 1,
      nodes: [
        {
          kind: "iframe",
          backendNodeId: 102,
          frameId: "inner",
          borderBox: { left: 200, top: 100, width: 80, height: 60 },
          inset: 0,
          transform: null,
          pointerEventsNone: false,
          shadowHosted: false,
        },
      ],
    },
    {
      frameId: "inner",
      parentFrameId: "embed",
      outOfProcess: true,
      scrollX: 0,
      scrollY: 0,
      scale: 1,
      nodes: [],
    },
  ]);
  harness.viewOffset = { x: 117, y: 40 };
  return harness;
}

describe("BrowserDebugSession on a zoomed page whose view has moved", () => {
  // Points of the view, the zoom taken out. The embed starts in it at (53, 160).
  /** (50, 30) in the embed. */
  const MIDDLE = { x: 103, y: 190 };
  /** (290, 190) in the embed. */
  const FAR_EDGE = { x: 343, y: 350 };
  /** (20, 10) in the embed inside it. */
  const NESTED = { x: 273, y: 270 };
  /** Off the embed: (-33, -60) from its corner. */
  const OUTSIDE = { x: 20, y: 100 };

  function sent(harness: FrameTreeHarness) {
    return harness.dispatchedMouseCommands().map((command) => ({
      sessionId: command.sessionId,
      type: command.params["type"],
      x: Math.round(Number(command.params["x"]) * 1000) / 1000,
      y: Math.round(Number(command.params["y"]) * 1000) / 1000,
    }));
  }

  it("sends a wheel, a press and its drag out of the embed to the embed, at its places divided by the zoom", async () => {
    const harness = zoomedHarness();
    const releaseLease = await harness.ready();
    const held = {
      button: "left" as const,
      buttons: 1,
      clickCount: null,
      deltaX: null,
      deltaY: null,
    };

    await harness.session.dispatch(
      ROOT_TARGET,
      mouseCommand("mouseWheel", MIDDLE.x, MIDDLE.y),
    );
    await harness.session.dispatch(
      ROOT_TARGET,
      mouseCommand("mousePressed", MIDDLE.x, MIDDLE.y),
    );
    await harness.session.dispatch(
      ROOT_TARGET,
      pointerCommand("mouseMoved", OUTSIDE.x, OUTSIDE.y, held),
    );
    await harness.session.dispatch(
      ROOT_TARGET,
      mouseCommand("mouseReleased", OUTSIDE.x, OUTSIDE.y),
    );

    const sessionId = harness.sessionByFrameId.get("embed");
    expect(sent(harness)).toEqual([
      { sessionId, type: "mouseWheel", x: 25, y: 15 },
      { sessionId, type: "mousePressed", x: 25, y: 15 },
      { sessionId, type: "mouseMoved", x: -16.5, y: -30 },
      { sessionId, type: "mouseReleased", x: -16.5, y: -30 },
    ]);
    releaseLease();
  });

  it.each([
    {
      where: "near the embed's far edge",
      at: FAR_EDGE,
      frameId: "embed",
      placed: { x: 145, y: 95 },
    },
    {
      where: "on an embed inside the embed",
      at: NESTED,
      frameId: "inner",
      placed: { x: 10, y: 5 },
    },
  ])(
    "sends a press $where there, divided once by the zoom",
    async ({ at, frameId, placed }) => {
      const harness = zoomedHarness();
      const releaseLease = await harness.ready();

      await harness.session.dispatch(
        ROOT_TARGET,
        mouseCommand("mousePressed", at.x, at.y),
      );

      expect(sent(harness)).toEqual([
        {
          sessionId: harness.sessionByFrameId.get(frameId),
          type: "mousePressed",
          ...placed,
        },
      ]);
      releaseLease();
    },
  );

  it("divides the hover move sent to the embed the mouse leaves", async () => {
    const harness = zoomedHarness();
    const releaseLease = await harness.ready();

    await harness.session.dispatch(
      ROOT_TARGET,
      mouseCommand("mouseMoved", MIDDLE.x, MIDDLE.y),
    );
    await harness.session.dispatch(
      ROOT_TARGET,
      mouseCommand("mouseMoved", OUTSIDE.x, OUTSIDE.y),
    );

    const sessionId = harness.sessionByFrameId.get("embed");
    expect(sent(harness)).toEqual([
      // Entering the embed, the outer page is moved over its frame.
      { sessionId: undefined, type: "mouseMoved", ...MIDDLE },
      { sessionId, type: "mouseMoved", x: 25, y: 15 },
      { sessionId, type: "mouseMoved", x: -16.5, y: -30 },
      { sessionId: undefined, type: "mouseMoved", ...OUTSIDE },
    ]);
    releaseLease();
  });

  /** The person's mouse at `point`, which still has the zoom in it. */
  const personMouse = (
    harness: FrameTreeHarness,
    type: "mouseDown" | "mouseUp",
    point: { readonly x: number; readonly y: number },
  ) =>
    harness.session.sendPersonMouse(
      { type, x: 0, y: 0, button: "left", clickCount: 1, modifiers: [] },
      point,
      { point, isInFrame: true },
      () => true,
      () => undefined,
    );

  it("sends the person's mouse, whose point still has the zoom in it, to its place in the embed", async () => {
    const harness = zoomedHarness();
    const releaseLease = await harness.ready();
    const point = { x: MIDDLE.x * 2, y: MIDDLE.y * 2 };
    const click = (type: "mouseDown" | "mouseUp") =>
      personMouse(harness, type, point);

    // First a release whose press reached the page another way, then a click.
    await expect(click("mouseUp")).resolves.toBe("sent");
    await expect(click("mouseDown")).resolves.toBe("sent");
    await expect(click("mouseUp")).resolves.toBe("sent");

    const placed = {
      sessionId: harness.sessionByFrameId.get("embed"),
      x: 25,
      y: 15,
    };
    expect(sent(harness)).toEqual([
      { ...placed, type: "mouseReleased" },
      { ...placed, type: "mousePressed" },
      { ...placed, type: "mouseReleased" },
    ]);
    releaseLease();
  });

  /** Page pixels in the embed, both as they are and with the zoom taken out. */
  const WITH_ZOOM = { x: 140, y: 340 };
  const NO_ZOOM = {
    status: "rejected",
    reason: new Error("Could not read the page's zoom."),
  };

  it("sends nothing for the person's press when the page's zoom cannot be read", async () => {
    const harness = zoomedHarness();
    const releaseLease = await harness.ready();

    harness.failNextLayoutMetrics();
    const [pressed] = await Promise.allSettled([
      personMouse(harness, "mouseDown", WITH_ZOOM),
    ]);

    expect(sent(harness)).toEqual([]);
    expect(pressed).toEqual(NO_ZOOM);
    releaseLease();
  });

  it("keeps the person's press held when the page's zoom cannot be read for its release", async () => {
    const harness = zoomedHarness();
    const releaseLease = await harness.ready();
    await personMouse(harness, "mouseDown", WITH_ZOOM);
    const sessionId = harness.sessionByFrameId.get("embed");
    const pressed = { sessionId, type: "mousePressed", x: 8.5, y: 5 };

    harness.failNextLayoutMetrics();
    const [released] = await Promise.allSettled([
      personMouse(harness, "mouseUp", WITH_ZOOM),
    ]);

    expect(sent(harness)).toEqual([pressed]);
    expect(released).toEqual(NO_ZOOM);
    expect(harness.session.isPersonPressing()).toBe(true);

    await expect(
      harness.session.endPersonPress(
        {
          type: "mouseUp",
          x: 0,
          y: 0,
          button: "left",
          clickCount: 1,
          modifiers: [],
        },
        () => undefined,
      ),
    ).resolves.toBe(true);
    // Off the page, so that nothing there is taken for clicked.
    expect(sent(harness)).toEqual([
      pressed,
      { sessionId, type: "mouseReleased", x: -1, y: -1 },
    ]);
    releaseLease();
  });
});

describe("BrowserDebugSession the mouse in an embedded page of a zoomed tab, under the phone's density", () => {
  /** A point of the tab's page inside `oopif-a`, which counts it as (170, 50). */
  const IN_FRAME = { x: 210, y: 250 };
  /** Off the embed: (-20, -100) from its corner. */
  const OUTSIDE = { x: 20, y: 100 };

  async function zoomedTab(harness: FrameTreeHarness, isDense: boolean) {
    await harness.ready();
    if (isDense)
      await harness.session.setViewportDensityOverride({
        width: 390,
        height: 844,
        deviceScaleFactor: 2.5,
        scale: 2.5,
        boxScale: 2.5,
      });
    vi.spyOn(harness.webContents, "getZoomFactor").mockReturnValue(1.25);
    return harness;
  }

  const dispatch = (harness: FrameTreeHarness, command: BrowserCdpCommand) =>
    harness.session.dispatch(ROOT_TARGET, command);

  /** What the embed `frameId` was sent. */
  const sentTo = (harness: FrameTreeHarness, frameId: string) =>
    harness
      .dispatchedMouseCommands()
      .filter(
        ({ sessionId }) => sessionId === harness.sessionByFrameId.get(frameId),
      )
      .map(({ params }) => ({
        type: params["type"],
        x: Math.round(Number(params["x"]) * 1000) / 1000,
        y: Math.round(Number(params["y"]) * 1000) / 1000,
      }));

  const personMouse = (
    harness: FrameTreeHarness,
    type: "mouseDown" | "mouseUp",
    point: { readonly x: number; readonly y: number },
    isInFrame: boolean,
  ) =>
    harness.session.sendPersonMouse(
      { type, x: 0, y: 0, button: "left", clickCount: 1, modifiers: [] },
      point,
      { point, isInFrame },
      () => true,
      () => undefined,
    );

  it.each([
    { density: "under the density", isDense: true, place: { x: 136, y: 40 } },
    { density: "without it", isDense: false, place: { x: 170, y: 50 } },
  ])(
    "sends a click on an embed to its place in it, $density",
    async ({ isDense, place }) => {
      const tab = await zoomedTab(simpleCrossOriginHarness(), isDense);

      await dispatch(tab, mouseCommand("mousePressed", IN_FRAME.x, IN_FRAME.y));
      await dispatch(
        tab,
        mouseCommand("mouseReleased", IN_FRAME.x, IN_FRAME.y),
      );

      expect(sentTo(tab, "oopif-a")).toEqual([
        { type: "mousePressed", ...place },
        { type: "mouseReleased", ...place },
      ]);
    },
  );

  it("divides a drag out of the embed, its press, move and release", async () => {
    const tab = await zoomedTab(simpleCrossOriginHarness(), true);

    await dispatch(tab, mouseCommand("mousePressed", IN_FRAME.x, IN_FRAME.y));
    await dispatch(
      tab,
      pointerCommand("mouseMoved", OUTSIDE.x, OUTSIDE.y, {
        button: "left",
        buttons: 1,
        clickCount: null,
        deltaX: null,
        deltaY: null,
      }),
    );
    await dispatch(tab, mouseCommand("mouseReleased", OUTSIDE.x, OUTSIDE.y));

    expect(sentTo(tab, "oopif-a")).toEqual([
      { type: "mousePressed", x: 136, y: 40 },
      { type: "mouseMoved", x: -16, y: -80 },
      { type: "mouseReleased", x: -16, y: -80 },
    ]);
  });

  it("divides the place of a wheel step over the embed, and not its travel", async () => {
    const tab = await zoomedTab(simpleCrossOriginHarness(), true);

    await dispatch(tab, mouseCommand("mouseWheel", IN_FRAME.x, IN_FRAME.y));

    expect(sentTo(tab, "oopif-a")).toEqual([
      { type: "mouseWheel", x: 136, y: 40 },
    ]);
    expect(tab.dispatchedMouseCommands().at(-1)?.params).toMatchObject({
      deltaX: 0,
      // The density's travel, at any zoom.
      deltaY: 48,
    });
  });

  it("divides once on an embed inside an embed", async () => {
    const harness = simpleCrossOriginHarness();
    const outer = harness.documents.get("oopif-a");
    if (outer === undefined) throw new Error("expected the embedded page");
    outer.nodes = [
      {
        kind: "iframe",
        backendNodeId: 102,
        frameId: "inner",
        borderBox: { left: 100, top: 20, width: 200, height: 150 },
        inset: 0,
        transform: null,
        pointerEventsNone: false,
        shadowHosted: false,
      },
    ];
    harness.documents.set("inner", {
      frameId: "inner",
      parentFrameId: "oopif-a",
      outOfProcess: true,
      scrollX: 0,
      scrollY: 0,
      scale: 1,
      nodes: [],
    });
    const tab = await zoomedTab(harness, true);

    await dispatch(tab, mouseCommand("mousePressed", IN_FRAME.x, IN_FRAME.y));

    // (136, 40) in the outer embed, less the inner one's corner.
    expect(sentTo(tab, "inner")).toEqual([
      { type: "mousePressed", x: 36, y: 20 },
    ]);
  });

  it("divides the hover move sent to the embed the pointer leaves", async () => {
    const tab = await zoomedTab(simpleCrossOriginHarness(), true);

    await dispatch(tab, mouseCommand("mouseMoved", IN_FRAME.x, IN_FRAME.y));
    await dispatch(tab, mouseCommand("mouseMoved", OUTSIDE.x, OUTSIDE.y));

    expect(sentTo(tab, "oopif-a").at(-1)).toEqual({
      type: "mouseMoved",
      x: -16,
      y: -80,
    });
  });

  it("sends the release that ends the person's press off the page as it is", async () => {
    const tab = await zoomedTab(simpleCrossOriginHarness(), true);
    await personMouse(tab, "mouseDown", IN_FRAME, false);

    await tab.session.endPersonPress(
      {
        type: "mouseUp",
        x: 0,
        y: 0,
        button: "left",
        clickCount: 1,
        modifiers: [],
      },
      () => undefined,
    );

    expect(sentTo(tab, "oopif-a")).toEqual([
      { type: "mousePressed", x: 136, y: 40 },
      { type: "mouseReleased", x: -1, y: -1 },
    ]);
  });

  it("sends a release with no press known to an embed that starts where the tab does", async () => {
    const harness = simpleCrossOriginHarness();
    const root = harness.documents.get("root");
    if (root === undefined) throw new Error("expected the tab's page");
    root.nodes = root.nodes.map((node) =>
      node.kind === "iframe"
        ? { ...node, borderBox: { ...node.borderBox, left: 0, top: 0 } }
        : node,
    );
    const tab = await zoomedTab(harness, true);

    await expect(
      personMouse(tab, "mouseUp", { x: 200, y: 100 }, false),
    ).resolves.toBe("sent");

    expect(sentTo(tab, "oopif-a")).toEqual([
      { type: "mouseReleased", x: 160, y: 80 },
    ]);
  });
});
