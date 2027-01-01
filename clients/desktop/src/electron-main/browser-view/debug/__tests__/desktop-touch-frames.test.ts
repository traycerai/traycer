import { createContext, runInContext } from "node:vm";
import { afterEach, describe, expect, it, vi } from "vitest";
import { z } from "zod";
import type {
  BrowserCdpCommand,
  BrowserCdpTarget,
} from "@traycer/protocol/host/browser/contracts";
import { NATIVE_POINTER_DOCUMENT_CHANGED_MESSAGE } from "@traycer/protocol/host/browser/cdp-contracts";
import {
  GUEST_EMBED_ANSWER_CHANNEL,
  GUEST_EMBED_QUESTION_CHANNEL,
  type GuestEmbedPlace,
  type GuestEmbedQuestion,
} from "../../../../ipc-contracts/guest-embed-channel";
import { trackBrowserViewPopupGesture } from "../../manager/browser-view-popup-gesture";
import { BrowserDebugSession } from "../browser-debug-session";
import {
  DesktopTouchFrames,
  mapTouchPointsForDispatch,
  type DesktopTouchEmbed,
} from "../desktop-touch-frames";
import { TouchFingers, UNUSED_TOUCH_ID } from "../touch-fingers";
import { WindowTouch } from "../window-touch";
import {
  FakeWebContents,
  type RecordedCommand,
} from "./browser-debug-session-test-support";
import { PAGE_ROOT_NODE_ID, plainJudgement } from "./zoomed-drag-answers";

const ROOT_TARGET: BrowserCdpTarget = { kind: "root" };

const sentPointsSchema = z.array(
  z.object({ id: z.number(), x: z.number(), y: z.number() }),
);

interface Rect {
  readonly left: number;
  readonly top: number;
  readonly width: number;
  readonly height: number;
}

interface FrameNode {
  readonly kind: "iframe";
  readonly backendNodeId: number;
  readonly frameId: string;
  readonly borderBox: Rect;
  readonly inset: number;
}

interface ElementNode {
  readonly kind: "element";
  readonly backendNodeId: number;
  readonly rect: Rect;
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

/** A frame of the tab as main sees it, with the frames embedded in it. */
interface FrameFake {
  readonly frameTreeNodeId: number;
  readonly processId: number;
  readonly url: string;
  readonly frames: readonly FrameFake[];
  readonly isDestroyed: () => boolean;
}

let lastFrameTreeNodeId = 0;

function frameOf(processId: number, frames: readonly FrameFake[]): FrameFake {
  lastFrameTreeNodeId += 1;
  return {
    frameTreeNodeId: lastFrameTreeNodeId,
    processId,
    url: "",
    frames,
    isDestroyed: () => false,
  };
}

/** The frame main sees for the embedded page `frameId`, of another process. */
function embeddedFrame(frameId: string): FrameFake {
  return { ...frameOf(2, []), url: `https://frame.test/${frameId}` };
}

function subtreeOf(frame: FrameFake): FrameFake[] {
  return [frame, ...frame.frames.flatMap(subtreeOf)];
}

class TouchSceneHarness {
  readonly webContents = new FakeWebContents();
  readonly session: BrowserDebugSession;
  readonly documents = new Map<string, DocumentScene>();
  readonly sessionByFrameId = new Map<string, string>();
  readonly frameIdBySessionId = new Map<string, string>();
  private nextSessionSeq = 0;
  /** Whether the tab is on its way to another document. */
  pageChanging = false;
  /** Whether the frames of the page main looked at can't be read any more. */
  private isPageGone = false;
  /** The frames embedded in the tab's page, whose own process is 1. */
  readonly frames: FrameFake[] = [];
  /** What the guest's preload was asked. */
  readonly asked: GuestEmbedQuestion[] = [];
  private onQuestion: ((question: GuestEmbedQuestion) => void) | null = null;
  /** The embedded pages whose address is not the one made of their name. */
  readonly addresses = new Map<string, string>();
  /** An embedded page the browser's list of targets leaves out. */
  unlisted: string | null = null;
  /** How far the view of the tab's page has moved, as under a pinch zoom. */
  viewOffset = { x: 0, y: 0 };
  /** The ways on which something under a finger in an embedded page scrolls. */
  openWays: readonly string[] = [];

  constructor(scenes: readonly DocumentScene[]) {
    for (const scene of scenes) {
      this.documents.set(scene.frameId, scene);
    }
    this.session = new BrowserDebugSession({
      webContents: this.webContents,
      onDetached: () => undefined,
      interceptFileChooser: () => false,
      isPageChanging: () => this.pageChanging,
    });
    const embedded = this.frames;
    const read = (): FrameFake[] => {
      if (this.isPageGone)
        throw new Error(
          "Render frame was disposed before WebFrameMain could be accessed",
        );
      return embedded;
    };
    Object.defineProperty(this.webContents, "mainFrame", {
      value: {
        processId: 1,
        url: "https://example.test/root",
        isDestroyed: () => this.isPageGone,
        get frames(): FrameFake[] {
          return read();
        },
        get framesInSubtree(): FrameFake[] {
          return subtreeOf(frameOf(1, embedded));
        },
        send: (channel: string, question: GuestEmbedQuestion): void => {
          if (channel !== GUEST_EMBED_QUESTION_CHANNEL)
            throw new Error(`unexpected message ${channel}`);
          this.asked.push(question);
          this.onQuestion?.(question);
        },
      },
    });
    this.webContents.debugger.sendCommand = (method, params, sessionId) =>
      this.handleSendCommand(method, params, sessionId);
  }

  async ready(): Promise<() => void> {
    const lease = this.session.acquire();
    await lease.ready();
    return () => lease.release();
  }

  /** The page runs each matching command at once; the answers wait for `release`. */
  holdAnswer(matches: (command: RecordedCommand) => boolean): {
    readonly reached: Promise<void>;
    readonly release: () => void;
  } {
    const reached = Promise.withResolvers<void>();
    const released = Promise.withResolvers<void>();
    this.webContents.debugger.sendCommand = async (
      method,
      params,
      sessionId,
    ) => {
      const answer = await this.handleSendCommand(method, params, sessionId);
      if (matches({ method, params, sessionId })) {
        reached.resolve();
        await released.promise;
      }
      return answer;
    };
    return { reached: reached.promise, release: released.resolve };
  }

  /** A navigation of the tab starts, as the desktop tells its session. */
  startNavigation(): void {
    this.pageChanging = true;
    this.session.notifyTouchNavigationStarted();
  }

  commitNavigation(): void {
    this.pageChanging = false;
    this.session.notifyTouchNavigationStarted();
    this.session.notifyDocumentCommitted();
  }

  /** The next page comes, and takes the old one's frames with it. */
  replacePage(): void {
    this.isPageGone = true;
    for (const frame of this.frames.flatMap(subtreeOf))
      Object.assign(frame, { isDestroyed: () => true });
    this.commitNavigation();
  }

  nextQuestion(): Promise<GuestEmbedQuestion> {
    return new Promise((resolve) => {
      this.onQuestion = resolve;
    });
  }

  answer(id: string, isEmbed: boolean): void {
    this.webContents.emit("ipc-message", {}, GUEST_EMBED_ANSWER_CHANNEL, {
      id,
      isEmbed,
    });
  }

  /** What the preload says of an embedded page under the finger. */
  answerPlace(id: string, place: GuestEmbedPlace | null): void {
    this.webContents.emit("ipc-message", {}, GUEST_EMBED_ANSWER_CHANNEL, {
      id,
      isEmbed: true,
      place,
    });
  }

  /** Has the preload answer each question from now on with `place`. */
  tellPlace(place: GuestEmbedPlace | null): void {
    this.onQuestion = ({ id }) => this.answerPlace(id, place);
  }

  detachFrame(frameId: string): void {
    const sessionId = this.sessionByFrameId.get(frameId);
    this.documents.delete(frameId);
    if (sessionId !== undefined) {
      this.sessionByFrameId.delete(frameId);
      this.frameIdBySessionId.delete(sessionId);
      this.webContents.debugger.emitMessage(
        "Target.detachedFromTarget",
        { sessionId, targetId: frameId },
        undefined,
      );
    }
  }

  touchCommands(): readonly RecordedCommand[] {
    return this.webContents.debugger.commands.filter(
      (cmd) => cmd.method === "Input.dispatchTouchEvent",
    );
  }

  hitTestCommands(): readonly RecordedCommand[] {
    return this.webContents.debugger.commands.filter(
      (cmd) => cmd.method === "DOM.getNodeForLocation",
    );
  }

  /** An embedded page's own view does not move. */
  private viewOffsetFor(sessionId: string | undefined) {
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

    if (
      method === "Input.dispatchTouchEvent" ||
      method === "Input.dispatchMouseEvent"
    ) {
      if (sessionId !== undefined && !this.frameIdBySessionId.has(sessionId)) {
        return Promise.reject(new Error(`Session ${sessionId} is detached`));
      }
      return Promise.resolve({});
    }

    // What the app asks an embedded page as a finger lands, in this order.
    if (
      method === "Page.createIsolatedWorld" &&
      params["worldName"] === "traycerEmbedScroll"
    )
      return Promise.resolve({ executionContextId: 5 });
    if (method === "DOM.resolveNode")
      return Promise.resolve({ object: { objectId: "under" } });
    if (method === "Runtime.callFunctionOn")
      return Promise.resolve(
        params["serializationOptions"] === undefined
          ? { result: { objectId: "hosts" } }
          : {
              result: {
                type: "object",
                deepSerializedValue: {
                  type: "array",
                  value: [{ type: "string", value: this.openWays.join(" ") }],
                },
              },
            },
      );
    if (method === "Runtime.getProperties")
      return Promise.resolve({ result: [] });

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

    if (method === "Target.getTargetInfo") {
      const { frameId } = this.documentForSession(sessionId);
      return Promise.resolve({ targetInfo: { targetId: frameId } });
    }

    if (method === "Target.getTargets") {
      const targetInfos = [...this.documents.values()]
        .filter((doc) => doc.outOfProcess && doc.frameId !== this.unlisted)
        .map((doc) => ({
          targetId: doc.frameId,
          type: "iframe",
          parentFrameId: doc.parentFrameId,
          url:
            this.addresses.get(doc.frameId) ??
            `https://frame.test/${doc.frameId}`,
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

    if (method === "Page.getLayoutMetrics") {
      const doc = this.documentForSession(sessionId);
      const offset = this.viewOffsetFor(sessionId);
      return Promise.resolve({
        cssVisualViewport: {
          pageX: doc.scrollX + offset.x,
          pageY: doc.scrollY + offset.y,
          offsetX: offset.x,
          offsetY: offset.y,
          scale: doc.scale,
          clientWidth: 390,
          clientHeight: 844,
        },
        cssContentSize: { width: 390, height: 1200 },
      });
    }

    if (method === "DOM.getNodeForLocation") {
      const doc = this.documentForSession(sessionId);
      const viewX = Number(params["x"]) - doc.scrollX;
      const viewY = Number(params["y"]) - doc.scrollY;
      for (let i = doc.nodes.length - 1; i >= 0; i -= 1) {
        const node = doc.nodes[i];
        if (node === undefined) continue;
        const box = node.kind === "iframe" ? node.borderBox : node.rect;
        const left = box.left - doc.scrollX;
        const top = box.top - doc.scrollY;
        if (
          viewX >= left &&
          viewX < left + box.width &&
          viewY >= top &&
          viewY < top + box.height
        ) {
          return Promise.resolve({
            backendNodeId: node.backendNodeId,
            frameId: doc.frameId,
          });
        }
      }
      return Promise.reject(new Error("No node found at given location"));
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
      return node.kind === "iframe"
        ? Promise.resolve({
            node: { nodeName: "IFRAME", frameId: node.frameId },
          })
        : Promise.resolve({ node: { nodeName: "DIV" } });
    }

    if (method === "DOM.getBoxModel") {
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
      const bLeft = node.borderBox.left - doc.scrollX - offset.x;
      const bTop = node.borderBox.top - doc.scrollY - offset.y;
      const bRight = bLeft + node.borderBox.width;
      const bBottom = bTop + node.borderBox.height;
      const cLeft = bLeft + node.inset;
      const cTop = bTop + node.inset;
      const cRight = bRight - node.inset;
      const cBottom = bBottom - node.inset;
      return Promise.resolve({
        model: {
          border: [bLeft, bTop, bRight, bTop, bRight, bBottom, bLeft, bBottom],
          content: [cLeft, cTop, cRight, cTop, cRight, cBottom, cLeft, cBottom],
          width: node.borderBox.width,
          height: node.borderBox.height,
        },
      });
    }

    return Promise.resolve({});
  }
}

function twoOopifScenes(): readonly DocumentScene[] {
  return [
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
          rect: { left: 0, top: 0, width: 800, height: 844 },
        },
        {
          kind: "iframe",
          backendNodeId: 20,
          frameId: "oopif-a",
          borderBox: { left: 20, top: 200, width: 280, height: 220 },
          inset: 10,
        },
        {
          kind: "iframe",
          backendNodeId: 21,
          frameId: "oopif-b",
          borderBox: { left: 320, top: 200, width: 280, height: 220 },
          inset: 0,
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
          rect: { left: 0, top: 0, width: 260, height: 200 },
        },
      ],
    },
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
          rect: { left: 0, top: 0, width: 280, height: 220 },
        },
      ],
    },
  ];
}

/** The session of an embedded page, attached once. */
async function attachedFrameSession(
  harness: TouchSceneHarness,
  frameId: string,
) {
  let sid = harness.sessionByFrameId.get(frameId);
  if (sid === undefined) {
    const attached = await harness.webContents.debugger.sendCommand(
      "Target.attachToTarget",
      { targetId: frameId, flatten: true },
      undefined,
    );
    if (
      typeof attached !== "object" ||
      attached === null ||
      !("sessionId" in attached) ||
      typeof attached.sessionId !== "string"
    ) {
      return null;
    }
    sid = attached.sessionId;
  }
  const sessionId = sid;
  return {
    sessionId,
    isLive: () => harness.sessionByFrameId.get(frameId) === sessionId,
  };
}

/**
 * A page zoomed to 2 with two embedded pages, drawn at half size. `verdicts`
 * says whose a drag is by the element asked about: the tab's unless named.
 */
async function zoomedEmbedTab(verdicts: ReadonlyMap<number, "outer" | "page">) {
  const harness = new TouchSceneHarness(
    twoOopifScenes().map((document) =>
      document.frameId === "root" ? { ...document, scale: 2 } : document,
    ),
  );
  await harness.ready();
  const { session, webContents } = harness;
  const wheeled = Promise.withResolvers<void>();
  const cancelAnswers: Array<Promise<unknown>> = [];
  const answer = webContents.debugger.sendCommand;
  webContents.debugger.sendCommand = async (method, params, sessionId) => {
    // The root element of that session's page, the last the walk lists.
    if (
      method === "DOM.describeNode" &&
      (params["objectId"] !== undefined ||
        params["backendNodeId"] === PAGE_ROOT_NODE_ID)
    )
      return {
        node: {
          frameId: harness.frameIdBySessionId.get(String(sessionId)),
        },
      };
    const answered = answer(method, params, sessionId);
    if (method === "Input.dispatchMouseEvent") wheeled.resolve();
    if (params["type"] === "touchCancel") cancelAnswers.push(answered);
    const sent = await answered;
    const expression = String(params["expression"]);
    if (method === "Page.createIsolatedWorld") return { executionContextId: 3 };
    if (method === "DOM.resolveNode")
      return { object: { objectId: String(params["backendNodeId"]) } };
    if (method === "Runtime.callFunctionOn")
      return String(params["functionDeclaration"]).includes("fingerX")
        ? plainJudgement(verdicts.get(Number(params["objectId"])) ?? "top")
        : { result: { objectId: "hosts" } };
    if (method === "Runtime.getProperties")
      return { result: [{ name: "0", value: { objectId: "root" } }] };
    if (expression.includes("moveHeard.then"))
      return { result: { value: false } };
    return expression.includes("?.pinchPolicy(")
      ? {
          result: {
            value: { allowed: true, isKept: false, minScale: 1, maxScale: 5 },
          },
        }
      : sent;
  };
  await session.setTouchEmulation(true);
  const send = async (
    type: TouchCommand["type"],
    points: TouchCommand["touchPoints"],
  ) => {
    const outcome = await session.dispatchAround(
      ROOT_TARGET,
      touchCommand(type, points),
      session.inputResetCount(),
      // The window draws the page at half size.
      (dispatch) => dispatch(0.5),
      () => null,
    );
    expect(outcome).toMatchObject({ ok: true });
    return outcome;
  };
  /** Without the lifts that only set Chromium's finger count right. */
  const touches = () =>
    harness
      .touchCommands()
      .filter(({ params }) => params["type"] !== "touchEnd")
      .map(({ sessionId, params }) => ({
        sessionId,
        type: params["type"],
        touchPoints: params["touchPoints"],
      }));
  return {
    harness,
    send,
    touches,
    wheeled: wheeled.promise,
    cancelAnswers,
  };
}

type TouchCommand = Extract<
  BrowserCdpCommand,
  { readonly kind: "cdpDispatchTouchEvent" }
>;

function touchCommand(
  type: "touchStart" | "touchMove" | "touchEnd" | "touchCancel",
  touchPoints: ReadonlyArray<{
    readonly x: number;
    readonly y: number;
    readonly id: number;
  }>,
) {
  return {
    kind: "cdpDispatchTouchEvent" as const,
    type,
    touchPoints: touchPoints.map((pt) => ({ x: pt.x, y: pt.y, id: pt.id })),
    modifiers: null,
    timestamp: null,
    frameDocument: null,
  };
}

/** The furthest that one command puts a finger from where the last had it. */
const longestStep = (
  commands: ReadonlyArray<
    ReadonlyArray<{
      readonly id: number;
      readonly x: number;
      readonly y: number;
    }>
  >,
): number =>
  Math.max(
    ...commands.slice(1).flatMap((fingers, index) =>
      fingers.map((finger) => {
        const last = commands[index]?.find(({ id }) => id === finger.id);
        return last === undefined
          ? 0
          : Math.hypot(finger.x - last.x, finger.y - last.y);
      }),
    ),
  );

const FINGER_DOWN = {
  type: "touchStart",
  touchPoints: [{ id: 1, x: 50, y: 50 }],
} as const;

/** Frames whose every touch lands in one out-of-process iframe. */
function framesOverOneOopif() {
  const sent: RecordedCommand[] = [];
  const page: {
    live: boolean;
    changing: boolean;
    embed: DesktopTouchEmbed | null;
    frameTook: number | null;
    answerTouchSwitch: (enabled: boolean) => Promise<unknown>;
  } = {
    live: true,
    changing: false,
    embed: null,
    frameTook: null,
    answerTouchSwitch: (_enabled: boolean): Promise<unknown> =>
      Promise.resolve({}),
  };
  const window = new WindowTouch();
  const frames = new DesktopTouchFrames({
    embedZoom: () => 1,
    enterEmbed: () => undefined,
    send: async (method, params, sessionId) => {
      sent.push({ method, params, sessionId });
      if (method === "Page.getLayoutMetrics") {
        return {
          cssVisualViewport: {
            pageX: 0,
            pageY: 0,
            offsetX: 0,
            offsetY: 0,
            scale: 1,
          },
        };
      }
      if (method === "DOM.getNodeForLocation") {
        // An embedded page found past the debugger holds none of its own.
        if (page.embed !== null && sessionId !== undefined) return {};
        return { backendNodeId: 20, frameId: "root" };
      }
      if (method === "DOM.describeNode") {
        return { node: { frameId: "oopif-1" } };
      }
      if (method === "DOM.getBoxModel") {
        return {
          model: {
            border: [0, 0, 200, 0, 200, 200, 0, 200],
            content: [0, 0, 200, 0, 200, 200, 0, 200],
            width: 200,
            height: 200,
          },
        };
      }
      if (method === "Emulation.setTouchEmulationEnabled") {
        return page.answerTouchSwitch(params["enabled"] === true);
      }
      if (
        page.frameTook !== null &&
        method === "Page.createIsolatedWorld" &&
        params["worldName"] === "traycerTouchDrawn"
      ) {
        return { executionContextId: 1 };
      }
      if (page.frameTook !== null && method === "Runtime.evaluate") {
        return { result: { type: "number", value: page.frameTook } };
      }
      return {};
    },
    frameSession: async () => ({
      sessionId: "oopif-session-1",
      isLive: () => page.live,
    }),
    isPageChanging: () => page.changing,
    embedAt: () => Promise.resolve(page.embed),
    windowTouch: () => window,
    settleTouch: () => undefined,
  });
  return { frames, sent, page };
}

/** Each touch switch sent to a child session, in order. */
function childTouchSwitches(commands: readonly RecordedCommand[]) {
  return commands
    .filter(
      (cmd) =>
        cmd.method === "Emulation.setTouchEmulationEnabled" &&
        cmd.sessionId !== undefined,
    )
    .map((cmd) => ({
      sessionId: cmd.sessionId,
      enabled: cmd.params["enabled"],
    }));
}

/** The tab's page answers who has two fingers. Returns what it was asked. */
function answerPinchPolicy(
  harness: TouchSceneHarness,
  policyOf: (question: string) => {
    readonly allowed: boolean;
    readonly isKept: boolean;
  },
): readonly string[] {
  const fake = harness.webContents.debugger;
  const answer = fake.sendCommand;
  const questions: string[] = [];
  fake.sendCommand = async (method, params, sessionId) => {
    const sent = await answer(method, params, sessionId);
    if (method === "Page.createIsolatedWorld") return { executionContextId: 1 };
    const expression = String(params["expression"]);
    if (!expression.includes("?.pinchPolicy(")) return sent;
    questions.push(expression);
    return {
      result: {
        value: { ...policyOf(expression), minScale: 1, maxScale: 5 },
      },
    };
  };
  return questions;
}

/**
 * Runs the immediates that the touch settling waits on, up to three in a row.
 * The fake clock puts one made during a tick a millisecond ahead, out of reach
 * of an advance by zero.
 */
async function letChromiumReturn(): Promise<void> {
  await vi.advanceTimersByTimeAsync(3);
}

async function letMicrotasksRun(): Promise<void> {
  for (let turn = 0; turn < 30; turn += 1) {
    await Promise.resolve();
  }
}

describe("DesktopTouchFrames", () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  it("grants a frame tap once, during the actual lift, and never for a drag", async () => {
    const harness = new TouchSceneHarness(twoOopifScenes());
    const release = await harness.ready();
    const gesture = trackBrowserViewPopupGesture(
      harness.webContents,
      () => 1_000,
    );
    const send = async (step: TouchCommand) => {
      harness.session.touchArrived(step, true);
      await expect(
        harness.session.dispatch(ROOT_TARGET, step),
      ).resolves.toMatchObject({ ok: true });
    };
    const point = { id: 1, x: 100, y: 260 };
    const grants: boolean[] = [];
    harness.webContents.debugger.onSendCommand = ({
      method,
      params,
      sessionId,
    }) => {
      if (
        method === "Input.dispatchTouchEvent" &&
        sessionId !== undefined &&
        params["type"] === "touchEnd"
      ) {
        grants.push(gesture.consume());
      }
    };
    await send(touchCommand("touchStart", [point]));
    expect(gesture.consume()).toBe(false);
    await send(touchCommand("touchEnd", []));
    expect(gesture.consume()).toBe(false);
    await send(touchCommand("touchStart", [point]));
    await send(touchCommand("touchMove", [{ ...point, y: 310 }]));
    await send(touchCommand("touchEnd", []));
    expect(grants).toEqual([true, false]);
    gesture.dispose();
    release();
  });

  it.each([false, true])(
    "a failed lift revokes only its own tap (later press: %s)",
    async (laterPress) => {
      const harness = new TouchSceneHarness(twoOopifScenes());
      const release = await harness.ready();
      const gesture = trackBrowserViewPopupGesture(
        harness.webContents,
        () => 1_000,
      );
      const press = touchCommand("touchStart", [{ id: 1, x: 100, y: 260 }]);
      harness.session.touchArrived(press, true);
      await harness.session.dispatch(ROOT_TARGET, press);
      const send = harness.webContents.debugger.sendCommand;
      let sentLift = false;
      harness.webContents.debugger.sendCommand = (
        method,
        params,
        sessionId,
      ) => {
        if (
          method !== "Input.dispatchTouchEvent" ||
          params["type"] !== "touchEnd"
        )
          return send(method, params, sessionId);
        sentLift = true;
        if (laterPress)
          harness.webContents.emit("input-event", {}, { type: "rawKeyDown" });
        return Promise.reject(new Error("lift refused"));
      };
      const lift = touchCommand("touchEnd", []);
      harness.session.touchArrived(lift, true);
      await expect(
        harness.session.dispatch(ROOT_TARGET, lift),
      ).resolves.toMatchObject({ ok: false });
      expect(sentLift).toBe(true);
      expect(gesture.consume()).toBe(laterPress);
      gesture.dispose();
      release();
    },
  );

  it("pins 0 -> 1 to root or OOPIF via hit-test + box model, reuses pinned OOPIF across 2nd-5th contacts without hopping, and resolves fresh after -> 0", async () => {
    const sent: RecordedCommand[] = [];
    const harness = new TouchSceneHarness(twoOopifScenes());
    await harness.ready();
    harness.webContents.debugger.commands.length = 0;

    const window = new WindowTouch();
    const frames = new DesktopTouchFrames({
      embedZoom: () => 1,
      enterEmbed: () => undefined,
      send: async (method, params, sessionId) => {
        const res = await harness.webContents.debugger.sendCommand(
          method,
          params,
          sessionId,
        );
        sent.push({ method, params, sessionId });
        return res;
      },
      frameSession: (frameId) => attachedFrameSession(harness, frameId),
      isPageChanging: () => false,
      embedAt: () => Promise.resolve(null),
      windowTouch: () => window,
      settleTouch: () => undefined,
    });

    // Touch on border inset of oopif-a (x=25 inside borderBox [20..300], left of content [30..290]) stays on top.
    const borderPlan = await frames.plan({
      type: "touchStart",
      touchPoints: [{ id: 1, x: 25, y: 250 }],
    });
    expect(borderPlan.recipient).toEqual({ kind: "top" });
    expect(borderPlan.sessionId).toBeUndefined();
    expect(borderPlan.previousContactCount).toBe(0);
    expect(borderPlan.nextContactCount).toBe(1);
    borderPlan.commit();
    expect(frames.hasActiveContacts()).toBe(true);

    const endBorder = await frames.plan({ type: "touchEnd", touchPoints: [] });
    endBorder.commit();
    expect(frames.hasActiveContacts()).toBe(false);
    expect(frames.pinnedRecipient()).toBeNull();

    // 0 -> 1 inside oopif-a's content box pins to oopif-a and enables touch emulation on it once.
    const first = await frames.plan({
      type: "touchStart",
      touchPoints: [{ id: 1, x: 100, y: 260 }],
    });
    expect(first.recipient.kind).toBe("oopif");
    const sessionA = first.sessionId;
    expect(sessionA).toBeTruthy();
    expect(first.previousContactCount).toBe(0);
    expect(first.nextContactCount).toBe(1);
    first.commit();

    expect(
      sent.filter(
        (cmd) =>
          cmd.method === "Emulation.setTouchEmulationEnabled" &&
          cmd.sessionId === sessionA,
      ),
    ).toEqual([
      {
        method: "Emulation.setTouchEmulationEnabled",
        params: { enabled: true, maxTouchPoints: 5 },
        sessionId: sessionA,
      },
    ]);

    const hitTestsAfterPin = harness.hitTestCommands().length;

    // 2nd through 5th fingers land over sibling oopif-b and root: must stay pinned to oopif-a with zero hit tests.
    const contacts = [
      { id: 1, x: 100, y: 260 },
      { id: 2, x: 400, y: 260 },
      { id: 3, x: 10, y: 20 },
      { id: 4, x: 450, y: 300 },
      { id: 5, x: 500, y: 350 },
    ] as const;
    for (let count = 2; count <= 5; count += 1) {
      const addFinger = await frames.plan({
        type: "touchStart",
        touchPoints: contacts.slice(0, count),
      });
      expect(addFinger.sessionId).toBe(sessionA);
      expect(addFinger.previousContactCount).toBe(count - 1);
      expect(addFinger.nextContactCount).toBe(count);
      addFinger.commit();
    }

    const movePlan = await frames.plan({
      type: "touchMove",
      touchPoints: contacts.map((pt) => ({ ...pt, y: pt.y + 10 })),
    });
    expect(movePlan.sessionId).toBe(sessionA);
    expect(movePlan.nextContactCount).toBe(5);
    movePlan.commit();

    for (let remaining = 4; remaining >= 1; remaining -= 1) {
      const lift = await frames.plan({
        type: "touchEnd",
        touchPoints: contacts.slice(remaining, remaining + 1),
      });
      expect(lift.sessionId).toBe(sessionA);
      expect(lift.previousContactCount).toBe(remaining + 1);
      expect(lift.nextContactCount).toBe(remaining);
      lift.commit();
      expect(frames.pinnedRecipient()).toEqual(first.recipient);
    }

    expect(harness.hitTestCommands()).toHaveLength(hitTestsAfterPin);
    expect(harness.sessionByFrameId.has("oopif-b")).toBe(false);

    const finalLift = await frames.plan({
      type: "touchEnd",
      touchPoints: [],
    });
    expect(finalLift.sessionId).toBe(sessionA);
    expect(finalLift.nextContactCount).toBe(0);
    finalLift.commit();
    expect(frames.pinnedRecipient()).toBeNull();
    expect(frames.hasActiveContacts()).toBe(false);

    const overB = await frames.plan({
      type: "touchStart",
      touchPoints: [{ id: 6, x: 400, y: 260 }],
    });
    expect(overB.recipient.kind).toBe("oopif");
    expect(overB.sessionId).toBe(harness.sessionByFrameId.get("oopif-b"));
    overB.commit();

    const failedMove = await frames.plan({
      type: "touchEnd",
      touchPoints: [],
    });
    failedMove.commit();
    expect(frames.hasActiveContacts()).toBe(false);

    const pendingFirst = await frames.plan({
      type: "touchStart",
      touchPoints: [{ id: 7, x: 100, y: 260 }],
    });
    pendingFirst.commit();
    pendingFirst.rollback();
    expect(frames.hasActiveContacts()).toBe(false);
    expect(frames.pinnedRecipient()).toBeNull();
  });

  it.each(["touchEnd", "touchCancel"] as const)(
    "says the touch is busy until 350 ms after its %s, which the page has been sent by then",
    async (end) => {
      const harness = new TouchSceneHarness(twoOopifScenes());
      const release = await harness.ready();
      vi.useFakeTimers();
      expect(harness.session.isTouchBusy()).toBe(false);
      await expect(harness.session.whenTouchSettled()).resolves.toBeUndefined();

      await harness.session.dispatch(
        ROOT_TARGET,
        touchCommand("touchStart", [{ id: 1, x: 100, y: 260 }]),
      );
      /** The touches the page had been sent when the wait settled. */
      const sentAtLift: unknown[] = [];
      let lifted = false;
      const touchUp = harness.session.whenTouchSettled().then(() => {
        lifted = true;
        sentAtLift.push(
          ...harness.touchCommands().map((command) => command.params["type"]),
        );
      });
      await harness.session.dispatch(
        ROOT_TARGET,
        touchCommand("touchMove", [{ id: 1, x: 100, y: 250 }]),
      );
      expect(harness.session.isTouchBusy()).toBe(true);
      expect(lifted).toBe(false);

      await harness.session.dispatch(ROOT_TARGET, touchCommand(end, []));

      await vi.advanceTimersByTimeAsync(349);
      expect(lifted).toBe(false);
      expect(harness.session.isTouchBusy()).toBe(true);
      await vi.advanceTimersByTimeAsync(1);
      await touchUp;
      expect(sentAtLift.at(-1)).toBe(end);
      expect(harness.session.isTouchBusy()).toBe(false);
      release();
    },
  );

  it.each([
    {
      how: "reaches the page",
      spoil: (_harness: TouchSceneHarness) => undefined,
      ok: true,
    },
    {
      // Refused after it was counted as landed.
      how: "the page refuses",
      spoil: (harness: TouchSceneHarness) => {
        const send = harness.webContents.debugger.sendCommand;
        harness.webContents.debugger.sendCommand = (
          method,
          params,
          sessionId,
        ) =>
          method === "Input.dispatchTouchEvent"
            ? Promise.reject(new Error("refused"))
            : send(method, params, sessionId);
      },
      ok: false,
    },
    {
      // Refused before it was ever sent.
      how: "a fresh attachment cuts off",
      spoil: (harness: TouchSceneHarness) => harness.session.renewAttachment(),
      ok: false,
    },
  ])(
    "counts a first finger as down on its way to the page, and after it only if it got there: one that $how",
    async ({ spoil, ok }) => {
      const harness = new TouchSceneHarness(twoOopifScenes());
      const release = await harness.ready();
      vi.useFakeTimers();
      const onItsWay = harness.holdAnswer(
        (command) => command.method === "Page.getLayoutMetrics",
      );
      const sent = harness.session.dispatch(
        ROOT_TARGET,
        touchCommand("touchStart", [{ id: 1, x: 100, y: 260 }]),
      );
      await onItsWay.reached;
      expect(harness.session.isTouchBusy()).toBe(true);
      let settled = false;
      const touchUp = harness.session.whenTouchSettled().then(() => {
        settled = true;
      });

      spoil(harness);
      onItsWay.release();

      await expect(sent).resolves.toMatchObject({ ok });
      // A finger that is down keeps the wait open until its lift.
      await vi.advanceTimersByTimeAsync(350);
      expect(harness.session.isTouchBusy()).toBe(ok);
      expect(settled).toBe(!ok);
      if (ok) {
        await harness.session.dispatch(
          ROOT_TARGET,
          touchCommand("touchEnd", []),
        );
        await vi.advanceTimersByTimeAsync(350);
      }
      await touchUp;
      release();
    },
  );

  it("holds nothing back once a finger is down: its moves, a second finger and the lift", async () => {
    const harness = new TouchSceneHarness(twoOopifScenes());
    const release = await harness.ready();
    const first = { id: 1, x: 100, y: 260 };
    const second = { id: 2, x: 120, y: 260 };
    await harness.session.dispatch(
      ROOT_TARGET,
      touchCommand("touchStart", [first]),
    );
    // A switch that never ends.
    harness.session.holdTouchStart(Promise.withResolvers<void>().promise);

    for (const step of [
      touchCommand("touchMove", [first]),
      touchCommand("touchStart", [first, second]),
      touchCommand("touchEnd", []),
    ]) {
      await expect(
        harness.session.dispatch(ROOT_TARGET, step),
      ).resolves.toMatchObject({ ok: true });
    }
    release();
  });

  it("holds the second tap of a double tap back for a switch, and counts it as on its way", async () => {
    const harness = new TouchSceneHarness(twoOopifScenes());
    const release = await harness.ready();
    vi.useFakeTimers();
    const tap = touchCommand("touchStart", [{ id: 1, x: 100, y: 260 }]);
    await harness.session.dispatch(ROOT_TARGET, tap);
    await harness.session.dispatch(ROOT_TARGET, touchCommand("touchEnd", []));
    const switched = Promise.withResolvers<void>();
    harness.session.holdTouchStart(switched.promise);
    const onItsWay = harness.holdAnswer(
      (command) => command.method === "Page.getLayoutMetrics",
    );
    const sentBefore = harness.touchCommands().length;

    const second = harness.session.dispatch(ROOT_TARGET, tap);
    await vi.advanceTimersByTimeAsync(0);
    expect(harness.touchCommands()).toHaveLength(sentBefore);

    switched.resolve();
    await onItsWay.reached;
    // Past the first tap's 350 ms.
    await vi.advanceTimersByTimeAsync(350);
    expect(harness.session.isTouchBusy()).toBe(true);
    onItsWay.release();
    await expect(second).resolves.toMatchObject({ ok: true });
    release();
  });

  const isLift = (command: RecordedCommand): boolean =>
    command.method === "Input.dispatchTouchEvent" &&
    command.params["type"] === "touchEnd";

  it.each(["detach", "other", "key", "cancel"])(
    "keeps the pending lift tied to its own document and contact (%s)",
    async (kind) => {
      const harness = new TouchSceneHarness(twoOopifScenes());
      const release = await harness.ready();
      if (kind === "other") await attachedFrameSession(harness, "oopif-b");
      vi.useFakeTimers();
      const gesture = trackBrowserViewPopupGesture(harness.webContents, () =>
        Date.now(),
      );
      const down = touchCommand("touchStart", [{ id: 1, x: 100, y: 260 }]);
      harness.session.touchArrived(down, true);
      await harness.session.dispatch(ROOT_TARGET, down);
      const answer = harness.holdAnswer(isLift);
      const up = touchCommand("touchEnd", []);
      harness.session.touchArrived(up, true);
      const result = harness.session.dispatch(ROOT_TARGET, up);
      await answer.reached;
      if (kind === "key")
        harness.webContents.emit("input-event", {}, { type: "rawKeyDown" });
      if (kind === "cancel") await harness.session.resetTouchViewport();
      else {
        const frameId = kind === "other" ? "oopif-b" : "oopif-a";
        expect(harness.sessionByFrameId.has(frameId)).toBe(true);
        harness.detachFrame(frameId);
      }
      await vi.advanceTimersByTimeAsync(100);
      const first = gesture.consume();
      const second = gesture.consume();
      answer.release();
      await result;
      release();
      gesture.dispose();
      expect(second).toBe(false);
      expect(first).toBe(kind === "other" || kind === "key");
    },
  );

  it("stays busy until 350 ms after the page answers the lift, however late that is", async () => {
    const harness = new TouchSceneHarness(twoOopifScenes());
    const release = await harness.ready();
    vi.useFakeTimers();
    await harness.session.dispatch(
      ROOT_TARGET,
      touchCommand("touchStart", [{ id: 1, x: 100, y: 260 }]),
    );
    const answer = harness.holdAnswer(isLift);
    let settled = false;
    const touchSettled = harness.session.whenTouchSettled().then(() => {
      settled = true;
    });
    const lift = harness.session.dispatch(
      ROOT_TARGET,
      touchCommand("touchEnd", []),
    );
    await answer.reached;

    await vi.advanceTimersByTimeAsync(1_000);
    expect(harness.session.isTouchBusy()).toBe(true);
    expect(settled).toBe(false);

    answer.release();
    await lift;
    await vi.advanceTimersByTimeAsync(349);
    expect(harness.session.isTouchBusy()).toBe(true);
    expect(settled).toBe(false);
    await vi.advanceTimersByTimeAsync(1);
    await touchSettled;
    expect(harness.session.isTouchBusy()).toBe(false);
    release();
  });

  it("puts the finger of a refused lift back down, and ends busy 350 ms after the cancel that follows", async () => {
    const harness = new TouchSceneHarness(twoOopifScenes());
    const release = await harness.ready();
    vi.useFakeTimers();
    await harness.session.dispatch(
      ROOT_TARGET,
      touchCommand("touchStart", [{ id: 1, x: 100, y: 260 }]),
    );
    const send = harness.webContents.debugger.sendCommand;
    harness.webContents.debugger.sendCommand = (method, params, sessionId) =>
      isLift({ method, params, sessionId })
        ? Promise.reject(new Error("refused"))
        : send(method, params, sessionId);

    await expect(
      harness.session.dispatch(ROOT_TARGET, touchCommand("touchEnd", [])),
    ).resolves.toMatchObject({ ok: false });
    // The page never had the lift.
    await vi.advanceTimersByTimeAsync(1_000);
    expect(harness.session.isTouchBusy()).toBe(true);

    await harness.session.dispatch(
      ROOT_TARGET,
      touchCommand("touchCancel", []),
    );
    await vi.advanceTimersByTimeAsync(349);
    expect(harness.session.isTouchBusy()).toBe(true);
    await vi.advanceTimersByTimeAsync(1);
    expect(harness.session.isTouchBusy()).toBe(false);
    release();
  });

  it("takes a second tap that starts while the first lift is unanswered for a first finger", async () => {
    const harness = new TouchSceneHarness(twoOopifScenes());
    const release = await harness.ready();
    vi.useFakeTimers();
    await harness.session.dispatch(
      ROOT_TARGET,
      touchCommand("touchStart", [{ id: 1, x: 100, y: 260 }]),
    );
    const answer = harness.holdAnswer(isLift);
    const lift = harness.session.dispatch(
      ROOT_TARGET,
      touchCommand("touchEnd", []),
    );
    await answer.reached;
    const switched = Promise.withResolvers<void>();
    harness.session.holdTouchStart(switched.promise);
    const sentBefore = harness.touchCommands().length;

    // Over the other embedded page.
    const second = harness.session.dispatch(
      ROOT_TARGET,
      touchCommand("touchStart", [{ id: 2, x: 400, y: 260 }]),
    );
    await vi.advanceTimersByTimeAsync(0);
    expect(harness.touchCommands()).toHaveLength(sentBefore);
    switched.resolve();

    await expect(second).resolves.toMatchObject({ ok: true });
    expect(harness.touchCommands().at(-1)?.sessionId).toBe(
      harness.sessionByFrameId.get("oopif-b"),
    );
    answer.release();
    await lift;
    release();
  });

  it.each([
    {
      how: "the frames are reset for a fresh attachment",
      drop: async (harness: TouchSceneHarness) =>
        harness.session.renewAttachment(),
    },
    {
      how: "the tab is handed back, which cancels the touch",
      drop: (harness: TouchSceneHarness) =>
        harness.session.resetTouchViewport(),
    },
    {
      how: "its embedded page goes away",
      drop: async (harness: TouchSceneHarness) =>
        harness.detachFrame("oopif-a"),
    },
  ])("stops waiting for a lift's answer once $how", async ({ drop }) => {
    const harness = new TouchSceneHarness(twoOopifScenes());
    const release = await harness.ready();
    vi.useFakeTimers();
    await harness.session.dispatch(
      ROOT_TARGET,
      touchCommand("touchStart", [{ id: 1, x: 100, y: 260 }]),
    );
    // Never answered.
    const answer = harness.holdAnswer(isLift);
    void harness.session.dispatch(ROOT_TARGET, touchCommand("touchEnd", []));
    await answer.reached;
    await vi.advanceTimersByTimeAsync(60_000);
    expect(harness.session.isTouchBusy()).toBe(true);

    await drop(harness);

    await vi.advanceTimersByTimeAsync(349);
    expect(harness.session.isTouchBusy()).toBe(true);
    await vi.advanceTimersByTimeAsync(1);
    expect(harness.session.isTouchBusy()).toBe(false);
    release();
  });

  describe("a renewal with a finger the page has not let go of", () => {
    /** A point of the tab's own page, and one of the first embedded page. */
    const OWN = { id: 1, x: 100, y: 600 };
    const EMBEDDED = { id: 1, x: 100, y: 260 };

    const isTouchStep = (command: RecordedCommand): boolean =>
      command.method === "Input.dispatchTouchEvent";

    /** Matching commands reach the page and go unanswered until `release`. */
    function silence(
      harness: TouchSceneHarness,
      matches: (command: RecordedCommand) => boolean,
    ): () => void {
      const released = Promise.withResolvers<void>();
      const run = harness.webContents.debugger.sendCommand;
      harness.webContents.debugger.sendCommand = async (
        method,
        params,
        sessionId,
      ) => {
        const answer = await run(method, params, sessionId);
        if (matches({ method, params, sessionId })) await released.promise;
        return answer;
      };
      return released.resolve;
    }

    /** The tab's own page no longer says its size, until `release`. */
    const silenceSize = (harness: TouchSceneHarness): (() => void) =>
      silence(
        harness,
        ({ method, sessionId }) =>
          method === "Page.getLayoutMetrics" && sessionId === undefined,
      );

    /** How `work` has ended so far; empty while it is still waiting. */
    function outcomeOf(work: Promise<unknown>): readonly string[] {
      const outcome: string[] = [];
      void work.then(
        () => outcome.push("fulfilled"),
        () => outcome.push("rejected"),
      );
      return outcome;
    }

    const PHONE_SIZE = {
      width: 390,
      height: 844,
      deviceScaleFactor: 2.5,
      scale: 1,
      boxScale: 1,
    };

    const sizeCommands = (harness: TouchSceneHarness) =>
      harness.webContents.debugger.commands.filter(
        ({ method }) =>
          method === "Emulation.setDeviceMetricsOverride" ||
          method === "Emulation.clearDeviceMetricsOverride",
      );

    /** The tab's page hangs: it answers neither a touch step nor its size. */
    function hang(harness: TouchSceneHarness) {
      const step = harness.holdAnswer(isTouchStep);
      const answerSize = silenceSize(harness);
      return { answerStep: step.release, answerSize };
    }

    async function fingerDown(point: typeof OWN) {
      const harness = new TouchSceneHarness(twoOopifScenes());
      const release = await harness.ready();
      vi.useFakeTimers();
      await harness.session.dispatch(
        ROOT_TARGET,
        touchCommand("touchStart", [point]),
      );
      const detach = vi.spyOn(harness.webContents.debugger, "detach");
      const attach = vi.spyOn(harness.webContents.debugger, "attach");
      harness.webContents.debugger.commands.length = 0;
      const sent = () =>
        harness.touchCommands().map(({ sessionId, params }) => ({
          sessionId,
          type: params["type"],
        }));
      return { harness, release, detach, attach, sent };
    }

    it("keeps the connection, and every lease waiting, until the tab's page has answered the cancel", async () => {
      const { harness, release, detach, attach, sent } = await fingerDown(OWN);
      const page = hang(harness);

      harness.session.renewAttachment();
      const full = harness.session.acquire();
      const bare = harness.session.acquireBare();
      const settled: string[] = [];
      const fullReady = full.ready().then(() => settled.push("full"));
      const bareReady = bare.ready().then(() => settled.push("bare"));
      await vi.advanceTimersByTimeAsync(60_000);

      expect(sent()).toEqual([{ sessionId: undefined, type: "touchCancel" }]);
      expect(detach).not.toHaveBeenCalled();
      expect(attach).not.toHaveBeenCalled();
      expect(settled).toEqual([]);
      expect(harness.session.isReady()).toBe(false);

      page.answerStep();
      await Promise.all([fullReady, bareReady]);

      expect(detach).toHaveBeenCalledTimes(1);
      expect(attach).toHaveBeenCalledTimes(1);
      expect(harness.session.isReady()).toBe(true);
      full.release();
      bare.release();
      release();
    });

    it("waits for the answer to a lift, and sends no further touch step", async () => {
      const { harness, release, detach, sent } = await fingerDown(OWN);
      const answer = harness.holdAnswer(isLift);
      const lift = harness.session.dispatch(
        ROOT_TARGET,
        touchCommand("touchEnd", []),
      );
      await answer.reached;
      silenceSize(harness);

      harness.session.renewAttachment();
      await vi.advanceTimersByTimeAsync(60_000);

      expect(sent()).toEqual([{ sessionId: undefined, type: "touchEnd" }]);
      expect(detach).not.toHaveBeenCalled();

      answer.release();
      await lift;
      await vi.advanceTimersByTimeAsync(0);
      expect(detach).toHaveBeenCalledTimes(1);
      release();
    });

    it.each([
      { silent: "an embedded page", point: EMBEDDED, frameId: "oopif-a" },
      { silent: "the touch step alone", point: OWN, frameId: null },
    ])(
      "renews 500 ms after the tab's page answers, when $silent does not",
      async ({ point, frameId }) => {
        const { harness, release, detach, attach, sent } =
          await fingerDown(point);
        const sessionId =
          frameId === null ? undefined : harness.sessionByFrameId.get(frameId);
        harness.holdAnswer(isTouchStep);

        harness.session.renewAttachment();
        await vi.advanceTimersByTimeAsync(499);

        expect(sent()).toEqual([{ sessionId, type: "touchCancel" }]);
        expect(detach).not.toHaveBeenCalled();
        await vi.advanceTimersByTimeAsync(1);
        expect(detach).toHaveBeenCalledTimes(1);
        expect(attach).toHaveBeenCalledTimes(1);
        release();
      },
    );

    it("counts the 500 ms from the page's answer, however late that comes", async () => {
      const { harness, release, detach } = await fingerDown(OWN);
      const page = hang(harness);

      harness.session.renewAttachment();
      await vi.advanceTimersByTimeAsync(60_000);
      page.answerSize();
      await vi.advanceTimersByTimeAsync(499);

      expect(detach).not.toHaveBeenCalled();
      await vi.advanceTimersByTimeAsync(1);
      expect(detach).toHaveBeenCalledTimes(1);
      release();
    });

    it("renews as soon as an embedded page answers", async () => {
      const { harness, release, detach, attach } = await fingerDown(EMBEDDED);
      const answer = harness.holdAnswer(isTouchStep);

      harness.session.renewAttachment();
      await vi.advanceTimersByTimeAsync(0);
      expect(detach).not.toHaveBeenCalled();
      answer.release();
      await vi.advanceTimersByTimeAsync(0);

      expect(detach).toHaveBeenCalledTimes(1);
      expect(attach).toHaveBeenCalledTimes(1);
      release();
    });

    it("renews once for two resets, and never sends input issued between them", async () => {
      const { harness, release, detach } = await fingerDown(OWN);
      const page = hang(harness);

      harness.session.renewAttachment();
      const issuedAt = harness.session.inputResetCount();
      harness.session.renewAttachment();
      page.answerStep();
      await vi.advanceTimersByTimeAsync(0);

      expect(detach).toHaveBeenCalledTimes(1);
      await expect(
        harness.session.dispatchAround(
          ROOT_TARGET,
          {
            kind: "cdpDispatchMouseEvent",
            type: "mouseMoved",
            x: 100,
            y: 600,
            button: "none",
            clickCount: null,
            deltaX: null,
            deltaY: null,
          },
          issuedAt,
          (send) => send(1),
          () => null,
        ),
      ).resolves.toMatchObject({
        ok: false,
        error: {
          kind: "not_attached",
          message: "The tab's input was reset before this was sent.",
        },
      });
      expect(
        harness.webContents.debugger.commands.filter(
          ({ method }) => method === "Input.dispatchMouseEvent",
        ),
      ).toEqual([]);
      release();
    });

    it("hands the tab back on the new connection, not on the one about to go", async () => {
      const { harness, release } = await fingerDown(OWN);
      await harness.session.setTouchEmulation(true);
      const { commands } = harness.webContents.debugger;
      commands.length = 0;
      let sentBeforeAttach: number | null = null;
      harness.webContents.debugger.onAttach = () => {
        sentBeforeAttach = commands.length;
      };
      const handBackSteps = (from: readonly RecordedCommand[]) =>
        from
          .filter(
            ({ method, params }) =>
              method === "Emulation.setPageScaleFactor" ||
              (method === "Emulation.setTouchEmulationEnabled" &&
                params["enabled"] === false),
          )
          .map(({ method }) => method);
      const page = hang(harness);

      harness.session.renewAttachment();
      const handBack = harness.session.resetTouchViewport();
      await vi.advanceTimersByTimeAsync(60_000);
      expect(handBackSteps(commands)).toEqual([]);

      page.answerStep();
      await handBack;

      expect(sentBeforeAttach).not.toBeNull();
      expect(handBackSteps(commands.slice(0, sentBeforeAttach ?? 0))).toEqual(
        [],
      );
      expect(handBackSteps(commands.slice(sentBeforeAttach ?? 0))).toEqual([
        "Emulation.setPageScaleFactor",
        "Emulation.setTouchEmulationEnabled",
      ]);
      release();
    });

    it("stops waiting for the page once the last lease is released, then attaches by itself, asks the page, ends the finger, and detaches", async () => {
      const harness = new TouchSceneHarness(twoOopifScenes());
      const lease = harness.session.acquire();
      await lease.ready();
      vi.useFakeTimers();
      await harness.session.dispatch(
        ROOT_TARGET,
        touchCommand("touchStart", [OWN]),
      );
      const page = hang(harness);
      const detach = vi.spyOn(harness.webContents.debugger, "detach");
      const attach = vi.spyOn(harness.webContents.debugger, "attach");
      harness.session.renewAttachment();
      const held = Promise.allSettled([lease.ready()]);
      await vi.advanceTimersByTimeAsync(60_000);
      expect(detach).not.toHaveBeenCalled();

      harness.webContents.debugger.commands.length = 0;
      lease.release();
      await letChromiumReturn();

      await expect(held).resolves.toMatchObject([{ status: "fulfilled" }]);
      expect(detach).toHaveBeenCalledTimes(1);
      expect(attach).toHaveBeenCalledTimes(1);
      expect(
        harness.webContents.debugger.commands.map(({ method }) => method),
      ).toEqual(["Page.getLayoutMetrics"]);
      expect(harness.touchCommands()).toEqual([]);

      page.answerSize();
      page.answerStep();
      await letChromiumReturn();
      await harness.webContents.debugger.until(
        () => !harness.webContents.debugger.isAttached(),
      );

      expect(
        harness.touchCommands().map(({ params }) => params["type"]),
      ).toEqual([
        "touchStart",
        "touchEnd",
        "touchEnd",
        "touchEnd",
        "touchEnd",
        "touchCancel",
      ]);
      expect(detach).toHaveBeenCalledTimes(2);
      expect(attach).toHaveBeenCalledTimes(1);
    });

    it.each([
      {
        how: "someone else detaches the debugger",
        end: (harness: TouchSceneHarness) =>
          harness.webContents.debugger.emitDetach("target closed"),
        waiting: "fulfilled",
        attaches: 1,
      },
      {
        how: "the session is disposed",
        end: (harness: TouchSceneHarness) => harness.session.dispose(),
        waiting: "rejected",
        attaches: 0,
      },
    ])(
      "stops waiting for the page once $how, and a late answer changes nothing",
      async ({ end, waiting, attaches }) => {
        const harness = new TouchSceneHarness(twoOopifScenes());
        const lease = harness.session.acquire();
        await lease.ready();
        vi.useFakeTimers();
        await harness.session.dispatch(
          ROOT_TARGET,
          touchCommand("touchStart", [OWN]),
        );
        const page = hang(harness);
        const detach = vi.spyOn(harness.webContents.debugger, "detach");
        const attach = vi.spyOn(harness.webContents.debugger, "attach");
        harness.session.renewAttachment();
        const held = Promise.allSettled([lease.ready()]);
        await vi.advanceTimersByTimeAsync(60_000);
        expect(detach).not.toHaveBeenCalled();

        end(harness);

        await expect(held).resolves.toMatchObject([{ status: waiting }]);
        expect(attach).toHaveBeenCalledTimes(attaches);
        detach.mockClear();
        attach.mockClear();
        page.answerStep();
        page.answerSize();
        await vi.advanceTimersByTimeAsync(500);
        expect(detach).not.toHaveBeenCalled();
        expect(attach).not.toHaveBeenCalled();
        lease.release();
      },
    );

    it("renews once the tab shows another document, though the old one never answers", async () => {
      const { harness, release, detach, attach } = await fingerDown(OWN);
      hang(harness);

      harness.session.renewAttachment();
      await vi.advanceTimersByTimeAsync(60_000);
      expect(detach).not.toHaveBeenCalled();

      harness.session.notifyDocumentCommitted();
      await vi.advanceTimersByTimeAsync(0);

      expect(detach).toHaveBeenCalledTimes(1);
      expect(attach).toHaveBeenCalledTimes(1);
      release();
    });

    it("lets a waiting lease go on when the debugger is gone without saying so", async () => {
      const harness = new TouchSceneHarness(twoOopifScenes());
      const lease = harness.session.acquire();
      await lease.ready();
      vi.useFakeTimers();
      await harness.session.dispatch(
        ROOT_TARGET,
        touchCommand("touchStart", [OWN]),
      );
      const gone = Promise.withResolvers<never>();
      const run = harness.webContents.debugger.sendCommand;
      harness.webContents.debugger.sendCommand = (
        method,
        params,
        sessionId,
      ) => {
        const answer = run(method, params, sessionId);
        return method === "Input.dispatchTouchEvent" ||
          method === "Page.getLayoutMetrics"
          ? gone.promise
          : answer;
      };
      const detach = vi.spyOn(harness.webContents.debugger, "detach");
      const attach = vi.spyOn(harness.webContents.debugger, "attach");
      harness.session.renewAttachment();
      // A wait that calls itself must fail here, not hang the run.
      const enable = harness.session.enableWhileLeased.bind(harness.session);
      let calls = 0;
      vi.spyOn(harness.session, "enableWhileLeased").mockImplementation(() => {
        calls += 1;
        if (calls > 1_000) throw new Error("the wait never ends");
        return enable();
      });
      const ready = lease.ready();
      await vi.advanceTimersByTimeAsync(60_000);
      expect(detach).not.toHaveBeenCalled();

      harness.webContents.debugger.attached = false;
      gone.reject(new Error("target closed"));

      await expect(ready).resolves.toBeUndefined();
      expect(attach).toHaveBeenCalledTimes(1);
      lease.release();
    });

    it("fails a clearing of the phone's size that is under way, without waiting for the page", async () => {
      const { harness, release, detach } = await fingerDown(OWN);
      await harness.session.setViewportDensityOverride(PHONE_SIZE);
      const page = hang(harness);
      const answerClear = silence(
        harness,
        ({ method }) => method === "Emulation.clearDeviceMetricsOverride",
      );
      const clearing = outcomeOf(
        harness.session.setViewportDensityOverride(null),
      );

      harness.session.renewAttachment();
      await vi.advanceTimersByTimeAsync(0);

      expect(clearing).toEqual(["rejected"]);
      expect(detach).not.toHaveBeenCalled();
      answerClear();
      page.answerStep();
      release();
    });

    it("fails a phone size under way at once, and sends it again on the new connection", async () => {
      const { harness, release, detach, attach } = await fingerDown(OWN);
      const page = hang(harness);
      const answerSet = silence(
        harness,
        ({ method }) => method === "Emulation.setDeviceMetricsOverride",
      );
      const setting = outcomeOf(
        harness.session.setViewportDensityOverride(PHONE_SIZE),
      );

      harness.session.renewAttachment();
      await vi.advanceTimersByTimeAsync(0);

      expect(setting).toEqual(["rejected"]);
      expect(detach).not.toHaveBeenCalled();
      harness.webContents.debugger.commands.length = 0;
      answerSet();
      page.answerStep();
      await vi.advanceTimersByTimeAsync(0);

      expect(attach).toHaveBeenCalledTimes(1);
      expect(sizeCommands(harness)).toEqual([
        expect.objectContaining({
          method: "Emulation.setDeviceMetricsOverride",
          params: expect.objectContaining({ width: 390, height: 844 }),
        }),
      ]);
      release();
    });

    it("clears the phone's size at once while the renewal waits, and leaves the new connection without one", async () => {
      const { harness, release, attach } = await fingerDown(OWN);
      await harness.session.setViewportDensityOverride(PHONE_SIZE);
      const page = hang(harness);
      harness.session.renewAttachment();
      harness.webContents.debugger.commands.length = 0;

      const clearing = outcomeOf(
        harness.session.setViewportDensityOverride(null),
      );
      await vi.advanceTimersByTimeAsync(0);

      expect(clearing).toEqual(["fulfilled"]);
      page.answerStep();
      await vi.advanceTimersByTimeAsync(0);
      expect(attach).toHaveBeenCalledTimes(1);
      expect(sizeCommands(harness)).toEqual([]);
      release();
    });

    it("turns touch off at once while the renewal waits, and leaves the new connection without it", async () => {
      const { harness, release, attach } = await fingerDown(OWN);
      await harness.session.setTouchEmulation(true);
      const page = hang(harness);
      harness.session.renewAttachment();
      harness.webContents.debugger.commands.length = 0;
      const touchSwitches = () =>
        harness.webContents.debugger.commands.filter(
          ({ method }) => method === "Emulation.setTouchEmulationEnabled",
        );

      const switching = outcomeOf(harness.session.setTouchEmulation(false));
      await vi.advanceTimersByTimeAsync(0);

      expect(switching).toEqual(["fulfilled"]);
      expect(touchSwitches()).toEqual([]);
      page.answerStep();
      await vi.advanceTimersByTimeAsync(0);
      expect(attach).toHaveBeenCalledTimes(1);
      expect(touchSwitches()).toEqual([]);
      release();
    });

    it("waits for a cancel the app sent before the renewal", async () => {
      const { harness, release, detach, sent } = await fingerDown(OWN);
      const page = hang(harness);
      const handBack = harness.session.resetTouchViewport();
      await vi.advanceTimersByTimeAsync(0);
      expect(sent()).toEqual([{ sessionId: undefined, type: "touchCancel" }]);

      harness.session.renewAttachment();
      await vi.advanceTimersByTimeAsync(60_000);

      expect(detach).not.toHaveBeenCalled();
      page.answerStep();
      await handBack;
      await vi.advanceTimersByTimeAsync(0);
      expect(detach).toHaveBeenCalledTimes(1);
      release();
    });

    it("resets the page's scale on the new connection when the tab was being handed back", async () => {
      const { harness, release, attach } = await fingerDown(OWN);
      const isStep = (type: string) => (command: RecordedCommand) =>
        isTouchStep(command) && command.params["type"] === type;
      const answerMove = silence(harness, isStep("touchMove"));
      const answerCancel = silence(harness, isStep("touchCancel"));
      const attachesAtReset: number[] = [];
      silence(harness, ({ method }) => {
        if (method === "Emulation.setPageScaleFactor")
          attachesAtReset.push(attach.mock.calls.length);
        return false;
      });
      void harness.session.dispatch(
        ROOT_TARGET,
        touchCommand("touchMove", [{ ...OWN, y: 500 }]),
      );
      await vi.advanceTimersByTimeAsync(0);
      const handBack = harness.session.resetTouchViewport();
      await vi.advanceTimersByTimeAsync(0);

      harness.session.renewAttachment();
      answerCancel();
      await vi.advanceTimersByTimeAsync(0);
      expect(attach).not.toHaveBeenCalled();
      answerMove();
      await handBack;

      expect(attachesAtReset).toEqual([1]);
      release();
    });

    it("turns touch on again on the new connection, when the renewal fails the switch under way", async () => {
      const { harness, release, detach, attach } = await fingerDown(OWN);
      const page = hang(harness);
      const answerSwitch = silence(
        harness,
        ({ method }) => method === "Emulation.setTouchEmulationEnabled",
      );
      const switching = outcomeOf(harness.session.setTouchEmulation(true));

      harness.session.renewAttachment();
      await vi.advanceTimersByTimeAsync(0);

      expect(switching).toEqual(["rejected"]);
      expect(detach).not.toHaveBeenCalled();
      harness.webContents.debugger.commands.length = 0;
      answerSwitch();
      page.answerStep();
      await vi.advanceTimersByTimeAsync(0);

      expect(attach).toHaveBeenCalledTimes(1);
      expect(
        harness.webContents.debugger.commands.filter(
          ({ method }) => method === "Emulation.setTouchEmulationEnabled",
        ),
      ).toEqual([
        expect.objectContaining({
          params: { enabled: true, maxTouchPoints: 5 },
        }),
      ]);
      release();
    });
  });

  it("keeps waiting for a lift's answer when another embedded page goes away", async () => {
    const harness = new TouchSceneHarness(twoOopifScenes());
    const release = await harness.ready();
    vi.useFakeTimers();
    // A tap on the other page first, so that it has a session of its own.
    await harness.session.dispatch(
      ROOT_TARGET,
      touchCommand("touchStart", [{ id: 1, x: 400, y: 260 }]),
    );
    await harness.session.dispatch(ROOT_TARGET, touchCommand("touchEnd", []));
    await harness.session.dispatch(
      ROOT_TARGET,
      touchCommand("touchStart", [{ id: 2, x: 100, y: 260 }]),
    );
    const answer = harness.holdAnswer(isLift);
    const lift = harness.session.dispatch(
      ROOT_TARGET,
      touchCommand("touchEnd", []),
    );
    await answer.reached;
    expect(harness.sessionByFrameId.has("oopif-b")).toBe(true);

    harness.detachFrame("oopif-b");
    await vi.advanceTimersByTimeAsync(60_000);

    expect(harness.session.isTouchBusy()).toBe(true);
    answer.release();
    await lift;
    release();
  });

  it("drops mid-gesture events instead of falling back to root when the pinned OOPIF detaches", async () => {
    const harness = new TouchSceneHarness(twoOopifScenes());
    const release = await harness.ready();
    harness.webContents.debugger.commands.length = 0;

    await expect(
      harness.session.dispatch(
        ROOT_TARGET,
        touchCommand("touchStart", [{ id: 1, x: 100, y: 260 }]),
      ),
    ).resolves.toEqual({ kind: "cdpDispatchTouchEvent", ok: true });

    const sessionA = harness.sessionByFrameId.get("oopif-a");
    expect(sessionA).toBeTruthy();

    harness.detachFrame("oopif-a");
    const countBeforeDrop = harness.touchCommands().length;

    const droppedMove = await harness.session.dispatch(
      ROOT_TARGET,
      touchCommand("touchMove", [{ id: 1, x: 110, y: 270 }]),
    );
    expect(droppedMove).toEqual({
      kind: "cdpDispatchTouchEvent",
      ok: false,
      error: {
        kind: "cdp_error",
        message: NATIVE_POINTER_DOCUMENT_CHANGED_MESSAGE,
        code: null,
      },
    });

    // The last lift and a cancel have nothing left to end there.
    for (const type of ["touchEnd", "touchCancel"] as const) {
      await expect(
        harness.session.dispatch(ROOT_TARGET, touchCommand(type, [])),
      ).resolves.toEqual({ kind: "cdpDispatchTouchEvent", ok: true });
    }

    // Zero touch events fell back to root.
    expect(harness.touchCommands()).toHaveLength(countBeforeDrop);

    // After final lift cleared the detached pin, a new 0 -> 1 over oopif-b resolves normally.
    await expect(
      harness.session.dispatch(
        ROOT_TARGET,
        touchCommand("touchStart", [{ id: 2, x: 400, y: 260 }]),
      ),
    ).resolves.toEqual({ kind: "cdpDispatchTouchEvent", ok: true });
    expect(harness.touchCommands().at(-1)?.sessionId).toBe(
      harness.sessionByFrameId.get("oopif-b"),
    );

    // Detach inside `around` before send also drops instead of sending to root.
    const countBeforeAroundDetach = harness.touchCommands().length;
    const aroundDropped = await harness.session.dispatchAround(
      ROOT_TARGET,
      touchCommand("touchMove", [{ id: 2, x: 410, y: 270 }]),
      harness.session.inputResetCount(),
      (send) => {
        harness.detachFrame("oopif-b");
        return send(1);
      },
      () => null,
    );
    expect(aroundDropped).toEqual({
      kind: "cdpDispatchTouchEvent",
      ok: false,
      error: {
        kind: "cdp_error",
        message: NATIVE_POINTER_DOCUMENT_CHANGED_MESSAGE,
        code: null,
      },
    });
    expect(harness.touchCommands()).toHaveLength(countBeforeAroundDetach);

    release();
  });

  it.each(["answer", "detach"])(
    "holds Fit for a child drag until its cancel %s",
    async (end) => {
      const harness = new TouchSceneHarness(twoOopifScenes());
      const release = await harness.ready();
      vi.useFakeTimers();
      await harness.session.dispatch(
        ROOT_TARGET,
        touchCommand("touchStart", [{ id: 1, x: 100, y: 260 }]),
      );
      await harness.session.dispatch(
        ROOT_TARGET,
        touchCommand("touchMove", [{ id: 1, x: 100, y: 226 }]),
      );
      const answer = harness.holdAnswer(
        (command) =>
          command.method === "Input.dispatchTouchEvent" &&
          command.params["type"] === "touchCancel",
      );
      const ready = vi.fn();
      const change = harness.session.cancelTouchForFitChange().then(ready);
      await answer.reached;
      expect(harness.touchCommands().at(-1)?.sessionId).toBe(
        harness.sessionByFrameId.get("oopif-a"),
      );
      await vi.advanceTimersByTimeAsync(500);
      expect(ready).not.toHaveBeenCalled();
      if (end === "detach") harness.detachFrame("oopif-a");
      else answer.release();
      await change;
      expect(ready).toHaveBeenCalledOnce();
      answer.release();
      release();
    },
  );

  it("cancels an active live OOPIF touch on its child session, and skips root fallback when already detached", async () => {
    const { frames, sent: dispatched, page } = framesOverOneOopif();

    const p1 = await frames.plan({
      type: "touchStart",
      touchPoints: [{ id: 1, x: 50, y: 50 }],
    });
    p1.commit();
    await frames.cancelActiveTouch();
    expect(
      dispatched.filter((cmd) => cmd.method === "Input.dispatchTouchEvent"),
    ).toEqual([
      {
        method: "Input.dispatchTouchEvent",
        params: { type: "touchCancel", touchPoints: [] },
        sessionId: "oopif-session-1",
      },
    ]);

    dispatched.length = 0;
    const p2 = await frames.plan({
      type: "touchStart",
      touchPoints: [{ id: 2, x: 50, y: 50 }],
    });
    p2.commit();
    page.live = false;
    await frames.cancelActiveTouch();
    expect(
      dispatched.filter((cmd) => cmd.method === "Input.dispatchTouchEvent"),
    ).toEqual([]);
    expect(frames.hasActiveContacts()).toBe(false);
    expect(frames.pinnedRecipient()).toBeNull();
  });

  const TWO_FINGERS = [
    { id: 1, x: 50, y: 50 },
    { id: 2, x: 60, y: 60 },
  ];

  it.each([
    {
      how: "the last finger lifts",
      end: async (frames: DesktopTouchFrames) =>
        (await frames.plan({ type: "touchEnd", touchPoints: [] })).commit(),
    },
    {
      how: "the touch is cancelled",
      end: async (frames: DesktopTouchFrames) =>
        (await frames.plan({ type: "touchCancel", touchPoints: [] })).commit(),
    },
    {
      how: "the contacts are cancelled for a swap",
      end: (frames: DesktopTouchFrames) => frames.cancelActiveTouch(),
    },
    {
      how: "the frames are reset",
      end: async (frames: DesktopTouchFrames) => frames.reset(),
    },
    {
      how: "the last finger lifts from an embedded page that has gone",
      end: async (frames: DesktopTouchFrames, page: { live: boolean }) => {
        page.live = false;
        // Nothing is left to lift there.
        await expect(
          frames.plan({ type: "touchEnd", touchPoints: [] }),
        ).resolves.toMatchObject({
          previousContactCount: 0,
          nextContactCount: 0,
        });
      },
    },
  ])("settles the wait 350 ms after $how, and not before", async ({ end }) => {
    vi.useFakeTimers();
    const { frames, page } = framesOverOneOopif();
    (
      await frames.plan({ type: "touchStart", touchPoints: TWO_FINGERS })
    ).commit();
    let lifted = false;
    const released = frames.whenReleased().then(() => {
      lifted = true;
    });
    // One finger lifts and the other stays.
    (
      await frames.plan({
        type: "touchEnd",
        touchPoints: TWO_FINGERS.slice(0, 1),
      })
    ).commit();
    await vi.advanceTimersByTimeAsync(350);
    expect(lifted).toBe(false);

    await end(frames, page);
    await vi.advanceTimersByTimeAsync(349);
    expect(lifted).toBe(false);
    await vi.advanceTimersByTimeAsync(1);
    await released;
  });

  it("turns touch off once in an embedded page that got it, even when that is refused, and on again for its next touch", async () => {
    const { frames, sent, page } = framesOverOneOopif();
    page.answerTouchSwitch = (enabled) =>
      enabled
        ? Promise.resolve({})
        : Promise.reject(new Error("Session closed"));
    (await frames.plan(FINGER_DOWN)).commit();
    await frames.cancelActiveTouch();

    frames.disableFrameTouchEmulation();
    await frames.plan(FINGER_DOWN);

    expect(childTouchSwitches(sent)).toEqual([
      { sessionId: "oopif-session-1", enabled: true },
      { sessionId: "oopif-session-1", enabled: false },
      { sessionId: "oopif-session-1", enabled: true },
    ]);
  });

  it("turns touch off in an embedded page that has not answered being switched on", async () => {
    const { frames, sent, page } = framesOverOneOopif();
    const asked = Promise.withResolvers<void>();
    const answer = Promise.withResolvers<unknown>();
    page.answerTouchSwitch = (enabled) => {
      if (!enabled) return Promise.resolve({});
      asked.resolve();
      return answer.promise;
    };

    const planning = frames.plan(FINGER_DOWN);
    await asked.promise;
    frames.disableFrameTouchEmulation();
    answer.resolve({});
    await planning;

    expect(childTouchSwitches(sent)).toEqual([
      { sessionId: "oopif-session-1", enabled: true },
      { sessionId: "oopif-session-1", enabled: false },
    ]);
  });

  it("asks an embedded page for touch again after it refused", async () => {
    const { frames, sent, page } = framesOverOneOopif();
    page.answerTouchSwitch = () => Promise.reject(new Error("Not ready"));
    await expect(frames.plan(FINGER_DOWN)).rejects.toThrow("Not ready");
    page.answerTouchSwitch = () => Promise.resolve({});
    await frames.plan(FINGER_DOWN);

    expect(childTouchSwitches(sent)).toEqual([
      { sessionId: "oopif-session-1", enabled: true },
      { sessionId: "oopif-session-1", enabled: true },
    ]);
  });

  describe.each([
    {
      name: "reset",
      drop: async (frames: DesktopTouchFrames) => frames.reset(),
    },
    {
      name: "cancelActiveTouch",
      drop: (frames: DesktopTouchFrames) => frames.cancelActiveTouch(),
    },
  ])("a plan made before $name", ({ drop }) => {
    async function staleMove() {
      const { frames } = framesOverOneOopif();
      (await frames.plan(FINGER_DOWN)).commit();
      const move = await frames.plan({
        type: "touchMove",
        touchPoints: [{ id: 1, x: 60, y: 60 }],
      });
      await drop(frames);
      return { frames, move };
    }

    it("does not bring the dropped contacts back when it rolls back", async () => {
      const { frames, move } = await staleMove();
      move.rollback();
      expect(frames.hasActiveContacts()).toBe(false);
      expect(frames.pinnedRecipient()).toBeNull();
    });

    it("refuses to commit", async () => {
      const { frames, move } = await staleMove();
      expect(() => move.commit()).toThrow(
        "Touch contacts were reset before dispatch.",
      );
      expect(frames.hasActiveContacts()).toBe(false);
      expect(frames.pinnedRecipient()).toBeNull();
    });
  });

  it("turns touch off in an embedded page when the tab is handed back", async () => {
    const harness = new TouchSceneHarness(twoOopifScenes());
    const release = await harness.ready();
    await harness.session.dispatch(
      ROOT_TARGET,
      touchCommand("touchStart", [{ id: 1, x: 100, y: 260 }]),
    );
    await harness.session.resetTouchViewport();

    const sessionId = harness.sessionByFrameId.get("oopif-a");
    expect(sessionId).toBeTruthy();
    expect(childTouchSwitches(harness.webContents.debugger.commands)).toEqual([
      { sessionId, enabled: true },
      { sessionId, enabled: false },
    ]);
    release();
  });

  it.each([
    {
      name: "being switched off",
      lifted: true,
      unanswered: ({ method, params }: RecordedCommand) =>
        method === "Emulation.setTouchEmulationEnabled" &&
        params["enabled"] === false,
    },
    {
      name: "the cancel of a finger still down",
      lifted: false,
      unanswered: ({ method, params }: RecordedCommand) =>
        method === "Input.dispatchTouchEvent" &&
        params["type"] === "touchCancel",
    },
  ])(
    "hands the tab back while a busy embedded page has not answered $name",
    async ({ lifted, unanswered }) => {
      const harness = new TouchSceneHarness(twoOopifScenes());
      const release = await harness.ready();
      await harness.session.setTouchEmulation(true);
      await harness.session.dispatch(
        ROOT_TARGET,
        touchCommand("touchStart", [{ id: 1, x: 100, y: 260 }]),
      );
      if (lifted) {
        await harness.session.dispatch(
          ROOT_TARGET,
          touchCommand("touchEnd", []),
        );
      }
      const embedded = harness.sessionByFrameId.get("oopif-a");
      const answer = harness.holdAnswer(
        (command) => command.sessionId === embedded && unanswered(command),
      );

      const handBack = harness.session
        .resetTouchViewport()
        .then(() => "handed back");
      await answer.reached;
      // Every other answer is a microtask, so all of them land before this.
      const waiting = new Promise<string>((resolve) =>
        setImmediate(resolve, "still waiting"),
      );
      await expect(Promise.race([handBack, waiting])).resolves.toBe(
        "handed back",
      );
      expect(
        harness.webContents.debugger.commands.findLast(
          (cmd) =>
            cmd.method === "Emulation.setTouchEmulationEnabled" &&
            cmd.sessionId === undefined,
        )?.params,
      ).toEqual({ enabled: false });
      answer.release();
      release();
    },
  );

  it.each([
    { name: "the viewport is read", method: "Page.getLayoutMetrics" },
    { name: "the touched frame is looked up", method: "DOM.describeNode" },
  ])(
    "refuses a touch and leaves touch off in its embedded page when the tab is handed back while $name",
    async ({ method }) => {
      const harness = new TouchSceneHarness(twoOopifScenes());
      const release = await harness.ready();
      const answer = harness.holdAnswer((command) => command.method === method);
      const touch = harness.session.dispatch(
        ROOT_TARGET,
        touchCommand("touchStart", [{ id: 1, x: 100, y: 260 }]),
      );
      await answer.reached;
      await harness.session.resetTouchViewport();
      answer.release();
      const result = await touch;

      expect(childTouchSwitches(harness.webContents.debugger.commands)).toEqual(
        [],
      );
      expect(result).toEqual({
        kind: "cdpDispatchTouchEvent",
        ok: false,
        error: {
          kind: "cdp_error",
          message: "Touch contacts were reset before dispatch.",
          code: null,
        },
      });
      release();
    },
  );

  it("with k = 2.5 phone density, scales root touch coordinates by k = 2.5 while sending frame-local coordinates to OOPIF sessions", async () => {
    const harness = new TouchSceneHarness([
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
            rect: { left: 0, top: 0, width: 390, height: 844 },
          },
          {
            kind: "iframe",
            backendNodeId: 20,
            frameId: "oopif-a",
            borderBox: { left: 20, top: 200, width: 300, height: 300 },
            inset: 0,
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
            rect: { left: 0, top: 0, width: 300, height: 300 },
          },
        ],
      },
    ]);
    const release = await harness.ready();
    await harness.session.setViewportDensityOverride({
      width: 390,
      height: 844,
      deviceScaleFactor: 2.5,
      scale: 2.5,
      boxScale: 2.5,
    });
    harness.webContents.debugger.commands.length = 0;

    const guestScale = 0.3;

    await expect(
      harness.session.dispatchAround(
        ROOT_TARGET,
        touchCommand("touchStart", [{ id: 1, x: 100, y: 120 }]),
        harness.session.inputResetCount(),
        (send) => send(guestScale),
        () => null,
      ),
    ).resolves.toEqual({ kind: "cdpDispatchTouchEvent", ok: true });
    await expect(
      harness.session.dispatchAround(
        ROOT_TARGET,
        touchCommand("touchEnd", []),
        harness.session.inputResetCount(),
        (send) => send(guestScale),
        () => null,
      ),
    ).resolves.toEqual({ kind: "cdpDispatchTouchEvent", ok: true });

    await expect(
      harness.session.dispatchAround(
        ROOT_TARGET,
        touchCommand("touchStart", [{ id: 2, x: 100, y: 260 }]),
        harness.session.inputResetCount(),
        (send) => send(guestScale),
        () => null,
      ),
    ).resolves.toEqual({ kind: "cdpDispatchTouchEvent", ok: true });
    await expect(
      harness.session.dispatchAround(
        ROOT_TARGET,
        touchCommand("touchMove", [{ id: 2, x: 10, y: 520 }]),
        harness.session.inputResetCount(),
        (send) => send(guestScale),
        () => null,
      ),
    ).resolves.toEqual({ kind: "cdpDispatchTouchEvent", ok: true });
    await expect(
      harness.session.dispatchAround(
        ROOT_TARGET,
        touchCommand("touchEnd", []),
        harness.session.inputResetCount(),
        (send) => send(guestScale),
        () => null,
      ),
    ).resolves.toEqual({ kind: "cdpDispatchTouchEvent", ok: true });

    const oopifSession = harness.sessionByFrameId.get("oopif-a");
    expect(oopifSession).toBeTruthy();

    expect(
      harness.hitTestCommands().map((cmd) => ({
        sessionId: cmd.sessionId,
        x: cmd.params["x"],
        y: cmd.params["y"],
      })),
    ).toEqual([
      { sessionId: undefined, x: 100, y: 120 },
      { sessionId: undefined, x: 100, y: 260 },
      { sessionId: oopifSession, x: 80, y: 60 },
    ]);

    expect(
      harness.touchCommands().map((cmd) => ({
        sessionId: cmd.sessionId,
        type: cmd.params["type"],
        touchPoints: cmd.params["touchPoints"],
      })),
    ).toEqual([
      {
        sessionId: undefined,
        type: "touchStart",
        touchPoints: [{ id: 0, x: 250, y: 300 }],
      },
      { sessionId: undefined, type: "touchEnd", touchPoints: [] },
      {
        sessionId: oopifSession,
        type: "touchStart",
        touchPoints: [{ id: 0, x: 80, y: 60 }],
      },
      {
        sessionId: oopifSession,
        type: "touchMove",
        touchPoints: [{ id: 0, x: -10, y: 320 }],
      },
      { sessionId: oopifSession, type: "touchEnd", touchPoints: [] },
    ]);

    release();
  });

  it("mapTouchPointsForDispatch scales root guest points by densityScale and divides OOPIF local points by pageScaleFactor", () => {
    expect(
      mapTouchPointsForDispatch(
        [
          { id: 1, x: 100, y: 120 },
          { id: 2, x: 80, y: 60 },
        ],
        null,
        2,
        2.5,
      ),
    ).toEqual([
      { id: 1, x: 250, y: 300 },
      { id: 2, x: 200, y: 150 },
    ]);

    expect(
      mapTouchPointsForDispatch(
        [{ id: 1, x: 150, y: 300 }],
        [{ id: 1, x: 80, y: 60 }],
        2,
        2.5,
      ),
    ).toEqual([{ id: 1, x: 40, y: 30 }]);

    expect(
      mapTouchPointsForDispatch(
        [{ id: 1, x: 100, y: 120 }],
        null,
        0,
        Number.NaN,
      ),
    ).toEqual([{ id: 1, x: 100, y: 120 }]);

    expect(
      mapTouchPointsForDispatch(
        [{ id: 1, x: 150, y: 300 }],
        [{ id: 1, x: 80, y: 60 }],
        0,
        2.5,
      ),
    ).toEqual([{ id: 1, x: 80, y: 60 }]);
  });
});

describe("a finger on a zoomed page whose view has moved", () => {
  // Points of the view, the zoom taken out. The embed starts in it at (53, 160).
  /** (50, 30) in the embed. */
  const MIDDLE = { x: 103, y: 190 };
  /** (290, 190) in the embed. */
  const FAR_EDGE = { x: 343, y: 350 };
  /** (20, 10) in the embed inside it. */
  const NESTED = { x: 273, y: 270 };

  const nestedScenes = (): readonly DocumentScene[] => [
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
  ];

  /**
   * A page zoomed to 2, scrolled and with its view moved both ways, that
   * embeds another process's page, which embeds one more.
   */
  async function zoomedTab() {
    const harness = new TouchSceneHarness(nestedScenes());
    harness.viewOffset = { x: 117, y: 40 };
    await harness.ready();
    const step = (
      type: "touchStart" | "touchMove",
      points: ReadonlyArray<{ id: number; x: number; y: number }>,
    ) => harness.session.dispatch(ROOT_TARGET, touchCommand(type, points));
    /** Without the lifts that only set Chromium's finger count right. */
    const placed = () =>
      harness
        .touchCommands()
        .filter((command) => command.params["type"] !== "touchEnd")
        .map((command) => ({
          sessionId: command.sessionId,
          type: command.params["type"],
          touchPoints: command.params["touchPoints"],
        }));
    return { harness, step, placed };
  }

  it("names the frames around a page in a page, innermost first", async () => {
    const harness = new TouchSceneHarness(nestedScenes());
    harness.viewOffset = { x: 117, y: 40 };
    await harness.ready();
    const window = new WindowTouch();
    const frames = new DesktopTouchFrames({
      embedZoom: () => 1,
      enterEmbed: () => undefined,
      send: (method, params, sessionId) =>
        harness.webContents.debugger.sendCommand(method, params, sessionId),
      frameSession: (frameId) => attachedFrameSession(harness, frameId),
      isPageChanging: () => false,
      embedAt: () => Promise.resolve(null),
      windowTouch: () => window,
      settleTouch: () => undefined,
    });

    const plan = await frames.plan({
      type: "touchStart",
      touchPoints: [{ id: 1, ...NESTED }],
    });

    expect(plan).toMatchObject({
      sessionId: harness.sessionByFrameId.get("inner"),
      rootFrameId: "inner",
    });
    expect(plan.outerFrames).toStrictEqual([
      {
        sessionId: harness.sessionByFrameId.get("embed"),
        ownerNodeId: 102,
        rootFrameId: "embed",
      },
      { sessionId: undefined, ownerNodeId: 20, rootFrameId: null },
    ]);
  });

  it("sends a finger, its move and a second finger to the embed at their places in it, divided by the zoom", async () => {
    const tab = await zoomedTab();
    const moved = { id: 1, x: 113, y: 200 };

    await tab.step("touchStart", [{ id: 1, ...MIDDLE }]);
    await tab.step("touchMove", [moved]);
    await tab.step("touchStart", [moved, { id: 2, ...FAR_EDGE }]);

    const sessionId = tab.harness.sessionByFrameId.get("embed");
    expect(tab.placed()).toEqual([
      {
        sessionId,
        type: "touchStart",
        touchPoints: [{ id: 0, x: 25, y: 15 }],
      },
      { sessionId, type: "touchMove", touchPoints: [{ id: 0, x: 30, y: 20 }] },
      {
        sessionId,
        type: "touchStart",
        touchPoints: [
          { id: 0, x: 30, y: 20 },
          // Chromium places the second finger from the first by the page's zoom.
          { id: 1, x: 260, y: 170 },
        ],
      },
    ]);
  });

  it.each([
    {
      where: "near the embed's far edge",
      at: FAR_EDGE,
      frameId: "embed",
      point: { x: 145, y: 95 },
    },
    {
      where: "on an embed inside the embed",
      at: NESTED,
      frameId: "inner",
      point: { x: 10, y: 5 },
    },
  ])(
    "takes a first finger $where there, divided once by the zoom",
    async ({ at, frameId, point }) => {
      const tab = await zoomedTab();

      await tab.step("touchStart", [{ id: 1, ...at }]);

      expect(tab.placed()).toEqual([
        {
          sessionId: tab.harness.sessionByFrameId.get(frameId),
          type: "touchStart",
          touchPoints: [
            { id: 0, x: expect.closeTo(point.x), y: expect.closeTo(point.y) },
          ],
        },
      ]);
    },
  );
});

describe("TouchFingers.landAnew", () => {
  it("cancels, then lands the finger that was down and then both, under their numbers", () => {
    const fingers = new TouchFingers();
    const down = { id: 3, x: 10, y: 20 };
    const joining = { id: 0, x: 30, y: 20 };
    fingers.take("touchStart", [down]);

    expect(fingers.landAnew([joining, down])).toEqual([
      { type: "touchCancel", touchPoints: [] },
      { type: "touchStart", touchPoints: [down] },
      { type: "touchStart", touchPoints: [joining, down] },
    ]);
  });
});

describe("a zoomed tab's drag over a page embedded from another site", () => {
  // In the embed on the left, and in the one on the right.
  const onA = { id: 1, x: 100, y: 300 };
  const onB = { id: 1, x: 390, y: 300 };

  /** The elements of the tab's own page the debugger was asked about. */
  const askedOfTab = (harness: TouchSceneHarness) =>
    harness.webContents.debugger.commands
      .filter(
        ({ method, sessionId }) =>
          method === "DOM.resolveNode" && sessionId === undefined,
      )
      .map(({ params }) => params["backendNodeId"]);
  const wheels = (harness: TouchSceneHarness) =>
    harness.webContents.debugger.commands.filter(
      ({ method }) => method === "Input.dispatchMouseEvent",
    );

  it("takes over the first finger ever on an embedded page that can't scroll", async () => {
    const tab = await zoomedEmbedTab(new Map([[101, "outer"]]));

    await tab.send("touchStart", [onA]);
    // Asked during the press, about the frame this finger is in.
    expect(askedOfTab(tab.harness)).toEqual([20]);
    await tab.send("touchMove", [{ ...onA, y: 270 }]);

    expect(tab.touches().at(-1)).toMatchObject({ type: "touchCancel" });
    // A wheel goes out once the page has answered the cancel.
    await tab.wheeled;
    expect(wheels(tab.harness)).not.toEqual([]);
  });

  it("asks about the frame of this finger, not of the one before", async () => {
    // The embed on the right lies in a list of the tab's page with room.
    const tab = await zoomedEmbedTab(
      new Map([
        [101, "outer"],
        [201, "outer"],
        [21, "page"],
      ]),
    );
    await tab.send("touchStart", [onA]);
    await tab.send("touchEnd", []);

    await tab.send("touchStart", [onB]);
    expect(askedOfTab(tab.harness)).toEqual([20, 21]);
    await tab.send("touchMove", [{ ...onB, y: 270 }]);

    expect(tab.touches().at(-1)).toMatchObject({
      sessionId: tab.harness.sessionByFrameId.get("oopif-b"),
      type: "touchMove",
    });
    // A taken drag would turn its wheel only after the cancel's answer.
    await tab.send("touchEnd", []);
    await Promise.all(tab.cancelAnswers);
    expect(wheels(tab.harness)).toEqual([]);
  });
});

describe("a second finger after a drag was taken from a page embedded from another site", () => {
  const first = { id: 1, x: 100, y: 300 };
  const dragged = { id: 1, x: 100, y: 270 };
  const second = { id: 2, x: 150, y: 300 };

  /** A drag taken from the embed on a zoomed tab, the page having told `reported`. */
  async function takenDrag(reported: readonly string[]) {
    const { harness, send, touches } = await zoomedEmbedTab(
      new Map([[101, "outer"]]),
    );
    const { webContents } = harness;
    const embed = () => harness.sessionByFrameId.get("oopif-a");
    const report = (payloads: readonly string[]): void => {
      for (const payload of payloads)
        webContents.debugger.emitMessage(
          "Runtime.bindingCalled",
          { name: "traycerEmbedScrollReport", payload },
          embed(),
        );
    };
    await send("touchStart", [first]);
    report(reported);
    await send("touchMove", [dragged]);
    const scales = () =>
      webContents.debugger.commands.filter(
        ({ method }) => method === "Emulation.setPageScaleFactor",
      );
    return { send, report, touches, scales, embed };
  }

  it.each([
    { told: "that Chromium took it", reported: ["landed", "taken"] },
    { told: "only that it landed", reported: ["landed"] },
  ])(
    "lands both fingers in the embed in one step after the drag's one cancel, the page having told $told",
    async ({ reported }) => {
      const tab = await takenDrag(reported);
      expect(tab.touches().at(-1)).toMatchObject({
        sessionId: tab.embed(),
        type: "touchCancel",
      });
      const before = tab.touches().length - 1;

      await tab.send("touchStart", [dragged, second]);

      expect(tab.touches().slice(before)).toEqual([
        { sessionId: tab.embed(), type: "touchCancel", touchPoints: [] },
        {
          sessionId: tab.embed(),
          type: "touchStart",
          // The embed starts at (30, 210), and the tab is zoomed to 2.
          touchPoints: [
            { id: 0, x: 35, y: 30 },
            { id: 1, x: 60, y: 45 },
          ],
        },
      ]);
    },
  );

  it("zooms the tab for the spread once the embed lets both fingers go", async () => {
    const tab = await takenDrag(["landed", "taken"]);
    await tab.send("touchStart", [dragged, second]);
    const spread = (half: number) =>
      tab.send("touchMove", [
        { ...dragged, x: 125 - half },
        { ...second, x: 125 + half },
      ]);
    await spread(50);
    expect(tab.scales()).toEqual([]);

    tab.report(["landed", "joined", "taken"]);
    await spread(80);

    expect(tab.scales()).not.toEqual([]);
  });
});

describe("the world of the app's script in a page embedded from another site", () => {
  it("is asked for until Chromium names it, and again once Chromium cleared it", async () => {
    const { harness, send } = await zoomedEmbedTab(new Map());
    const { debugger: page } = harness.webContents;
    const embed = () => harness.sessionByFrameId.get("oopif-a");
    const askedByATap = async () => {
      const before = page.commands.length;
      await send("touchStart", [{ id: 1, x: 100, y: 300 }]);
      await send("touchEnd", []);
      return page.commands
        .slice(before)
        .filter(
          ({ method, params, sessionId }) =>
            method === "Page.createIsolatedWorld" &&
            params["worldName"] === "traycerEmbedScroll" &&
            sessionId === embed(),
        ).length;
    };
    expect(await askedByATap()).toBe(1);

    page.emitMessage(
      "Runtime.executionContextCreated",
      {
        context: {
          id: 7,
          name: "traycerEmbedScroll",
          auxData: { frameId: "oopif-a", isDefault: false, type: "isolated" },
        },
      },
      embed(),
    );
    expect(await askedByATap()).toBe(0);

    page.emitMessage("Runtime.executionContextsCleared", {}, embed());
    expect(await askedByATap()).toBe(1);
  });
});

describe("a pinch on an embedded page that is busy", () => {
  const left = { id: 1, x: 80, y: 300 };
  const right = { id: 2, x: 120, y: 300 };

  afterEach(() => {
    vi.useRealTimers();
  });

  /** Two fingers on the embedded page, spread, and the move answered. */
  async function spreadOnBusyEmbed() {
    const { harness, send } = await zoomedEmbedTab(new Map());
    const { session, webContents } = harness;
    const scales: Array<readonly [number, boolean]> = [];
    session.subscribeTouchZoom({
      pageScale: (scale, ended) => scales.push([scale, ended]),
      tapSettled: () => undefined,
    });
    // Only an advance of the clock ends the wait for the page's word.
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "Date"] });
    const report = (payloads: readonly string[]): void => {
      for (const payload of payloads)
        webContents.debugger.emitMessage(
          "Runtime.bindingCalled",
          { name: "traycerEmbedScrollReport", payload },
          harness.sessionByFrameId.get("oopif-a"),
        );
    };
    await send("touchStart", [left, right]);
    report(["landed", "joined"]);
    await send("touchMove", [
      { ...left, x: 60 },
      { ...right, x: 140 },
    ]);
    const zooms = () =>
      webContents.debugger.commands.filter(
        ({ method }) => method === "Emulation.setPageScaleFactor",
      );
    const done: string[] = [];
    const lift = async (finger: typeof left, name: string) => {
      const outcome = await send("touchEnd", [finger]);
      done.push(name);
      return outcome;
    };
    const move = (points: Array<typeof left>) => send("touchMove", points);
    return { harness, report, zooms, lift, move, done, scales };
  }

  /** Runs all that is due without a timer. */
  const flush = () => new Promise((resolve) => setImmediate(resolve));

  it("zooms before anything of the lift that waits for the page's word, and answers it with the new scale", async () => {
    const tab = await spreadOnBusyEmbed();
    const { webContents } = tab.harness;
    const reached = Promise.withResolvers<void>();
    const released = Promise.withResolvers<void>();
    const answer = webContents.debugger.sendCommand;
    webContents.debugger.sendCommand = async (method, params, sessionId) => {
      const sent = await answer(method, params, sessionId);
      if (method === "Emulation.setPageScaleFactor") {
        reached.resolve();
        await released.promise;
      }
      return sent;
    };
    const types = () =>
      tab.harness.touchCommands().map(({ params }) => params["type"]);
    const before = types();
    const lifted = tab.lift(right, "first");
    await flush();
    expect(tab.zooms()).toEqual([]);
    expect(types()).toEqual(before);

    tab.report(["taken", "taken"]);
    await reached.promise;
    await flush();

    expect(tab.done).toEqual([]);
    expect(tab.scales).toEqual([]);
    // The zoom's cancel.
    const cancelled = [...before, "touchCancel"];
    expect(types()).toEqual(cancelled);
    released.resolve();
    await expect(lifted).resolves.toMatchObject({
      ok: true,
      pageScaleFactor: 4,
    });
    expect(tab.zooms().map(({ params }) => params["pageScaleFactor"])).toEqual([
      4,
    ]);
    expect(tab.scales[0]).toEqual([4, false]);
    // A pinch took the fingers, so their lifts are not the embedded page's.
    await tab.lift(left, "second");
    expect(types()).toEqual(cancelled);
  });

  it("doesn't zoom for two fingers that scroll and come one after the other, the page's word between them", async () => {
    const tab = await spreadOnBusyEmbed();
    tab.report(["taken", "taken"]);

    await tab.move([
      { ...left, x: 60 },
      { ...right, x: 100 },
    ]);
    await tab.lift(right, "first");

    expect(tab.zooms()).toEqual([]);
  });

  it("lets a lift go as soon as the page keeps the fingers", async () => {
    const tab = await spreadOnBusyEmbed();
    const lifted = tab.lift(right, "first");
    await flush();
    expect(tab.done).toEqual([]);

    tab.report(["kept"]);
    await lifted;

    expect(tab.done).toEqual(["first"]);
    expect(tab.zooms()).toEqual([]);
  });
});

describe("the finger count after the debugger puts fingers down", () => {
  const first = { id: 1, x: 40, y: 50 };
  const second = { id: 2, x: 60, y: 50 };
  const third = { id: 3, x: 80, y: 50 };
  /** The lift of a finger that never was down. */
  const evening = (sessionId: string | undefined) => ({
    type: "touchEnd",
    ids: [31],
    sessionId,
  });
  const sent = (
    type: string,
    ids: readonly number[],
    sessionId: string | undefined,
  ) => ({ type, ids, sessionId });

  async function readyTouches() {
    const harness = new TouchSceneHarness(twoOopifScenes());
    await harness.ready();
    const dispatch = async (step: TouchCommand): Promise<void> => {
      await expect(
        harness.session.dispatch(ROOT_TARGET, step),
      ).resolves.toMatchObject({ ok: true });
    };
    const touches = () =>
      harness.touchCommands().map((command) => {
        const points = command.params["touchPoints"];
        return {
          type: command.params["type"],
          ids: Array.isArray(points)
            ? points.map((point: { readonly id: number }) => point.id)
            : [],
          sessionId: command.sessionId,
        };
      });
    return { harness, dispatch, touches };
  }

  it("sends nothing more for one finger", async () => {
    const { dispatch, touches } = await readyTouches();

    await dispatch(touchCommand("touchStart", [first]));

    expect(touches()).toEqual([sent("touchStart", [0], undefined)]);
  });

  it.each([
    { fingers: [first, second], extra: 1 },
    { fingers: [first, second, third], extra: 2 },
  ])(
    "lifts a finger that was never down for each beyond the first put down together, $extra here",
    async ({ fingers, extra }) => {
      const { dispatch, touches } = await readyTouches();

      await dispatch(touchCommand("touchStart", fingers));

      expect(touches()).toEqual([
        sent(
          "touchStart",
          fingers.map((_, number) => number),
          undefined,
        ),
        ...Array.from({ length: extra }, () => evening(undefined)),
      ]);
    },
  );

  it("lifts one unused finger for each finger that joins", async () => {
    const { dispatch, touches } = await readyTouches();

    await dispatch(touchCommand("touchStart", [first]));
    await dispatch(touchCommand("touchStart", [first, second]));
    await dispatch(touchCommand("touchStart", [first, second, third]));

    expect(touches()).toEqual([
      sent("touchStart", [0], undefined),
      sent("touchStart", [0, 1], undefined),
      evening(undefined),
      sent("touchStart", [0, 1, 2], undefined),
      evening(undefined),
    ]);
  });

  it("lifts no unused finger for two fingers' moves and lifts", async () => {
    const { dispatch, touches } = await readyTouches();
    await dispatch(touchCommand("touchStart", [first, second]));
    const down = touches().length;

    await dispatch(touchCommand("touchMove", [first, second]));
    await dispatch(touchCommand("touchEnd", [first]));
    await dispatch(touchCommand("touchEnd", []));

    expect(touches().slice(down)).toEqual([
      sent("touchMove", [0, 1], undefined),
      sent("touchMove", [0, 1], undefined),
      sent("touchEnd", [0], undefined),
      sent("touchEnd", [], undefined),
    ]);
  });

  it.each([
    {
      where: "the tab's page",
      place: (finger: typeof first) => finger,
      sessionId: undefined,
    },
    {
      where: "an embedded page",
      place: (finger: typeof first) => ({
        ...finger,
        x: finger.x + 60,
        y: 260,
      }),
      sessionId: expect.any(String),
    },
  ])(
    "takes the finger a touchEnd names for the one lifted, on $where, and lifts one unused finger for the next to join",
    async ({ place, sessionId }) => {
      const { dispatch, touches } = await readyTouches();

      await dispatch(touchCommand("touchStart", [place(first), place(second)]));
      await dispatch(touchCommand("touchEnd", [place(first)]));
      await dispatch(touchCommand("touchStart", [place(second), place(third)]));

      expect(touches()).toEqual([
        sent("touchStart", [0, 1], sessionId),
        evening(sessionId),
        sent("touchMove", [0, 1], sessionId),
        sent("touchEnd", [0], sessionId),
        sent("touchStart", [1, 2], sessionId),
        evening(sessionId),
      ]);
    },
  );

  it("lifts one unused finger for a finger that joins after two of three were lifted one by one", async () => {
    const { dispatch, touches } = await readyTouches();
    const fourth = { id: 4, x: 100, y: 50 };

    await dispatch(touchCommand("touchStart", [first, second, third]));
    await dispatch(touchCommand("touchEnd", [first]));
    await dispatch(touchCommand("touchEnd", [second]));
    await dispatch(touchCommand("touchStart", [third, fourth]));

    expect(touches()).toEqual([
      sent("touchStart", [0, 1, 2], undefined),
      evening(undefined),
      evening(undefined),
      sent("touchMove", [0, 1, 2], undefined),
      sent("touchEnd", [0], undefined),
      sent("touchMove", [1, 2], undefined),
      sent("touchEnd", [1], undefined),
      sent("touchStart", [2, 3], undefined),
      evening(undefined),
    ]);
  });

  it("lifts the unused finger in the embedded page the two went down in", async () => {
    const { harness, dispatch, touches } = await readyTouches();

    await dispatch(
      touchCommand("touchStart", [
        { id: 1, x: 100, y: 260 },
        { id: 2, x: 120, y: 260 },
      ]),
    );

    const page = harness.sessionByFrameId.get("oopif-a");
    expect(page).toEqual(expect.any(String));
    expect(touches()).toEqual([
      sent("touchStart", [0, 1], page),
      evening(page),
    ]);
  });

  it("does not fail the touch when the lift of the unused finger fails", async () => {
    const { harness, dispatch, touches } = await readyTouches();
    const send = harness.webContents.debugger.sendCommand;
    harness.webContents.debugger.sendCommand = async (
      method,
      params,
      sessionId,
    ) => {
      const answer = await send(method, params, sessionId);
      if (params["type"] === "touchEnd") throw new Error("The page is gone.");
      return answer;
    };

    await dispatch(touchCommand("touchStart", [first, second]));
    await dispatch(touchCommand("touchMove", [first, second]));

    expect(touches()).toContainEqual(evening(undefined));
  });
});

describe("the number Chromium is told a finger by", () => {
  type Finger = TouchCommand["touchPoints"][number];
  const onPage = (id: number, x: number): Finger => ({ id, x, y: 50 });
  const onEmbed = (id: number): Finger => ({ id, x: 100 + id, y: 260 });
  /** A finger on the tab's page as it is sent, under Chromium's number. */
  const at = (number: number, x: number): Finger => ({ id: number, x, y: 50 });

  async function readyFingers() {
    const harness = new TouchSceneHarness(twoOopifScenes());
    await harness.ready();
    const step = async (
      type: TouchCommand["type"],
      points: readonly Finger[],
    ): Promise<void> => {
      await expect(
        harness.session.dispatch(ROOT_TARGET, touchCommand(type, points)),
      ).resolves.toMatchObject({ ok: true });
    };
    /** Without the lifts that only set Chromium's finger count right. */
    const sent = () =>
      harness.touchCommands().flatMap((command) => {
        const points = command.params["touchPoints"];
        const fingers = Array.isArray(points)
          ? points.map(({ id, x, y }: Finger) => ({ id, x, y }))
          : [];
        return fingers.some(({ id }) => id === 31)
          ? []
          : [{ type: command.params["type"], fingers }];
      });
    /** A gesture that scrolls: `fingers` land in turn, move and lift as `lifts`. */
    const scroll = async (
      fingers: readonly Finger[],
      lifts: readonly Finger[],
    ): Promise<void> => {
      for (let count = 1; count <= fingers.length; count += 1)
        await step("touchStart", fingers.slice(0, count));
      harness.session.notifyTouchScrollStarted();
      await step(
        "touchMove",
        fingers.map((finger) => ({ ...finger, x: finger.x + 4 })),
      );
      for (const finger of lifts.slice(0, -1)) await step("touchEnd", [finger]);
      await step("touchEnd", []);
    };
    /** The number of the finger of a gesture that does not scroll. */
    const numberOf = async (finger: Finger): Promise<number | undefined> => {
      const before = sent().length;
      await step("touchStart", [finger]);
      const number = sent()[before]?.fingers[0]?.id;
      await step("touchEnd", []);
      return number;
    };
    return { harness, step, sent, scroll, numberOf };
  }

  const left = onPage(1, 40);
  const right = onPage(2, 60);

  const both = [onPage(1, 44), onPage(2, 64)];

  it.each<{
    readonly end: string;
    readonly steps: ReadonlyArray<
      readonly [TouchCommand["type"], readonly Finger[]]
    >;
    readonly number: number;
  }>([
    {
      end: "the first lifts first",
      steps: [
        ["touchEnd", [left]],
        ["touchEnd", []],
      ],
      number: 1,
    },
    {
      end: "the second lifts first",
      steps: [
        ["touchEnd", [right]],
        ["touchEnd", []],
      ],
      number: 0,
    },
    {
      end: "both are cancelled",
      steps: [["touchCancel", []]],
      number: 1,
    },
  ])(
    "gives the finger after a scroll the number of the one that moved last, when both moved and then $end",
    async ({ steps, number }) => {
      const { harness, step, sent, numberOf } = await readyFingers();
      await step("touchStart", [left]);
      await step("touchStart", [left, right]);
      harness.session.notifyTouchScrollStarted();
      await step("touchMove", both);
      harness.session.notifyTouchScrollStepped();
      const moved = sent().length;

      for (const [type, points] of steps) await step(type, points);

      expect(
        sent()
          .slice(moved)
          .map(({ type }) => type),
      ).toEqual(
        // The app's own small move goes before the first of two lifts.
        steps.length > 1
          ? ["touchMove", ...steps.map(([type]) => type)]
          : steps.map(([type]) => type),
      );
      expect(await numberOf(onPage(6, 40))).toBe(number);
    },
  );

  it("keeps the number through a two-finger tap and a wheel's scroll after it", async () => {
    const { harness, step, scroll, numberOf } = await readyFingers();
    await scroll([left, right], [left, right]);

    await step("touchStart", [onPage(3, 40)]);
    await step("touchStart", [onPage(3, 40), onPage(4, 60)]);
    await step("touchEnd", [onPage(3, 40)]);
    await step("touchEnd", []);
    // With no finger down, as a wheel's scroll begins.
    harness.session.notifyTouchScrollStarted();

    expect(await numberOf(onPage(5, 40))).toBe(1);
  });

  it("keeps a number for the tab's page and another for an embedded one", async () => {
    const { scroll, numberOf } = await readyFingers();
    const embedded = [onEmbed(3), onEmbed(4), onEmbed(5)];
    await scroll([left, right], [left, right]);
    await scroll(embedded, embedded);

    expect(await numberOf(onPage(6, 40))).toBe(1);
    expect(await numberOf(onEmbed(7))).toBe(2);
  });

  it.each<{
    readonly when: string;
    readonly end: readonly [TouchCommand["type"], readonly Finger[]];
    readonly sends: ReadonlyArray<{
      readonly type: TouchCommand["type"];
      readonly fingers: readonly Finger[];
    }>;
    readonly number: number;
  }>([
    {
      when: "the second, which moved last, lifts",
      end: ["touchEnd", [onPage(2, 64)]],
      sends: [
        { type: "touchMove", fingers: [at(0, 44.5), at(1, 64)] },
        { type: "touchEnd", fingers: [at(1, 64)] },
      ],
      number: 0,
    },
    {
      when: "the first lifts and the one that moved last stays",
      end: ["touchEnd", [onPage(1, 44)]],
      sends: [
        { type: "touchMove", fingers: [at(0, 44), at(1, 64.5)] },
        { type: "touchEnd", fingers: [at(0, 44)] },
      ],
      number: 1,
    },
    {
      when: "both lift in one step",
      end: ["touchEnd", both],
      sends: [{ type: "touchEnd", fingers: [at(0, 44), at(1, 64)] }],
      number: 1,
    },
    {
      when: "both are cancelled",
      end: ["touchCancel", []],
      sends: [{ type: "touchCancel", fingers: [] }],
      number: 1,
    },
  ])(
    "keeps number $number for the next gesture when $when",
    async ({ end, sends, number }) => {
      const { harness, step, sent, numberOf } = await readyFingers();
      await step("touchStart", [left]);
      await step("touchStart", [left, right]);
      harness.session.notifyTouchScrollStarted();
      await step("touchMove", both);
      harness.session.notifyTouchScrollStepped();
      const moved = sent().length;

      await step(...end);

      expect(sent().slice(moved)).toEqual(sends);
      // Whatever is still down.
      await step("touchEnd", []);
      expect(await numberOf(onPage(6, 40))).toBe(number);
    },
  );

  describe("on an embedded page", () => {
    const embedded = (id: number, x: number): Finger => ({ id, x, y: 260 });
    /** As it is sent: the page starts at (30, 210). */
    const inEmbed = (number: number, x: number): Finger => ({
      id: number,
      x,
      y: 50,
    });
    const first = embedded(1, 100);
    const second = embedded(2, 160);
    const moved = [embedded(1, 104), embedded(2, 164)];

    async function embeddedFingers() {
      const fingers = await readyFingers();
      const report = (words: readonly string[]): void => {
        for (const payload of words)
          fingers.harness.webContents.debugger.emitMessage(
            "Runtime.bindingCalled",
            { name: "traycerEmbedScrollReport", payload },
            fingers.harness.sessionByFrameId.get("oopif-a"),
          );
      };
      /** Two fingers land, and then both move. */
      const twoMoved = async (): Promise<void> => {
        await fingers.step("touchStart", [first]);
        await fingers.step("touchStart", [first, second]);
        await fingers.step("touchMove", moved);
      };
      return { ...fingers, report, twoMoved };
    }

    const firstLifts = {
      end: ["touchEnd", [embedded(1, 104)]] as const,
      lift: { type: "touchEnd", fingers: [inEmbed(0, 74)] },
      nudge: {
        type: "touchMove",
        fingers: [inEmbed(0, 74), inEmbed(1, 134.5)],
      },
    };
    const secondLifts = {
      end: ["touchEnd", [embedded(2, 164)]] as const,
      lift: { type: "touchEnd", fingers: [inEmbed(1, 134)] },
      nudge: {
        type: "touchMove",
        fingers: [inEmbed(0, 74.5), inEmbed(1, 134)],
      },
    };

    it.each([
      { when: "the first lifts", ...firstLifts },
      { when: "the second, which moved last, lifts", ...secondLifts },
    ])(
      "sends a small move before a lift, when $when",
      async ({ end, lift, nudge }) => {
        const { step, sent, twoMoved } = await embeddedFingers();
        await twoMoved();
        const before = sent().length;

        await step(...end);

        expect(sent().slice(before)).toEqual([nudge, lift]);
      },
    );

    it.each([
      { end: "touchCancel" as const, fingers: 2 },
      { end: "touchEnd" as const, fingers: 2 },
      { end: "touchEnd" as const, fingers: 1 },
    ])(
      "sends nothing before a $end that names none of $fingers fingers",
      async ({ end, fingers }) => {
        const { step, sent } = await embeddedFingers();
        await step("touchStart", [first]);
        if (fingers === 2) await step("touchStart", [first, second]);
        const before = sent().length;

        await step(end, []);

        expect(sent().slice(before)).toEqual([{ type: end, fingers: [] }]);
      },
    );

    it.each([
      {
        when: "Chromium took the fingers",
        before: ["landed", "joined", "taken"],
        after: [],
        number: 1,
      },
      {
        when: "the page tells that only after the last lift",
        before: ["landed", "joined"],
        after: ["taken"],
        number: 1,
      },
      {
        when: "Chromium did not take them",
        before: ["landed", "joined"],
        after: [],
        number: 0,
      },
    ])(
      "gives the next gesture number $number when $when",
      async ({ before, after, number }) => {
        const { step, sent, report, twoMoved } = await embeddedFingers();
        await twoMoved();
        report(before);
        await step("touchEnd", []);
        report(after);
        const down = sent().length;

        await step("touchStart", [first]);

        expect(sent().slice(down)).toEqual([
          { type: "touchStart", fingers: [inEmbed(number, 70)] },
        ]);
      },
    );

    it.each([
      {
        when: "it lifted before anything scrolled",
        isScrolled: false,
        words: [],
        numbers: [2, 1, 3],
      },
      {
        when: "the gesture had scrolled before it lifted",
        isScrolled: true,
        words: [],
        numbers: [2, 3, 4],
      },
      {
        when: "Chromium had taken the fingers",
        isScrolled: false,
        words: ["landed", "joined", "taken"],
        numbers: [2, 3, 4],
      },
    ])(
      "numbers the next three fingers $numbers after the finger with the kept number lifted first, when $when",
      async ({ isScrolled, words, numbers }) => {
        const { harness, step, sent, report, twoMoved } =
          await embeddedFingers();
        const latest = () =>
          sent()
            .at(-1)
            ?.fingers.map(({ id }) => id);
        // Keeps number 1 for the page.
        await twoMoved();
        report(["landed", "joined", "taken"]);
        await step("touchEnd", []);
        await step("touchStart", [first]);
        await step("touchStart", [first, second]);
        if (isScrolled) harness.session.notifyTouchScrollStarted();
        report(words);
        await step("touchEnd", [first]);
        harness.session.notifyTouchScrollStarted();
        await step("touchMove", [embedded(2, 164)]);
        await step("touchEnd", []);

        await step("touchStart", [first]);
        await step("touchStart", [first, second]);
        await step("touchStart", [first, second, embedded(3, 220)]);

        expect(latest()).toEqual(numbers);
        // Once that number has landed again, it is no longer asked for.
        await step("touchEnd", []);
        await step("touchStart", [first]);
        await step("touchStart", [first, second]);
        expect(latest()).toEqual([2, 3]);
      },
    );

    it("sends a small move before the first of two lifts, and none before the last", async () => {
      const { step, sent, twoMoved } = await embeddedFingers();
      await twoMoved();
      const before = sent().length;

      await step(...firstLifts.end);
      await step("touchEnd", []);

      expect(sent().slice(before)).toEqual([
        firstLifts.nudge,
        firstLifts.lift,
        { type: "touchEnd", fingers: [] },
      ]);
    });

    it("numbers a finger that joins above those down", async () => {
      const { step, sent } = await embeddedFingers();
      await step("touchStart", [first]);
      await step("touchStart", [first, second]);
      await step("touchEnd", [first]);
      const before = sent().length;

      await step("touchStart", [second, embedded(3, 220)]);

      expect(sent().slice(before)).toEqual([
        { type: "touchStart", fingers: [inEmbed(1, 130), inEmbed(2, 190)] },
      ]);
    });

    it.each([
      {
        when: "taken, higher lifts",
        words: ["landed", "joined", "taken"],
        started: false,
        end: secondLifts.end,
        sends: [secondLifts.nudge, secondLifts.lift],
      },
      {
        when: "taken, lower lifts",
        words: ["landed", "joined", "taken"],
        started: false,
        end: firstLifts.end,
        sends: [firstLifts.nudge, firstLifts.lift],
      },
      {
        when: "not taken, lower lifts",
        words: ["landed", "joined"],
        started: false,
        end: firstLifts.end,
        sends: [firstLifts.nudge, firstLifts.lift],
      },
      {
        when: "not taken, higher lifts",
        words: ["landed", "joined"],
        started: false,
        end: secondLifts.end,
        sends: [secondLifts.nudge, secondLifts.lift],
      },
      {
        when: "scroll only began, higher lifts",
        words: ["landed", "joined"],
        started: true,
        end: secondLifts.end,
        sends: [secondLifts.nudge, secondLifts.lift],
      },
      {
        when: "its style keeps the fingers, lower lifts",
        words: ["landed", "joined", "refused"],
        started: false,
        end: firstLifts.end,
        sends: [firstLifts.lift],
      },
    ])(
      "lifts on an embedded page when $when",
      async ({ words, started, end, sends }) => {
        const { harness, step, sent, report, twoMoved } =
          await embeddedFingers();
        await twoMoved();
        report(words);
        if (started) harness.session.notifyTouchScrollStarted();
        const before = sent().length;

        await step(...end);

        expect(sent().slice(before)).toEqual(sends);
      },
    );

    it.each([
      {
        what: "Chromium takes them",
        words: ["joined", "kept", "taken"],
        started: false,
      },
      {
        what: "the page around it scrolls",
        words: ["joined", "kept"],
        started: true,
      },
    ])(
      "sends a small move before a lift from an embedded page whose script keeps the fingers only once $what",
      async ({ words, started }) => {
        const { harness, step, sent, report, twoMoved } =
          await embeddedFingers();
        await twoMoved();
        report(["landed", "joined", "kept"]);
        const before = sent().length;
        await step(...secondLifts.end);
        expect(sent().slice(before)).toEqual([secondLifts.lift]);
        await step("touchStart", moved);
        report(words);
        if (started) harness.session.notifyTouchScrollStarted();
        const landed = sent().length;

        await step(...secondLifts.end);

        expect(sent().slice(landed)).toEqual([
          secondLifts.nudge,
          secondLifts.lift,
        ]);
      },
    );
  });

  it("sends each lift of three fingers alone, and the staying finger's move at its true place", async () => {
    const { step, sent } = await readyFingers();
    const third = onPage(3, 80);
    await step("touchStart", [left]);
    await step("touchStart", [left, right]);
    await step("touchStart", [left, right, third]);
    const down = sent().length;

    await step("touchEnd", [left]);
    await step("touchEnd", [right]);
    await step("touchMove", [third]);
    await step("touchEnd", []);

    expect(sent().slice(down)).toEqual([
      { type: "touchMove", fingers: [at(0, 40), at(1, 60.5), at(2, 80)] },
      { type: "touchEnd", fingers: [at(0, 40)] },
      { type: "touchMove", fingers: [at(1, 60.5), at(2, 80.5)] },
      { type: "touchEnd", fingers: [at(1, 60)] },
      { type: "touchMove", fingers: [at(2, 80)] },
      { type: "touchEnd", fingers: [] },
    ]);
  });

  it("sends a cancel of two fingers alone, and after a scroll keeps the number of the one that moved", async () => {
    const { harness, step, sent, numberOf } = await readyFingers();
    // The left lifts and another lands, so the first down is not number 0.
    await step("touchStart", [left]);
    await step("touchStart", [left, right]);
    await step("touchEnd", [left]);
    await step("touchStart", [right, onPage(3, 80)]);
    harness.session.notifyTouchScrollStarted();
    await step("touchMove", [onPage(2, 64), onPage(3, 80)]);
    const down = sent().length;

    await step("touchCancel", []);

    expect(sent().slice(down)).toEqual([{ type: "touchCancel", fingers: [] }]);
    expect(await numberOf(onPage(4, 40))).toBe(1);
  });

  it("sends the move and the lift again, no farther on, for a partial lift Chromium refused", async () => {
    const { harness, step, sent } = await readyFingers();
    await step("touchStart", [left]);
    await step("touchStart", [left, right]);
    harness.session.notifyTouchScrollStarted();
    await step("touchMove", both);
    harness.session.notifyTouchScrollStepped();
    const down = sent().length;
    const fake = harness.webContents.debugger;
    const answer = fake.sendCommand;
    let isRefusing = true;
    fake.sendCommand = async (method, params, sessionId) => {
      const answered = await answer(method, params, sessionId);
      if (isRefusing && params["type"] === "touchEnd") {
        isRefusing = false;
        throw new Error("Refused.");
      }
      return answered;
    };

    await expect(
      harness.session.dispatch(
        ROOT_TARGET,
        touchCommand("touchEnd", [onPage(2, 64)]),
      ),
    ).resolves.toMatchObject({ ok: false, error: { message: "Refused." } });
    await step("touchEnd", [onPage(2, 64)]);

    const lift = [
      { type: "touchMove", fingers: [at(0, 44.5), at(1, 64)] },
      { type: "touchEnd", fingers: [at(1, 64)] },
    ];
    expect(sent().slice(down)).toEqual([...lift, ...lift]);
  });

  it("reuses the kept number lifted after a scroll only began, and not once it stepped", async () => {
    const numbersAfter = async (
      isStepped: boolean,
    ): Promise<readonly number[]> => {
      const { harness, step, sent, scroll } = await readyFingers();
      await scroll([left, right], [left, right]);
      await step("touchStart", [left]);
      await step("touchStart", [left, right]);
      harness.session.notifyTouchScrollStarted();
      if (isStepped) harness.session.notifyTouchScrollStepped();
      await step("touchEnd", [left]);
      await step("touchMove", [onPage(2, 64)]);
      await step("touchEnd", []);

      await step("touchStart", [left]);
      await step("touchStart", [left, right]);
      return (
        sent()
          .at(-1)
          ?.fingers.map(({ id }) => id) ?? []
      );
    };

    expect(await numbersAfter(false)).toEqual([2, 1]);
    expect(await numbersAfter(true)).toEqual([2, 3]);
  });

  async function drawnFingers(guestScale: number) {
    const { harness, sent } = await readyFingers();
    const step = async (
      type: TouchCommand["type"],
      points: readonly Finger[],
    ): Promise<void> => {
      await expect(
        harness.session.dispatchAround(
          ROOT_TARGET,
          touchCommand(type, points),
          harness.session.inputResetCount(),
          (run) => run(guestScale),
          () => null,
        ),
      ).resolves.toMatchObject({ ok: true });
    };
    return { harness, step, sent };
  }

  it.each([
    {
      size: "full size",
      guestScale: 1,
      nudge: [at(0, 44), at(1, 70.5)],
      last: [],
    },
    {
      size: "half size",
      guestScale: 0.5,
      nudge: [at(0, 44), at(1, 70.5)],
      last: [at(1, 70)],
    },
  ])(
    "sends a small move before the first of two lifts and none before the last, with no scroll on the tab's page at $size",
    async ({ guestScale, nudge, last }) => {
      const { step, sent } = await drawnFingers(guestScale);
      await step("touchStart", [left]);
      await step("touchStart", [left, right]);
      await step("touchMove", [onPage(1, 44), onPage(2, 70)]);
      const moved = sent().length;

      await step("touchEnd", [onPage(1, 44)]);
      await step("touchEnd", []);

      expect(sent().slice(moved)).toEqual([
        { type: "touchMove", fingers: nudge },
        { type: "touchEnd", fingers: [at(0, 44)] },
        { type: "touchEnd", fingers: last },
      ]);
    },
  );

  it.each([
    {
      which: "lower lifts",
      lift: onPage(1, 44),
      stay: onPage(2, 80),
      sends: [
        { type: "touchMove", fingers: [at(0, 44), at(1, 80.5)] },
        { type: "touchEnd", fingers: [at(0, 44)] },
        { type: "touchMove", fingers: [at(1, 80)] },
        { type: "touchEnd", fingers: [] },
      ],
    },
    {
      which: "higher lifts",
      lift: onPage(2, 80),
      stay: onPage(1, 44),
      sends: [
        { type: "touchMove", fingers: [at(0, 44.5), at(1, 80)] },
        { type: "touchEnd", fingers: [at(1, 80)] },
        { type: "touchMove", fingers: [at(0, 44)] },
        { type: "touchEnd", fingers: [] },
      ],
    },
  ])(
    "lifts at its own place once scrolled at full size when $which",
    async ({ lift, stay, sends }) => {
      const { harness, step, sent } = await drawnFingers(1);
      await step("touchStart", [left]);
      await step("touchStart", [left, right]);
      harness.session.notifyTouchScrollStarted();
      await step("touchMove", [onPage(1, 44), onPage(2, 80)]);
      harness.session.notifyTouchScrollStepped();
      const moved = sent().length;

      await step("touchEnd", [lift]);
      await step("touchMove", [stay]);
      await step("touchEnd", []);

      expect(sent().slice(moved)).toEqual(sends);
    },
  );

  it("times its own move before a lift by the last move, not by the lift", async () => {
    /** The two moves of a scrolled page, the second at 10.032 s, then a lift. */
    const sentAtLift = async (liftSeconds: number) => {
      const { harness } = await readyFingers();
      const step = async (
        type: TouchCommand["type"],
        points: readonly Finger[],
        timestamp: number,
      ): Promise<void> => {
        await expect(
          harness.session.dispatch(ROOT_TARGET, {
            ...touchCommand(type, points),
            timestamp,
          }),
        ).resolves.toMatchObject({ ok: true });
      };
      await step("touchStart", [left], 10);
      await step("touchStart", [left, right], 10.008);
      harness.session.notifyTouchScrollStarted();
      await step("touchMove", both, 10.016);
      harness.session.notifyTouchScrollStepped();
      await step("touchMove", [onPage(1, 48), onPage(2, 68)], 10.032);
      const moved = harness.touchCommands().length;

      await step("touchEnd", [onPage(1, 48)], liftSeconds);

      return harness
        .touchCommands()
        .slice(moved)
        .map(({ params }) => ({
          type: params["type"],
          seconds: params["timestamp"],
        }));
    };
    const sentAt = (liftSeconds: number) => [
      { type: "touchMove", seconds: 10.032 },
      { type: "touchEnd", seconds: liftSeconds },
    ];

    expect(await sentAtLift(10.1)).toEqual(sentAt(10.1));
    expect(await sentAtLift(10.032)).toEqual(sentAt(10.032));
  });

  describe("on a tab's page that keeps the fingers", () => {
    async function keptFingers() {
      const fingers = await drawnFingers(1);
      answerPinchPolicy(fingers.harness, () => ({
        allowed: false,
        isKept: true,
      }));
      await fingers.harness.session.setTouchEmulation(true);
      await fingers.step("touchStart", [left]);
      await fingers.step("touchStart", [left, right]);
      await fingers.step("touchMove", both);
      return fingers;
    }

    it("sends no move of its own when the first finger lifts first", async () => {
      const { step, sent } = await keptFingers();
      const moved = sent().length;

      await step("touchEnd", [onPage(1, 44)]);

      expect(sent().slice(moved)).toEqual([
        { type: "touchEnd", fingers: [at(0, 44)] },
      ]);
    });

    it("sends a small move before the second finger's lift only once the page scrolls", async () => {
      const sentAtLift = async (isScrolled: boolean) => {
        const { harness, step, sent } = await keptFingers();
        if (isScrolled) {
          harness.session.notifyTouchScrollStarted();
          harness.session.notifyTouchScrollStepped();
        }
        const moved = sent().length;
        await step("touchEnd", [onPage(2, 64)]);
        return sent().slice(moved);
      };
      const lift = { type: "touchEnd", fingers: [at(1, 64)] };

      expect(await sentAtLift(false)).toEqual([lift]);
      expect(await sentAtLift(true)).toEqual([
        { type: "touchMove", fingers: [at(0, 44.5), at(1, 64)] },
        lift,
      ]);
    });
  });

  describe("on a tab the window draws smaller", () => {
    const move = (first: number, second: number) => [
      onPage(1, first),
      onPage(2, second),
    ];

    it("tells the higher of two fingers nearer to the lowest, which changes at each move, once scrolled", async () => {
      const { harness, step, sent } = await drawnFingers(0.5);

      await step("touchStart", [left]);
      await step("touchStart", [left, right]);
      harness.session.notifyTouchScrollStepped();
      await step("touchMove", move(44, 70));
      await step("touchMove", move(44, 80));
      await step("touchMove", move(44, 90));
      await step("touchMove", move(44, 90));
      await step("touchMove", move(50, 90));

      expect(sent()).toEqual([
        { type: "touchStart", fingers: [at(0, 40)] },
        { type: "touchStart", fingers: [at(0, 40), at(1, 50)] },
        { type: "touchMove", fingers: [at(0, 44), at(1, 57)] },
        { type: "touchMove", fingers: [at(0, 44.0625), at(1, 62)] },
        { type: "touchMove", fingers: [at(0, 44), at(1, 67)] },
        { type: "touchMove", fingers: [at(0, 44), at(1, 67)] },
        { type: "touchMove", fingers: [at(0, 50), at(1, 70)] },
      ]);
    });

    it("nudges a moved higher finger whose nearer place matches where it was last told", async () => {
      const { step, sent } = await drawnFingers(0.5);

      await step("touchStart", [onPage(1, 100)]);
      await step("touchStart", move(100, 120));
      await step("touchMove", move(100, 121));
      await step("touchMove", move(102, 140));

      expect(sent().slice(-2)).toEqual([
        { type: "touchMove", fingers: [at(0, 100), at(1, 121)] },
        { type: "touchMove", fingers: [at(0, 102), at(1, 121.0625)] },
      ]);
    });

    it("tells a third finger nearer to the lowest too", async () => {
      const { step, sent } = await drawnFingers(0.5);
      const third = onPage(3, 80);

      await step("touchStart", [left]);
      await step("touchStart", [left, right]);
      await step("touchStart", [left, right, third]);

      expect(sent().at(-1)).toEqual({
        type: "touchStart",
        fingers: [at(0, 40), at(1, 50), at(2, 60)],
      });
    });

    it("moves a staying lowest finger from its true place and lifts the higher one at the lowest one's place once scrolled", async () => {
      const { harness, step, sent } = await drawnFingers(0.5);
      await step("touchStart", [left]);
      await step("touchStart", [left, right]);
      harness.session.notifyTouchScrollStarted();
      await step("touchMove", move(44, 70));
      // The lowest stays put, so it is told 1/16 px beside its place.
      await step("touchMove", move(44, 80));
      harness.session.notifyTouchScrollStepped();
      const moved = sent().length;

      await step("touchEnd", [onPage(2, 80)]);

      expect(sent().slice(moved)).toEqual([
        { type: "touchMove", fingers: [at(0, 44.5), at(1, 62)] },
        { type: "touchEnd", fingers: [at(1, 44)] },
      ]);
    });

    it.each([
      {
        which: "lower lifts",
        lift: onPage(1, 44),
        stay: onPage(2, 80),
        sends: [
          { type: "touchMove", fingers: [at(0, 44.0625), at(1, 62.5)] },
          { type: "touchEnd", fingers: [at(0, 44)] },
          { type: "touchMove", fingers: [at(1, 80)] },
          { type: "touchEnd", fingers: [] },
        ],
      },
      {
        which: "higher lifts",
        lift: onPage(2, 80),
        stay: onPage(1, 44),
        sends: [
          { type: "touchMove", fingers: [at(0, 44.5), at(1, 62)] },
          { type: "touchEnd", fingers: [at(1, 44)] },
          { type: "touchMove", fingers: [at(0, 44)] },
          { type: "touchEnd", fingers: [] },
        ],
      },
    ])(
      "lifts at the lowest finger's place once scrolled at half size when $which",
      async ({ lift, stay, sends }) => {
        const { harness, step, sent } = await drawnFingers(0.5);
        await step("touchStart", [left]);
        await step("touchStart", [left, right]);
        harness.session.notifyTouchScrollStarted();
        await step("touchMove", move(44, 80));
        harness.session.notifyTouchScrollStepped();
        const moved = sent().length;

        await step("touchEnd", [lift]);
        await step("touchMove", [stay]);
        await step("touchEnd", []);

        expect(sent().slice(moved)).toEqual(sends);
      },
    );

    it.each([
      {
        when: "nothing scrolled, higher lifts",
        began: false,
        lift: onPage(2, 80),
        stay: onPage(1, 44),
        sends: [
          { type: "touchMove", fingers: [at(0, 44.5), at(1, 62)] },
          { type: "touchEnd", fingers: [at(1, 80)] },
          { type: "touchMove", fingers: [at(0, 44)] },
          { type: "touchEnd", fingers: [] },
        ],
      },
      {
        when: "scroll only began, higher lifts",
        began: true,
        lift: onPage(2, 80),
        stay: onPage(1, 44),
        sends: [
          { type: "touchEnd", fingers: [at(1, 80)] },
          { type: "touchMove", fingers: [at(0, 44)] },
          { type: "touchEnd", fingers: [] },
        ],
      },
      {
        when: "scroll only began, lower lifts",
        began: true,
        lift: onPage(1, 44),
        stay: onPage(2, 80),
        sends: [
          { type: "touchEnd", fingers: [at(0, 44)] },
          { type: "touchMove", fingers: [at(1, 80)] },
          { type: "touchEnd", fingers: [] },
        ],
      },
    ])(
      "lifts at its own place at half size when $when",
      async ({ began, lift, stay, sends }) => {
        const { harness, step, sent } = await drawnFingers(0.5);
        await step("touchStart", [left]);
        await step("touchStart", [left, right]);
        if (began) harness.session.notifyTouchScrollStarted();
        await step("touchMove", move(44, 80));
        const moved = sent().length;

        await step("touchEnd", [lift]);
        await step("touchMove", [stay]);
        await step("touchEnd", []);

        expect(sent().slice(moved)).toEqual(sends);
      },
    );

    /**
     * Where Chromium has each finger in the window after each command: it looks
     * up the lowest number that changes, and puts the others beside that one.
     */
    function windowSteps(
      commands: ReadonlyArray<{
        readonly type: unknown;
        readonly fingers: readonly Finger[];
      }>,
      scale: number,
    ): ReadonlyArray<ReadonlyMap<number, number>> {
      const down = new Map<number, number>();
      const windowX = new Map<number, number>();
      const placeByLowest = (
        anchor: Finger,
        points: readonly Finger[],
      ): void => {
        const anchorWindow = scale * anchor.x;
        for (const finger of points) {
          down.set(finger.id, finger.x);
          windowX.set(finger.id, anchorWindow + (finger.x - anchor.x));
        }
      };
      return commands.map(({ type, fingers }) => {
        if (type === "touchStart") {
          for (const finger of fingers) {
            if (down.get(finger.id) === finger.x) continue;
            down.set(finger.id, finger.x);
            windowX.set(finger.id, scale * finger.x);
          }
        } else if (type === "touchMove") {
          const changed = fingers.filter(({ id, x }) => down.get(id) !== x);
          if (changed.length > 0) {
            const lowest = changed.reduce((low, f) =>
              f.id < low.id ? f : low,
            );
            placeByLowest(lowest, fingers);
          }
        } else if (type === "touchEnd" && fingers.length === 0) {
          down.clear();
          windowX.clear();
        } else if (type === "touchEnd") {
          const lowest = fingers.reduce((low, f) => (f.id < low.id ? f : low));
          const anchorWindow = scale * lowest.x;
          const lifted = new Set(fingers.map(({ id }) => id));
          for (const [id, x] of down) {
            if (lifted.has(id)) {
              down.delete(id);
              windowX.delete(id);
            } else {
              windowX.set(id, anchorWindow + (x - lowest.x));
            }
          }
        }
        return new Map(windowX);
      });
    }

    it.each([
      { which: "lower lifts", lifts: onPage(1, 44), stays: onPage(2, 444) },
      { which: "higher lifts", lifts: onPage(2, 444), stays: onPage(1, 44) },
    ])(
      "keeps the staying finger at one place in the window at half size when $which",
      async ({ lifts, stays }) => {
        const scale = 0.5;
        const { harness, step, sent } = await drawnFingers(scale);
        await step("touchStart", [onPage(1, 40)]);
        await step("touchStart", [onPage(1, 40), onPage(2, 440)]);
        harness.session.notifyTouchScrollStarted();
        await step("touchMove", [onPage(1, 44), onPage(2, 444)]);
        harness.session.notifyTouchScrollStepped();
        const beforeLift = sent().length - 1;

        await step("touchEnd", [lifts]);
        await step("touchMove", [stays]);

        const staysId = stays.id - 1;
        const placesOfStays = windowSteps(sent(), scale)
          .slice(beforeLift)
          .map((places) => places.get(staysId) ?? Number.NaN);

        expect(placesOfStays).toHaveLength(4);
        const spread = Math.max(...placesOfStays) - Math.min(...placesOfStays);
        expect(spread).toBeLessThanOrEqual(0.5);
      },
    );

    it.each([
      {
        order: "lowest first, then the next",
        lifts: [onPage(1, 44), onPage(2, 244)],
        last: onPage(3, 444),
      },
      {
        order: "lowest first, then the highest",
        lifts: [onPage(1, 44), onPage(3, 444)],
        last: onPage(2, 244),
      },
    ])(
      "keeps the fingers that stay at one place in the window at half size when three lift $order",
      async ({ lifts, last }) => {
        const scale = 0.5;
        const { harness, step, sent } = await drawnFingers(scale);
        const start = [onPage(1, 40), onPage(2, 240), onPage(3, 440)];
        await step("touchStart", start.slice(0, 1));
        await step("touchStart", start.slice(0, 2));
        await step("touchStart", start);
        harness.session.notifyTouchScrollStarted();
        await step("touchMove", [
          onPage(1, 44),
          onPage(2, 244),
          onPage(3, 444),
        ]);
        harness.session.notifyTouchScrollStepped();
        const beforeLift = sent().length - 1;

        for (const lift of lifts) await step("touchEnd", [lift]);
        await step("touchMove", [last]);
        await step("touchEnd", []);

        const steps = windowSteps(sent(), scale).slice(beforeLift);
        expect(steps).toHaveLength(7);
        const ways = steps
          .slice(1)
          .flatMap((step, index) =>
            [...step].map(([id, x]) =>
              Math.abs(x - (steps[index]?.get(id) ?? Number.NaN)),
            ),
          );
        expect(Math.max(...ways)).toBeLessThanOrEqual(1);
      },
    );

    it("starts the next gesture with the finger told anew last when three lift without a move in between", async () => {
      const { harness, step, sent } = await drawnFingers(0.5);
      const start = [onPage(1, 40), onPage(2, 240), onPage(3, 440)];
      await step("touchStart", start.slice(0, 1));
      await step("touchStart", start.slice(0, 2));
      await step("touchStart", start);
      harness.session.notifyTouchScrollStarted();
      await step("touchMove", [onPage(1, 44), onPage(2, 244), onPage(3, 444)]);
      harness.session.notifyTouchScrollStepped();
      await step("touchEnd", [onPage(1, 44)]);
      await step("touchEnd", [onPage(3, 444)]);
      await step("touchEnd", []);
      const lifted = sent().length;

      await step("touchStart", [left]);

      expect(sent().slice(lifted)).toEqual([
        { type: "touchStart", fingers: [at(2, 40)] },
      ]);
    });

    it("leaves a lone finger's lift without points as it is", async () => {
      const { step, sent } = await drawnFingers(0.5);

      await step("touchStart", [left]);
      await step("touchEnd", []);

      expect(sent()).toEqual([
        { type: "touchStart", fingers: [at(0, 40)] },
        { type: "touchEnd", fingers: [] },
      ]);
    });

    /** Two fingers on the tab's page that land, move apart and lift one by one. */
    async function pinched(guestScale: number) {
      const { step, sent } = await drawnFingers(guestScale);
      const [first, second] = [onPage(1, 20), onPage(2, 40)];
      await step("touchStart", [first]);
      await step("touchStart", [first, second]);
      await step("touchMove", [first, { ...second, x: second.x + 20 }]);
      await step("touchEnd", [first]);
      await step("touchEnd", []);
      return sent();
    }

    it.each([
      { what: "the tab's page at size 0", size: 0 },
      { what: "the tab's page at size NaN", size: Number.NaN },
    ])("tells $what what it tells at size 1", async ({ size }) => {
      expect(await pinched(size)).toEqual(await pinched(1));
    });

    it.each([
      {
        what: "only the guest scale differs from 1",
        guestScale: 0.5,
        density: 1,
        pageScale: 1,
        told: [
          { id: 0, x: 80, y: 60 },
          { id: 1, x: 120, y: 60 },
        ],
      },
      {
        what: "only the density differs from 1",
        guestScale: 1,
        density: 2.5,
        pageScale: 1,
        told: [
          { id: 0, x: 80, y: 60 },
          { id: 1, x: 280, y: 60 },
        ],
      },
      {
        what: "only the page scale differs from 1",
        guestScale: 1,
        density: 1,
        pageScale: 2,
        told: [
          { id: 0, x: 40, y: 30 },
          { id: 1, x: 120, y: 30 },
        ],
      },
      {
        what: "guest scale, density and page scale all differ from 1",
        guestScale: 0.5,
        density: 2.5,
        pageScale: 2,
        told: [
          { id: 0, x: 40, y: 30 },
          { id: 1, x: 140, y: 30 },
        ],
      },
    ])(
      "tells a second finger on an embedded page by guest scale x density x page scale when $what",
      async ({ guestScale, density, pageScale, told }) => {
        const harness = new TouchSceneHarness(
          twoOopifScenes().map((doc) =>
            doc.frameId === "root" ? { ...doc, scale: pageScale } : doc,
          ),
        );
        await harness.ready();
        if (density !== 1)
          await harness.session.setViewportDensityOverride({
            width: 390,
            height: 844,
            deviceScaleFactor: density,
            scale: density,
            boxScale: density,
          });
        const first = { id: 1, x: 110, y: 270 };
        const second = { id: 2, x: 190, y: 270 };
        const land = (points: readonly Finger[]) =>
          harness.session.dispatchAround(
            ROOT_TARGET,
            touchCommand("touchStart", points),
            harness.session.inputResetCount(),
            (run) => run(guestScale),
            () => null,
          );

        await expect(land([first])).resolves.toMatchObject({ ok: true });
        await expect(land([first, second])).resolves.toMatchObject({
          ok: true,
        });

        const starts = harness
          .touchCommands()
          .filter(({ params }) => params["type"] === "touchStart");
        expect(starts.at(-1)?.params["touchPoints"]).toEqual(told);
      },
    );

    it("keeps two fingers' numbers apart and below 31 through 40 scrolls", async () => {
      const { harness, step } = await drawnFingers(0.5);
      for (let gesture = 0; gesture < 40; gesture += 1) {
        await step("touchStart", [left]);
        await step("touchStart", [left, right]);
        harness.session.notifyTouchScrollStarted();
        harness.session.notifyTouchScrollStepped();
        await step("touchMove", move(44, 70));
        await step("touchEnd", [left]);
        await step("touchEnd", []);
      }

      const landed = harness
        .touchCommands()
        .map(({ params }) => ({
          type: params["type"],
          ids: Array.isArray(params["touchPoints"])
            ? params["touchPoints"].map(({ id }: Finger) => id)
            : [],
        }))
        // The lift of the unused number only sets Chromium's finger count right.
        .filter(
          ({ type, ids }) => type !== "touchEnd" || ids[0] !== UNUSED_TOUCH_ID,
        );
      expect(
        landed.filter(({ ids }) => new Set(ids).size !== ids.length),
      ).toEqual([]);
      expect(Math.max(...landed.flatMap(({ ids }) => ids))).toBe(
        UNUSED_TOUCH_ID - 1,
      );
    });
  });

  it("sends no move of its own for one finger that moves, lifts or is cancelled", async () => {
    const { step, sent } = await readyFingers();

    await step("touchStart", [left]);
    await step("touchMove", [left]);
    await step("touchEnd", []);
    await step("touchStart", [left]);
    await step("touchCancel", []);

    expect(sent().map(({ type }) => type)).toEqual([
      "touchStart",
      "touchMove",
      "touchEnd",
      "touchStart",
      "touchCancel",
    ]);
  });

  it.each([
    {
      change: "a hand-back to the next viewer",
      happen: (harness: TouchSceneHarness): Promise<void> =>
        harness.session.resetTouchViewport(),
    },
    {
      change: "the debugger attaching again",
      happen: async (harness: TouchSceneHarness): Promise<void> => {
        harness.webContents.debugger.emitDetach("target closed");
        await harness.ready();
      },
    },
  ])("keeps the number through $change", async ({ happen }) => {
    const { harness, scroll, numberOf } = await readyFingers();
    await scroll([left, right], [left, right]);

    // Right after the scroll, and again once a gesture has gone by the number.
    await happen(harness);
    expect(await numberOf(onPage(3, 40))).toBe(1);
    await happen(harness);
    expect(await numberOf(onPage(4, 40))).toBe(1);
  });

  describe("the key that ends a glide the page refused", () => {
    const BACKSPACE = { type: "char", keyCode: "Backspace" };
    type Signals = "a scroll that is refused" | "a scroll that steps" | "none";
    type KeyType = "rawKeyDown" | "char" | "keyUp";

    async function refusingPage() {
      const { harness, step } = await readyFingers();
      const signal = (signals: Signals): void => {
        if (signals === "none") return;
        harness.session.notifyTouchScrollStarted();
        if (signals === "a scroll that steps")
          harness.session.notifyTouchScrollStepped();
      };
      /** What was sent to the tab's own page past the debugger. */
      const toPage = (): readonly unknown[] =>
        harness.webContents.sentMouseEvents;
      const toFrames = () =>
        harness.webContents.debugger.commands.filter(
          ({ method }) => method === "Input.dispatchKeyEvent",
        );
      const land = async (
        fingers: readonly Finger[],
        signals: Signals,
        reported: readonly string[],
      ): Promise<void> => {
        for (let count = 1; count <= fingers.length; count += 1)
          await step("touchStart", fingers.slice(0, count));
        for (const payload of reported)
          harness.webContents.debugger.emitMessage(
            "Runtime.bindingCalled",
            { name: "traycerEmbedScrollReport", payload },
            harness.sessionByFrameId.get("oopif-a"),
          );
        signal(signals);
      };
      const key = async (type: KeyType): Promise<void> => {
        await expect(
          harness.session.dispatch(ROOT_TARGET, {
            kind: "cdpDispatchKeyEvent",
            type,
            key: "a",
            code: "KeyA",
            text: null,
            modifiers: 0,
            unmodifiedText: null,
            windowsVirtualKeyCode: 65,
            location: 0,
            isKeypad: false,
            autoRepeat: false,
            commands: [],
          }),
        ).resolves.toMatchObject({ ok: true });
      };
      const lift = () =>
        harness.session.dispatch(ROOT_TARGET, touchCommand("touchEnd", []));
      const holdLift = () =>
        harness.holdAnswer(({ params }) => params["type"] === "touchEnd");
      return { harness, step, toPage, toFrames, land, key, lift, holdLift };
    }

    it.each([
      { fingers: [left], which: "one finger" },
      { fingers: [left, right], which: "the last of two fingers" },
    ])(
      "goes to the tab's page once it has answered the lift of $which",
      async ({ fingers }) => {
        const { step, toPage, toFrames, land, lift, holdLift } =
          await refusingPage();
        await land(fingers, "a scroll that is refused", []);
        for (const finger of fingers.slice(0, -1))
          await step("touchEnd", [finger]);
        expect(toPage()).toEqual([]);
        const held = holdLift();
        const lifted = lift();
        await held.reached;
        expect(toPage()).toEqual([]);

        held.release();

        await expect(lifted).resolves.toMatchObject({ ok: true });
        expect(toPage()).toEqual([BACKSPACE]);
        expect(toFrames()).toEqual([]);
      },
    );

    it("goes to the embedded page whose style refuses a pinch, through the debugger", async () => {
      const { harness, toPage, toFrames, land, lift } = await refusingPage();
      await land([onEmbed(3), onEmbed(4)], "a scroll that is refused", [
        "landed",
        "joined",
        "refused",
      ]);

      await expect(lift()).resolves.toMatchObject({ ok: true });

      expect(toFrames()).toEqual([
        {
          method: "Input.dispatchKeyEvent",
          params: { type: "char", windowsVirtualKeyCode: 8 },
          sessionId: harness.sessionByFrameId.get("oopif-a"),
        },
      ]);
      expect(toPage()).toEqual([]);
    });

    it.each([
      {
        what: "the tab's page scrolls",
        fingers: [left, right],
        signals: "a scroll that steps" as const,
        reported: [],
      },
      {
        what: "no scroll began",
        fingers: [left, right],
        signals: "none" as const,
        reported: [],
      },
      {
        what: "a script of the embedded page keeps the pinch",
        fingers: [onEmbed(3), onEmbed(4)],
        signals: "a scroll that is refused" as const,
        reported: ["landed", "joined", "kept"],
      },
      {
        what: "Chromium takes a finger of the embedded page",
        fingers: [onEmbed(3), onEmbed(4)],
        signals: "a scroll that is refused" as const,
        reported: ["landed", "joined", "refused", "taken"],
      },
    ])("is not sent when $what", async ({ fingers, signals, reported }) => {
      const { toPage, toFrames, land, lift } = await refusingPage();
      await land(fingers, signals, reported);

      await expect(lift()).resolves.toMatchObject({ ok: true });

      expect(toPage()).toEqual([]);
      expect(toFrames()).toEqual([]);
    });

    it("is sent in a refused gesture after one that scrolled", async () => {
      const { toPage, land, lift } = await refusingPage();
      await land([left], "a scroll that steps", []);
      await lift();

      await land([left], "a scroll that is refused", []);
      await lift();

      expect(toPage()).toEqual([BACKSPACE]);
    });

    it.each([
      { keys: ["rawKeyDown"] as const, sent: [] },
      { keys: ["rawKeyDown", "char"] as const, sent: [BACKSPACE] },
      { keys: ["rawKeyDown", "keyUp"] as const, sent: [BACKSPACE] },
    ])("is sent as $sent after the keys $keys", async ({ keys, sent }) => {
      const { toPage, land, key, lift } = await refusingPage();
      for (const type of keys) await key(type);
      await land([left], "a scroll that is refused", []);

      await expect(lift()).resolves.toMatchObject({ ok: true });

      expect(toPage()).toEqual(sent);
    });

    it.each([
      {
        change: "the attachment is renewed",
        happen: async (harness: TouchSceneHarness): Promise<void> => {
          harness.session.renewAttachment();
          await harness.ready();
        },
      },
      {
        change: "the debugger attaches again",
        happen: async (harness: TouchSceneHarness): Promise<void> => {
          harness.webContents.debugger.emitDetach("target closed");
          await harness.ready();
        },
      },
    ])(
      "is sent when $change between a key going down and its letter",
      async ({ happen }) => {
        const { harness, toPage, toFrames, land, key, lift } =
          await refusingPage();
        await key("rawKeyDown");
        await happen(harness);

        await land([left, right], "a scroll that is refused", []);
        await expect(lift()).resolves.toMatchObject({ ok: true });

        expect(toPage()).toEqual([BACKSPACE]);
        // The letter, late: it still goes out.
        await key("char");
        expect(toFrames().map(({ params }) => params["type"])).toEqual([
          "rawKeyDown",
          "char",
        ]);
      },
    );

    it("is not sent for a lift Chromium refused", async () => {
      const { harness, toPage, land, lift } = await refusingPage();
      await land([left], "a scroll that is refused", []);
      const fake = harness.webContents.debugger;
      const answer = fake.sendCommand;
      fake.sendCommand = async (method, params, sessionId) => {
        const answered = await answer(method, params, sessionId);
        if (params["type"] === "touchEnd") throw new Error("Refused.");
        return answered;
      };

      await expect(lift()).resolves.toMatchObject({
        ok: false,
        error: { message: "Refused." },
      });

      expect(toPage()).toEqual([]);
    });

    it("is not sent when the document goes before the lift is answered", async () => {
      const { harness, toPage, land, lift, holdLift } = await refusingPage();
      await land([left], "a scroll that is refused", []);
      const held = holdLift();
      const lifted = lift();
      await held.reached;

      harness.session.notifyTouchNavigationStarted();
      harness.session.notifyDocumentCommitted();

      await expect(lifted).resolves.toMatchObject({ ok: true });
      expect(toPage()).toEqual([]);
    });

    it("is not sent to a tab destroyed before the lift is answered", async () => {
      const { harness, toPage, land, lift, holdLift } = await refusingPage();
      await land([left], "a scroll that is refused", []);
      const held = holdLift();
      const lifted = lift();
      await held.reached;

      harness.webContents.destroyed = true;
      held.release();

      await expect(lifted).resolves.toMatchObject({ ok: true });
      expect(toPage()).toEqual([]);
    });

    it("leaves the times and places of the touches as they came", async () => {
      const { harness, toPage } = await refusingPage();
      const send = async (
        type: TouchCommand["type"],
        points: readonly Finger[],
        timestamp: number,
      ): Promise<void> => {
        await expect(
          harness.session.dispatch(ROOT_TARGET, {
            ...touchCommand(type, points),
            timestamp,
          }),
        ).resolves.toMatchObject({ ok: true });
      };
      await send("touchStart", [left], 10);
      harness.session.notifyTouchScrollStarted();
      await send("touchMove", [onPage(1, 50)], 10.01);
      await send("touchEnd", [], 10.02);

      expect(
        harness.touchCommands().map(({ params }) => ({
          type: params["type"],
          points: params["touchPoints"],
          timestamp: params["timestamp"],
        })),
      ).toEqual([
        { type: "touchStart", points: [at(0, 40)], timestamp: 10 },
        { type: "touchMove", points: [at(0, 50)], timestamp: 10.01 },
        { type: "touchEnd", points: [], timestamp: 10.02 },
      ]);
      expect(toPage()).toEqual([BACKSPACE]);
    });
  });
});

describe("a touch step whose document goes before Chromium answers", () => {
  /** A point of the tab's own page, and one of the first embedded page. */
  const OWN = { id: 1, x: 100, y: 600 };
  const EMBEDDED = { id: 1, x: 100, y: 260 };
  const OK = { kind: "cdpDispatchTouchEvent", ok: true };
  const GONE = {
    kind: "cdpDispatchTouchEvent",
    ok: false,
    error: {
      kind: "cdp_error",
      message: NATIVE_POINTER_DOCUMENT_CHANGED_MESSAGE,
      code: null,
    },
  };

  type TouchType = TouchCommand["type"];

  const scene = () => sceneOf(twoOopifScenes());

  async function sceneOf(scenes: readonly DocumentScene[]) {
    const harness = new TouchSceneHarness(scenes);
    await harness.ready();
    harness.webContents.debugger.commands.length = 0;
    const step = (type: TouchType, points: ReadonlyArray<typeof OWN>) =>
      harness.session.dispatch(ROOT_TARGET, touchCommand(type, points));
    /** Chromium never answers a touch of these types from now on. */
    const silence = (...types: readonly TouchType[]): Promise<void> =>
      harness.holdAnswer(
        ({ method, params }) =>
          method === "Input.dispatchTouchEvent" &&
          types.some((type) => type === params["type"]),
      ).reached;
    /** The tab's page commits, as the desktop tells its session. */
    const commit = (): void => {
      harness.session.notifyTouchNavigationStarted();
      harness.session.notifyDocumentCommitted();
    };
    const sent = () =>
      harness.touchCommands().map((command) => command.params["type"]);
    /** A page of `sessionId`'s process shows another document in a frame. */
    const navigated = (
      sessionId: string | undefined,
      frame: { readonly id: string; readonly parentId: string | undefined },
    ): void => {
      harness.webContents.debugger.emitMessage(
        "Page.frameNavigated",
        { frame: { ...frame, url: "https://frame.test/next", name: "" } },
        sessionId,
      );
    };
    const embeddedSession = (): string => {
      const sessionId = harness.sessionByFrameId.get("oopif-a");
      if (sessionId === undefined)
        throw new Error("expected the embedded page's session");
      return sessionId;
    };
    return {
      harness,
      step,
      silence,
      commit,
      sent,
      navigated,
      embeddedSession,
    };
  }

  /** Whether `answer` has not come, once all that is due has run. */
  async function isWaiting(answer: Promise<unknown>): Promise<boolean> {
    let isAnswered = false;
    void answer.finally(() => {
      isAnswered = true;
    });
    await new Promise((resolve) => setImmediate(resolve));
    return !isAnswered;
  }

  it.each([
    { cancel: "answered", silenced: ["touchMove"] as const },
    {
      cancel: "never answered",
      silenced: ["touchMove", "touchCancel"] as const,
    },
  ])(
    "ends a waiting move at the tab's commit, cancels the touch once and takes the next finger, the cancel $cancel",
    async ({ silenced }) => {
      const tab = await scene();
      await tab.step("touchStart", [OWN]);
      const reached = tab.silence(...silenced);
      const move = tab.step("touchMove", [{ ...OWN, y: 620 }]);
      await reached;

      tab.commit();

      await expect(move).resolves.toEqual(GONE);
      expect(tab.sent()).toEqual(["touchStart", "touchMove", "touchCancel"]);
      tab.commit();
      await expect(tab.step("touchStart", [OWN])).resolves.toEqual(OK);
      expect(tab.sent().slice(3)).toEqual(["touchStart"]);
    },
  );

  it("keeps a wait of the tab's own page through an in-page move, an embedded page's commit and a navigation start", async () => {
    const tab = await scene();
    // A tap there, so that the embedded page has its session.
    await tab.step("touchStart", [EMBEDDED]);
    await tab.step("touchEnd", []);
    await tab.step("touchStart", [OWN]);
    const reached = tab.silence("touchMove");
    const move = tab.step("touchMove", [{ ...OWN, y: 620 }]);
    await reached;

    tab.harness.webContents.debugger.emitMessage(
      "Page.navigatedWithinDocument",
      { frameId: "root", url: "https://example.test/root#next" },
      undefined,
    );
    tab.navigated(tab.embeddedSession(), {
      id: "oopif-a",
      parentId: undefined,
    });
    tab.harness.session.notifyTouchNavigationStarted();

    await expect(isWaiting(move)).resolves.toBe(true);
    tab.commit();
    await expect(move).resolves.toEqual(GONE);
  });

  it("sends the input queued behind a waiting step once the tab's page commits", async () => {
    const tab = await scene();
    const { session, webContents } = tab.harness;
    await tab.step("touchStart", [OWN]);
    /** One input operation at a time, as the focus guard runs them. */
    let tail: Promise<unknown> = Promise.resolve();
    const around = <T>(
      send: (guestScale: number) => Promise<T>,
    ): Promise<T> => {
      const run = tail.then(() => send(1));
      tail = run.catch(() => undefined);
      return run;
    };
    const queuedIn = (command: BrowserCdpCommand) =>
      session.dispatchAround(
        ROOT_TARGET,
        command,
        session.inputResetCount(),
        around,
        () => null,
      );
    const mouseSent = () =>
      webContents.debugger.commands.filter(
        (command) => command.method === "Input.dispatchMouseEvent",
      );
    const reached = tab.silence("touchMove");
    const move = queuedIn(touchCommand("touchMove", [{ ...OWN, y: 620 }]));
    await reached;
    const queued = queuedIn({
      kind: "cdpDispatchMouseEvent",
      type: "mouseMoved",
      x: 100,
      y: 600,
      button: "none",
      clickCount: null,
      deltaX: null,
      deltaY: null,
    });
    await expect(isWaiting(queued)).resolves.toBe(true);
    expect(mouseSent()).toEqual([]);

    tab.commit();

    await expect(move).resolves.toEqual(GONE);
    await expect(queued).resolves.toMatchObject({ ok: true });
    expect(mouseSent()).toHaveLength(1);
  });

  it("counts a waiting last lift as done at the commit, and sends nothing for a cancel after it", async () => {
    const tab = await scene();
    await tab.step("touchStart", [OWN]);
    const reached = tab.silence("touchEnd");
    const lift = tab.step("touchEnd", []);
    await reached;

    tab.commit();

    await expect(lift).resolves.toEqual(OK);
    await expect(tab.step("touchCancel", [])).resolves.toEqual(OK);
    expect(tab.sent()).toEqual(["touchStart", "touchEnd"]);
  });

  it("cancels a waiting first finger at the commit, and counts the next one as the first", async () => {
    const tab = await scene();
    const reached = tab.silence("touchStart");
    const start = tab.step("touchStart", [OWN]);
    await reached;

    tab.commit();

    await expect(start).resolves.toEqual(GONE);
    expect(tab.sent()).toEqual(["touchStart", "touchCancel"]);
    tab.silence();
    await expect(tab.step("touchStart", [{ ...OWN, id: 2 }])).resolves.toEqual(
      OK,
    );
    // A second finger would be followed by the lift that evens its count.
    expect(tab.sent().slice(2)).toEqual(["touchStart"]);
  });

  it("cancels a first finger that Chromium refuses, and reports why", async () => {
    const tab = await scene();
    const fake = tab.harness.webContents.debugger;
    const answer = fake.sendCommand;
    fake.sendCommand = async (method, params, sessionId) => {
      const sent = await answer(method, params, sessionId);
      if (params["type"] === "touchStart") throw new Error("Refused.");
      return sent;
    };

    await expect(tab.step("touchStart", [OWN])).resolves.toMatchObject({
      ok: false,
      error: { message: "Refused." },
    });
    expect(tab.sent()).toEqual(["touchStart", "touchCancel"]);
  });

  it("ends a waiting move as its embedded page is removed, and takes the next finger", async () => {
    const tab = await scene();
    await tab.step("touchStart", [EMBEDDED]);
    const reached = tab.silence("touchMove");
    const move = tab.step("touchMove", [{ ...EMBEDDED, y: 270 }]);
    await reached;

    tab.harness.detachFrame("oopif-a");

    await expect(move).resolves.toEqual(GONE);
    const before = tab.sent().length;
    await expect(tab.step("touchCancel", [])).resolves.toEqual(OK);
    expect(tab.sent()).toHaveLength(before);
    await expect(tab.step("touchStart", [OWN])).resolves.toEqual(OK);
    expect(tab.sent().slice(before)).toEqual(["touchStart"]);
  });

  it.each([
    { asked: "to turn touch on", method: "Emulation.setTouchEmulationEnabled" },
    { asked: "for its layout", method: "Page.getLayoutMetrics" },
  ])(
    "ends a first finger's step when its embedded page is removed before answering a request $asked, and takes the next finger",
    async ({ method }) => {
      const tab = await scene();
      const { reached } = tab.harness.holdAnswer(
        (command) =>
          command.method === method && command.sessionId !== undefined,
      );
      const start = tab.step("touchStart", [EMBEDDED]);
      await reached;

      tab.harness.detachFrame("oopif-a");

      await expect(start).resolves.toEqual(GONE);
      await expect(tab.step("touchStart", [OWN])).resolves.toEqual(OK);
      expect(tab.sent()).toEqual(["touchStart"]);
    },
  );

  it("ends a move when an embedded page is removed before answering about the frame inside it, and takes the next finger", async () => {
    // The first embedded page, with another process's page all over it.
    const all = { left: 0, top: 0, width: 260, height: 200 };
    const tab = await sceneOf([
      ...twoOopifScenes().map((document) =>
        document.frameId === "oopif-a"
          ? {
              ...document,
              nodes: [
                {
                  kind: "iframe" as const,
                  backendNodeId: 30,
                  frameId: "inner",
                  borderBox: all,
                  inset: 0,
                },
              ],
            }
          : document,
      ),
      {
        frameId: "inner",
        parentFrameId: "oopif-a",
        outOfProcess: true,
        scrollX: 0,
        scrollY: 0,
        scale: 1,
        nodes: [{ kind: "element", backendNodeId: 301, rect: all }],
      },
    ]);
    await tab.step("touchStart", [EMBEDDED]);
    const outer = tab.embeddedSession();
    expect(tab.harness.touchCommands().at(-1)?.sessionId).toBe(
      tab.harness.sessionByFrameId.get("inner"),
    );
    const { reached } = tab.harness.holdAnswer(
      (command) =>
        command.method === "Page.getLayoutMetrics" &&
        command.sessionId === outer,
    );
    const move = tab.step("touchMove", [{ ...EMBEDDED, y: 270 }]);
    await reached;

    tab.harness.detachFrame("inner");
    tab.harness.detachFrame("oopif-a");

    await expect(move).resolves.toEqual(GONE);
    await expect(tab.step("touchStart", [OWN])).resolves.toEqual(OK);
    expect(tab.sent()).toEqual(["touchStart", "touchStart"]);
  });

  it.each([
    {
      next: "a move",
      type: "touchMove" as const,
      points: [EMBEDDED],
      expected: GONE,
    },
    {
      next: "the last lift",
      type: "touchEnd" as const,
      points: [],
      expected: OK,
    },
    {
      next: "a cancel",
      type: "touchCancel" as const,
      points: [],
      expected: OK,
    },
  ])(
    "answers $next made after the finger's embedded page was removed, and takes the next finger",
    async ({ type, points, expected }) => {
      const tab = await scene();
      await tab.step("touchStart", [EMBEDDED]);
      tab.harness.detachFrame("oopif-a");

      await expect(tab.step(type, points)).resolves.toEqual(expected);

      await expect(tab.step("touchStart", [OWN])).resolves.toEqual(OK);
      expect(tab.sent()).toEqual(["touchStart", "touchStart"]);
    },
  );

  it("ends a waiting move when the embedded page navigates, and not when a frame inside it does", async () => {
    const tab = await scene();
    await tab.step("touchStart", [EMBEDDED]);
    const reached = tab.silence("touchMove");
    const move = tab.step("touchMove", [{ ...EMBEDDED, y: 270 }]);
    await reached;
    const sessionId = tab.embeddedSession();

    tab.navigated(sessionId, { id: "inner", parentId: "oopif-a" });
    await expect(isWaiting(move)).resolves.toBe(true);
    tab.navigated(sessionId, { id: "oopif-a", parentId: undefined });

    await expect(move).resolves.toEqual(GONE);
  });

  it("finishes a hand-back that waits for its cancel when the page commits", async () => {
    const tab = await scene();
    await tab.step("touchStart", [OWN]);
    const reached = tab.silence("touchCancel");
    const handBack = tab.harness.session.resetTouchViewport();
    await reached;

    tab.commit();

    await expect(handBack).resolves.toBeUndefined();
    expect(tab.sent()).toEqual(["touchStart", "touchCancel"]);
  });
});

describe("a finger on a tab whose next page is loading", () => {
  const OWN = { id: 1, x: 100, y: 600 };
  const EMBEDDED = { id: 1, x: 100, y: 260 };
  const OK = { kind: "cdpDispatchTouchEvent", ok: true };
  const REFUSED = {
    kind: "cdpDispatchTouchEvent",
    ok: false,
    error: {
      kind: "cdp_error",
      message: NATIVE_POINTER_DOCUMENT_CHANGED_MESSAGE,
      code: null,
    },
  };

  async function sceneOfPage(scenes: readonly DocumentScene[]) {
    const harness = new TouchSceneHarness(scenes);
    await harness.ready();
    harness.webContents.debugger.commands.length = 0;
    const step = (
      type: TouchCommand["type"],
      points: ReadonlyArray<typeof OWN>,
    ) => harness.session.dispatch(ROOT_TARGET, touchCommand(type, points));
    /** What the tab's own page was asked, which it answers once it is up. */
    const questions = (): string[] =>
      harness.webContents.debugger.commands
        .filter(
          (command) =>
            command.sessionId === undefined &&
            /^(DOM\.|Runtime\.|Page\.getLayoutMetrics$|Emulation\.setDeviceMetricsOverride$)/.test(
              command.method,
            ),
        )
        .map((command) => command.method);
    const touches = () =>
      harness.touchCommands().map((command) => ({
        sessionId: command.sessionId,
        ...command.params,
      }));
    return { harness, step, questions, touches };
  }

  const scene = () => sceneOfPage(twoOopifScenes());

  /** A tab with a page of another process in it. */
  async function loadingEmbedScene() {
    const tab = await scene();
    tab.harness.frames.push(frameOf(2, []));
    tab.harness.startNavigation();
    return tab;
  }

  /** Whether `answer` has not come, once all that is due has run. */
  async function isPending(answer: Promise<unknown>): Promise<boolean> {
    let isAnswered = false;
    void answer.finally(() => {
      isAnswered = true;
    });
    await new Promise((resolve) => setImmediate(resolve));
    return !isAnswered;
  }

  it("asks the tab's page nothing for a finger's start, move and lift, sends all three at the density's point, and asks again after the commit", async () => {
    const tab = await scene();
    const { session, webContents } = tab.harness;
    await session.setTouchEmulation(true);
    await session.setViewportDensityOverride({
      width: 390,
      height: 844,
      deviceScaleFactor: 2.5,
      scale: 2.5,
      boxScale: 2.5,
    });
    webContents.debugger.commands.length = 0;
    tab.harness.startNavigation();
    // As the desktop does before each input.
    await session.acquire().ready();

    await expect(tab.step("touchStart", [OWN])).resolves.toEqual(OK);
    await expect(tab.step("touchMove", [{ ...OWN, y: 560 }])).resolves.toEqual(
      OK,
    );
    await expect(tab.step("touchEnd", [])).resolves.toEqual(OK);

    expect(tab.questions()).toEqual([]);
    expect(tab.touches()).toEqual([
      { type: "touchStart", touchPoints: [{ id: 0, x: 250, y: 1500 }] },
      { type: "touchMove", touchPoints: [{ id: 0, x: 250, y: 1400 }] },
      { type: "touchEnd", touchPoints: [] },
    ]);

    tab.harness.commitNavigation();
    webContents.debugger.commands.length = 0;
    await expect(tab.step("touchStart", [OWN])).resolves.toEqual(OK);

    expect(tab.questions()).toEqual(
      expect.arrayContaining([
        "Page.getLayoutMetrics",
        "DOM.getNodeForLocation",
      ]),
    );
  });

  it("asks nothing and sends a first finger to the tab's page when every frame is in one process", async () => {
    const tab = await scene();
    tab.harness.frames.push(frameOf(1, []));
    tab.harness.startNavigation();

    await expect(tab.step("touchStart", [OWN])).resolves.toEqual(OK);

    expect(tab.harness.asked).toEqual([]);
    expect(tab.questions()).toEqual([]);
    expect(tab.touches()).toEqual([
      { type: "touchStart", touchPoints: [{ id: 0, x: 100, y: 600 }] },
    ]);
  });

  it("drops a finger on an embedded page whole, and sends the next one beside it at once", async () => {
    const tab = await loadingEmbedScene();
    const asked = tab.harness.nextQuestion();
    const start = tab.step("touchStart", [EMBEDDED]);
    const question = await asked;
    expect(question).toMatchObject({ x: EMBEDDED.x, y: EMBEDDED.y });
    tab.harness.answer(question.id, true);

    await expect(start).resolves.toEqual(REFUSED);
    await expect(
      tab.step("touchMove", [{ ...EMBEDDED, y: 220 }]),
    ).resolves.toEqual(REFUSED);
    await expect(tab.step("touchEnd", [])).resolves.toEqual(OK);
    expect(tab.touches()).toEqual([]);

    const askedAgain = tab.harness.nextQuestion();
    const next = tab.step("touchStart", [{ ...OWN, id: 2 }]);
    tab.harness.answer((await askedAgain).id, false);

    await expect(next).resolves.toEqual(OK);
    expect(tab.touches()).toEqual([
      { type: "touchStart", touchPoints: [{ id: 0, x: 100, y: 600 }] },
    ]);
  });

  it("takes only the answer to its own question, and listens no more once it has it", async () => {
    const tab = await loadingEmbedScene();
    const asked = tab.harness.nextQuestion();
    const start = tab.step("touchStart", [OWN]);
    const { id } = await asked;

    tab.harness.answer("another question", false);
    await expect(isPending(start)).resolves.toBe(true);
    expect(tab.harness.webContents.listenerCount("ipc-message")).toBe(1);
    tab.harness.answer(id, false);

    await expect(start).resolves.toEqual(OK);
    expect(tab.harness.webContents.listenerCount("ipc-message")).toBe(0);
    expect(tab.touches()).toHaveLength(1);
  });

  it.each([
    {
      when: "the debugger detaches",
      end: (harness: TouchSceneHarness) =>
        harness.webContents.debugger.emitDetach("target closed"),
    },
    {
      when: "the tab closes",
      end: (harness: TouchSceneHarness) => harness.session.dispose(),
    },
  ])(
    "ends a first finger whose question is unanswered when $when, and listens no more",
    async ({ end }) => {
      const tab = await loadingEmbedScene();
      const asked = tab.harness.nextQuestion();
      const start = tab.step("touchStart", [OWN]);
      await asked;
      expect(tab.harness.webContents.listenerCount("ipc-message")).toBe(1);

      end(tab.harness);

      await expect(isPending(start)).resolves.toBe(false);
      await expect(start).resolves.toMatchObject({
        ok: false,
        error: { message: "Browser debugger detached during command" },
      });
      expect(tab.harness.webContents.listenerCount("ipc-message")).toBe(0);
      expect(tab.touches()).toEqual([]);
    },
  );

  // The finger is over an iframe the preload can read, which answers with what
  // main tells it of the pages inside.
  it.each([
    {
      where: "in an iframe of the tab's own process",
      frames: [frameOf(1, []), frameOf(1, [frameOf(2, [])])],
      hasNestedEmbed: true,
    },
    {
      where: "two iframes of the tab's own process deep",
      frames: [frameOf(1, [frameOf(1, [frameOf(2, [])])])],
      hasNestedEmbed: true,
    },
    {
      where: "directly in the tab's page",
      frames: [frameOf(2, [])],
      hasNestedEmbed: false,
    },
    {
      where: "directly in the tab's page, with a frame of its own",
      frames: [frameOf(2, [frameOf(3, [])])],
      hasNestedEmbed: false,
    },
    {
      where: "directly in the tab's page, beside a readable iframe",
      frames: [frameOf(1, [frameOf(1, [])]), frameOf(2, [])],
      hasNestedEmbed: false,
    },
  ])(
    "drops a finger over a readable iframe only if it holds another site's page: one $where",
    async ({ frames, hasNestedEmbed }) => {
      const tab = await scene();
      tab.harness.frames.push(...frames);
      tab.harness.startNavigation();
      const asked = tab.harness.nextQuestion();
      const start = tab.step("touchStart", [OWN]);
      const question = await asked;

      expect(question.hasNestedEmbed).toBe(hasNestedEmbed);
      tab.harness.answer(question.id, question.hasNestedEmbed);

      await expect(start).resolves.toEqual(hasNestedEmbed ? REFUSED : OK);
      expect(tab.touches()).toHaveLength(hasNestedEmbed ? 0 : 1);
    },
  );

  it("drops a first finger whose question is not answered before the commit, and listens no more", async () => {
    const tab = await loadingEmbedScene();
    const asked = tab.harness.nextQuestion();
    const start = tab.step("touchStart", [OWN]);
    const { id } = await asked;

    tab.harness.commitNavigation();

    await expect(start).resolves.toEqual(REFUSED);
    expect(tab.harness.webContents.listenerCount("ipc-message")).toBe(0);
    tab.harness.answer(id, false);
    await expect(tab.step("touchEnd", [])).resolves.toEqual(OK);
    expect(tab.touches()).toEqual([]);
  });

  it("does not send a finger over an embedded page to the tab's page when the load begins during the look for its page", async () => {
    const tab = await scene();
    tab.harness.frames.push(frameOf(2, []));
    const { reached, release } = tab.harness.holdAnswer(
      ({ method }) => method === "DOM.getNodeForLocation",
    );
    const start = tab.step("touchStart", [EMBEDDED]);
    await reached;
    const asked = tab.harness.nextQuestion();

    tab.harness.startNavigation();
    release();
    tab.harness.answer((await asked).id, true);

    await expect(start).resolves.toEqual(REFUSED);
    expect(tab.touches()).toEqual([]);
  });

  it.each([
    { on: "the tab's own page", at: OWN },
    { on: "an embedded page", at: EMBEDDED },
  ])(
    "keeps the mapping and page scale of a finger already on $on, and asks the tab's page nothing for it",
    async ({ at }) => {
      /** A pinched page, so that a scale not kept would show. */
      const pinched = () =>
        sceneOfPage(
          twoOopifScenes().map((document) =>
            document.frameId === "root" ? { ...document, scale: 2 } : document,
          ),
        );
      /** The finger's move, on a tab that starts to load before it or not. */
      const move = async (isLoading: boolean) => {
        const tab = await pinched();
        await tab.step("touchStart", [at]);
        if (isLoading) tab.harness.startNavigation();
        tab.harness.webContents.debugger.commands.length = 0;
        await expect(
          tab.step("touchMove", [{ ...at, y: at.y + 20 }]),
        ).resolves.toEqual(OK);
        return tab;
      };
      const atRest = await move(false);

      const loading = await move(true);

      expect(loading.touches()).toEqual(atRest.touches());
      expect(loading.touches()).toHaveLength(1);
      expect(loading.questions()).toEqual([]);
      await expect(loading.step("touchEnd", [])).resolves.toEqual(OK);
      expect(loading.touches().at(-1)).toMatchObject({
        sessionId: atRest.touches()[0]?.sessionId,
        type: "touchEnd",
      });
    },
  );

  it("sends nothing for a move with no finger down", async () => {
    const tab = await scene();

    await expect(tab.step("touchMove", [OWN])).resolves.toEqual(REFUSED);

    expect(tab.touches()).toEqual([]);
  });

  /** Where the preload says the first of two embedded pages is, pinched to 2. */
  const PLACE: GuestEmbedPlace = {
    index: 0,
    count: 2,
    origin: { x: -20, y: -25 },
    perX: { x: 0.5, y: 0 },
    perY: { x: 0, y: 0.25 },
    pageScale: 2,
  };

  /** A tab with the two embedded pages of the scene, as main sees them. */
  async function twoEmbedScene() {
    const tab = await scene();
    tab.harness.frames.push(embeddedFrame("oopif-a"), embeddedFrame("oopif-b"));
    return tab;
  }

  const DROPPED = {
    ...REFUSED,
    error: {
      ...REFUSED.error,
      message: "Touch contacts were reset before dispatch.",
    },
  };

  /**
   * A move the preload is asked for. The tab is handed back, and a new finger
   * lands and scrolls. Only then the preload can't place the old move.
   */
  async function moveOfDroppedTouch({
    harness,
    step,
  }: {
    readonly harness: TouchSceneHarness;
    readonly step: (
      type: TouchCommand["type"],
      points: ReadonlyArray<typeof OWN>,
    ) => Promise<unknown>;
  }): Promise<unknown> {
    const asked = harness.nextQuestion();
    const move = step("touchMove", [EMBEDDED]);
    const { id } = await asked;
    await harness.session.resetTouchViewport();
    harness.webContents.debugger.commands.length = 0;
    harness.tellPlace(PLACE);
    await expect(step("touchStart", [EMBEDDED])).resolves.toEqual(OK);
    harness.session.notifyTouchScrollStarted();

    harness.answerPlace(id, null);
    const answer = await move;

    await expect(step("touchMove", [EMBEDDED])).resolves.toEqual(OK);
    return answer;
  }

  const attaches = (harness: TouchSceneHarness) =>
    harness.webContents.debugger.commands.filter(
      ({ method }) => method === "Target.attachToTarget",
    );

  it.each([
    { session: "none yet", touchedBefore: false },
    { session: "one from a finger before the load", touchedBefore: true },
  ])(
    "sends a finger on an embedded page during a load to that page, with $session, and asks the tab's page nothing",
    async ({ touchedBefore }) => {
      const tab = await twoEmbedScene();
      if (touchedBefore) {
        await tab.step("touchStart", [EMBEDDED]);
        await tab.step("touchEnd", []);
      }
      expect(attaches(tab.harness)).toHaveLength(touchedBefore ? 1 : 0);
      tab.harness.webContents.debugger.commands.length = 0;
      tab.harness.startNavigation();
      tab.harness.tellPlace(PLACE);

      await expect(tab.step("touchStart", [EMBEDDED])).resolves.toEqual(OK);

      expect(tab.touches()).toEqual([
        {
          sessionId: tab.harness.sessionByFrameId.get("oopif-a"),
          type: "touchStart",
          touchPoints: [{ id: 0, x: 15, y: 20 }],
        },
      ]);
      expect(attaches(tab.harness)).toHaveLength(touchedBefore ? 0 : 1);
      expect(tab.questions()).toEqual([]);
    },
  );

  it.each([
    {
      how: "turned",
      origin: { x: -25, y: 185 },
      perX: { x: 0, y: -1 },
      perY: { x: 1, y: 0 },
      sent: { x: 117.5, y: 42.5 },
    },
    {
      how: "mirrored",
      origin: { x: 285, y: -25 },
      perX: { x: -1, y: 0 },
      perY: { x: 0, y: 1 },
      sent: { x: 92.5, y: 117.5 },
    },
    {
      how: "slanted",
      origin: { x: -10, y: -25 },
      perX: { x: 1, y: 0 },
      perY: { x: -0.5, y: 1 },
      sent: { x: -20, y: 117.5 },
    },
  ])(
    "sends a finger on a $how embedded page to its point in that page",
    async ({ origin, perX, perY, sent }) => {
      const tab = await twoEmbedScene();
      tab.harness.startNavigation();
      tab.harness.tellPlace({ ...PLACE, origin, perX, perY });

      await expect(tab.step("touchStart", [EMBEDDED])).resolves.toEqual(OK);

      expect(tab.touches()).toMatchObject([
        { type: "touchStart", touchPoints: [{ id: 0, ...sent }] },
      ]);
    },
  );

  it("sends a finger to the one of two embedded pages at one address that the preload's index names", async () => {
    const tab = await scene();
    const address = "https://frame.test/same";
    for (const frameId of ["oopif-a", "oopif-b"]) {
      tab.harness.addresses.set(frameId, address);
      tab.harness.frames.push({ ...embeddedFrame(frameId), url: address });
    }
    tab.harness.startNavigation();
    tab.harness.tellPlace({ ...PLACE, index: 1 });

    await expect(tab.step("touchStart", [EMBEDDED])).resolves.toEqual(OK);

    expect([...tab.harness.sessionByFrameId.keys()]).toEqual(["oopif-b"]);
    expect(tab.touches().map(({ sessionId }) => sessionId)).toEqual([
      tab.harness.sessionByFrameId.get("oopif-b"),
    ]);
  });

  it.each<{
    readonly when: string;
    readonly place: GuestEmbedPlace;
    /** Changes the tab once the preload is asked. */
    readonly spoil: (harness: TouchSceneHarness) => void;
    readonly own: readonly FrameFake[];
  }>([
    {
      when: "a frame is replaced while the preload is asked",
      place: PLACE,
      spoil: ({ frames }) => {
        frames[1] = embeddedFrame("oopif-b");
      },
      own: [],
    },
    {
      when: "the preload counts a frame more than main",
      place: { ...PLACE, count: 3 },
      spoil: () => undefined,
      own: [],
    },
    {
      when: "the browser lists one embedded page less",
      place: PLACE,
      spoil: (harness) => {
        harness.unlisted = "oopif-b";
      },
      own: [],
    },
    {
      when: "an address is not the one main has",
      place: PLACE,
      spoil: ({ addresses }) => {
        addresses.set("oopif-b", "https://frame.test/elsewhere");
      },
      own: [],
    },
    {
      when: "the index is past the last frame",
      place: { ...PLACE, index: 2 },
      spoil: () => undefined,
      own: [],
    },
    {
      when: "the index is not whole",
      place: { ...PLACE, index: 0.5 },
      spoil: () => undefined,
      own: [],
    },
    {
      when: "a number is NaN",
      place: { ...PLACE, origin: { x: Number.NaN, y: -25 } },
      spoil: () => undefined,
      own: [],
    },
    {
      when: "a number across is infinite",
      place: { ...PLACE, perX: { x: Number.POSITIVE_INFINITY, y: 0 } },
      spoil: () => undefined,
      own: [],
    },
    {
      when: "a number down is infinite",
      place: { ...PLACE, perY: { x: 0, y: Number.NEGATIVE_INFINITY } },
      spoil: () => undefined,
      own: [],
    },
    {
      when: "the frame named is of the tab's own process",
      place: { ...PLACE, count: 3 },
      spoil: () => undefined,
      own: [frameOf(1, [])],
    },
  ])(
    "drops a finger on an embedded page during a load when $when",
    async ({ place, spoil, own }) => {
      const tab = await twoEmbedScene();
      tab.harness.frames.unshift(...own);
      tab.harness.startNavigation();
      const asked = tab.harness.nextQuestion();
      const start = tab.step("touchStart", [EMBEDDED]);
      const { id } = await asked;
      spoil(tab.harness);

      tab.harness.answerPlace(id, place);

      await expect(start).resolves.toEqual(REFUSED);
      expect(tab.touches()).toEqual([]);
    },
  );

  it("drops a finger on an embedded page as one on a changed page when the next page comes while the browser's lists are read", async () => {
    const tab = await twoEmbedScene();
    const { reached, release } = tab.harness.holdAnswer(
      ({ method }) => method === "Target.getTargets",
    );
    tab.harness.startNavigation();
    tab.harness.tellPlace(PLACE);
    const start = tab.step("touchStart", [EMBEDDED]);
    await reached;

    tab.harness.replacePage();
    release();

    await expect(start).resolves.toEqual(REFUSED);
    expect(tab.touches()).toEqual([]);
  });

  it("asks where the embedded page is at each later step, and ends the gesture once the preload cannot tell", async () => {
    const tab = await twoEmbedScene();
    tab.harness.startNavigation();
    tab.harness.tellPlace(PLACE);
    await tab.step("touchStart", [EMBEDDED]);
    const first = tab.harness.asked[0]?.id;

    tab.harness.tellPlace({ ...PLACE, origin: { x: -10, y: -15 } });
    await expect(tab.step("touchMove", [EMBEDDED])).resolves.toEqual(OK);
    tab.harness.tellPlace(null);
    await expect(
      tab.step("touchMove", [{ ...EMBEDDED, y: 300 }]),
    ).resolves.toEqual(REFUSED);
    await expect(tab.step("touchEnd", [])).resolves.toEqual(OK);

    expect(tab.harness.asked.map(({ again }) => again)).toEqual([
      null,
      { id: first, mayHaveScrolled: true },
      { id: first, mayHaveScrolled: true },
    ]);
    expect(tab.touches()).toMatchObject([
      { type: "touchStart", touchPoints: [{ id: 0, x: 15, y: 20 }] },
      { type: "touchMove", touchPoints: [{ id: 0, x: 20, y: 25 }] },
      { type: "touchCancel" },
    ]);
  });

  /** Where the left embedded page is as the finger lands, and 40 px higher. */
  const LANDED: GuestEmbedPlace = {
    ...PLACE,
    origin: { x: -30, y: -210 },
    perX: { x: 1, y: 0 },
    perY: { x: 0, y: 1 },
    pageScale: 1,
  };
  const MOVED_UP: GuestEmbedPlace = {
    ...LANDED,
    origin: { x: -30, y: -170 },
  };

  /** A load that begins with a finger on the left embedded page. */
  async function loadUnderFinger() {
    const tab = await twoEmbedScene();
    await tab.step("touchStart", [EMBEDDED]);
    tab.harness.startNavigation();
    tab.harness.webContents.debugger.commands.length = 0;
    return tab;
  }

  const lists = (harness: TouchSceneHarness) =>
    harness.webContents.debugger.commands.filter(
      ({ method }) => method === "Target.getTargets",
    );

  const firstQuestions = (harness: TouchSceneHarness) =>
    harness.asked.filter(({ again }) => again === null);

  it("finds the embedded page once more for a finger that was on it as the load began, and then asks only where it is", async () => {
    const tab = await loadUnderFinger();
    tab.harness.session.notifyTouchScrollStarted();
    tab.harness.tellPlace(MOVED_UP);

    await expect(
      tab.step("touchMove", [{ ...EMBEDDED, y: 250 }]),
    ).resolves.toEqual(OK);
    await expect(
      tab.step("touchMove", [{ ...EMBEDDED, y: 240 }]),
    ).resolves.toEqual(OK);

    expect(tab.touches()).toMatchObject([
      {
        sessionId: tab.harness.sessionByFrameId.get("oopif-a"),
        touchPoints: [{ id: 0, x: 70, y: 80 }],
      },
      { touchPoints: [{ id: 0, x: 70, y: 70 }] },
    ]);
    const again = { id: tab.harness.asked[0]?.id, mayHaveScrolled: true };
    expect(tab.harness.asked.map((question) => question.again)).toEqual([
      null,
      again,
      again,
    ]);
    expect(lists(tab.harness)).toHaveLength(1);
  });

  it("finds the embedded page once for two moves that come at the same time", async () => {
    const tab = await loadUnderFinger();
    tab.harness.session.notifyTouchScrollStarted();
    tab.harness.tellPlace(MOVED_UP);

    await expect(
      Promise.all([
        tab.step("touchMove", [{ ...EMBEDDED, y: 250 }]),
        tab.step("touchMove", [{ ...EMBEDDED, y: 240 }]),
      ]),
    ).resolves.toEqual([OK, OK]);

    expect(firstQuestions(tab.harness)).toHaveLength(1);
    expect(lists(tab.harness)).toHaveLength(1);
  });

  it("asks about a finger at its first move without waiting for the answer, and sends that move where it would without a load", async () => {
    const move = async (isLoading: boolean) => {
      const tab = await twoEmbedScene();
      await tab.step("touchStart", [EMBEDDED]);
      if (isLoading) tab.harness.startNavigation();
      await expect(
        tab.step("touchMove", [{ ...EMBEDDED, y: 250 }]),
      ).resolves.toEqual(OK);
      return tab;
    };
    const atRest = await move(false);

    const loading = await move(true);

    expect(atRest.harness.asked).toEqual([]);
    expect(loading.harness.asked).toHaveLength(1);
    const points = ({ harness }: typeof loading) =>
      harness.touchCommands().map(({ params }) => params["touchPoints"]);
    expect(points(loading)).toEqual(points(atRest));
  });

  it("uses the answer to the question asked at the first move once the scroll has begun", async () => {
    const tab = await loadUnderFinger();
    const asked = tab.harness.nextQuestion();
    await expect(
      tab.step("touchMove", [{ ...EMBEDDED, y: 250 }]),
    ).resolves.toEqual(OK);
    const first = await asked;
    tab.harness.answerPlace(first.id, MOVED_UP);
    tab.harness.tellPlace(MOVED_UP);
    tab.harness.session.notifyTouchScrollStarted();

    await expect(
      tab.step("touchMove", [{ ...EMBEDDED, y: 240 }]),
    ).resolves.toEqual(OK);

    expect(first).toMatchObject({ x: EMBEDDED.x, y: 250, again: null });
    expect(firstQuestions(tab.harness)).toHaveLength(1);
    expect(tab.touches()).toMatchObject([
      { touchPoints: [{ id: 0, x: 70, y: 40 }] },
      { touchPoints: [{ id: 0, x: 70, y: 70 }] },
    ]);
  });

  const unplaced: ReadonlyArray<{
    readonly when: string;
    readonly answer: GuestEmbedPlace | null;
  }> = [
    { when: "the preload cannot place it", answer: null },
    {
      when: "the preload names another one",
      answer: { ...MOVED_UP, index: 1 },
    },
  ];

  it.each(unplaced)(
    "keeps the last place of an embedded page until a scroll began, then ends the gesture, when $when",
    async ({ answer }) => {
      const tab = await loadUnderFinger();
      tab.harness.tellPlace(answer);
      await expect(
        tab.step("touchMove", [{ ...EMBEDDED, y: 250 }]),
      ).resolves.toEqual(OK);
      expect(tab.touches().at(-1)).toMatchObject({
        type: "touchMove",
        touchPoints: [{ id: 0, x: 70, y: 40 }],
      });
      tab.harness.session.notifyTouchScrollStarted();

      await expect(
        tab.step("touchMove", [{ ...EMBEDDED, y: 240 }]),
      ).resolves.toEqual(REFUSED);

      expect(tab.touches().at(-1)).toMatchObject({
        sessionId: tab.harness.sessionByFrameId.get("oopif-a"),
        type: "touchCancel",
      });
    },
  );

  it.each(unplaced)(
    "sends the lift of a finger that a scroll began under, when $when",
    async ({ answer }) => {
      const tab = await loadUnderFinger();
      tab.harness.tellPlace(answer);
      tab.harness.session.notifyTouchScrollStarted();

      await expect(tab.step("touchEnd", [EMBEDDED])).resolves.toEqual(OK);

      expect(tab.harness.touchCommands().at(-1)?.params).toMatchObject({
        type: "touchEnd",
        touchPoints: [{ id: 0 }],
      });
    },
  );

  it.each(unplaced)(
    "sends a second finger that lands once a scroll began, and the moves of both, to the last place, when $when",
    async ({ answer }) => {
      const tab = await loadUnderFinger();
      tab.harness.tellPlace(answer);
      tab.harness.session.notifyTouchScrollStarted();
      const fingers = [EMBEDDED, { id: 2, x: 150, y: 300 }];

      await expect(tab.step("touchStart", fingers)).resolves.toEqual(OK);
      await expect(tab.step("touchMove", fingers)).resolves.toEqual(OK);

      expect(tab.touches().at(-1)).toMatchObject({
        type: "touchMove",
        touchPoints: [
          { x: 70, y: 50 },
          { x: 120, y: 90 },
        ],
      });
    },
  );

  it("refuses a move whose touch was dropped while its embedded page was looked for, and leaves the next touch alone", async () => {
    const tab = await loadUnderFinger();
    tab.harness.session.notifyTouchScrollStarted();

    await expect(moveOfDroppedTouch(tab)).resolves.toEqual(DROPPED);

    expect(tab.touches()).toMatchObject([
      { type: "touchStart" },
      { type: "touchMove" },
    ]);
  });

  it("sends two fingers that were down as the load began to their last places without waiting", async () => {
    const tab = await twoEmbedScene();
    const fingers = [EMBEDDED, { id: 2, x: 150, y: 300 }];
    await tab.step("touchStart", [EMBEDDED]);
    await tab.step("touchStart", fingers);
    tab.harness.startNavigation();
    tab.harness.session.notifyTouchScrollStarted();

    await expect(tab.step("touchMove", fingers)).resolves.toEqual(OK);

    expect(tab.touches().at(-1)).toMatchObject({
      type: "touchMove",
      touchPoints: [
        { x: 70, y: 50 },
        { x: 120, y: 90 },
      ],
    });
  });

  it("asks only where the embedded page is for a finger that was still landing on it as the load began", async () => {
    const tab = await twoEmbedScene();
    const { reached, release } = tab.harness.holdAnswer(
      ({ method }) => method === "DOM.getNodeForLocation",
    );
    tab.harness.tellPlace(LANDED);
    const start = tab.step("touchStart", [EMBEDDED]);
    await reached;
    tab.harness.startNavigation();
    release();
    await expect(start).resolves.toEqual(OK);
    tab.harness.session.notifyTouchScrollStarted();
    tab.harness.tellPlace(MOVED_UP);

    await expect(
      tab.step("touchMove", [{ ...EMBEDDED, y: 250 }]),
    ).resolves.toEqual(OK);

    expect(tab.harness.asked.map(({ again }) => again)).toEqual([
      null,
      { id: tab.harness.asked[0]?.id, mayHaveScrolled: true },
    ]);
    expect(tab.touches().at(-1)).toMatchObject({
      touchPoints: [{ id: 0, x: 70, y: 80 }],
    });
  });

  it("waits for nothing and refuses nothing for a finger whose drag the app took before the load", async () => {
    const tab = await zoomedEmbedTab(new Map([[101, "outer"]]));
    tab.harness.frames.push(embeddedFrame("oopif-a"), embeddedFrame("oopif-b"));
    const finger = { id: 1, x: 100, y: 300 };
    await tab.send("touchStart", [finger]);
    tab.harness.session.notifyTouchScrollStarted();
    await tab.send("touchMove", [{ ...finger, y: 270 }]);
    expect(tab.touches().at(-1)).toMatchObject({ type: "touchCancel" });
    const before = tab.touches();
    tab.harness.startNavigation();

    await tab.send("touchMove", [{ ...finger, y: 240 }]);
    await tab.send("touchEnd", []);

    expect(tab.touches()).toEqual(before);
  });

  it("has the preload wait for a scroll to be drawn for a move, but not once the embedded page scrolls, nor for the lift", async () => {
    const tab = await twoEmbedScene();
    tab.harness.startNavigation();
    tab.harness.tellPlace(PLACE);
    await tab.step("touchStart", [EMBEDDED]);
    const unmoved = tab.harness.asked[0]?.id;
    await tab.step("touchEnd", [EMBEDDED]);
    await tab.step("touchStart", [EMBEDDED]);
    const first = tab.harness.asked[2]?.id;
    await tab.step("touchMove", [{ ...EMBEDDED, y: 250 }]);

    for (const payload of ["landed", "taken", "scroll"])
      tab.harness.webContents.debugger.emitMessage(
        "Runtime.bindingCalled",
        { name: "traycerEmbedScrollReport", payload },
        tab.harness.sessionByFrameId.get("oopif-a"),
      );
    await tab.step("touchMove", [{ ...EMBEDDED, y: 230 }]);
    await tab.step("touchEnd", [{ ...EMBEDDED, y: 230 }]);

    expect(tab.harness.asked.map(({ again }) => again)).toEqual([
      null,
      { id: unmoved, mayHaveScrolled: false },
      null,
      { id: first, mayHaveScrolled: true },
      { id: first, mayHaveScrolled: false },
      { id: first, mayHaveScrolled: false },
    ]);
  });

  it("has the preload wait for a scroll that is only expected of an embedded page", async () => {
    const tab = await twoEmbedScene();
    tab.harness.openWays = ["up"];
    const move = (y: number, timestamp: number) =>
      tab.harness.session.dispatch(ROOT_TARGET, {
        ...touchCommand("touchMove", [{ ...EMBEDDED, y }]),
        timestamp,
      });
    const report = (payload: string) =>
      tab.harness.webContents.debugger.emitMessage(
        "Runtime.bindingCalled",
        { name: "traycerEmbedScrollReport", payload },
        tab.harness.sessionByFrameId.get("oopif-a"),
      );
    await tab.harness.session.dispatch(ROOT_TARGET, {
      ...touchCommand("touchStart", [EMBEDDED]),
      timestamp: 1,
    });
    await move(220, 1.01);
    report("landed 1000 0");
    report("taken");
    tab.harness.startNavigation();
    tab.harness.session.notifyTouchScrollStarted();
    tab.harness.tellPlace(MOVED_UP);

    await expect(move(210, 1.02)).resolves.toEqual(OK);
    report("scroll");
    await expect(move(200, 1.03)).resolves.toEqual(OK);

    const id = tab.harness.asked[0]?.id;
    expect(tab.harness.asked.map(({ again }) => again)).toEqual([
      null,
      { id, mayHaveScrolled: true },
      { id, mayHaveScrolled: false },
    ]);
  });

  it("lifts a finger from an embedded page the preload can no longer place", async () => {
    const tab = await twoEmbedScene();
    tab.harness.startNavigation();
    tab.harness.tellPlace(PLACE);
    await tab.step("touchStart", [EMBEDDED]);

    tab.harness.tellPlace(null);
    await expect(tab.step("touchEnd", [EMBEDDED])).resolves.toEqual(OK);

    expect(tab.harness.touchCommands().at(-1)?.params).toMatchObject({
      type: "touchEnd",
      touchPoints: [{ id: 0 }],
    });
  });

  it("refuses a move whose touch was dropped while the preload was asked, and leaves the next touch alone", async () => {
    const tab = await twoEmbedScene();
    tab.harness.startNavigation();
    tab.harness.tellPlace(PLACE);
    await tab.step("touchStart", [EMBEDDED]);

    await expect(moveOfDroppedTouch(tab)).resolves.toEqual(DROPPED);

    expect(tab.touches()).toMatchObject([
      { type: "touchStart" },
      { type: "touchMove" },
    ]);
  });

  it("makes nothing of the touches on an embedded page found during a load, and names no element around it, though the load ends while touch is switched on there", async () => {
    const { frames, page } = framesOverOneOopif();
    page.changing = true;
    page.embed = {
      frameId: "oopif-1",
      session: { sessionId: "oopif-session-1", isLive: () => true },
      place: PLACE,
      placeNow: () => Promise.resolve(PLACE),
    };
    page.answerTouchSwitch = () => {
      page.changing = false;
      return Promise.resolve({});
    };
    const start = await frames.plan(FINGER_DOWN);
    start.commit();

    const move = await frames.plan({ ...FINGER_DOWN, type: "touchMove" });

    for (const plan of [start, move])
      expect(plan).toMatchObject({ outerFrames: [], isPlain: true });
  });

  it("asks the preload nothing for a finger on an embedded page of a tab that is not loading", async () => {
    const tab = await twoEmbedScene();

    await expect(tab.step("touchStart", [EMBEDDED])).resolves.toEqual(OK);

    expect(tab.harness.asked).toEqual([]);
    expect(tab.touches()).toEqual([
      {
        sessionId: tab.harness.sessionByFrameId.get("oopif-a"),
        type: "touchStart",
        touchPoints: [{ id: 0, x: 70, y: 50 }],
      },
    ]);
  });
});

/** What a test does with a tab whose embedded page a finger is on. */
interface EmbedTab {
  readonly harness: TouchSceneHarness;
  readonly send: (
    type: TouchCommand["type"],
    fingers: TouchCommand["touchPoints"],
    ms: number,
  ) => Promise<void>;
  readonly dispatch: (
    type: TouchCommand["type"],
    fingers: TouchCommand["touchPoints"],
    ms: number,
  ) => Promise<unknown>;
}

describe("the start of a scroll in a page embedded from another site", () => {
  const LANDED_AT = 1000;
  // In the tab; the embedded page starts at (30, 210).
  const at = (y: number) => ({ id: 1, x: 100, y });

  afterEach(() => {
    vi.useRealTimers();
  });

  async function embedTab(options: {
    readonly scenes: readonly DocumentScene[];
    readonly isDense: boolean;
    readonly guestScale: number;
    readonly density: number;
  }) {
    const harness = new TouchSceneHarness(options.scenes);
    harness.openWays = ["up", "down"];
    await harness.ready();
    if (options.isDense)
      await harness.session.setViewportDensityOverride({
        width: 390,
        height: 844,
        deviceScaleFactor: 2.5,
        scale: options.density,
        boxScale: options.density,
      });
    vi.useFakeTimers({
      toFake: ["setTimeout", "clearTimeout", "performance"],
    });
    const dispatch = (
      type: TouchCommand["type"],
      fingers: ReadonlyArray<TouchCommand["touchPoints"][number]>,
      ms: number,
    ) =>
      harness.session.dispatchAround(
        ROOT_TARGET,
        { ...touchCommand(type, fingers), timestamp: LANDED_AT + ms / 1000 },
        harness.session.inputResetCount(),
        (run) => run(options.guestScale),
        () => null,
      );
    const send = async (
      type: TouchCommand["type"],
      fingers: ReadonlyArray<TouchCommand["touchPoints"][number]>,
      ms: number,
    ): Promise<void> => {
      await expect(dispatch(type, fingers, ms)).resolves.toMatchObject({
        ok: true,
      });
      // A finger is slower than the answer about the ways under it.
      if (type === "touchStart") await vi.advanceTimersByTimeAsync(0);
    };
    /**
     * The embedded page, whose clock is `aheadMs` off ours, tells of the finger
     * that landed at `landedAt`.
     */
    const reportAhead = (
      what: string,
      landedAt: number,
      aheadMs: number,
    ): void => {
      harness.webContents.debugger.emitMessage(
        "Runtime.bindingCalled",
        {
          name: "traycerEmbedScrollReport",
          payload: `${what} 500000 ${landedAt * 1000 - 500_000 + aheadMs}`,
        },
        harness.sessionByFrameId.get("oopif-a"),
      );
    };
    const report = (what: string, landedAt: number): void => {
      reportAhead(what, landedAt, 0);
    };
    /** Without the lifts that only set Chromium's finger count right. */
    const sent = () =>
      harness
        .touchCommands()
        .map(({ params }) => ({
          type: params["type"],
          points: sentPointsSchema.parse(params["touchPoints"]),
          seconds: params["timestamp"],
        }))
        .filter(({ points }) =>
          points.every(({ id }) => id !== UNUSED_TOUCH_ID),
        );
    /** Where the step at `index` put its first finger, and when. */
    const step = (index: number) => {
      const found = sent().at(index);
      const point = found?.points[0];
      if (point === undefined) throw new Error(`no finger in step ${index}`);
      return { x: point.x, y: point.y, seconds: Number(found?.seconds) };
    };
    return { harness, dispatch, send, report, reportAhead, sent, step };
  }

  /**
   * The embedded page gets the landing and a 5 px move up.
   */
  async function shortDrag() {
    const tab = await embedTab({
      scenes: twoOopifScenes(),
      isDense: true,
      guestScale: 1,
      density: 2.5,
    });
    await tab.send("touchStart", [at(260)], 0);
    tab.report("landed", LANDED_AT);
    await tab.send("touchMove", [at(255)], 16);
    return tab;
  }

  // Move 40 px from landing. Let the step ahead go out without advancing
  // the 150 ms timeout, so `moved` is still pending.
  async function heldDrag() {
    const tab = await shortDrag();
    const moved = tab.dispatch("touchMove", [at(220)], 32);
    await vi.advanceTimersByTimeAsync(0);
    return { ...tab, moved };
  }

  it("sends a place ahead on the finger's line, then the held step and later ones divided once taken", async () => {
    const tab = await heldDrag();
    expect(tab.sent()).toHaveLength(3);
    const ahead = tab.step(2);
    expect(ahead.x).toBe(70);
    expect(ahead.y).toBeLessThan(45);
    expect(ahead.y).toBeGreaterThan(10);
    expect(ahead.seconds).toBeGreaterThan(LANDED_AT + 0.016);
    expect(ahead.seconds).toBeLessThan(LANDED_AT + 0.032);

    tab.report("taken", LANDED_AT);
    await expect(tab.moved).resolves.toMatchObject({ ok: true });
    tab.report("scroll", LANDED_AT);
    await tab.send("touchMove", [at(170)], 48);

    const held = tab.step(3);
    expect(held.y).toBeCloseTo(ahead.y - (ahead.y - 10) / 2.5);
    expect(held.seconds).toBeGreaterThan(ahead.seconds);
    expect(held.seconds).toBeLessThan(LANDED_AT + 0.032);
    const later = tab.step(4);
    expect(later.y).toBeCloseTo(held.y - 50 / 2.5);
    expect(later.seconds).toBeGreaterThan(held.seconds);
    expect(later.seconds).toBeLessThan(LANDED_AT + 0.048);
  });

  it("sends the place ahead again after a finger was taken from the tab's page under a link's menu", async () => {
    const tab = await embedTab({
      scenes: twoOopifScenes(),
      isDense: true,
      guestScale: 1,
      density: 2.5,
    });
    const { harness } = tab;
    // What the tab's page answers about a long press.
    const answer = harness.webContents.debugger.sendCommand;
    harness.webContents.debugger.sendCommand = async (
      method,
      params,
      sessionId,
    ) => {
      const sent = await answer(method, params, sessionId);
      return String(params["expression"]).includes("?.prepareLongPress(")
        ? {
            result: {
              value: {
                allowed: true,
                clientX: 40,
                clientY: 40,
                hadFocus: false,
              },
            },
          }
        : sent;
    };
    harness.session.subscribeTouchGestures({
      touchGesture: () => undefined,
      touchGlide: () => undefined,
    });
    await harness.session.setTouchEmulation(true);
    await vi.advanceTimersByTimeAsync(0);
    const binding = harness.webContents.debugger.commands.find(
      ({ method }) => method === "Runtime.addBinding",
    );
    const pageSays = (report: Record<string, unknown>): void => {
      harness.webContents.debugger.emitMessage(
        "Runtime.bindingCalled",
        {
          name: binding?.params["name"],
          payload: JSON.stringify(report),
          executionContextId: 7,
        },
        undefined,
      );
    };
    pageSays({ type: "ready" });

    /** A step as the app hands it over: noted on arrival, then dispatched. */
    const arrive = (
      type: TouchCommand["type"],
      fingers: ReadonlyArray<TouchCommand["touchPoints"][number]>,
      ms: number,
    ) => {
      const command = {
        ...touchCommand(type, fingers),
        timestamp: LANDED_AT + ms / 1000,
      };
      harness.session.touchArrived(command, false);
      return harness.session.dispatchAround(
        ROOT_TARGET,
        command,
        harness.session.inputResetCount(),
        (run) => run(1),
        () => null,
      );
    };
    const goes = async (
      type: TouchCommand["type"],
      fingers: ReadonlyArray<TouchCommand["touchPoints"][number]>,
      ms: number,
    ): Promise<void> => {
      await expect(arrive(type, fingers, ms)).resolves.toMatchObject({
        ok: true,
      });
      await vi.advanceTimersByTimeAsync(0);
    };

    // Above both embedded pages, so on the tab's own.
    const onLink = { id: 1, x: 100, y: 100 };
    await goes("touchStart", [onLink], 0);
    pageSays({ type: "contact" });
    await vi.advanceTimersByTimeAsync(501);
    pageSays({
      type: "menu",
      id: 1,
      target: "link",
      href: "https://example.test/article",
      linkText: "Read",
      src: null,
      rect: { x: 20, y: 30, width: 60, height: 20 },
    });
    await goes("touchMove", [{ ...onLink, y: 60 }], 600);
    await goes("touchEnd", [], 616);
    expect(tab.sent().map(({ type }) => type)).toEqual([
      "touchStart",
      "touchCancel",
    ]);

    await goes("touchStart", [at(260)], 2000);
    tab.report("landed", LANDED_AT + 2);
    await goes("touchMove", [at(255)], 2016);
    const moved = arrive("touchMove", [at(220)], 2032);
    await vi.advanceTimersByTimeAsync(0);

    // The landing, the short move and the place ahead; the finger's step waits.
    expect(tab.sent().slice(2)).toHaveLength(3);
    const ahead = tab.step(-1);
    expect(ahead.y).toBeLessThan(45);
    expect(ahead.y).toBeGreaterThan(10);
    expect(ahead.seconds).toBeLessThan(LANDED_AT + 2.032);
    tab.report("taken", LANDED_AT + 2);
    await expect(moved).resolves.toMatchObject({ ok: true });
  });

  it.each([{ open: [] }, { open: ["down"] }, { open: ["left", "right"] }])(
    "leaves a finger going up at its own places and times when the open ways are $open",
    async ({ open }) => {
      const tab = await embedTab({
        scenes: twoOopifScenes(),
        isDense: true,
        guestScale: 1,
        density: 2.5,
      });
      tab.harness.openWays = open;
      await tab.send("touchStart", [at(260)], 0);
      tab.report("landed", LANDED_AT);
      await tab.send("touchMove", [at(220)], 16);
      tab.report("taken", LANDED_AT);
      await tab.send("touchMove", [at(170)], 32);

      expect(tab.sent().map(({ points }) => points[0]?.y)).toEqual([
        50, 10, -40,
      ]);
      expect(tab.step(1).seconds).toBe(LANDED_AT + 0.016);
      expect(tab.step(2).seconds).toBe(LANDED_AT + 0.032);
    },
  );

  /** A tab whose window draws a page pixel `density` times as large. */
  const denseEmbedTab = () =>
    embedTab({
      scenes: twoOopifScenes(),
      isDense: true,
      guestScale: 1,
      density: 2.5,
    });

  /**
   * A gesture at `ms` whose embedded page is too busy to answer, and the next
   * finger's landing 1 s after it.
   */
  async function nextAfterBusy(tab: EmbedTab, ms: number): Promise<void> {
    let isBusy = true;
    tab.harness.holdAnswer(
      ({ method }) => isBusy && method === "Input.dispatchTouchEvent",
    );
    void tab.dispatch("touchStart", [at(260)], ms);
    await vi.advanceTimersByTimeAsync(0);
    void tab.dispatch("touchEnd", [], ms + 16);
    await vi.advanceTimersByTimeAsync(0);
    isBusy = false;
    await tab.send("touchStart", [at(260)], ms + 1000);
  }

  it.each([
    { off: "1 s", aheadMs: 1000 },
    { off: "an hour", aheadMs: 3_600_000 },
  ])(
    "asks ahead and divides when the page's clock is $off off ours",
    async ({ aheadMs }) => {
      const tab = await denseEmbedTab();
      await tab.send("touchStart", [at(260)], 0);
      tab.reportAhead("landed", LANDED_AT, aheadMs);
      await tab.send("touchMove", [at(255)], 16);
      const moved = tab.dispatch("touchMove", [at(220)], 32);
      await vi.advanceTimersByTimeAsync(0);
      expect(tab.sent()).toHaveLength(3);

      tab.reportAhead("taken", LANDED_AT, aheadMs);
      await expect(moved).resolves.toMatchObject({ ok: true });
      tab.reportAhead("scroll", LANDED_AT, aheadMs);
      await tab.send("touchMove", [at(170)], 48);

      expect(tab.step(4).y).toBeCloseTo(tab.step(3).y - 50 / 2.5);
    },
  );

  it("takes no late report of the finger before, the clocks being an hour apart", async () => {
    const tab = await denseEmbedTab();
    const report = (what: string, afterSeconds: number): void => {
      tab.reportAhead(what, LANDED_AT + afterSeconds, 3_600_000);
    };
    await tab.send("touchStart", [at(260)], 0);
    report("landed", 0);
    await tab.send("touchEnd", [], 16);
    await nextAfterBusy(tab, 1000);

    report("landed", 1);
    report("landed", 2);
    const moved = tab.dispatch("touchMove", [at(220)], 2016);
    await vi.advanceTimersByTimeAsync(0);
    const asked = tab.sent().length;
    expect(tab.step(-1).y).toBeGreaterThan(10);
    report("taken", 1);
    report("fingerKept", 1);
    // Short of the 150 ms after which the held step goes by itself.
    await vi.advanceTimersByTimeAsync(140);
    expect(tab.sent()).toHaveLength(asked);

    report("taken", 2);
    await expect(moved).resolves.toMatchObject({ ok: true });
    report("scroll", 1);
    await vi.advanceTimersByTimeAsync(150);
    await tab.send("touchMove", [at(170)], 2200);

    // No scroll of its own came, so the way is not divided any more.
    expect(tab.step(-1).y).toBeCloseTo(tab.step(-2).y - 50);
  });

  it("follows a page clock that drifts 12 s over many gestures", async () => {
    const tab = await denseEmbedTab();
    for (let second = 0; second <= 12; second += 1) {
      await tab.send("touchStart", [at(260)], second * 1000);
      tab.reportAhead("landed", LANDED_AT + second, second * 1000);
      await tab.send("touchEnd", [], second * 1000 + 16);
    }
    await nextAfterBusy(tab, 13_000);

    // The busy one's report, which the first gesture's clock would misplace.
    tab.reportAhead("landed", LANDED_AT + 13, 12_000);
    tab.reportAhead("landed", LANDED_AT + 14, 12_000);
    const moved = tab.dispatch("touchMove", [at(220)], 14_016);
    await vi.advanceTimersByTimeAsync(0);

    expect(tab.step(-1).y).toBeLessThan(50);
    expect(tab.step(-1).y).toBeGreaterThan(10);
    const asked = tab.sent().length;
    tab.reportAhead("taken", LANDED_AT + 13, 12_000);
    // Short of the 150 ms after which the held step goes by itself.
    await vi.advanceTimersByTimeAsync(140);
    expect(tab.sent()).toHaveLength(asked);
    await vi.advanceTimersByTimeAsync(10);
    await expect(moved).resolves.toMatchObject({ ok: true });
  });

  it("asks nothing ahead with two landings waiting and the clocks never compared", async () => {
    const tab = await denseEmbedTab();
    await nextAfterBusy(tab, 0);

    tab.report("landed", LANDED_AT);
    tab.report("landed", LANDED_AT + 1);
    const moved = tab.dispatch("touchMove", [at(220)], 1016);
    await vi.advanceTimersByTimeAsync(0);

    expect(tab.step(-1).y).toBe(10);
    await expect(moved).resolves.toMatchObject({ ok: true });
    // The reports still count.
    tab.report("taken", LANDED_AT + 1);
    tab.report("scroll", LANDED_AT + 1);
    await tab.send("touchMove", [at(170)], 1032);
    expect(tab.step(-1).y).toBeCloseTo(10 - 50 / 2.5);
  });

  it("asks ahead for the next finger when the page answered a landing it never reported", async () => {
    const tab = await denseEmbedTab();
    await tab.send("touchStart", [at(260)], 0);
    await tab.send("touchEnd", [], 16);
    // A report follows its answer within 100 ms, or never comes.
    await vi.advanceTimersByTimeAsync(101);
    await tab.send("touchStart", [at(260)], 1000);
    tab.report("landed", LANDED_AT + 1);

    const moved = tab.dispatch("touchMove", [at(220)], 1016);
    await vi.advanceTimersByTimeAsync(0);

    expect(tab.step(-1).y).toBeLessThan(50);
    expect(tab.step(-1).y).toBeGreaterThan(10);
    await vi.advanceTimersByTimeAsync(150);
    await expect(moved).resolves.toMatchObject({ ok: true });
  });

  it("still tells whose a report is that comes after its landing's answer", async () => {
    const tab = await denseEmbedTab();
    // The clocks are compared by an earlier gesture.
    await tab.send("touchStart", [at(260)], 0);
    tab.report("landed", LANDED_AT);
    await tab.send("touchEnd", [], 16);
    await tab.send("touchStart", [at(260)], 1000);
    await tab.send("touchEnd", [], 1016);
    await tab.send("touchStart", [at(260)], 2000);

    tab.report("landed", LANDED_AT + 1);
    tab.report("landed", LANDED_AT + 2);
    const moved = tab.dispatch("touchMove", [at(220)], 2016);
    await vi.advanceTimersByTimeAsync(0);
    const ahead = tab.step(-1).y;
    tab.report("taken", LANDED_AT + 2);
    await expect(moved).resolves.toMatchObject({ ok: true });

    expect(tab.step(-1).y).toBeCloseTo(ahead - (ahead - 10) / 2.5);
  });

  it("asks nothing ahead for steps without a time, and still divides once taken and scrolled", async () => {
    const tab = await denseEmbedTab();
    const send = async (
      type: TouchCommand["type"],
      y: number,
    ): Promise<void> => {
      await expect(
        tab.harness.session.dispatch(ROOT_TARGET, touchCommand(type, [at(y)])),
      ).resolves.toMatchObject({ ok: true });
    };
    await send("touchStart", 260);
    tab.report("landed", LANDED_AT);
    await send("touchMove", 220);
    tab.report("taken", LANDED_AT);
    tab.report("scroll", LANDED_AT);
    await send("touchMove", 170);

    expect(tab.sent().map(({ points }) => points[0]?.y)).toEqual([50, 10, -10]);
  });

  it("puts the place ahead 16 window pixels from the landing on a page shown at scale 0.42", async () => {
    const tab = await embedTab({
      scenes: twoOopifScenes().map((document) =>
        document.frameId === "root" ? { ...document, scale: 0.42 } : document,
      ),
      isDense: true,
      guestScale: 0.4,
      density: 2.5,
    });
    tab.harness.openWays = ["up"];
    await tab.send("touchStart", [at(260)], 0);
    tab.report("landed", LANDED_AT);
    const moved = tab.dispatch("touchMove", [at(160)], 16);
    await vi.advanceTimersByTimeAsync(150);
    await expect(moved).resolves.toMatchObject({ ok: true });

    // The finger went 100 px, which the window draws as 42.
    const share =
      (tab.step(0).y - tab.step(1).y) / (tab.step(0).y - tab.step(2).y);
    expect(share).toBeCloseTo(16 / 42);
  });

  it("stops dividing, without a jump, when no scroll follows taken within 100 ms", async () => {
    const tab = await heldDrag();
    tab.report("taken", LANDED_AT);
    await tab.moved;
    await vi.advanceTimersByTimeAsync(50);
    await tab.send("touchMove", [at(200)], 82);
    await vi.advanceTimersByTimeAsync(60);
    await tab.send("touchMove", [at(170)], 142);

    expect(tab.step(4).y).toBeCloseTo(tab.step(3).y - 20 / 2.5);
    expect(tab.step(5).y).toBeCloseTo(tab.step(4).y - 30);
  });

  it("sends the held step after 150 ms without an answer, and divides once taken comes later", async () => {
    const tab = await heldDrag();
    await vi.advanceTimersByTimeAsync(149);
    expect(tab.sent()).toHaveLength(3);
    await vi.advanceTimersByTimeAsync(1);
    await expect(tab.moved).resolves.toMatchObject({ ok: true });
    expect(tab.step(3)).toMatchObject({ y: 10, seconds: LANDED_AT + 0.032 });

    tab.report("taken", LANDED_AT);
    await tab.send("touchMove", [at(170)], 100);

    expect(tab.step(4).y).toBeCloseTo(10 - 50 / 2.5);
  });

  it("gives a page that keeps the finger its own places after the one ahead", async () => {
    const tab = await heldDrag();
    tab.report("fingerKept", LANDED_AT);
    await tab.moved;
    await tab.send("touchMove", [at(200)], 48);

    const ahead = tab.step(2).y;
    expect(tab.sent().map(({ points }) => points[0]?.y)).toEqual([
      50,
      45,
      ahead,
      10,
      -10,
    ]);
  });

  it("holds the step on when the page tells of a kept pinch", async () => {
    const tab = await heldDrag();
    tab.harness.webContents.debugger.emitMessage(
      "Runtime.bindingCalled",
      { name: "traycerEmbedScrollReport", payload: "kept" },
      tab.harness.sessionByFrameId.get("oopif-a"),
    );
    // Short of the 150 ms after which the held step goes by itself.
    await vi.advanceTimersByTimeAsync(140);
    expect(tab.sent()).toHaveLength(3);

    await vi.advanceTimersByTimeAsync(10);
    await expect(tab.moved).resolves.toMatchObject({ ok: true });
  });

  const held = { type: "touchMove", points: [{ id: 0, x: 70, y: 10 }] };

  const lift = {
    what: "a lift",
    type: "touchEnd" as const,
    fingers: [],
    then: { type: "touchEnd", points: [] },
  };
  const secondFinger = {
    what: "a second finger",
    type: "touchStart" as const,
    fingers: [at(220), { id: 2, x: 150, y: 260 }],
    // At (120, 50), told 2.5 times as far from the first as it is.
    then: {
      type: "touchStart",
      points: [...held.points, { id: 1, x: 195, y: 110 }],
    },
  };

  it.each([
    {
      what: "a move",
      type: "touchMove" as const,
      fingers: [at(200)],
      then: { type: "touchMove", points: [{ id: 0, x: 70, y: -10 }] },
    },
    lift,
  ])(
    "sends $what that comes during the wait after the held step",
    async ({ type, fingers, then }) => {
      const tab = await heldDrag();
      const later = tab.dispatch(type, fingers, 48);
      await vi.advanceTimersByTimeAsync(0);
      expect(tab.sent()).toHaveLength(3);

      await vi.advanceTimersByTimeAsync(150);
      await expect(tab.moved).resolves.toMatchObject({ ok: true });
      await expect(later).resolves.toMatchObject({ ok: true });

      expect(tab.sent().slice(3)).toEqual([
        { ...held, seconds: LANDED_AT + 0.032 },
        { ...then, seconds: LANDED_AT + 0.048 },
      ]);
    },
  );

  it("sends the held step at once for a second finger, which follows it", async () => {
    const tab = await heldDrag();

    const later = tab.dispatch(secondFinger.type, secondFinger.fingers, 48);
    // The 150 ms never pass.
    await vi.advanceTimersByTimeAsync(0);

    expect(tab.sent().slice(3)).toEqual([
      { ...held, seconds: LANDED_AT + 0.032 },
      { ...secondFinger.then, seconds: LANDED_AT + 0.048 },
    ]);
    await expect(tab.moved).resolves.toMatchObject({ ok: true });
    await expect(later).resolves.toMatchObject({ ok: true });
  });

  it.each([lift, secondFinger])(
    "sends $what sent in the same tick as the held move after that step",
    async ({ type, fingers, then }) => {
      const tab = await shortDrag();

      const moved = tab.dispatch("touchMove", [at(220)], 32);
      const later = tab.dispatch(type, fingers, 48);
      await vi.advanceTimersByTimeAsync(150);
      await expect(moved).resolves.toMatchObject({ ok: true });
      await expect(later).resolves.toMatchObject({ ok: true });

      const ahead = tab.step(2);
      expect(ahead.y).toBeGreaterThan(10);
      expect(tab.sent().slice(3)).toEqual([
        { ...held, seconds: LANDED_AT + 0.032 },
        { ...then, seconds: LANDED_AT + 0.048 },
      ]);
    },
  );

  it("drops the held step for a cancel sent in the same tick as its move", async () => {
    const tab = await shortDrag();

    const moved = tab.dispatch("touchMove", [at(220)], 32);
    const cancelled = tab.dispatch("touchCancel", [], 48);

    // No timer runs: the 150 ms never pass.
    await expect(moved).resolves.toMatchObject({ ok: false });
    await expect(cancelled).resolves.toMatchObject({ ok: true });
    expect(tab.sent().map(({ type }) => type)).toEqual([
      "touchStart",
      "touchMove",
      "touchMove",
      "touchCancel",
    ]);
    expect(tab.step(2).y).toBeGreaterThan(10);
  });

  it.each([
    {
      what: "a hand-back",
      end: (harness: TouchSceneHarness) =>
        void harness.session.resetTouchViewport(),
    },
    {
      what: "the embedded page going",
      end: (harness: TouchSceneHarness) => harness.detachFrame("oopif-a"),
    },
  ])("ends the wait at once and drops the held step at $what", async (row) => {
    const tab = await heldDrag();

    row.end(tab.harness);

    await expect(tab.moved).resolves.toMatchObject({ ok: false });
    expect(tab.sent().filter(({ points }) => points[0]?.y === 10)).toEqual([]);
  });

  it("sends the held step at once when a page load begins, and the drag goes on", async () => {
    const tab = await heldDrag();

    tab.harness.startNavigation();

    await expect(tab.moved).resolves.toMatchObject({ ok: true });
    await expect(
      tab.dispatch("touchMove", [at(200)], 48),
    ).resolves.toMatchObject({ ok: true });
    expect(tab.sent().slice(3)).toEqual([
      { ...held, seconds: LANDED_AT + 0.032 },
      {
        type: "touchMove",
        points: [{ id: 0, x: 70, y: -10 }],
        seconds: LANDED_AT + 0.048,
      },
    ]);
  });

  it("ends the wait at once for a cancel, which goes out without the held step", async () => {
    const tab = await heldDrag();

    const cancelled = tab.dispatch("touchCancel", [], 48);

    await expect(tab.moved).resolves.toMatchObject({ ok: false });
    await expect(cancelled).resolves.toMatchObject({ ok: true });
    expect(tab.sent().slice(3)).toEqual([
      { type: "touchCancel", points: [], seconds: LANDED_AT + 0.048 },
    ]);
  });

  it.each([
    { drawn: "small", guestScale: 0.29, density: 2.73 },
    { drawn: "at full size", guestScale: 0.4, density: 2.5 },
  ])(
    "puts the place ahead 16 window pixels from the landing of a tab drawn $drawn",
    async ({ guestScale, density }) => {
      const tab = await embedTab({
        scenes: twoOopifScenes(),
        isDense: true,
        guestScale,
        density,
      });
      await tab.send("touchStart", [at(260)], 0);
      tab.report("landed", LANDED_AT);

      const moved = tab.dispatch("touchMove", [at(220)], 16);
      await vi.advanceTimersByTimeAsync(0);

      expect(tab.sent()).toHaveLength(2);
      expect(tab.step(0).y - tab.step(1).y).toBeCloseTo(
        16 / (guestScale * density),
      );
      await vi.advanceTimersByTimeAsync(150);
      await expect(moved).resolves.toMatchObject({ ok: true });
    },
  );

  /** A tab shown one window pixel to a page pixel. */
  const fullSizeTab = () =>
    embedTab({
      scenes: twoOopifScenes(),
      isDense: true,
      guestScale: 0.4,
      density: 2.5,
    });

  it.each([
    { room: "room", open: ["up", "down"], next: 34.75 - 20 / 2.5 },
    { room: "no room", open: ["down"], next: 14.75 },
  ])(
    "divides after a taken that no step ahead asked for, with $room on the finger's way",
    async ({ open, next }) => {
      const tab = await fullSizeTab();
      tab.harness.openWays = open;
      await tab.send("touchStart", [at(260)], 0);
      tab.report("landed", LANDED_AT);
      await tab.send("touchMove", [at(244.75)], 16);
      tab.report("taken", LANDED_AT);

      await tab.send("touchMove", [at(224.75)], 32);

      expect(tab.sent()).toHaveLength(3);
      expect(tab.step(2).y).toBeCloseTo(next);
      tab.report("scroll", LANDED_AT);
      await tab.send("touchMove", [at(204.75)], 48);
      expect(tab.step(3).y).toBeCloseTo(next - 20 / 2.5);
    },
  );

  it("divides the step past the slop after a late landing report and taken, with room on the finger's way", async () => {
    const tab = await fullSizeTab();
    tab.harness.openWays = ["up"];
    await tab.send("touchStart", [at(260)], 0);
    const moved = tab.dispatch("touchMove", [at(220)], 16);
    await vi.advanceTimersByTimeAsync(0);
    expect(tab.sent().map(({ points }) => points[0]?.y)).toEqual([50, 34]);

    tab.report("landed", LANDED_AT);
    tab.report("taken", LANDED_AT);

    await expect(moved).resolves.toMatchObject({ ok: true });
    expect(tab.step(2).y).toBeCloseTo(34 - 24 / 2.5);
    tab.report("scroll", LANDED_AT);
    await tab.send("touchMove", [at(200)], 32);
    expect(tab.step(3).y).toBeCloseTo(34 - 44 / 2.5);
  });

  it("divides after a late landing report and taken, with no room on the finger's way", async () => {
    const tab = await fullSizeTab();
    tab.harness.openWays = ["down"];
    await tab.send("touchStart", [at(260)], 0);
    await tab.send("touchMove", [at(220)], 16);
    tab.report("landed", LANDED_AT);
    tab.report("taken", LANDED_AT);

    await tab.send("touchMove", [at(200)], 32);

    expect(tab.sent()).toHaveLength(3);
    expect(tab.step(2).y).toBeCloseTo(-10);
    tab.report("scroll", LANDED_AT);
    await tab.send("touchMove", [at(180)], 48);
    expect(tab.step(3).y).toBeCloseTo(-10 - 20 / 2.5);
  });

  it.each([{ zoom: 0.8 }, { zoom: 1.5 }])(
    "puts the place ahead 16 window pixels from the landing at window zoom $zoom",
    async ({ zoom }) => {
      const tab = await fullSizeTab();
      vi.spyOn(tab.harness.webContents, "getZoomFactor").mockReturnValue(zoom);
      tab.harness.openWays = ["up"];
      await tab.send("touchStart", [at(260)], 0);
      tab.report("landed", LANDED_AT);

      const moved = tab.dispatch("touchMove", [at(220)], 16);
      await vi.advanceTimersByTimeAsync(0);

      // A pixel of the embedded page is the window's zoom in the finger's.
      expect(tab.step(0).y - tab.step(1).y).toBeCloseTo(16 / zoom);
      await vi.advanceTimersByTimeAsync(150);
      await expect(moved).resolves.toMatchObject({ ok: true });
    },
  );

  it("sends no place behind an earlier move that was still on its way when the landing report came", async () => {
    const tab = await fullSizeTab();
    tab.harness.openWays = ["up"];
    await tab.send("touchStart", [at(260)], 0);
    const answer = tab.harness.holdAnswer(
      ({ method }) => method === "Page.getLayoutMetrics",
    );

    const earlier = tab.dispatch("touchMove", [at(220)], 16);
    await answer.reached;
    tab.report("landed", LANDED_AT);
    const next = tab.dispatch("touchMove", [at(200)], 32);
    await vi.advanceTimersByTimeAsync(0);
    answer.release();
    await vi.advanceTimersByTimeAsync(150);
    await expect(earlier).resolves.toMatchObject({ ok: true });
    await expect(next).resolves.toMatchObject({ ok: true });

    expect(tab.sent().map(({ points }) => points[0]?.y)).toEqual([
      50, 34, 10, -10,
    ]);
  });

  it.each([
    {
      what: "a cancel",
      end: async (tab: EmbedTab) => {
        await tab.send("touchCancel", [], 48);
      },
    },
    {
      what: "a hand-back",
      end: (tab: EmbedTab) => tab.harness.session.resetTouchViewport(),
    },
  ])(
    "gives the next gesture its place ahead after one that ended in $what",
    async ({ end }) => {
      const tab = await heldDrag();
      await end(tab);
      await tab.moved;
      await tab.send("touchStart", [at(260)], 1000);
      tab.report("landed", LANDED_AT + 1);

      const moved = tab.dispatch("touchMove", [at(220)], 1016);
      await vi.advanceTimersByTimeAsync(0);

      expect(tab.step(-1).y).toBeLessThan(50);
      expect(tab.step(-1).y).toBeGreaterThan(10);
      await vi.advanceTimersByTimeAsync(150);
      await expect(moved).resolves.toMatchObject({ ok: true });
      expect(tab.step(-1).y).toBe(10);
    },
  );

  it("divides nothing of two fingers taken without a scroll", async () => {
    const tab = await fullSizeTab();
    const second = { id: 2, x: 150, y: 260 };
    await tab.send("touchStart", [at(260)], 0);
    tab.report("landed", LANDED_AT);
    await tab.send("touchMove", [at(255)], 16);
    await tab.send("touchStart", [at(255), second], 32);
    tab.report("joined", LANDED_AT);
    tab.report("taken", LANDED_AT);

    await tab.send("touchMove", [at(235), { ...second, y: 280 }], 48);

    expect(tab.sent().at(-1)?.points).toEqual([
      { id: 0, x: 70, y: 25 },
      { id: 1, x: 120, y: 70 },
    ]);
  });

  /**
   * A tab zoomed to 2 and drawn at half size, over an embedded page. Asked
   * whose a drag is, both pages hand it on, and the embedded one refuses it.
   */
  async function zoomedDragTab() {
    const tab = await embedTab({
      scenes: twoOopifScenes().map((document) =>
        document.frameId === "root" ? { ...document, scale: 2 } : document,
      ),
      isDense: false,
      guestScale: 0.5,
      density: 2.5,
    });
    const { webContents } = tab.harness;
    const answer = webContents.debugger.sendCommand;
    webContents.debugger.sendCommand = async (method, params, sessionId) => {
      // The root element of that session's page, the last the walk lists.
      if (
        method === "DOM.describeNode" &&
        (params["objectId"] !== undefined ||
          params["backendNodeId"] === PAGE_ROOT_NODE_ID)
      )
        return {
          node: {
            frameId: tab.harness.frameIdBySessionId.get(String(sessionId)),
          },
        };
      const sent = await answer(method, params, sessionId);
      if (method === "Page.createIsolatedWorld")
        return { executionContextId: 3 };
      if (method === "Runtime.getProperties")
        return { result: [{ name: "0", value: { objectId: "root" } }] };
      if (String(params["functionDeclaration"]).includes("fingerX"))
        return plainJudgement(sessionId === undefined ? "top" : "outer");
      return String(params["expression"]).includes("moveHeard.then")
        ? { result: { value: true } }
        : sent;
    };
    await tab.harness.session.setTouchEmulation(true);
    const askedWhose = () =>
      webContents.debugger.commands.filter(({ params }) =>
        String(params["functionDeclaration"]).includes("fingerX"),
      );
    const heights = () => tab.sent().map(({ points }) => points[0]?.y);
    return { ...tab, askedWhose, heights };
  }

  it("sends the place ahead over an embed with room on a zoomed page, and the zoomed drag asks nothing", async () => {
    const tab = await zoomedDragTab();
    await tab.send("touchStart", [at(260)], 0);
    tab.report("landed", LANDED_AT);

    const moved = tab.dispatch("touchMove", [at(220)], 16);
    await vi.advanceTimersByTimeAsync(0);
    expect(tab.heights()).toEqual([25, 17]);
    await vi.advanceTimersByTimeAsync(150);
    await expect(moved).resolves.toMatchObject({ ok: true });

    expect(tab.heights()).toEqual([25, 17, 5]);
    expect(tab.askedWhose()).toEqual([]);
  });

  /** Holds the answer to the first question about the open ways. */
  function holdWays(harness: TouchSceneHarness) {
    let asked = 0;
    return harness.holdAnswer(({ params }) => {
      if (params["serializationOptions"] === undefined) return false;
      asked += 1;
      return asked === 1;
    });
  }

  it("sends no place ahead for a finger the zoomed drag has", async () => {
    const tab = await zoomedDragTab();
    // Held here, not by `holdWays`, which would answer past the tab's fakes.
    const ways = Promise.withResolvers<void>();
    const { webContents } = tab.harness;
    const answer = webContents.debugger.sendCommand;
    webContents.debugger.sendCommand = async (method, params, sessionId) => {
      const sent = await answer(method, params, sessionId);
      // The zoomed drag's own question names the finger, and isn't held.
      if (
        params["serializationOptions"] !== undefined &&
        !String(params["functionDeclaration"]).includes("fingerX")
      )
        await ways.promise;
      return sent;
    };
    await tab.send("touchStart", [at(260)], 0);
    tab.report("landed", LANDED_AT);
    // Far enough for the drag to be judged, short of where the embed is asked.
    await tab.send("touchMove", [at(250)], 16);
    expect(tab.askedWhose()).not.toEqual([]);
    ways.resolve();
    await vi.advanceTimersByTimeAsync(0);

    const moved = tab.dispatch("touchMove", [at(230)], 32);
    await vi.advanceTimersByTimeAsync(150);
    await expect(moved).resolves.toMatchObject({ ok: true });

    // The press, the drag's far move and the finger's own place.
    expect(tab.heights()).toEqual([25, 17, 10]);
  });

  it("sends the press while the open ways are still asked, and holds a step past the slop until they are known and taken", async () => {
    const tab = await denseEmbedTab();
    const ways = holdWays(tab.harness);

    const pressed = tab.dispatch("touchStart", [at(260)], 0);
    await ways.reached;
    await vi.advanceTimersByTimeAsync(0);
    expect(tab.sent()).toHaveLength(1);
    await expect(pressed).resolves.toMatchObject({ ok: true });

    tab.report("landed", LANDED_AT);
    const moved = tab.dispatch("touchMove", [at(220)], 16);
    await vi.advanceTimersByTimeAsync(0);
    expect(tab.sent()).toHaveLength(2);
    const ahead = tab.step(1).y;
    expect(ahead).toBeGreaterThan(10);
    expect(ahead).toBeLessThan(50);

    ways.release();
    await vi.advanceTimersByTimeAsync(0);
    expect(tab.sent()).toHaveLength(2);

    tab.report("taken", LANDED_AT);
    await expect(moved).resolves.toMatchObject({ ok: true });
    tab.report("scroll", LANDED_AT);
    await tab.send("touchMove", [at(170)], 32);

    expect(tab.sent().map(({ points }) => points[0]?.y)).toEqual([
      50,
      ahead,
      expect.closeTo(ahead - (ahead - 10) / 2.5, 9),
      expect.closeTo(ahead - (ahead - 10) / 2.5 - 50 / 2.5, 9),
    ]);
  });

  it("holds a step past the slop while the open ways are still asked, even before the landing is reported", async () => {
    const tab = await denseEmbedTab();
    const ways = holdWays(tab.harness);
    await tab.send("touchStart", [at(260)], 0);

    const moved = tab.dispatch("touchMove", [at(220)], 16);
    await vi.advanceTimersByTimeAsync(0);
    expect(tab.sent()).toHaveLength(2);
    const ahead = tab.step(1).y;
    expect(ahead).toBeGreaterThan(10);
    expect(ahead).toBeLessThan(50);

    ways.release();
    await vi.advanceTimersByTimeAsync(0);
    expect(tab.sent()).toHaveLength(2);

    tab.report("landed", LANDED_AT);
    await vi.advanceTimersByTimeAsync(0);
    expect(tab.sent()).toHaveLength(2);

    tab.report("taken", LANDED_AT);
    await expect(moved).resolves.toMatchObject({ ok: true });
    expect(tab.step(2).y).toBeCloseTo(ahead - (ahead - 10) / 2.5);
  });

  it("releases a held step at once when the open ways arrive with no room on its way", async () => {
    const tab = await denseEmbedTab();
    tab.harness.openWays = ["down"];
    const ways = holdWays(tab.harness);
    await tab.send("touchStart", [at(260)], 0);
    tab.report("landed", LANDED_AT);

    const moved = tab.dispatch("touchMove", [at(220)], 16);
    await vi.advanceTimersByTimeAsync(0);
    expect(tab.sent()).toHaveLength(2);

    ways.release();
    await vi.advanceTimersByTimeAsync(0);
    expect(tab.sent()).toHaveLength(3);
    await expect(moved).resolves.toMatchObject({ ok: true });
    expect(tab.step(2).y).toBe(10);
  });

  it("keeps the step waiting when taken arrives before the open ways, then divides once ways with room arrive", async () => {
    const tab = await denseEmbedTab();
    tab.harness.openWays = ["up"];
    const ways = holdWays(tab.harness);
    await tab.send("touchStart", [at(260)], 0);
    tab.report("landed", LANDED_AT);

    const moved = tab.dispatch("touchMove", [at(220)], 16);
    await vi.advanceTimersByTimeAsync(0);
    expect(tab.sent()).toHaveLength(2);
    const ahead = tab.step(1).y;

    tab.report("taken", LANDED_AT);
    await vi.advanceTimersByTimeAsync(0);
    expect(tab.sent()).toHaveLength(2);

    ways.release();
    await vi.advanceTimersByTimeAsync(0);
    expect(tab.sent()).toHaveLength(3);
    await expect(moved).resolves.toMatchObject({ ok: true });
    expect(tab.step(2).y).toBeCloseTo(ahead - (ahead - 10) / 2.5);
  });

  it("releases a held step at once when an unsure landing report arrives", async () => {
    const tab = await denseEmbedTab();
    // Two landings wait for a report, and the clocks were never compared.
    let isBusy = true;
    tab.harness.holdAnswer(
      ({ method }) => isBusy && method === "Input.dispatchTouchEvent",
    );
    void tab.dispatch("touchStart", [at(260)], 0);
    await vi.advanceTimersByTimeAsync(0);
    void tab.dispatch("touchEnd", [], 16);
    await vi.advanceTimersByTimeAsync(0);
    isBusy = false;

    const ways = holdWays(tab.harness);
    await tab.send("touchStart", [at(260)], 1000);
    const beforeMove = tab.sent().length;
    const moved = tab.dispatch("touchMove", [at(220)], 1016);
    await vi.advanceTimersByTimeAsync(0);
    expect(tab.sent()).toHaveLength(beforeMove + 1);
    expect(tab.step(-1).y).toBeGreaterThan(10);
    expect(tab.step(-1).y).toBeLessThan(50);

    tab.report("landed", LANDED_AT);
    await vi.advanceTimersByTimeAsync(0);
    expect(tab.sent()).toHaveLength(beforeMove + 2);
    await expect(moved).resolves.toMatchObject({ ok: true });
    expect(tab.step(-1).y).toBe(10);

    ways.release();
    await vi.advanceTimersByTimeAsync(0);
  });

  it("sends a move within the slop and a lift without waiting while the open ways are still asked", async () => {
    const tab = await denseEmbedTab();
    const ways = holdWays(tab.harness);

    await tab.send("touchStart", [at(260)], 0);
    await tab.send("touchMove", [at(254)], 16);
    await tab.send("touchEnd", [], 32);

    expect(
      tab.sent().map(({ type, points }) => ({ type, y: points[0]?.y })),
    ).toEqual([
      { type: "touchStart", y: 50 },
      { type: "touchMove", y: 44 },
      { type: "touchEnd", y: undefined },
    ]);
    ways.release();
    await vi.advanceTimersByTimeAsync(0);
  });

  it("takes no answer about the finger before this one", async () => {
    const tab = await denseEmbedTab();
    const ways = holdWays(tab.harness);
    await tab.send("touchStart", [at(260)], 0);
    tab.report("landed", LANDED_AT);
    await tab.send("touchEnd", [], 16);
    tab.harness.openWays = [];
    await tab.send("touchStart", [at(260)], 1000);
    tab.report("landed", LANDED_AT + 1);

    ways.release();
    await vi.advanceTimersByTimeAsync(0);
    const moved = tab.dispatch("touchMove", [at(220)], 1016);
    await vi.advanceTimersByTimeAsync(0);

    expect(tab.step(-1).y).toBe(10);
    await expect(moved).resolves.toMatchObject({ ok: true });
  });

  it("takes no answer that comes after the page kept the finger", async () => {
    const tab = await denseEmbedTab();
    const ways = holdWays(tab.harness);
    await tab.send("touchStart", [at(260)], 0);
    tab.report("landed", LANDED_AT);
    tab.report("fingerKept", LANDED_AT);

    ways.release();
    await vi.advanceTimersByTimeAsync(0);
    const moved = tab.dispatch("touchMove", [at(220)], 16);
    await vi.advanceTimersByTimeAsync(0);

    expect(tab.step(-1).y).toBe(10);
    await expect(moved).resolves.toMatchObject({ ok: true });
  });
});

/** A tab a phone holds, which draws it 2.5 times as large as it is. */
const PHONE_DENSITY = {
  width: 390,
  height: 844,
  deviceScaleFactor: 2.5,
  scale: 2.5,
  boxScale: 2.5,
};

describe("a drag in a page embedded from another site, under the phone's density", () => {
  async function denseTab() {
    const harness = new TouchSceneHarness(twoOopifScenes());
    await harness.ready();
    await harness.session.setViewportDensityOverride(PHONE_DENSITY);
    const step = async (
      type: TouchCommand["type"],
      x: number,
      y: number,
      timestamp: number | null,
    ): Promise<void> => {
      const points = type === "touchEnd" ? [] : [{ id: 1, x, y }];
      await expect(
        harness.session.dispatch(ROOT_TARGET, {
          ...touchCommand(type, points),
          timestamp,
        }),
      ).resolves.toMatchObject({ ok: true });
    };
    /** The embedded page's script says that Chromium scrolls it. */
    const reportScroll = (sessionId: string | undefined): void => {
      for (const payload of ["landed", "taken", "scroll"])
        harness.webContents.debugger.emitMessage(
          "Runtime.bindingCalled",
          { name: "traycerEmbedScrollReport", payload },
          sessionId,
        );
    };
    const embedSession = () => harness.sessionByFrameId.get("oopif-a");
    /** Where the last step sent put its finger. */
    const sentPoint = () => harness.touchCommands().at(-1)?.params;
    const commands = () => harness.webContents.debugger.commands;
    return { harness, step, reportScroll, embedSession, sentPoint, commands };
  }

  // In the embedded page, which starts at (30, 210) and is zoomed with the tab.
  it.each([
    {
      zoom: 1,
      down: { x: 70, y: 50 },
      held: { x: 70, y: 30 },
      told: { x: 90, y: 10 },
    },
    {
      zoom: 1.25,
      down: { x: 56, y: 40 },
      held: { x: 56, y: 24 },
      told: { x: 72, y: 8 },
    },
  ])(
    "is sent with its way divided by the whole density once the embedded page reports the scroll, at zoom $zoom",
    async ({ zoom, down, held, told }) => {
      const tab = await denseTab();
      vi.spyOn(tab.harness.webContents, "getZoomFactor").mockReturnValue(zoom);
      await tab.step("touchStart", 100, 260, null);
      expect(tab.sentPoint()).toMatchObject({ touchPoints: [down] });
      await tab.step("touchMove", 100, 240, null);
      expect(tab.commands()).toContainEqual(
        expect.objectContaining({
          method: "Runtime.addBinding",
          sessionId: tab.embedSession(),
        }),
      );
      expect(tab.sentPoint()).toMatchObject({
        touchPoints: [held],
      });

      tab.reportScroll(tab.embedSession());
      await tab.step("touchMove", 150, 190, null);

      // 50 further each way in the tab, divided by the density alone.
      expect(tab.sentPoint()).toMatchObject({
        touchPoints: [told],
      });
    },
  );

  /** A second finger lands after the first moved, the page having told `reported`. */
  async function secondFinger(
    firstAt: { readonly x: number; readonly y: number },
    reported: readonly string[],
  ) {
    const tab = await denseTab();
    const first = { id: 1, ...firstAt };
    const moved = { id: 1, x: 100, y: firstAt.y - 70 };
    const second = { id: 2, x: 150, y: firstAt.y };
    const send = async (
      type: TouchCommand["type"],
      points: ReadonlyArray<typeof first>,
    ) =>
      expect(
        tab.harness.session.dispatch(ROOT_TARGET, touchCommand(type, points)),
      ).resolves.toMatchObject({ ok: true });
    await send("touchStart", [first]);
    for (const payload of reported)
      tab.harness.webContents.debugger.emitMessage(
        "Runtime.bindingCalled",
        { name: "traycerEmbedScrollReport", payload },
        tab.embedSession(),
      );
    await send("touchMove", [moved]);
    const before = tab.harness.touchCommands().length;

    await send("touchStart", [moved, second]);

    return tab.harness
      .touchCommands()
      .slice(before)
      .map(({ params }) => ({
        type: params["type"],
        touchPoints: params["touchPoints"],
      }))
      // Without the lift that only sets Chromium's finger count right.
      .filter(({ type }) => type !== "touchEnd");
  }

  // In the embedded page, which starts at (30, 210).
  const HELD = { id: 0, x: 70, y: -20 };
  const JOINING = { id: 1, x: 120, y: 50 };

  it.each([
    { when: "scrolls", reported: ["landed", "taken", "scroll"] },
    { when: "took the first", reported: ["landed", "taken"] },
  ])(
    "lands both fingers anew, at their true places, once Chromium $when",
    async ({ reported }) => {
      await expect(secondFinger({ x: 100, y: 260 }, reported)).resolves.toEqual(
        [
          { type: "touchCancel", touchPoints: [] },
          { type: "touchStart", touchPoints: [HELD] },
          { type: "touchStart", touchPoints: [HELD, JOINING] },
        ],
      );
    },
  );

  it("sends a second finger as one step while the embedded page has the first", async () => {
    await expect(secondFinger({ x: 100, y: 260 }, ["landed"])).resolves.toEqual(
      [{ type: "touchStart", touchPoints: [HELD, JOINING] }],
    );
  });

  it("sends a second finger in the tab's own page as one step, whatever the embedded page reports", async () => {
    const steps = await secondFinger({ x: 100, y: 600 }, [
      "landed",
      "taken",
      "scroll",
    ]);

    expect(steps.map(({ type }) => type)).toEqual(["touchStart"]);
  });

  it("zooms the tab for a pinch once the embedded page lets both fingers go, and cancels in its process", async () => {
    const tab = await denseTab();
    const { session, webContents } = tab.harness;
    const answer = webContents.debugger.sendCommand;
    webContents.debugger.sendCommand = async (method, params, sessionId) => {
      const sent = await answer(method, params, sessionId);
      if (method === "Page.createIsolatedWorld")
        return { executionContextId: 1 };
      return String(params["expression"]).includes("?.pinchPolicy(")
        ? {
            result: {
              value: { allowed: true, isKept: false, minScale: 1, maxScale: 5 },
            },
          }
        : sent;
    };
    await session.setTouchEmulation(true);
    const pinch = (type: TouchCommand["type"], half: number) =>
      session.dispatch(
        ROOT_TARGET,
        touchCommand(type, [
          { id: 1, x: 150 - half, y: 300 },
          { id: 2, x: 150 + half, y: 300 },
        ]),
      );
    const cancels = () =>
      tab.harness
        .touchCommands()
        .filter(({ params }) => params["type"] === "touchCancel")
        .map(({ sessionId }) => sessionId);
    await session.dispatch(
      ROOT_TARGET,
      touchCommand("touchStart", [{ id: 1, x: 110, y: 300 }]),
    );
    await pinch("touchStart", 40);
    await pinch("touchMove", 60);
    expect(cancels()).toEqual([]);

    for (const payload of ["landed", "joined", "taken"])
      webContents.debugger.emitMessage(
        "Runtime.bindingCalled",
        {
          name: "traycerEmbedScrollReport",
          payload: `${payload} 500000 500000`,
        },
        tab.embedSession(),
      );
    await pinch("touchMove", 80);

    expect(cancels()).toEqual([tab.embedSession()]);
  });

  /** Another process's page over all of the first embedded one. */
  const nestedScenes = (): readonly DocumentScene[] => {
    const all = { left: 0, top: 0, width: 260, height: 200 };
    return [
      ...twoOopifScenes().map((document) =>
        document.frameId === "oopif-a"
          ? {
              ...document,
              nodes: [
                {
                  kind: "iframe" as const,
                  backendNodeId: 30,
                  frameId: "inner",
                  borderBox: all,
                  inset: 0,
                },
              ],
            }
          : document,
      ),
      {
        frameId: "inner",
        parentFrameId: "oopif-a",
        outOfProcess: true,
        scrollX: 0,
        scrollY: 0,
        scale: 1,
        nodes: [{ kind: "element", backendNodeId: 301, rect: all }],
      },
    ];
  };

  it.each([
    {
      what: "once on an embedded page inside another, under the density",
      scenes: nestedScenes(),
      isDense: true,
      frameId: "inner",
      place: { x: 56, y: 40 },
    },
    {
      what: "not at all without a density override",
      scenes: twoOopifScenes(),
      isDense: false,
      frameId: "oopif-a",
      place: { x: 70, y: 50 },
    },
  ])(
    "divides a finger's place by the tab's zoom $what",
    async ({ scenes, isDense, frameId, place }) => {
      const harness = new TouchSceneHarness(scenes);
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

      await harness.session.dispatch(
        ROOT_TARGET,
        touchCommand("touchStart", [{ id: 1, x: 100, y: 260 }]),
      );

      expect(harness.touchCommands().at(-1)).toMatchObject({
        sessionId: harness.sessionByFrameId.get(frameId),
        params: { touchPoints: [place] },
      });
    },
  );

  it("gives the embedded page its script again when its frame comes back", async () => {
    const tab = await denseTab();
    const { harness } = tab;
    const given = () =>
      tab
        .commands()
        .filter(
          ({ method, params }) =>
            method === "Page.addScriptToEvaluateOnNewDocument" &&
            params["worldName"] === "traycerEmbedScroll",
        )
        .map(({ sessionId }) => sessionId);
    await tab.step("touchStart", 100, 260, null);
    await tab.step("touchEnd", 0, 0, null);
    const first = tab.embedSession();
    const frame = harness.documents.get("oopif-a");
    if (frame === undefined) throw new Error("expected the embedded page");

    harness.detachFrame("oopif-a");
    harness.documents.set("oopif-a", frame);
    await tab.step("touchStart", 100, 260, null);

    expect(tab.embedSession()).not.toBe(first);
    expect(given()).toEqual([first, tab.embedSession()]);
  });

  it("is sent as it is, with its time, after a report that names no page", async () => {
    const tab = await denseTab();
    await tab.step("touchStart", 100, 260, 5);

    tab.reportScroll(undefined);
    await tab.step("touchMove", 150, 190, 5.01);

    expect(tab.sentPoint()).toMatchObject({
      touchPoints: [{ x: 120, y: -20 }],
      timestamp: 5.01,
    });
  });

  describe("when an embedded page scrolls around another embedded in it", () => {
    const DENSITY = 2.7313;
    const DRAWN_CONTEXT = 88;

    afterEach(() => {
      vi.useRealTimers();
    });

    async function nestedDenseTab(isPaired: boolean) {
      const harness = new TouchSceneHarness(nestedScenes());
      await harness.ready();
      await harness.session.setViewportDensityOverride({
        width: 390,
        height: 844,
        deviceScaleFactor: DENSITY,
        scale: DENSITY,
        boxScale: DENSITY,
      });
      const outer = () => harness.sessionByFrameId.get("oopif-a");
      const inner = () => harness.sessionByFrameId.get("inner");
      const report = (
        sessionId: string | undefined,
        payloads: readonly string[],
      ): void => {
        for (const payload of payloads)
          harness.webContents.debugger.emitMessage(
            "Runtime.bindingCalled",
            { name: "traycerEmbedScrollReport", payload },
            sessionId,
          );
      };
      const sendAt = (
        type: TouchCommand["type"],
        points: TouchCommand["touchPoints"],
        seconds: number | null,
      ) => {
        const command = { ...touchCommand(type, points), timestamp: seconds };
        harness.session.touchArrived(command, isPaired);
        return harness.session.dispatch(ROOT_TARGET, command);
      };
      const send = (
        type: TouchCommand["type"],
        points: TouchCommand["touchPoints"],
      ) => sendAt(type, points, null);
      const innerCommands = () =>
        harness
          .touchCommands()
          .filter(({ sessionId }) => sessionId === inner())
          .map(({ params }) => ({
            type: params["type"],
            touchPoints: params["touchPoints"],
            timestamp: params["timestamp"],
          }))
          .filter(
            ({ type, touchPoints }) =>
              type !== "touchEnd" ||
              !Array.isArray(touchPoints) ||
              !touchPoints.some(
                (pt: { readonly id: number }) => pt.id === UNUSED_TOUCH_ID,
              ),
          );
      const innerTouches = () =>
        innerCommands().map(({ type, touchPoints }) => ({
          type,
          touchPoints,
        }));
      return {
        harness,
        outer,
        inner,
        report,
        send,
        sendAt,
        innerCommands,
        innerTouches,
      };
    }

    it("divides the way from the last place told truly, lands two fingers and the next gesture truly, and puts the origin back on a refused step", async () => {
      const tab = await nestedDenseTab(false);
      await expect(
        tab.send("touchStart", [{ id: 1, x: 100, y: 300 }]),
      ).resolves.toMatchObject({ ok: true });
      await expect(
        tab.send("touchMove", [{ id: 1, x: 110, y: 280 }]),
      ).resolves.toMatchObject({ ok: true });

      // A refused move must not move the origin from (110, 280).
      const { debugger: dbg } = tab.harness.webContents;
      const answer = dbg.sendCommand;
      let refuseNext = true;
      dbg.sendCommand = async (method, params, sessionId) => {
        if (
          refuseNext &&
          method === "Input.dispatchTouchEvent" &&
          params["type"] === "touchMove"
        ) {
          refuseNext = false;
          throw new Error("Refused.");
        }
        return answer(method, params, sessionId);
      };
      await expect(
        tab.send("touchMove", [{ id: 1, x: 150, y: 240 }]),
      ).resolves.toMatchObject({ ok: false });

      tab.report(tab.inner(), ["landed 1000 500", "taken 1000 500"]);
      tab.report(tab.outer(), ["scroll"]);
      const moved = { id: 1, x: 110 + 10 * DENSITY, y: 280 - 20 * DENSITY };
      await expect(tab.send("touchMove", [moved])).resolves.toMatchObject({
        ok: true,
      });
      expect(tab.innerTouches().at(-1)).toEqual({
        type: "touchMove",
        touchPoints: [
          {
            id: 0,
            x: expect.closeTo(90, 9),
            y: expect.closeTo(50, 9),
          },
        ],
      });

      const beforeSecond = tab.innerTouches().length;
      const second = { id: 2, x: 180, y: 260 };
      await expect(
        tab.send("touchStart", [moved, second]),
      ).resolves.toMatchObject({ ok: true });
      const trueMoved = {
        id: 0,
        x: expect.closeTo(80 + 10 * DENSITY, 9),
        y: expect.closeTo(70 - 20 * DENSITY, 9),
      };
      expect(tab.innerTouches().slice(beforeSecond)).toEqual([
        { type: "touchCancel", touchPoints: [] },
        { type: "touchStart", touchPoints: [trueMoved] },
        {
          type: "touchStart",
          touchPoints: [trueMoved, { id: 1, x: 150, y: 50 }],
        },
      ]);

      await expect(tab.send("touchEnd", [])).resolves.toMatchObject({
        ok: true,
      });
      await expect(
        tab.send("touchStart", [{ id: 1, x: 160, y: 270 }]),
      ).resolves.toMatchObject({ ok: true });
      await expect(
        tab.send("touchMove", [{ id: 1, x: 170, y: 280 }]),
      ).resolves.toMatchObject({ ok: true });
      expect(tab.innerTouches().slice(-2)).toEqual([
        {
          type: "touchStart",
          touchPoints: [expect.objectContaining({ x: 130, y: 60 })],
        },
        {
          type: "touchMove",
          touchPoints: [expect.objectContaining({ x: 140, y: 70 })],
        },
      ]);
    });

    it.each([
      {
        when: "the page around scrolls",
        outerScrolled: true,
        expectedTypes: ["touchCancel", "touchStart", "touchStart"],
      },
      {
        when: "no page around scrolls",
        outerScrolled: false,
        expectedTypes: ["touchStart"],
      },
    ])(
      "for a paired second finger while $when, sends $expectedTypes at true places",
      async ({ outerScrolled, expectedTypes }) => {
        const tab = await nestedDenseTab(true);
        await expect(
          tab.sendAt("touchStart", [{ id: 1, x: 100, y: 300 }], 1),
        ).resolves.toMatchObject({ ok: true });
        tab.report(tab.inner(), ["landed 1000 500", "taken 1000 500"]);
        if (outerScrolled) tab.report(tab.outer(), ["scroll"]);

        const moved = { id: 1, x: 100 + 10 * DENSITY, y: 300 - 20 * DENSITY };
        await expect(
          tab.sendAt("touchMove", [moved], 1.016),
        ).resolves.toMatchObject({ ok: true });

        const beforeSecond = tab.innerTouches().length;
        const second = { id: 2, x: 180, y: 260 };
        await expect(
          tab.sendAt("touchStart", [moved, second], 1.032),
        ).resolves.toMatchObject({ ok: true });

        const steps = tab.innerTouches().slice(beforeSecond);
        expect(steps.map(({ type }) => type)).toEqual(expectedTypes);
        expect(steps.at(-1)).toEqual({
          type: "touchStart",
          touchPoints: [
            {
              id: 0,
              x: expect.closeTo(70 + 10 * DENSITY, 9),
              y: expect.closeTo(90 - 20 * DENSITY, 9),
            },
            { id: 1, x: 150, y: 50 },
          ],
        });
      },
    );

    it("sends two fingers on the inner page undivided with true times while a page around scrolls, and continues smoothly from the true place after one lifts", async () => {
      const tab = await nestedDenseTab(false);
      const first = { id: 1, x: 100, y: 300 };
      const second = { id: 2, x: 180, y: 300 };
      await expect(tab.sendAt("touchStart", [first], 1)).resolves.toMatchObject(
        { ok: true },
      );
      await expect(
        tab.sendAt("touchStart", [first, second], 1.016),
      ).resolves.toMatchObject({ ok: true });
      tab.report(tab.inner(), [
        "landed 1000 500",
        "joined 1000 516",
        "taken 1000 500",
      ]);
      tab.report(tab.outer(), ["scroll"]);

      const beforePairMoves = tab.innerCommands().length;
      const firstMoved1 = { id: 1, x: 110, y: 280 };
      const secondMoved1 = { id: 2, x: 190, y: 280 };
      const firstMoved2 = { id: 1, x: 120, y: 260 };
      const secondMoved2 = { id: 2, x: 200, y: 260 };
      await expect(
        tab.sendAt("touchMove", [firstMoved1, secondMoved1], 1.032),
      ).resolves.toMatchObject({ ok: true });
      await expect(
        tab.sendAt("touchMove", [firstMoved2, secondMoved2], 1.048),
      ).resolves.toMatchObject({ ok: true });

      expect(tab.innerCommands().slice(beforePairMoves)).toEqual([
        {
          type: "touchMove",
          touchPoints: [
            { id: 0, x: 80, y: 70 },
            { id: 1, x: 160, y: 70 },
          ],
          timestamp: 1.032,
        },
        {
          type: "touchMove",
          touchPoints: [
            { id: 0, x: 90, y: 50 },
            { id: 1, x: 170, y: 50 },
          ],
          timestamp: 1.048,
        },
      ]);

      await expect(
        tab.sendAt("touchEnd", [secondMoved2], 1.064),
      ).resolves.toMatchObject({ ok: true });

      const afterLift = {
        id: 1,
        x: 120 + 10 * DENSITY,
        y: 260 - 20 * DENSITY,
      };
      await expect(
        tab.sendAt("touchMove", [afterLift], 1.08),
      ).resolves.toMatchObject({ ok: true });

      expect(tab.innerCommands().at(-1)).toEqual({
        type: "touchMove",
        touchPoints: [
          {
            id: 0,
            x: expect.closeTo(100, 9),
            y: expect.closeTo(30, 9),
          },
        ],
        timestamp: expect.closeTo(1.064 + 0.016 / Math.sqrt(DENSITY), 9),
      });
    });

    it.each([
      {
        when: "a page around has reported its scroll",
        outerScrolled: true,
        sentBeforeDraw: 0,
      },
      {
        when: "no page around has reported a scroll",
        outerScrolled: false,
        sentBeforeDraw: 1,
      },
    ])(
      "with 10 ms frames, sends $sentBeforeDraw second move before the next draw when $when",
      async ({ outerScrolled, sentBeforeDraw }) => {
        const tab = await nestedDenseTab(false);
        const quick = { result: { type: "number", value: 10 } };
        let drawAround = (): Promise<unknown> => Promise.resolve(quick);
        const { debugger: dbg } = tab.harness.webContents;
        const answer = dbg.sendCommand;
        dbg.sendCommand = async (method, params, sessionId) => {
          const sent = await answer(method, params, sessionId);
          if (
            method === "Page.createIsolatedWorld" &&
            params["worldName"] === "traycerTouchDrawn"
          )
            return { executionContextId: DRAWN_CONTEXT };
          if (
            method === "Runtime.evaluate" &&
            params["contextId"] === DRAWN_CONTEXT
          )
            return drawAround();
          return sent;
        };

        await expect(
          tab.sendAt("touchStart", [{ id: 1, x: 100, y: 300 }], 1),
        ).resolves.toMatchObject({ ok: true });
        await new Promise<void>((resolve) => setImmediate(resolve));
        tab.report(tab.inner(), ["landed 1000 500", "taken 1000 500"]);
        if (outerScrolled) tab.report(tab.outer(), ["scroll"]);

        await expect(
          tab.sendAt("touchMove", [{ id: 1, x: 100, y: 290 }], 1.016),
        ).resolves.toMatchObject({ ok: true });
        const beforeSecond = tab.innerTouches().length;
        const frame = Promise.withResolvers<unknown>();
        drawAround = () => frame.promise;
        vi.useFakeTimers();

        const secondMove = tab.sendAt(
          "touchMove",
          [{ id: 1, x: 100, y: 280 }],
          1.032,
        );
        await vi.advanceTimersByTimeAsync(20);

        expect(tab.innerTouches().slice(beforeSecond)).toHaveLength(
          sentBeforeDraw,
        );
        frame.resolve(quick);
        await expect(secondMove).resolves.toMatchObject({ ok: true });
        expect(tab.innerTouches().slice(beforeSecond)).toHaveLength(1);
      },
    );

    describe("when a held step of a flick goes before the one ahead of it is answered", () => {
      /** Both have gone out. The host waits with the other six steps. */
      async function heldFlick(
        around: <T>(send: () => Promise<T>) => Promise<T>,
      ) {
        const tab = await nestedDenseTab(false);
        const ways = Promise.withResolvers<void>();
        const boxes = Promise.withResolvers<void>();
        const aheadAnswer = Promise.withResolvers<void>();
        const heldAnswer = Promise.withResolvers<void>();
        const answers = [aheadAnswer, heldAnswer];
        let holdsBoxes = false;
        const { debugger: dbg } = tab.harness.webContents;
        const answer = dbg.sendCommand;
        dbg.sendCommand = async (method, params, sessionId) => {
          const sent = await answer(method, params, sessionId);
          if (params["serializationOptions"] !== undefined) await ways.promise;
          if (method === "DOM.getBoxModel" && holdsBoxes) await boxes.promise;
          if (params["type"] === "touchMove") await answers.shift()?.promise;
          return sent;
        };
        const moveCount = () =>
          tab.innerCommands().filter(({ type }) => type === "touchMove").length;
        const move = (index: number) =>
          tab.harness.session.dispatchAround(
            ROOT_TARGET,
            {
              ...touchCommand("touchMove", [
                { id: 1, x: 100, y: 300 - 25 * index },
              ]),
              timestamp: 1 + 0.016 * index,
            },
            tab.harness.session.inputResetCount(),
            (send) => around(() => send(1)),
            () => null,
          );
        await tab.sendAt("touchStart", [{ id: 1, x: 100, y: 300 }], 1);
        tab.report(tab.inner(), ["landed 1000 500"]);
        const first = move(1);
        await flushTurn();
        expect(moveCount()).toBe(1);
        ways.resolve();
        await flushTurn();
        return {
          tab,
          aheadAnswer,
          heldAnswer,
          moveCount,
          first,
          flick: first.then((outcome) =>
            Promise.all([outcome, ...[2, 3, 4, 5, 6, 7].map(move)]),
          ),
          holdBoxes: () => {
            holdsBoxes = true;
            return boxes.resolve;
          },
          scrollAround: () => {
            tab.report(tab.inner(), ["taken 1000 500"]);
            tab.report(tab.outer(), ["scroll"]);
          },
        };
      }

      const flushTurn = (): Promise<void> =>
        new Promise((resolve) => setImmediate(resolve));

      it("sends all steps, though the page around scrolls before the held one is answered", async () => {
        const drag = await heldFlick((send) => send());
        expect(drag.moveCount()).toBe(2);

        drag.aheadAnswer.resolve();
        await flushTurn();
        drag.scrollAround();
        drag.heldAnswer.resolve();

        for (const outcome of await drag.flick)
          expect(outcome).toMatchObject({ ok: true });
        expect(drag.moveCount()).toBe(8);
      });

      it("looks up no later step on a page around that scrolls before the held one is answered", async () => {
        const drag = await heldFlick((send) => send());
        const releaseBoxes = drag.holdBoxes();
        drag.aheadAnswer.resolve();
        await flushTurn();
        drag.scrollAround();
        releaseBoxes();
        await flushTurn();
        expect(drag.moveCount()).toBe(2);

        drag.heldAnswer.resolve();
        for (const outcome of await drag.flick)
          expect(outcome).toMatchObject({ ok: true });
        expect(drag.moveCount()).toBe(8);
      });

      it("answers the host only once the held step has gone out", async () => {
        const turn = Promise.withResolvers<void>();
        let sends = 0;
        const drag = await heldFlick(async (send) => {
          sends += 1;
          if (sends === 2) await turn.promise;
          return send();
        });
        let isAnswered = false;
        void drag.first.then(() => {
          isAnswered = true;
        });

        drag.aheadAnswer.resolve();
        await flushTurn();
        expect(drag.moveCount()).toBe(1);
        expect(isAnswered).toBe(false);

        turn.resolve();
        await flushTurn();
        expect(isAnswered).toBe(true);
        drag.heldAnswer.resolve();
        await drag.flick;
      });
    });
  });

  it("leaves a later drag in the tab's own page as it is, whatever the embedded page reports", async () => {
    const tab = await denseTab();
    await tab.step("touchStart", 100, 260, null);
    await tab.step("touchEnd", 0, 0, null);
    await tab.step("touchStart", 100, 600, 5);

    tab.reportScroll(tab.embedSession());
    await tab.step("touchMove", 150, 530, 5.01);

    // The density's place, in the tab's own page.
    expect(tab.sentPoint()).toMatchObject({
      touchPoints: [{ x: 375, y: 1325 }],
      timestamp: 5.01,
    });
  });

  describe("while a page around the embedded one is scrolled", () => {
    /** The context of the world the pages around are asked in. */
    const DRAWN_CONTEXT = 77;
    const drawnIn = (ms: number) => ({
      result: { type: "number", value: ms },
    });
    const BUSY_FRAME = drawnIn(40);
    const flushTurn = (): Promise<void> =>
      new Promise((resolve) => setImmediate(resolve));

    afterEach(() => {
      vi.useRealTimers();
    });

    const drawnWorlds = (
      harness: TouchSceneHarness,
      fromIndex: number,
    ): readonly RecordedCommand[] =>
      harness.webContents.debugger.commands
        .slice(fromIndex)
        .filter(
          ({ method, params }) =>
            method === "Page.createIsolatedWorld" &&
            params["worldName"] === "traycerTouchDrawn",
        );

    /** Puts the first embedded page's element `top` down the tab's page. */
    const moveEmbed = (harness: TouchSceneHarness, top: number): void => {
      const root = harness.documents.get("root");
      if (root === undefined) throw new Error("expected the tab's page");
      harness.documents.set("root", {
        ...root,
        nodes: root.nodes.map((node) =>
          node.kind === "iframe" && node.backendNodeId === 20
            ? { ...node, borderBox: { ...node.borderBox, top } }
            : node,
        ),
      });
    };

    interface AroundControl {
      world: () => Promise<unknown>;
      draw: () => Promise<unknown>;
      moveAnswer: () => Promise<unknown>;
      boxAnswer: () => Promise<unknown>;
    }

    /**
     * A finger down at `downY`, on an embedded page above 420. `around` says how
     * the pages around it, and Chromium for a move, answer.
     */
    async function fingerDownAt(
      scenes: readonly DocumentScene[],
      downY: number,
    ) {
      const harness = new TouchSceneHarness(scenes);
      await harness.ready();
      const around: AroundControl = {
        world: (): Promise<unknown> =>
          Promise.resolve({ executionContextId: DRAWN_CONTEXT }),
        draw: (): Promise<unknown> => Promise.resolve(BUSY_FRAME),
        moveAnswer: (): Promise<unknown> => Promise.resolve(),
        boxAnswer: (): Promise<unknown> => Promise.resolve(),
      };
      const answer = harness.webContents.debugger.sendCommand;
      harness.webContents.debugger.sendCommand = async (
        method,
        params,
        sessionId,
      ) => {
        const sent = await answer(method, params, sessionId);
        if (
          method === "Page.createIsolatedWorld" &&
          params["worldName"] === "traycerTouchDrawn"
        )
          return around.world();
        if (
          method === "Runtime.evaluate" &&
          params["contextId"] === DRAWN_CONTEXT
        )
          return around.draw();
        if (
          method === "Input.dispatchTouchEvent" &&
          params["type"] === "touchMove"
        )
          await around.moveAnswer();
        if (method === "DOM.getBoxModel") await around.boxAnswer();
        return sent;
      };
      const step = (type: TouchCommand["type"], y: number) =>
        harness.session.dispatch(
          ROOT_TARGET,
          touchCommand(type, type === "touchEnd" ? [] : [{ id: 1, x: 100, y }]),
        );
      /** A step of the one finger that the phone timed. */
      const stepAt = (type: TouchCommand["type"], y: number, seconds: number) =>
        harness.session.dispatch(ROOT_TARGET, {
          ...touchCommand(type, [{ id: 1, x: 100, y }]),
          timestamp: seconds,
        });
      const questions = () =>
        harness.webContents.debugger.commands.filter(
          ({ method, params }) =>
            method === "Runtime.evaluate" &&
            params["contextId"] === DRAWN_CONTEXT,
        );
      const boxReads = () =>
        harness.webContents.debugger.commands.filter(
          ({ method }) => method === "DOM.getBoxModel",
        );
      /** Where each step sent so far put the finger. */
      const places = () =>
        harness.touchCommands().map(({ params }) => params["touchPoints"]);
      const report = (frameId: string, payloads: readonly string[]): void => {
        for (const payload of payloads)
          harness.webContents.debugger.emitMessage(
            "Runtime.bindingCalled",
            { name: "traycerEmbedScrollReport", payload },
            harness.sessionByFrameId.get(frameId),
          );
      };
      await step("touchStart", downY);
      await flushTurn();
      return {
        harness,
        around,
        step,
        stepAt,
        questions,
        boxReads,
        places,
        report,
      };
    }

    it.each([
      {
        report: "10 ms",
        firstAnswer: drawnIn(10),
        beforeDraw: [42, 34],
        afterDraw: [42, 34],
      },
      {
        report: "40 ms",
        firstAnswer: BUSY_FRAME,
        beforeDraw: [],
        afterDraw: [34],
      },
      {
        report: "20 ms",
        firstAnswer: drawnIn(20),
        beforeDraw: [42, 34],
        afterDraw: [42, 34],
      },
      {
        report: "21 ms",
        firstAnswer: drawnIn(21),
        beforeDraw: [],
        afterDraw: [34],
      },
      {
        report: "no number",
        firstAnswer: {},
        beforeDraw: [42, 34],
        afterDraw: [42, 34],
      },
    ])(
      "after a landing frame answer of $report, sends $beforeDraw before the next draw and $afterDraw in all",
      async ({ firstAnswer, beforeDraw, afterDraw }) => {
        const tab = await fingerDownAt(twoOopifScenes(), 260);
        await tab.step("touchEnd", 260);
        tab.around.draw = () => Promise.resolve(firstAnswer);
        await tab.stepAt("touchStart", 260, 1);
        await flushTurn();
        tab.harness.session.notifyTouchScrollStarted();
        const sent = tab.places().length;
        const frame = Promise.withResolvers<unknown>();
        tab.around.draw = () => frame.promise;
        vi.useFakeTimers();

        const moves = [16, 32].map((ms) =>
          tab.stepAt("touchMove", 260 - ms / 2, 1 + ms / 1000),
        );
        await vi.advanceTimersByTimeAsync(20);

        expect(tab.places().slice(sent)).toEqual(
          beforeDraw.map((y) => [{ id: 0, x: 70, y }]),
        );
        frame.resolve(BUSY_FRAME);
        for (const outcome of await Promise.all(moves))
          expect(outcome).toMatchObject({ ok: true });
        expect(tab.places().slice(sent)).toEqual(
          afterDraw.map((y) => [{ id: 0, x: 70, y }]),
        );
      },
    );

    it("stops waiting within a gesture once the page around speeds up from 40 ms to 10 ms", async () => {
      const tab = await fingerDownAt(twoOopifScenes(), 260);
      await tab.step("touchEnd", 260);
      tab.around.draw = () => Promise.resolve(BUSY_FRAME);
      await tab.stepAt("touchStart", 260, 1);
      await flushTurn();
      tab.harness.session.notifyTouchScrollStarted();
      const afterLanding = tab.places().length;
      const turningQuick = Promise.withResolvers<unknown>();
      tab.around.draw = () => turningQuick.promise;
      vi.useFakeTimers();

      const waitingMove = tab.stepAt("touchMove", 252, 1.016);
      await vi.advanceTimersByTimeAsync(20);
      expect(tab.places()).toHaveLength(afterLanding);

      turningQuick.resolve(drawnIn(10));
      await expect(waitingMove).resolves.toMatchObject({ ok: true });
      expect(tab.places()).toHaveLength(afterLanding + 1);

      const laterFrame = Promise.withResolvers<unknown>();
      tab.around.draw = () => laterFrame.promise;
      const quickMoves = [16, 32].map((ms) =>
        tab.stepAt("touchMove", 252 - ms / 2, 1.016 + ms / 1000),
      );
      await vi.advanceTimersByTimeAsync(0);

      expect(tab.places().slice(afterLanding + 1)).toEqual([
        [{ id: 0, x: 70, y: 34 }],
        [{ id: 0, x: 70, y: 26 }],
      ]);
      laterFrame.resolve(drawnIn(10));
      for (const outcome of await Promise.all(quickMoves))
        expect(outcome).toMatchObject({ ok: true });
    });

    it("waits once an answer is 41 ms late, and stops waiting when 10 ms arrives", async () => {
      const tab = await fingerDownAt(twoOopifScenes(), 260);
      await tab.step("touchEnd", 260);
      const lateLanding = Promise.withResolvers<unknown>();
      tab.around.draw = () => lateLanding.promise;
      vi.useFakeTimers();
      await tab.stepAt("touchStart", 260, 1);
      tab.harness.session.notifyTouchScrollStarted();
      const afterLanding = tab.places().length;

      await vi.advanceTimersByTimeAsync(40);
      await expect(tab.stepAt("touchMove", 256, 1.04)).resolves.toMatchObject({
        ok: true,
      });
      expect(tab.places()).toHaveLength(afterLanding + 1);

      await vi.advanceTimersByTimeAsync(1);
      const lateMoves = [
        tab.stepAt("touchMove", 248, 1.056),
        tab.stepAt("touchMove", 240, 1.072),
      ];
      await vi.advanceTimersByTimeAsync(10);
      expect(tab.places()).toHaveLength(afterLanding + 1);

      const nextFrame = Promise.withResolvers<unknown>();
      tab.around.draw = () => nextFrame.promise;
      lateLanding.resolve(drawnIn(10));
      for (const outcome of await Promise.all(lateMoves))
        expect(outcome).toMatchObject({ ok: true });
      expect(tab.places().slice(afterLanding + 1)).toEqual([
        [{ id: 0, x: 70, y: 30 }],
      ]);

      const quickMoves = [
        tab.stepAt("touchMove", 235, 1.088),
        tab.stepAt("touchMove", 230, 1.104),
      ];
      await vi.advanceTimersByTimeAsync(0);
      expect(tab.places().slice(afterLanding + 2)).toEqual([
        [{ id: 0, x: 70, y: 25 }],
        [{ id: 0, x: 70, y: 20 }],
      ]);
      nextFrame.resolve(drawnIn(10));
      for (const outcome of await Promise.all(quickMoves))
        expect(outcome).toMatchObject({ ok: true });
    });

    it("starts a new gesture without waiting even after a busy one", async () => {
      const tab = await fingerDownAt(twoOopifScenes(), 260);
      tab.harness.session.notifyTouchScrollStarted();
      const busyFrame = Promise.withResolvers<unknown>();
      tab.around.draw = () => busyFrame.promise;
      const beforeBusy = tab.places().length;
      vi.useFakeTimers();
      const slowMove = tab.step("touchMove", 250);
      await vi.advanceTimersByTimeAsync(20);
      expect(tab.places()).toHaveLength(beforeBusy);
      busyFrame.resolve(BUSY_FRAME);
      await expect(slowMove).resolves.toMatchObject({ ok: true });
      vi.useRealTimers();

      await tab.step("touchEnd", 250);
      const nextGestureFrame = Promise.withResolvers<unknown>();
      tab.around.draw = () => nextGestureFrame.promise;
      vi.useFakeTimers();
      await tab.stepAt("touchStart", 260, 2);
      tab.harness.session.notifyTouchScrollStarted();
      const sent = tab.places().length;

      const freshMoves = [16, 32].map((ms) =>
        tab.stepAt("touchMove", 260 - ms / 2, 2 + ms / 1000),
      );
      await vi.advanceTimersByTimeAsync(0);

      // The second step is just past the slop, so its place ahead is its own.
      expect(tab.places().slice(sent)).toEqual([
        [{ id: 0, x: 70, y: 42 }],
        [{ id: 0, x: 70, y: 34 }],
        [{ id: 0, x: 70, y: 34 }],
      ]);
      nextGestureFrame.resolve(BUSY_FRAME);
      for (const outcome of await Promise.all(freshMoves))
        expect(outcome).toMatchObject({ ok: true });
    });

    it("reads no place and sends no touch before a busy tab page has drawn, and then goes to the place of then", async () => {
      const tab = await fingerDownAt(twoOopifScenes(), 260);
      tab.harness.session.notifyTouchScrollStarted();
      const frame = Promise.withResolvers<unknown>();
      tab.around.draw = () => frame.promise;
      const askedBefore = tab.questions().length;
      const boxReads = tab.boxReads().length;
      const places = tab.places();
      vi.useFakeTimers();

      const move = tab.step("touchMove", 250);
      await vi.advanceTimersByTimeAsync(20);

      expect(
        tab
          .questions()
          .slice(askedBefore)
          .map(({ sessionId }) => sessionId),
      ).toEqual([undefined]);
      expect(tab.boxReads()).toHaveLength(boxReads);
      expect(tab.places()).toEqual(places);

      // The scroll shows: the embedded page's element is 50 higher.
      moveEmbed(tab.harness, 150);
      frame.resolve(BUSY_FRAME);
      await expect(move).resolves.toMatchObject({ ok: true });

      expect(tab.places().at(-1)).toEqual([{ id: 0, x: 70, y: 90 }]);
    });

    it.each([
      {
        when: "Chromium took the finger from an embed in an embed",
        scenes: nestedScenes(),
        frameId: "inner",
        reported: ["landed", "taken"],
        askedAtLanding: [null, "oopif-a"],
        askedOnMove: [null, "oopif-a"],
      },
      {
        when: "the embedded page scrolls itself",
        scenes: twoOopifScenes(),
        frameId: "oopif-a",
        reported: ["landed", "taken", "scroll"],
        askedAtLanding: [null],
        askedOnMove: [],
      },
      {
        when: "nothing has scrolled yet",
        scenes: twoOopifScenes(),
        frameId: "oopif-a",
        reported: ["landed"],
        askedAtLanding: [null],
        askedOnMove: [],
      },
    ])(
      "asks $askedAtLanding on landing and $askedOnMove on the move when $when",
      async ({ scenes, frameId, reported, askedAtLanding, askedOnMove }) => {
        const tab = await fingerDownAt(scenes, 260);
        const sessionOf = (asked: string | null) =>
          asked === null ? undefined : tab.harness.sessionByFrameId.get(asked);
        expect(tab.questions().map(({ sessionId }) => sessionId)).toEqual(
          askedAtLanding.map(sessionOf),
        );
        const atLanding = tab.questions().length;
        tab.report(frameId, reported);

        await expect(tab.step("touchMove", 250)).resolves.toMatchObject({
          ok: true,
        });

        expect(
          tab
            .questions()
            .slice(atLanding)
            .map(({ sessionId }) => sessionId),
        ).toEqual(askedOnMove.map(sessionOf));
      },
    );

    it("asks nobody once the app has taken the drag from the page", async () => {
      const tab = await zoomedEmbedTab(new Map([[101, "outer"]]));
      const finger = { id: 1, x: 100, y: 300 };
      await tab.send("touchStart", [finger]);
      await tab.send("touchMove", [{ ...finger, y: 270 }]);
      expect(tab.touches().at(-1)).toMatchObject({ type: "touchCancel" });
      const afterTakeover = tab.harness.webContents.debugger.commands.length;
      // The embedded page hears that cancel as a finger taken from it.
      for (const payload of ["landed", "taken"])
        tab.harness.webContents.debugger.emitMessage(
          "Runtime.bindingCalled",
          { name: "traycerEmbedScrollReport", payload },
          tab.harness.sessionByFrameId.get("oopif-a"),
        );

      await tab.send("touchMove", [{ ...finger, y: 240 }]);

      expect(drawnWorlds(tab.harness, afterTakeover)).toEqual([]);
    });

    it("sends a move to a busy page that draws nothing after 500 ms, and not before", async () => {
      const tab = await fingerDownAt(twoOopifScenes(), 260);
      tab.harness.session.notifyTouchScrollStarted();
      tab.around.draw = () => new Promise(() => {});
      const sent = tab.places().length;
      vi.useFakeTimers();

      const move = tab.step("touchMove", 250);
      await vi.advanceTimersByTimeAsync(499);
      expect(tab.places()).toHaveLength(sent);
      await vi.advanceTimersByTimeAsync(1);

      await expect(move).resolves.toMatchObject({ ok: true });
      expect(tab.places()).toHaveLength(sent + 1);
    });

    it.each([
      {
        page: "refuses the question",
        onNewGesture: false,
        breakPage: (around: AroundControl) => {
          around.draw = () => Promise.reject(new Error("no page"));
        },
      },
      {
        page: "is gone",
        onNewGesture: true,
        breakPage: (around: AroundControl) => {
          around.world = () => Promise.reject(new Error("no page"));
        },
      },
    ])(
      "sends moves at once and stops waiting when the page around $page",
      async ({ onNewGesture, breakPage }) => {
        const tab = await fingerDownAt(twoOopifScenes(), 260);
        if (onNewGesture) {
          await tab.step("touchEnd", 260);
          breakPage(tab.around);
          await tab.step("touchStart", 260);
          await flushTurn();
        } else {
          breakPage(tab.around);
        }
        tab.harness.session.notifyTouchScrollStarted();
        const sent = tab.places().length;
        vi.useFakeTimers();

        await expect(tab.step("touchMove", 250)).resolves.toMatchObject({
          ok: true,
        });
        moveEmbed(tab.harness, 190);
        const nextFrame = Promise.withResolvers<unknown>();
        tab.around.draw = () => nextFrame.promise;
        await expect(tab.step("touchMove", 240)).resolves.toMatchObject({
          ok: true,
        });

        expect(tab.places().slice(sent)).toEqual([
          [{ id: 0, x: 70, y: 40 }],
          [{ id: 0, x: 70, y: 40 }],
        ]);
        nextFrame.resolve(BUSY_FRAME);
      },
    );

    it("sends no script and keeps the page quick when the world has no context id", async () => {
      const tab = await fingerDownAt(twoOopifScenes(), 260);
      await tab.step("touchEnd", 260);
      tab.around.world = () => Promise.resolve({});
      const { commands } = tab.harness.webContents.debugger;
      const before = commands.length;
      await tab.step("touchStart", 260);
      await flushTurn();
      tab.harness.session.notifyTouchScrollStarted();
      const sent = tab.places().length;

      await expect(tab.step("touchMove", 250)).resolves.toMatchObject({
        ok: true,
      });
      moveEmbed(tab.harness, 190);
      await expect(tab.step("touchMove", 240)).resolves.toMatchObject({
        ok: true,
      });

      expect(
        commands
          .slice(before)
          .filter(({ method }) => method === "Runtime.evaluate"),
      ).toEqual([]);
      expect(tab.places().slice(sent)).toEqual([
        [{ id: 0, x: 70, y: 40 }],
        [{ id: 0, x: 70, y: 40 }],
      ]);
    });

    it("sends the lift at once, without asking for a frame", async () => {
      const tab = await fingerDownAt(twoOopifScenes(), 260);
      tab.harness.session.notifyTouchScrollStarted();
      tab.around.draw = () => new Promise(() => {});
      const askedBefore = tab.questions().length;
      const sent = tab.places().length;
      vi.useFakeTimers();

      const lift = tab.step("touchEnd", 260);
      await vi.advanceTimersByTimeAsync(0);

      expect(tab.places()).toHaveLength(sent + 1);
      expect(tab.questions()).toHaveLength(askedBefore);
      await expect(lift).resolves.toMatchObject({ ok: true });
    });

    it("holds a second finger back on a busy page until the frame is drawn", async () => {
      const tab = await fingerDownAt(twoOopifScenes(), 260);
      tab.harness.session.notifyTouchScrollStarted();
      const frame = Promise.withResolvers<unknown>();
      tab.around.draw = () => frame.promise;
      const sent = tab.places().length;
      vi.useFakeTimers();

      const second = tab.harness.session.dispatch(
        ROOT_TARGET,
        touchCommand("touchStart", [
          { id: 1, x: 100, y: 260 },
          { id: 2, x: 150, y: 260 },
        ]),
      );
      await vi.advanceTimersByTimeAsync(20);
      expect(tab.places()).toHaveLength(sent);
      frame.resolve(BUSY_FRAME);

      await expect(second).resolves.toMatchObject({ ok: true });
      // A lift that only sets Chromium's finger count right follows.
      expect(tab.places()[sent]).toHaveLength(2);
    });

    it.each([
      {
        next: "for an answer and then a new frame",
        reported: [],
        sentOnAnswer: 1,
      },
      {
        next: "for an answer alone once the embedded page scrolls itself",
        reported: ["scroll"],
        sentOnAnswer: 2,
      },
    ])(
      "makes the second of two moves wait $next",
      async ({ reported, sentOnAnswer }) => {
        const tab = await fingerDownAt(twoOopifScenes(), 260);
        tab.report("oopif-a", ["landed", "taken"]);
        const answered = Promise.withResolvers<void>();
        tab.around.moveAnswer = () => answered.promise;
        const sent = tab.places().length;
        vi.useFakeTimers();

        const first = tab.step("touchMove", 250);
        await vi.advanceTimersByTimeAsync(0);
        tab.report("oopif-a", reported);
        const second = tab.step("touchMove", 240);
        await vi.advanceTimersByTimeAsync(20);
        expect(tab.places()).toHaveLength(sent + 1);

        const frame = Promise.withResolvers<unknown>();
        tab.around.draw = () => frame.promise;
        answered.resolve();
        await vi.advanceTimersByTimeAsync(20);
        expect(tab.places()).toHaveLength(sent + sentOnAnswer);

        frame.resolve(BUSY_FRAME);
        await Promise.all([first, second]);
        expect(tab.places().slice(sent)).toEqual([
          [{ id: 0, x: 70, y: 40 }],
          [{ id: 0, x: 70, y: 30 }],
        ]);
      },
    );

    it.each([
      { afterMs: [16, 32], sentMs: [32] },
      { afterMs: [16, 32, 48], sentMs: [32, 48] },
      { afterMs: [16, 32, 48, 64], sentMs: [32, 64] },
      { afterMs: [16, 32, 64, 80], sentMs: [32, 64, 80] },
      { afterMs: [16, 32, 48, 64, 80], sentMs: [80] },
      { afterMs: [16, 32, 48, 64, 80, 96], sentMs: [96] },
      { afterMs: [60, 76], sentMs: [76] },
      { afterMs: [24, 40, 56], sentMs: [40, 56] },
    ])(
      "sends $sentMs ms of waiting moves at $afterMs ms after the last step",
      async ({ afterMs, sentMs }) => {
        const tab = await fingerDownAt(twoOopifScenes(), 260);
        await tab.step("touchEnd", 260);
        await tab.stepAt("touchStart", 260, 1);
        await flushTurn();
        tab.harness.session.notifyTouchScrollStarted();
        const frame = Promise.withResolvers<unknown>();
        tab.around.draw = () => frame.promise;
        const sent = tab.places().length;
        vi.useFakeTimers();

        const moves = afterMs.map((ms) =>
          tab.stepAt("touchMove", 260 - ms / 2, 1 + ms / 1000),
        );
        await vi.advanceTimersByTimeAsync(0);
        tab.around.draw = () => Promise.resolve(BUSY_FRAME);
        frame.resolve(BUSY_FRAME);

        for (const outcome of await Promise.all(moves))
          expect(outcome).toMatchObject({ ok: true });
        expect(tab.places().slice(sent)).toEqual(
          sentMs.map((ms) => [{ id: 0, x: 70, y: 50 - ms / 2 }]),
        );
      },
    );

    it("times a step without a timestamp by when it arrives", async () => {
      const tab = await fingerDownAt(twoOopifScenes(), 260);
      await tab.step("touchEnd", 260);
      vi.useFakeTimers();
      await tab.step("touchStart", 260);
      await vi.advanceTimersByTimeAsync(0);
      tab.harness.session.notifyTouchScrollStarted();
      const frame = Promise.withResolvers<unknown>();
      tab.around.draw = () => frame.promise;
      const sent = tab.places().length;

      const moves: Array<Promise<unknown>> = [];
      for (const y of [250, 240, 230]) {
        await vi.advanceTimersByTimeAsync(16);
        moves.push(tab.step("touchMove", y));
      }
      await vi.advanceTimersByTimeAsync(20);
      tab.around.draw = () => Promise.resolve(BUSY_FRAME);
      frame.resolve(BUSY_FRAME);

      for (const outcome of await Promise.all(moves))
        expect(outcome).toMatchObject({ ok: true });
      expect(tab.places().slice(sent)).toEqual([
        [{ id: 0, x: 70, y: 30 }],
        [{ id: 0, x: 70, y: 20 }],
      ]);
    });

    it("plans again the moves whose place was read as the scroll began, and sends all from the new place", async () => {
      const tab = await fingerDownAt(twoOopifScenes(), 260);
      const read = Promise.withResolvers<void>();
      tab.around.boxAnswer = () => read.promise;
      const frame = Promise.withResolvers<unknown>();
      tab.around.draw = () => frame.promise;
      const askedBefore = tab.questions().length;
      const sent = tab.places().length;
      vi.useFakeTimers();

      const moves = [250, 240, 230].map((y) => tab.step("touchMove", y));
      await vi.advanceTimersByTimeAsync(0);
      tab.harness.session.notifyTouchScrollStarted();
      moveEmbed(tab.harness, 150);
      tab.around.boxAnswer = () => Promise.resolve();
      read.resolve();
      await vi.advanceTimersByTimeAsync(0);

      expect(tab.places()).toHaveLength(sent);
      expect(tab.questions()).toHaveLength(askedBefore + 1);
      frame.resolve(BUSY_FRAME);
      for (const outcome of await Promise.all(moves))
        expect(outcome).toMatchObject({ ok: true });
      expect(tab.places().slice(sent)).toEqual(
        [90, 80, 70].map((y) => [{ id: 0, x: 70, y }]),
      );
    });

    it("asks once for a move and a second finger that wait together, and sends them in the order they came", async () => {
      const tab = await fingerDownAt(twoOopifScenes(), 260);
      tab.harness.session.notifyTouchScrollStarted();
      const frame = Promise.withResolvers<unknown>();
      tab.around.draw = () => frame.promise;
      const askedBefore = tab.questions().length;
      const sent = tab.places().length;
      vi.useFakeTimers();

      const move = tab.step("touchMove", 250);
      await vi.advanceTimersByTimeAsync(0);
      const second = tab.harness.session.dispatch(
        ROOT_TARGET,
        touchCommand("touchStart", [
          { id: 1, x: 100, y: 250 },
          { id: 2, x: 150, y: 250 },
        ]),
      );
      await vi.advanceTimersByTimeAsync(0);
      expect(tab.questions()).toHaveLength(askedBefore + 1);
      expect(tab.places()).toHaveLength(sent);
      frame.resolve(BUSY_FRAME);

      for (const outcome of await Promise.all([move, second]))
        expect(outcome).toMatchObject({ ok: true });
      expect(tab.places()[sent]).toEqual([{ id: 0, x: 70, y: 40 }]);
      expect(tab.places()[sent + 1]).toHaveLength(2);
    });

    it("sends a move that waited before a second finger even when another move follows", async () => {
      const tab = await fingerDownAt(twoOopifScenes(), 260);
      await tab.step("touchEnd", 260);
      await tab.stepAt("touchStart", 260, 1);
      await flushTurn();
      tab.harness.session.notifyTouchScrollStarted();
      const frame = Promise.withResolvers<unknown>();
      tab.around.draw = () => frame.promise;
      const sent = tab.places().length;
      vi.useFakeTimers();

      const before = tab.stepAt("touchMove", 250, 1.016);
      const second = tab.harness.session.dispatch(ROOT_TARGET, {
        ...touchCommand("touchStart", [
          { id: 1, x: 100, y: 250 },
          { id: 2, x: 150, y: 250 },
        ]),
        timestamp: 1.024,
      });
      const after = tab.stepAt("touchMove", 240, 1.032);
      await vi.advanceTimersByTimeAsync(0);
      tab.around.draw = () => Promise.resolve(BUSY_FRAME);
      frame.resolve(BUSY_FRAME);

      for (const outcome of await Promise.all([before, second, after]))
        expect(outcome).toMatchObject({ ok: true });
      expect(tab.places()[sent]).toEqual([{ id: 0, x: 70, y: 40 }]);
      expect(tab.places()[sent + 1]).toHaveLength(2);
      expect(tab.places().at(-1)).toEqual([{ id: 0, x: 70, y: 30 }]);
    });

    interface FingerTab {
      readonly harness: TouchSceneHarness;
      readonly step: (
        type: TouchCommand["type"],
        y: number,
      ) => Promise<unknown>;
      readonly report: (frameId: string, payloads: readonly string[]) => void;
    }

    it.each([
      {
        where: "on an embedded page before any scroll",
        downY: 260,
        arrange: async () => {},
      },
      {
        where: "on the tab's own page while that scrolls",
        downY: 600,
        arrange: async (tab: FingerTab) =>
          tab.harness.session.notifyTouchScrollStarted(),
      },
      {
        where: "after the embedded page took over from the pages around",
        downY: 260,
        arrange: async (tab: FingerTab) => {
          tab.report("oopif-a", ["landed", "taken"]);
          await tab.step("touchMove", 255);
          tab.report("oopif-a", ["scroll"]);
        },
      },
    ])(
      "sends five moves without waiting for their answers $where",
      async ({ downY, arrange }) => {
        const tab = await fingerDownAt(twoOopifScenes(), downY);
        await arrange(tab);
        const answered = Promise.withResolvers<void>();
        tab.around.moveAnswer = () => answered.promise;
        const sent = tab.places().length;
        vi.useFakeTimers();

        const moves = [250, 240, 230, 220, 210].map((y) =>
          tab.step("touchMove", y),
        );
        await vi.advanceTimersByTimeAsync(0);

        expect(tab.places()).toHaveLength(sent + 5);
        answered.resolve();
        await Promise.all(moves);
      },
    );

    it.each([
      {
        name: "reset",
        drop: async (frames: DesktopTouchFrames) => frames.reset(),
      },
      {
        name: "cancelActiveTouch",
        drop: (frames: DesktopTouchFrames) => frames.cancelActiveTouch(),
      },
    ])(
      "sends the next gesture's moves after $name, though a move got no answer",
      async ({ drop }) => {
        const { frames, page } = framesOverOneOopif();
        page.frameTook = 40;
        const landAndScroll = async (): Promise<void> => {
          const plan = await frames.plan(FINGER_DOWN);
          plan.commit();
          frames.takeStep(
            "touchStart",
            FINGER_DOWN.touchPoints,
            plan.numbers,
            null,
            1,
            1,
            "waits",
            false,
          );
          await flushTurn();
          frames.noteScroll();
        };
        await landAndScroll();
        void frames.inTurn(
          "touchMove",
          null,
          () => new Promise<string>(() => {}),
          "left out",
        );
        await drop(frames);
        await landAndScroll();

        await expect(
          frames.inTurn(
            "touchMove",
            null,
            () => Promise.resolve("sent"),
            "left out",
          ),
        ).resolves.toBe("sent");
      },
    );

    it.each([
      {
        when: "moved on the tab and is where it was in the page",
        scrolls: true,
        frameMs: 40,
        steps: [
          { y: 250, top: 200 },
          { y: 240, top: 190 },
          { y: 230, top: 180 },
        ],
        sentAcross: [70, 70.5, 70],
      },
      {
        when: "moved on the tab while the page around draws in 10 ms",
        scrolls: true,
        frameMs: 10,
        steps: [
          { y: 250, top: 200 },
          { y: 240, top: 190 },
          { y: 230, top: 180 },
        ],
        sentAcross: [70, 70, 70],
      },
      {
        when: "has not moved on the tab",
        scrolls: true,
        frameMs: 40,
        steps: [
          { y: 250, top: 200 },
          { y: 250, top: 200 },
          { y: 250, top: 200 },
        ],
        sentAcross: [70, 70, 70],
      },
      {
        when: "moved on the tab while nothing scrolls",
        scrolls: false,
        frameMs: 40,
        steps: [
          { y: 250, top: 200 },
          { y: 240, top: 190 },
          { y: 230, top: 180 },
        ],
        sentAcross: [70, 70, 70],
      },
    ])(
      "tells a finger $when at $sentAcross across",
      async ({ scrolls, frameMs, steps, sentAcross }) => {
        const tab = await fingerDownAt(twoOopifScenes(), 260);
        await tab.step("touchEnd", 260);
        tab.around.draw = () => Promise.resolve(drawnIn(frameMs));
        await tab.step("touchStart", 260);
        await flushTurn();
        if (scrolls) tab.harness.session.notifyTouchScrollStarted();
        const sent = tab.places().length;

        for (const { y, top } of steps) {
          moveEmbed(tab.harness, top);
          await tab.step("touchMove", y);
        }

        expect(tab.places().slice(sent)).toEqual(
          sentAcross.map((x) => [{ id: 0, x, y: 40 }]),
        );
      },
    );

    it("tells a finger half a pixel beside its place again when Chromium refused that step and the same move comes once more", async () => {
      const tab = await fingerDownAt(twoOopifScenes(), 260);
      tab.harness.session.notifyTouchScrollStarted();
      const sent = tab.places().length;
      moveEmbed(tab.harness, 200);
      await tab.step("touchMove", 250);
      moveEmbed(tab.harness, 190);
      tab.around.moveAnswer = () => Promise.reject(new Error("refused"));
      expect(await tab.step("touchMove", 240)).toMatchObject({ ok: false });
      tab.around.moveAnswer = () => Promise.resolve();

      expect(await tab.step("touchMove", 240)).toMatchObject({ ok: true });

      expect(tab.places().slice(sent)).toEqual(
        [70, 70.5, 70.5].map((x) => [{ id: 0, x, y: 40 }]),
      );
    });

    it.each([
      {
        how: "the tab's page scrolls",
        scroll: (tab: FingerTab) =>
          tab.harness.session.notifyTouchScrollStarted(),
      },
      {
        how: "Chromium took both fingers from the embedded page",
        scroll: (tab: FingerTab) =>
          tab.report("oopif-a", ["landed", "joined", "taken"]),
      },
    ])(
      "asks for no frame and sends two-finger moves at once when $how",
      async ({ scroll }) => {
        const tab = await fingerDownAt(twoOopifScenes(), 260);
        await tab.harness.session.dispatch(
          ROOT_TARGET,
          touchCommand("touchStart", [
            { id: 1, x: 100, y: 260 },
            { id: 2, x: 180, y: 260 },
          ]),
        );
        scroll(tab);
        const answered = Promise.withResolvers<void>();
        tab.around.moveAnswer = () => answered.promise;
        const { commands } = tab.harness.webContents.debugger;
        const before = commands.length;
        const sent = tab.places().length;
        vi.useFakeTimers();

        const moves = [250, 240, 230, 220, 210].map((y) =>
          tab.harness.session.dispatch(
            ROOT_TARGET,
            touchCommand("touchMove", [
              { id: 1, x: 100, y },
              { id: 2, x: 180, y },
            ]),
          ),
        );
        await vi.advanceTimersByTimeAsync(0);

        expect(tab.places()).toHaveLength(sent + 5);
        expect(
          commands
            .slice(before)
            .filter(({ method }) => method === "Runtime.evaluate"),
        ).toEqual([]);
        answered.resolve();
        await Promise.all(moves);
      },
    );

    it("does not nudge the staying finger after a taken pinch when it moves to the same place in the embed", async () => {
      const { frames, page } = framesOverOneOopif();
      page.frameTook = 40;
      const first = { id: 1, x: 50, y: 60 };
      const second = { id: 2, x: 150, y: 60 };
      const run = async (
        type: TouchCommand["type"],
        touchPoints: TouchCommand["touchPoints"],
        tabPinch: "waits" | "takes",
      ) => {
        const plan = await frames.plan({ type, touchPoints });
        plan.commit();
        return frames.takeStep(
          type,
          plan.localPoints ?? [],
          plan.numbers,
          null,
          1,
          1,
          tabPinch,
          false,
        );
      };
      await run("touchStart", [first], "waits");
      await flushTurn();
      await run("touchStart", [first, second], "waits");
      for (const payload of ["landed", "joined", "taken"])
        frames.noteBindingCalled("oopif-session-1", {
          name: "traycerEmbedScrollReport",
          payload,
        });
      await run(
        "touchMove",
        [
          { id: 1, x: 40, y: 60 },
          { id: 2, x: 160, y: 60 },
        ],
        "takes",
      );
      await run("touchEnd", [second], "waits");

      const steps = await run(
        "touchMove",
        [{ id: 1, x: 40.5, y: 60 }],
        "takes",
      );

      expect(steps).toEqual([
        { type: "touchMove", touchPoints: [{ id: 0, x: 50.5, y: 60 }] },
      ]);
    });

    it.each([
      {
        when: "two fingers move together",
        lift: [] as TouchCommand["touchPoints"],
        moved: [
          { id: 1, x: 110, y: 250 },
          { id: 2, x: 210, y: 250 },
        ],
        toldBefore: [
          { id: 0, x: 80, y: 50 },
          { id: 1, x: 109, y: 50 },
        ],
        toldMove: [
          { id: 0, x: 80, y: 50 },
          { id: 1, x: 109, y: 50 },
        ],
      },
      {
        when: "one finger goes on after the other's lift moved it",
        lift: [{ id: 2, x: 210, y: 260 }],
        moved: [{ id: 1, x: 110, y: 250 }],
        toldBefore: [
          { id: 0, x: 80.5, y: 50 },
          { id: 1, x: 109, y: 50 },
        ],
        toldMove: [{ id: 0, x: 80, y: 50 }],
      },
    ])(
      "tells $toldMove on a 0.29-scale tab when $when to the same place in the embed",
      async ({ lift, moved, toldBefore, toldMove }) => {
        const tab = await fingerDownAt(twoOopifScenes(), 260);
        const first = { id: 1, x: 110, y: 260 };
        const second = { id: 2, x: 210, y: 260 };
        const atScale = (
          type: TouchCommand["type"],
          points: TouchCommand["touchPoints"],
        ) =>
          tab.harness.session.dispatchAround(
            ROOT_TARGET,
            touchCommand(type, points),
            tab.harness.session.inputResetCount(),
            (run) => run(0.29),
            () => null,
          );
        await tab.step("touchEnd", 260);
        await atScale("touchStart", [first]);
        await flushTurn();
        await atScale("touchStart", [first, second]);
        tab.harness.session.notifyTouchScrollStarted();
        if (lift.length > 0) await atScale("touchEnd", lift);
        const lastTold = tab.harness
          .touchCommands()
          .filter(
            ({ params }) =>
              params["type"] === "touchStart" || params["type"] === "touchMove",
          )
          .at(-1)?.params["touchPoints"];
        expect(lastTold).toEqual(toldBefore);

        moveEmbed(tab.harness, 190);
        await expect(atScale("touchMove", moved)).resolves.toMatchObject({
          ok: true,
        });

        expect(tab.places().at(-1)).toEqual(toldMove);
      },
    );

    it("makes the world it asks in once for each gesture, not for each step", async () => {
      const tab = await fingerDownAt(twoOopifScenes(), 260);
      tab.harness.session.notifyTouchScrollStarted();
      await tab.step("touchMove", 250);
      await tab.step("touchMove", 240);
      expect(tab.questions()).toHaveLength(3);
      expect(drawnWorlds(tab.harness, 0)).toHaveLength(1);

      await tab.step("touchEnd", 240);
      await tab.step("touchStart", 260);
      await flushTurn();

      expect(drawnWorlds(tab.harness, 0)).toHaveLength(2);
    });

    /**
     * The script of the question, run in one world: `first` as a gesture's first
     * question, `later` as any after it.
     */
    async function drawScript() {
      const tab = await fingerDownAt(twoOopifScenes(), 260);
      tab.harness.session.notifyTouchScrollStarted();
      await tab.step("touchMove", 250);
      const [first, later] = tab.questions().map(({ params }) => {
        const expression = params["expression"];
        if (typeof expression !== "string")
          throw new Error("expected a script");
        return expression;
      });
      if (first === undefined || later === undefined)
        throw new Error("expected two questions");
      let now = 10;
      const frames: Array<(begunAt: number) => void> = [];
      const listeners: Array<(event: { target: object }) => void> = [];
      const world = createContext({
        performance: { now: () => now },
        requestAnimationFrame: (frame: (begunAt: number) => void) =>
          frames.push(frame),
        setTimeout: (afterFrame: () => void) => setImmediate(afterFrame),
        addEventListener: (
          _type: string,
          listener: (event: { target: object }) => void,
        ) => listeners.push(listener),
      });
      const ask = (expression: string) => {
        const answer: { settled: boolean; value: unknown } = {
          settled: false,
          value: undefined,
        };
        const drawn: unknown = runInContext(expression, world);
        void Promise.resolve(drawn).then((value) => {
          answer.settled = true;
          answer.value = value;
        });
        return answer;
      };
      /** The page hears a scroll of `window`, or of a box with an iframe or not. */
      const scroll = (holdsFrame: boolean | "window"): void => {
        const target =
          holdsFrame === "window"
            ? world
            : { querySelector: () => (holdsFrame ? {} : null) };
        for (const listener of listeners) listener({ target });
      };
      /** Whatever was settled has been told by now. */
      const told = async (): Promise<void> => {
        await flushTurn();
        await flushTurn();
      };
      return {
        first,
        later,
        frames,
        setNow: (ms: number): void => {
          now = ms;
        },
        ask,
        scroll,
        told,
      };
    }

    it("waits for a frame begun after the question", async () => {
      const page = await drawScript();
      const answer = page.ask(page.first);

      page.frames.shift()?.(9);
      await page.told();
      expect(answer.settled).toBe(false);
      page.frames.shift()?.(11);
      await page.told();

      expect(answer.settled).toBe(true);
      expect(page.frames).toEqual([]);
    });

    it("tells the shorter of two frame times, the middle of three, and forgets them on a new gesture", async () => {
      const page = await drawScript();
      const measure = async (
        question: string,
        begunAt: number,
        endedAt: number,
      ) => {
        page.setNow(begunAt);
        const answer = page.ask(question);
        page.setNow(endedAt);
        page.frames.shift()?.(begunAt);
        await page.told();
        return answer.value;
      };

      expect(await measure(page.first, 10, 45)).toBe(35);
      expect(await measure(page.later, 50, 62)).toBe(35);
      expect(await measure(page.later, 70, 95)).toBe(12);
      expect(await measure(page.later, 100, 108)).toBe(25);
      expect(await measure(page.later, 120, 160)).toBe(12);
      expect(await measure(page.first, 200, 209)).toBe(9);
    });

    it.each([
      {
        when: "a box that holds an iframe scrolls after a timed frame",
        heardBefore: null,
        question: "later" as const,
        heardAfter: true,
        settles: true,
      },
      {
        when: "a box that holds an iframe scrolls on a gesture's first question",
        heardBefore: null,
        question: "first" as const,
        heardAfter: true,
        settles: false,
      },
      {
        when: "a box without one scrolls",
        heardBefore: null,
        question: "later" as const,
        heardAfter: false,
        settles: false,
      },
      {
        when: "a scroll event is sent to window",
        heardBefore: null,
        question: "later" as const,
        heardAfter: "window" as const,
        settles: false,
      },
      {
        when: "it heard a scroll before a later question",
        heardBefore: true,
        question: "later" as const,
        heardAfter: null,
        settles: true,
      },
      {
        when: "it heard a scroll before a gesture's first question",
        heardBefore: true,
        question: "first" as const,
        heardAfter: null,
        settles: false,
      },
    ])(
      "settles before any frame: $settles, when $when",
      async ({ heardBefore, question, heardAfter, settles }) => {
        const page = await drawScript();
        // The world's first question, which begins to listen and times one frame.
        page.ask(page.first);
        page.frames.shift()?.(11);
        await page.told();

        if (heardBefore !== null) page.scroll(heardBefore);
        const answer = page.ask(page[question]);
        if (heardAfter !== null) page.scroll(heardAfter);
        await page.told();

        expect(answer.settled).toBe(settles);
      },
    );

    it("does not settle a question with the scroll that settled the one before", async () => {
      const page = await drawScript();
      page.ask(page.first);
      page.frames.shift()?.(11);
      await page.told();
      const before = page.ask(page.later);
      page.scroll(true);

      const answer = page.ask(page.later);
      await page.told();

      expect(before.settled).toBe(true);
      expect(answer.settled).toBe(false);
    });

    it("goes on listening for a question when the frame of an older one comes", async () => {
      const page = await drawScript();
      page.ask(page.first);
      const answer = page.ask(page.later);

      page.frames.shift()?.(11);
      await page.told();
      expect(answer.settled).toBe(false);
      page.scroll(true);
      await page.told();

      expect(answer.settled).toBe(true);
    });
  });
});
/** In the window, how far the first of two fingers goes alone, past Chromium's slop. */
const PASSES_PX = 18 + 1 / 16;

describe("holding two fingers on an embedded page until a pinch is decided", () => {
  interface PinchPolicyValue {
    readonly allowed: boolean;
    readonly isKept: boolean;
    readonly minScale: number;
    readonly maxScale: number;
  }

  const ALLOWED_POLICY: PinchPolicyValue = {
    allowed: true,
    isKept: false,
    minScale: 1,
    maxScale: 5,
  };

  // In the embedded page, which starts at (30, 210), these sit at (80, 50) and (180, 50).
  const FIRST = { id: 1, x: 110, y: 260 };
  const SECOND = { id: 2, x: 210, y: 260 };

  function embedHoldTab(policy: Promise<PinchPolicyValue>) {
    return embedHoldTabOf(twoOopifScenes(), policy);
  }

  async function embedHoldTabOf(
    scenes: readonly DocumentScene[],
    policy: Promise<PinchPolicyValue>,
  ) {
    const harness = new TouchSceneHarness(scenes);
    await harness.ready();
    const { session, webContents } = harness;
    const answer = webContents.debugger.sendCommand;
    webContents.debugger.sendCommand = async (method, params, sessionId) => {
      const sent = await answer(method, params, sessionId);
      if (method === "Page.createIsolatedWorld")
        return { executionContextId: 1 };
      return String(params["expression"]).includes("?.pinchPolicy(")
        ? { result: { value: await policy } }
        : sent;
    };
    await session.setTouchEmulation(true);
    const embedSession = () => harness.sessionByFrameId.get("oopif-a");
    const report = (words: readonly string[]): void => {
      for (const payload of words)
        webContents.debugger.emitMessage(
          "Runtime.bindingCalled",
          { name: "traycerEmbedScrollReport", payload },
          embedSession(),
        );
    };
    const step = async (
      type: TouchCommand["type"],
      points: TouchCommand["touchPoints"],
    ): Promise<void> => {
      await expect(
        session.dispatch(ROOT_TARGET, touchCommand(type, points)),
      ).resolves.toMatchObject({ ok: true });
    };
    /** Touch steps sent to `sessionId`, without the count-balancing lifts. */
    const sentTo = (sessionId: string | undefined) =>
      harness
        .touchCommands()
        .filter((cmd) => cmd.sessionId === sessionId)
        .flatMap(({ params }) => {
          const points = Array.isArray(params["touchPoints"])
            ? params["touchPoints"]
            : [];
          return points.some(
            (pt: { readonly id: number }) => pt.id === UNUSED_TOUCH_ID,
          )
            ? []
            : [{ type: params["type"], touchPoints: points }];
        });
    /** A step of a host that sends both fingers in one, at `seconds`. */
    const sendPaired = async (
      type: TouchCommand["type"],
      points: TouchCommand["touchPoints"],
      seconds: number,
    ): Promise<void> => {
      const command = {
        ...touchCommand(type, points),
        timestamp: seconds,
      };
      session.touchArrived(command, true);
      await expect(
        session.dispatch(ROOT_TARGET, command),
      ).resolves.toMatchObject({ ok: true });
    };
    let seconds = 5;
    /** As `sendPaired`, 16 ms after the last one. */
    const pairedStep = async (
      type: TouchCommand["type"],
      points: TouchCommand["touchPoints"],
    ): Promise<void> => {
      seconds += 0.016;
      await sendPaired(type, points, seconds);
    };
    return {
      harness,
      embedSession,
      report,
      step,
      sendPaired,
      pairedStep,
      sentTo,
    };
  }

  it("cuts a step by time only when the fingers moved within 200 ms on a page that does not keep them", async () => {
    /** Two fingers on the tab's own page: how many moves each step sends. */
    const movesSent = async (isKept: boolean) => {
      const tab = await embedHoldTab(
        Promise.resolve({ ...ALLOWED_POLICY, allowed: !isKept, isKept }),
      );
      const at = (y: number) => [
        { id: 1, x: 40, y },
        { id: 2, x: 60, y },
      ];
      await tab.sendPaired("touchStart", at(100).slice(0, 1), 100);
      await tab.sendPaired("touchStart", at(100), 100.01);
      const counts: number[] = [];
      for (const [y, seconds] of [
        [80, 100.135],
        // Did not move.
        [80, 100.26],
        // Rested first.
        [72, 100.51],
      ] as const) {
        const before = tab.sentTo(undefined).length;
        await tab.sendPaired("touchMove", at(y), seconds);
        counts.push(tab.sentTo(undefined).length - before);
      }
      return counts;
    };

    expect(await movesSent(false)).toEqual([4, 1, 1]);
    expect(await movesSent(true)).toEqual([1, 1, 1]);
  });

  describe("two fingers that go one way on an embedded page of a tab a phone holds", () => {
    type Finger = TouchCommand["touchPoints"][number];
    const DENSITY = PHONE_DENSITY.scale;
    // The window draws a tab a phone holds `DENSITY` times smaller, so a pixel
    // of the embedded page is one of the window: `PASSES_PX` is in either.
    /** Where `finger` is after going `dx` to the right and `dy` down. */
    const gone = (finger: Finger, dx: number, dy: number): Finger => ({
      id: finger.id,
      x: finger.x + dx,
      y: finger.y + dy,
    });
    const up = (px: number): readonly [Finger, Finger] => [
      gone(FIRST, 0, -px),
      gone(SECOND, 0, -px),
    ];
    /** Both fingers, as a sent command has them in the page. */
    const places = (x: number, y: number, x2: number, y2: number) => [
      { id: 0, x: expect.closeTo(x, 6), y: expect.closeTo(y, 6) },
      { id: 1, x: expect.closeTo(x2, 6), y: expect.closeTo(y2, 6) },
    ];

    /**
     * A phone's tab with `first` landed, gone `down`, and then `second` landed,
     * at 100.01.
     */
    async function phoneTab(first: Finger, second: Finger, down: number) {
      const tab = await embedHoldTab(Promise.resolve(ALLOWED_POLICY));
      await tab.harness.session.setViewportDensityOverride(PHONE_DENSITY);
      await tab.sendPaired("touchStart", [first], 100);
      const lower = gone(first, 0, down);
      if (down > 0) await tab.sendPaired("touchMove", [lower], 100.005);
      await tab.sendPaired("touchStart", [lower, second], 100.01);
      let seen = tab.harness.touchCommands().length;
      /** The commands since the last call, without the count-balancing lifts. */
      const sent = () => {
        const commands = tab.harness.touchCommands().slice(seen);
        seen += commands.length;
        return commands.flatMap(({ params }) => {
          const points = (params["touchPoints"] ?? []) as readonly Finger[];
          if (points.some(({ id }) => id === UNUSED_TOUCH_ID)) return [];
          return [
            {
              type: params["type"],
              fingers: points,
              at: Number(params["timestamp"]),
            },
          ];
        });
      };
      const move = async (
        points: readonly [Finger, Finger],
        seconds: number,
      ) => {
        await tab.sendPaired("touchMove", [...points], seconds);
        return sent();
      };
      const lift = async (seconds: number) => {
        await tab.sendPaired("touchEnd", [], seconds);
        return sent();
      };
      return { ...tab, sent, move, lift };
    }
    const landedTab = () => phoneTab(FIRST, SECOND, 0);

    it("sends the first finger past the slop alone, and then both with the rest of a merged 120 px up divided by the density", async () => {
      const tab = await landedTab();

      const sent = await tab.move(up(120), 100.2);

      const rest = (120 - PASSES_PX) / DENSITY;
      expect(sent[0]?.fingers).toEqual(places(80, 50 - PASSES_PX, 180, 50));
      expect(sent.at(-1)?.fingers).toEqual(
        places(80, 50 - PASSES_PX - rest, 180, 50 - rest),
      );
    });

    it("sends the commands of a merged 120 px up at one even speed, none later than the move", async () => {
      const tab = await landedTab();

      const sent = await tab.move(up(120), 100.07);

      let last = { y: 50, at: 100.01 };
      const speeds = sent.map(({ fingers, at }) => {
        const y = fingers[0]?.y ?? Number.NaN;
        const speed = (last.y - y) / (at - last.at);
        last = { y, at };
        return speed;
      });
      expect(speeds.length).toBeGreaterThan(1);
      for (const speed of speeds) expect(speed).toBeCloseTo(speeds[0] ?? 0, 4);
      expect(last.at).toBeLessThanOrEqual(100.07);
    });

    it("sends no command of a merged 22 px up, barely past the slop, later than the move", async () => {
      const tab = await landedTab();

      const sent = await tab.move(up(22), 100.07);

      const times = sent.map(({ at }) => at);
      expect(times.length).toBeGreaterThan(1);
      expect(times).toEqual([...times].sort((a, b) => a - b));
      expect(Math.max(...times)).toBeLessThanOrEqual(100.07);
    });

    it("sends each further move up divided by the density, with no jump where the page's words come", async () => {
      const tab = await landedTab();
      const before = (await tab.move(up(120), 100.2)).at(-1)?.fingers ?? [];
      const [first, second] = before;
      if (first === undefined || second === undefined)
        throw new Error("Expected two fingers.");
      const further = (px: number) =>
        places(first.x, first.y - px, second.x, second.y - px);

      const silent = await tab.move(up(150), 100.25);
      tab.report(["landed", "joined", "taken", "scroll"]);
      const told = await tab.move(up(180), 100.3);

      expect(silent.at(-1)?.fingers).toEqual(further(30 / DENSITY));
      expect(told.at(-1)?.fingers).toEqual(further(60 / DENSITY));
      const ys = [...silent, ...told].map(({ fingers }) => fingers[0]?.y ?? 0);
      expect(ys).toEqual([...ys].sort((a, b) => b - a));
      expect(ys[0]).toBeLessThanOrEqual(first.y);
    });

    it.each([
      { word: "kept", words: ["landed", "joined", "kept"] },
      { word: "refused", words: ["landed", "joined", "refused"] },
      { word: "unseen", words: ["landed", "joined", "unseen"] },
      { word: "still", words: ["landed", "joined", "taken", "still"] },
    ])(
      'sends both fingers to their true places on their next move up once the page says "$word"',
      async ({ words }) => {
        const tab = await landedTab();
        await tab.move(up(120), 100.2);

        tab.report(words);
        const sent = await tab.move(up(150), 100.25);

        expect(sent.at(-1)?.fingers).toEqual(places(80, -100, 180, -100));
      },
    );

    it("sends each further move up whole, in one command and with no jump, once the tab's own page has scrolled", async () => {
      const tab = await landedTab();
      const [first, second] =
        (await tab.move(up(120), 100.2)).at(-1)?.fingers ?? [];
      if (first === undefined || second === undefined)
        throw new Error("Expected two fingers.");

      tab.harness.session.notifyTouchScrollStepped();
      const sent = await tab.move(up(150), 100.25);
      const lifted = await tab.lift(100.26);

      expect(sent.map(({ fingers }) => fingers)).toEqual([
        places(first.x, first.y - 30, second.x, second.y - 30),
      ]);
      expect(lifted.map(({ type }) => type)).toEqual(["touchEnd"]);
    });

    it("sends the first finger past the slop alone when it went down a little before the second landed", async () => {
      const tab = await phoneTab(FIRST, SECOND, 5);

      const sent = await tab.move(up(40), 100.1);

      expect(sent[0]?.fingers).toEqual(places(80, 50 - PASSES_PX, 180, 50));
    });

    it("keeps both fingers on the vertical axis when the first passes the slop after a small parting move", async () => {
      const tab = await landedTab();
      const firstMove = [gone(FIRST, -2, -5), gone(SECOND, 1, 0.5)] as const;
      const firstSent = await tab.move(firstMove, 100.05);
      expect(firstSent).toHaveLength(1);

      const sent = await tab.move(
        [gone(FIRST, 2, -24), gone(SECOND, 1, -24)],
        100.1,
      );

      const crossing = sent[0]?.fingers;
      expect(crossing?.[0]?.x).toBeCloseTo(80, 6);
      expect(crossing?.[1]?.x).toBeCloseTo(180, 6);
      expect(crossing?.[0]?.y).toBeLessThan(50);
      expect(crossing?.[1]?.y).toBeLessThan(50);
    });

    it('sends a move to both true places before the lift when the page says "kept" and both fingers lift without moving on', async () => {
      const tab = await landedTab();
      await tab.move(up(120), 100.2);

      tab.report(["landed", "joined", "kept"]);
      const sent = await tab.lift(100.25);

      expect(sent.map(({ type }) => type)).toEqual(["touchMove", "touchEnd"]);
      expect(sent[0]?.fingers).toEqual(places(80, -70, 180, -70));
    });

    it("times the small move by the move before it: the last one sent, or the true places that go right before the lift", async () => {
      const liftedAfter = async (words: readonly string[]) => {
        const tab = await landedTab();
        const moved = await tab.move(up(120), 100.2);
        tab.report(words);
        // 80 ms or more after the move, so that the lift keeps its own time.
        await tab.sendPaired("touchEnd", [up(120)[0]], 100.3);
        return { moved, lifted: tab.sent() };
      };
      const timed = (
        sent: ReadonlyArray<{ readonly type: unknown; readonly at: number }>,
      ) => sent.map(({ type, at }) => ({ type, at }));

      const nothingOwed = await liftedAfter(["landed", "joined", "taken"]);
      const owed = await liftedAfter(["landed", "joined", "taken", "still"]);

      expect(timed(nothingOwed.lifted)).toEqual([
        { type: "touchMove", at: nothingOwed.moved.at(-1)?.at },
        { type: "touchEnd", at: 100.3 },
      ]);
      expect(timed(owed.lifted)).toEqual([
        { type: "touchMove", at: 100.3 },
        { type: "touchMove", at: 100.3 },
        { type: "touchEnd", at: 100.3 },
      ]);
      expect(owed.lifted[0]?.fingers).toEqual(places(80, -70, 180, -70));
      const times = [...owed.moved, ...owed.lifted].map(({ at }) => at);
      expect(times).toEqual([...times].sort((a, b) => a - b));
    });

    it('sends true places from the first command, undivided, when the page has said "kept" before the fingers go up', async () => {
      const tab = await landedTab();
      tab.report(["landed", "joined", "kept"]);

      const sent = await tab.move(up(120), 100.2);

      expect(sent.map(({ fingers }) => fingers)).toEqual([
        places(80, -70, 180, -70),
      ]);
    });

    it.each([
      {
        what: "go up together on the tab's own page",
        first: { id: 1, x: 100, y: 150 },
        second: { id: 2, x: 200, y: 150 },
        by: [
          { x: 0, y: -120 },
          { x: 0, y: -120 },
        ] as const,
        // By the density, the second finger nearer by as much again.
        ends: places(250, 75, 350, 75),
      },
      {
        what: "part on the embedded page",
        first: FIRST,
        second: SECOND,
        by: [
          { x: -60, y: 0 },
          { x: 60, y: 0 },
        ] as const,
        ends: places(20, 50, 240, 50),
      },
    ])(
      "sends nothing divided and never the first finger alone when two fingers $what",
      async ({ first, second, by, ends }) => {
        const tab = await phoneTab(first, second, 0);

        const sent = await tab.move(
          [gone(first, by[0].x, by[0].y), gone(second, by[1].x, by[1].y)],
          100.2,
        );

        expect(sent.at(-1)?.fingers).toEqual(ends);
        let last = [first, second].map(({ x }) => x);
        let lastY = [first, second].map(({ y }) => y);
        for (const [index, { fingers }] of sent.entries()) {
          // The first command leaves the landing, which the page has as it is.
          if (index > 0)
            expect(
              fingers[1]?.x !== last[1] || fingers[1]?.y !== lastY[1],
            ).toBe(true);
          last = fingers.map(({ x }) => x);
          lastY = fingers.map(({ y }) => y);
        }
      },
    );

    it("sends nothing while the first finger is behind the slop, and then that finger past it alone", async () => {
      const tab = await landedTab();
      /** Up by so many window px each. */
      const behind = (first: number, second: number) =>
        [gone(FIRST, 0, -first), gone(SECOND, 0, -second)] as const;

      await expect(tab.move(behind(12, 20), 100.05)).resolves.toEqual([]);
      const sent = await tab.move(behind(19, 27), 100.1);

      expect(sent[0]?.fingers).toEqual(places(80, 50 - PASSES_PX, 180, 50));
    });

    it("sends the same commands once more when Chromium refused the first of a merged 120 px up and the move comes again", async () => {
      const expected = await (await landedTab()).move(up(120), 100.2);
      const tab = await landedTab();
      const fake = tab.harness.webContents.debugger;
      const answer = fake.sendCommand;
      let isRefusing = true;
      fake.sendCommand = async (method, params, sessionId) => {
        const answered = await answer(method, params, sessionId);
        if (isRefusing && params["type"] === "touchMove") {
          isRefusing = false;
          throw new Error("Refused.");
        }
        return answered;
      };
      const command = {
        ...touchCommand("touchMove", up(120)),
        timestamp: 100.2,
      };
      tab.harness.session.touchArrived(command, true);
      await expect(
        tab.harness.session.dispatch(ROOT_TARGET, command),
      ).resolves.toMatchObject({ ok: false, error: { message: "Refused." } });
      tab.sent();

      const sent = await tab.move(up(120), 100.2);

      expect(sent).toEqual(expected);
    });
  });

  it("moves both told places by half while unanswered, then tells nothing once taken for a pinch", async () => {
    const tab = await embedHoldTab(Promise.resolve(ALLOWED_POLICY));
    await tab.step("touchStart", [FIRST]);
    await tab.step("touchStart", [FIRST, SECOND]);
    const landed = tab.sentTo(tab.embedSession()).length;

    await tab.step("touchMove", [{ id: 1, x: 100, y: 260 }, SECOND]);
    tab.report(["landed", "joined", "taken"]);
    await tab.step("touchMove", [
      { id: 1, x: 70, y: 260 },
      { id: 2, x: 250, y: 260 },
    ]);
    await tab.step("touchMove", [
      { id: 1, x: 60, y: 260 },
      { id: 2, x: 260, y: 260 },
    ]);

    const held = [
      { id: 0, x: 75, y: 50 },
      { id: 1, x: 185, y: 50 },
    ];
    expect(tab.sentTo(tab.embedSession()).slice(landed)).toEqual([
      { type: "touchMove", touchPoints: held },
      { type: "touchMove", touchPoints: held },
      { type: "touchCancel", touchPoints: [] },
    ]);

    await tab.step("touchEnd", []);
    await tab.step("touchStart", [FIRST]);
    expect(tab.sentTo(tab.embedSession()).at(-1)).toEqual({
      type: "touchStart",
      touchPoints: [{ id: 1, x: 80, y: 50 }],
    });
  });

  it("times the first step it tells two fingers from their landing, not from a move too short to tell", async () => {
    const tab = await embedHoldTab(Promise.resolve(ALLOWED_POLICY));
    const up = (px: number) => [
      { ...FIRST, y: FIRST.y - px },
      { ...SECOND, y: SECOND.y - px },
    ];
    await tab.sendPaired("touchStart", [FIRST], 100);
    await tab.sendPaired("touchStart", [FIRST, SECOND], 100.01);
    const landed = tab.harness.touchCommands().length;

    await tab.sendPaired("touchMove", up(10), 100.02);
    expect(tab.harness.touchCommands()).toHaveLength(landed);
    await tab.sendPaired("touchMove", up(30), 100.04);

    const times = tab.harness
      .touchCommands()
      .slice(landed)
      .map(({ params }) => params["timestamp"]);
    // The first finger alone, and then both the rest of the 30 px.
    const passed = 100.01 + (0.03 * PASSES_PX) / 30;
    expect(times).toEqual([expect.closeTo(passed, 6), 100.04]);
  });

  it("lets two fingers stand once Chromium took a pinch that closes at the smallest scale, and zooms nothing", async () => {
    const tab = await embedHoldTab(Promise.resolve(ALLOWED_POLICY));
    await tab.sendPaired("touchStart", [FIRST], 100);
    await tab.sendPaired("touchStart", [FIRST, SECOND], 100.01);
    tab.report(["landed", "joined", "taken"]);
    const landed = tab.sentTo(tab.embedSession()).length;

    await tab.sendPaired(
      "touchMove",
      [
        { id: 1, x: 130, y: 260 },
        { id: 2, x: 190, y: 260 },
      ],
      100.2,
    );
    await tab.sendPaired("touchEnd", [], 100.3);

    const moves = tab
      .sentTo(tab.embedSession())
      .slice(landed)
      .filter(({ type }) => type === "touchMove");
    expect(moves.length).toBeGreaterThan(0);
    for (const { touchPoints } of moves)
      expect(touchPoints).toMatchObject([
        { x: 80, y: 50 },
        { x: 180, y: 50 },
      ]);
    expect(
      tab.harness.webContents.debugger.commands.filter(
        ({ method }) => method === "Emulation.setPageScaleFactor",
      ),
    ).toEqual([]);
  });

  const CLOSED = [
    { id: 1, x: 130, y: 260 },
    { id: 2, x: 190, y: 260 },
  ];
  const TAKEN = ["landed", "joined", "taken"];

  /**
   * A paired host's two fingers, closed on the embedded page, which tells
   * `before` and `after` it.
   */
  async function closedPair(
    policy: PinchPolicyValue,
    before: readonly string[],
    after: readonly string[],
  ) {
    const tab = await embedHoldTab(Promise.resolve(policy));
    await tab.sendPaired("touchStart", [FIRST], 100);
    await tab.sendPaired("touchStart", [FIRST, SECOND], 100.01);
    // The tab has the policy's answer before the fingers move.
    await new Promise<void>((resolve) => setImmediate(resolve));
    tab.report(before);
    await tab.sendPaired("touchMove", CLOSED, 100.2);
    tab.report(after);
    return { tab, moved: tab.sentTo(tab.embedSession()).length };
  }

  it.each([
    {
      order: "the first finger first, the page telling after they closed",
      before: [],
      after: TAKEN,
      lifts: CLOSED,
      ends: [
        { id: 0, x: 100, y: 50 },
        { id: 1, x: 160, y: 50 },
      ],
    },
    {
      order: "the second finger first, the page telling after they closed",
      before: [],
      after: TAKEN,
      lifts: CLOSED.toReversed(),
      ends: [
        { id: 1, x: 160, y: 50 },
        { id: 0, x: 100, y: 50 },
      ],
    },
    {
      order: "the first finger first, the page telling before they closed",
      before: TAKEN,
      after: [],
      lifts: CLOSED,
      ends: [
        { id: 0, x: 80, y: 50 },
        { id: 1, x: 180, y: 50 },
      ],
    },
  ])(
    "moves neither finger while a pinch that Chromium took ends, $order",
    async ({ before, after, lifts, ends }) => {
      const { tab, moved } = await closedPair(ALLOWED_POLICY, before, after);

      for (const [index, finger] of lifts.entries())
        await tab.sendPaired("touchEnd", [finger], 100.3 + index / 100);

      expect(tab.sentTo(tab.embedSession()).slice(moved)).toEqual(
        ends.map((end) => ({ type: "touchEnd", touchPoints: [end] })),
      );
    },
  );

  it.each([
    {
      fingers: "closed without the page telling that Chromium took them",
      policy: ALLOWED_POLICY,
      words: ["landed", "joined"],
    },
    {
      fingers: "that Chromium took closed, where the tab refuses the pinch",
      policy: { allowed: false, isKept: false, minScale: 1, maxScale: 1 },
      words: TAKEN,
    },
  ])(
    "moves the staying finger a little before the other lifts, after two fingers $fingers",
    async ({ policy, words }) => {
      const { tab, moved } = await closedPair(policy, words, []);

      await tab.sendPaired("touchEnd", CLOSED.slice(0, 1), 100.3);

      const lifted = { id: 0, x: 100, y: 50 };
      expect(tab.sentTo(tab.embedSession()).slice(moved)).toEqual([
        {
          type: "touchMove",
          touchPoints: [lifted, { id: 1, x: 160.5, y: 50 }],
        },
        { type: "touchEnd", touchPoints: [lifted] },
      ]);
    },
  );

  it("moves two fingers on that swipe while they come 20 px nearer, though Chromium took them", async () => {
    const tab = await embedHoldTab(Promise.resolve(ALLOWED_POLICY));
    await tab.sendPaired("touchStart", [FIRST], 100);
    await tab.sendPaired("touchStart", [FIRST, SECOND], 100.01);
    tab.report(["landed", "joined", "taken"]);

    await tab.sendPaired(
      "touchMove",
      [
        { id: 1, x: 120, y: 180 },
        { id: 2, x: 200, y: 180 },
      ],
      100.2,
    );

    // Of the 80 px up, what the narrowing accounts for is held back. The second
    // finger counts from where the first one passed the slop.
    const share = PASSES_PX / 70;
    expect(tab.sentTo(tab.embedSession()).at(-1)).toEqual({
      type: "touchMove",
      touchPoints: [
        { id: 0, x: 90, y: -20 },
        {
          id: 1,
          x: expect.closeTo(170 + 10 * share, 9),
          y: expect.closeTo(-20 + 70 * share, 9),
        },
      ],
    });
  });

  const SMALLEST = { minScale: 1, maxScale: 5 };
  const LARGEST = { minScale: 0.5, maxScale: 1 };

  /**
   * A paired host's two fingers, landed on a tab at scale 1, which `limits`
   * make the smallest or the largest it has.
   */
  async function limitTab(
    limits: Pick<PinchPolicyValue, "minScale" | "maxScale">,
    apart: number,
    y: number,
  ) {
    const tab = await embedHoldTab(
      Promise.resolve({ ...ALLOWED_POLICY, ...limits }),
    );
    /** Both at `height`, `span` apart around the middle of the page. */
    const fingers = (span: number, height: number) => [
      { id: 1, x: 160 - span / 2, y: height },
      { id: 2, x: 160 + span / 2, y: height },
    ];
    await tab.sendPaired("touchStart", fingers(apart, y).slice(0, 1), 100);
    await tab.sendPaired("touchStart", fingers(apart, y), 100.01);
    /** Moves both, and returns where the embedded page has them after it. */
    const move = async (span: number, height: number, seconds: number) => {
      await tab.sendPaired("touchMove", fingers(span, height), seconds);
      const last = tab.sentTo(tab.embedSession()).at(-1);
      return (last?.touchPoints ?? []) as ReadonlyArray<{
        readonly id: number;
        readonly x: number;
        readonly y: number;
      }>;
    };
    const zooms = () =>
      tab.harness.webContents.debugger.commands.filter(
        ({ method }) => method === "Emulation.setPageScaleFactor",
      );
    return { tab, move, zooms };
  }

  it.each([
    {
      at: "the smallest zoom, coming nearer",
      limits: SMALLEST,
      from: 200,
      to: 160,
    },
    { at: "the largest zoom, opening", limits: LARGEST, from: 160, to: 200 },
  ])(
    "goes on moving both fingers of a swipe of 240 px that Chromium took, at $at",
    async ({ limits, from, to }) => {
      const { tab, move } = await limitTab(limits, from, 400);
      const heights: number[][] = [];

      for (let k = 1; k <= 8; k += 1) {
        if (k === 3) tab.report(["landed", "joined", "taken"]);
        const told = await move(
          from + ((to - from) * k) / 8,
          400 - 30 * k,
          100.01 + 0.02 * k,
        );
        heights.push(told.map(({ y }) => y));
      }

      for (const [index, [first, second]] of heights.entries()) {
        if (index === 0) continue;
        const [firstBefore, secondBefore] = heights[index - 1] ?? [];
        expect(first).toBeLessThan(firstBefore ?? -Infinity);
        expect(second).toBeLessThan(secondBefore ?? -Infinity);
      }
    },
  );

  it.each([
    {
      pinch: "closing at the smallest zoom",
      limits: SMALLEST,
      from: 250,
      to: 85,
    },
    {
      pinch: "opening at the largest zoom",
      limits: LARGEST,
      from: 85,
      to: 250,
    },
  ])(
    "lets two fingers stand through a pinch that drifts 90 px, $pinch",
    async ({ limits, from, to }) => {
      const { tab, move, zooms } = await limitTab(limits, from, 300);
      const landed = tab.sentTo(tab.embedSession()).at(-1)?.touchPoints ?? [];
      tab.report(["landed", "joined", "taken"]);

      for (let k = 1; k <= 5; k += 1) {
        const told = await move(
          from + ((to - from) * k) / 5,
          300 + 18 * k,
          100.01 + 0.02 * k,
        );

        expect(told).toEqual(
          landed.map(({ id, x, y }: { id: number; x: number; y: number }) => ({
            id,
            x: expect.closeTo(x, 9),
            y: expect.closeTo(y, 9),
          })),
        );
      }
      expect(zooms()).toEqual([]);
    },
  );

  it.each([
    { lifts: "first", lifted: 0 },
    { lifts: "second", lifted: 1 },
  ])(
    "moves the staying finger a little before the $lifts one lifts, after two fingers that Chromium took closed by 18 px and then swiped up",
    async ({ lifted }) => {
      const { tab, move } = await limitTab(SMALLEST, 100, 400);
      tab.report(["landed", "joined", "taken"]);
      await move(82, 400, 100.03);
      for (let k = 1; k <= 3; k += 1)
        await move(82, 400 - 35 * k, 100.03 + 0.02 * k);
      const told = await move(82, 260, 100.11);
      const before = tab.sentTo(tab.embedSession()).length;

      await tab.sendPaired(
        "touchEnd",
        [{ id: lifted + 1, x: lifted === 0 ? 119 : 201, y: 260 }],
        100.2,
      );

      expect(tab.sentTo(tab.embedSession()).slice(before)).toEqual([
        {
          type: "touchMove",
          touchPoints: told.map((finger, index) =>
            index === lifted ? finger : { ...finger, x: finger.x + 0.5 },
          ),
        },
        { type: "touchEnd", touchPoints: [told[lifted]] },
      ]);
    },
  );

  it.each<{
    readonly when: string;
    readonly leave: (
      tab: { readonly report: (words: readonly string[]) => void },
      resolvePolicy: (value: PinchPolicyValue) => void,
    ) => Promise<void>;
  }>([
    {
      when: 'the embedded page reports "kept"',
      leave: async (tab, resolvePolicy) => {
        resolvePolicy(ALLOWED_POLICY);
        tab.report(["landed", "joined", "kept"]);
      },
    },
    {
      when: 'the embedded page reports "refused"',
      leave: async (tab, resolvePolicy) => {
        resolvePolicy(ALLOWED_POLICY);
        tab.report(["landed", "joined", "refused"]);
      },
    },
    {
      when: "the tab's policy refuses the pinch",
      leave: async (_tab, resolvePolicy) => {
        resolvePolicy({
          allowed: false,
          isKept: false,
          minScale: 1,
          maxScale: 1,
        });
        await new Promise<void>((resolve) => setImmediate(resolve));
      },
    },
  ])("goes on with a constant shift after $when", async ({ leave }) => {
    const pendingPolicy = Promise.withResolvers<PinchPolicyValue>();
    const tab = await embedHoldTab(pendingPolicy.promise);
    await tab.step("touchStart", [FIRST]);
    await tab.step("touchStart", [FIRST, SECOND]);
    await tab.step("touchMove", [{ id: 1, x: 100, y: 260 }, SECOND]);
    expect(tab.sentTo(tab.embedSession()).at(-1)).toEqual({
      type: "touchMove",
      touchPoints: [
        { id: 0, x: 75, y: 50 },
        { id: 1, x: 185, y: 50 },
      ],
    });

    await leave(tab, pendingPolicy.resolve);
    await tab.step("touchMove", [{ id: 1, x: 80, y: 260 }, SECOND]);

    expect(tab.sentTo(tab.embedSession()).at(-1)).toEqual({
      type: "touchMove",
      touchPoints: [
        { id: 0, x: 55, y: 50 },
        { id: 1, x: 185, y: 50 },
      ],
    });
  });

  it("never shifts two fingers on the tab's own page", async () => {
    const tab = await embedHoldTab(Promise.resolve(ALLOWED_POLICY));
    const onRootA = { id: 1, x: 100, y: 50 };
    const onRootB = { id: 2, x: 200, y: 50 };
    await tab.step("touchStart", [onRootA]);
    await tab.step("touchStart", [onRootA, onRootB]);

    await tab.step("touchMove", [{ id: 1, x: 90, y: 50 }, onRootB]);

    expect(
      tab.sentTo(undefined).filter(({ type }) => type === "touchMove"),
    ).toEqual([
      {
        type: "touchMove",
        touchPoints: [
          { id: 0, x: 90, y: 50 },
          { id: 1, x: 200, y: 50 },
        ],
      },
    ]);
  });

  it("rolls back the shift of a step Chromium refuses", async () => {
    const tab = await embedHoldTab(Promise.resolve(ALLOWED_POLICY));
    await tab.step("touchStart", [FIRST]);
    await tab.step("touchStart", [FIRST, SECOND]);
    const fake = tab.harness.webContents.debugger;
    const answer = fake.sendCommand;
    let isRefusing = true;
    fake.sendCommand = async (method, params, sessionId) => {
      if (isRefusing && params["type"] === "touchMove") {
        isRefusing = false;
        throw new Error("Refused.");
      }
      return answer(method, params, sessionId);
    };

    await expect(
      tab.harness.session.dispatch(
        ROOT_TARGET,
        touchCommand("touchMove", [{ id: 1, x: 70, y: 260 }, SECOND]),
      ),
    ).resolves.toMatchObject({ ok: false, error: { message: "Refused." } });
    tab.report(["landed", "joined", "taken"]);
    await tab.step("touchMove", [
      { id: 1, x: 90, y: 260 },
      { id: 2, x: 250, y: 260 },
    ]);

    const moves = tab
      .sentTo(tab.embedSession())
      .filter(({ type }) => type === "touchMove");
    expect(moves).toEqual([
      {
        type: "touchMove",
        touchPoints: [
          { id: 0, x: 80, y: 50 },
          { id: 1, x: 180, y: 50 },
        ],
      },
    ]);
  });

  /** A tab whose two fingers landed at 100.01 on the embedded page. */
  async function pairedSwipe() {
    const tab = await embedHoldTab(Promise.resolve(ALLOWED_POLICY));
    await tab.sendPaired("touchStart", [FIRST], 100);
    await tab.sendPaired("touchStart", [FIRST, SECOND], 100.01);
    let seen = tab.harness.touchCommands().length;
    /** Both fingers go to `y` in one move: where each step puts them, and when. */
    const swipeTo = async (y: number, seconds: number) => {
      await tab.sendPaired(
        "touchMove",
        [
          { ...FIRST, y },
          { ...SECOND, y },
        ],
        seconds,
      );
      const sent = tab.harness.touchCommands().slice(seen);
      seen += sent.length;
      return sent.map(({ params }) => ({
        fingers: params["touchPoints"],
        at: params["timestamp"],
      }));
    };
    return { report: tab.report, swipeTo };
  }

  /** A step with the first finger `way` px up, and the second one `behind` it. */
  const swiped = (way: number, behind: number, seconds: number) => ({
    fingers: [
      { id: 0, x: 80, y: expect.closeTo(50 - way, 9) },
      { id: 1, x: 180, y: expect.closeTo(50 - way + behind, 9) },
    ],
    at: expect.closeTo(seconds, 9),
  });

  it("sends a merged swipe of 110 px as the first finger's start alone and eight equal steps of both, each at its share of the move's time", async () => {
    const { swipeTo } = await pairedSwipe();

    const sent = await swipeTo(FIRST.y - 110, 100.2);

    const ways = Array.from(
      { length: 9 },
      (_, index) => PASSES_PX + ((110 - PASSES_PX) * index) / 8,
    );
    expect(sent).toEqual(
      ways.map((way) => swiped(way, PASSES_PX, 100.01 + (0.19 * way) / 110)),
    );
  });

  it("sends the 18 px that follow a merged swipe of 92 px 100 ms later in four steps", async () => {
    const { swipeTo } = await pairedSwipe();
    await swipeTo(FIRST.y - 92, 100.2);

    const sent = await swipeTo(FIRST.y - 110, 100.3);

    expect(sent).toEqual([
      swiped(96.5, PASSES_PX, 100.225),
      swiped(101, PASSES_PX, 100.25),
      swiped(105.5, PASSES_PX, 100.275),
      swiped(110, PASSES_PX, 100.3),
    ]);
  });

  it("sends the step past the slop as one move 160 ms after the landing, and cuts what follows by time", async () => {
    const { swipeTo } = await pairedSwipe();

    const passing = await swipeTo(FIRST.y - 20, 100.17);
    const following = await swipeTo(FIRST.y - 28, 100.295);

    const passed = 100.01 + (0.16 * PASSES_PX) / 20;
    // The first finger alone, and then both. The second stays behind by the slop.
    expect(passing).toEqual([
      swiped(PASSES_PX, PASSES_PX, passed),
      swiped(20, PASSES_PX, 100.17),
    ]);
    expect(following).toEqual(
      [1, 2, 3, 4].map((part) =>
        swiped(20 + 2 * part, PASSES_PX, 100.17 + 0.03125 * part),
      ),
    );
  });

  it("sends a swipe of 8 px that comes 125 ms after a scroll in four steps", async () => {
    const { report, swipeTo } = await pairedSwipe();
    await swipeTo(FIRST.y - 40, 100.03);
    report(["landed", "joined", "taken", "scroll"]);

    const sent = await swipeTo(FIRST.y - 48, 100.155);

    expect(sent).toEqual(
      [1, 2, 3, 4].map((part) =>
        swiped(40 + 2 * part, PASSES_PX, 100.03 + 0.03125 * part),
      ),
    );
  });

  it("puts no finger more than 12 px ahead when a pinch of 74 px each way comes in one move", async () => {
    const tab = await embedHoldTab(Promise.resolve(ALLOWED_POLICY));
    await tab.sendPaired("touchStart", [FIRST], 100);
    await tab.sendPaired("touchStart", [FIRST, SECOND], 100.01);
    const landed = tab.sentTo(tab.embedSession()).length;

    await tab.sendPaired(
      "touchMove",
      [
        { id: 1, x: FIRST.x - 74, y: FIRST.y },
        { id: 2, x: SECOND.x + 74, y: SECOND.y },
      ],
      100.2,
    );

    const sent = tab.sentTo(tab.embedSession()).slice(landed - 1);
    expect(
      longestStep(sent.map((step) => step.touchPoints)),
    ).toBeLessThanOrEqual(12);
    // The embedded page starts at (30, 210).
    expect(sent.at(-1)?.touchPoints).toEqual([
      { id: 0, x: 6, y: 50 },
      { id: 1, x: 254, y: 50 },
    ]);
    const times = tab.harness
      .touchCommands()
      .filter(
        ({ sessionId, params }) =>
          sessionId === tab.embedSession() && params["type"] === "touchMove",
      )
      .map(({ params }) => Number(params["timestamp"]));
    expect(times).toHaveLength(sent.length - 1);
    expect(times).toEqual([...new Set(times)].sort((a, b) => a - b));
    expect(times[0]).toBeGreaterThan(100.01);
    expect(times.at(-1)).toBe(100.2);
  });

  it("cuts a pinch of 74 px each way into the same parts of at most 12 page px in a tab zoomed to 2.25", async () => {
    const ZOOM = 2.25;
    const tab = await embedHoldTabOf(
      twoOopifScenes().map((document) =>
        document.frameId === "root" ? { ...document, scale: ZOOM } : document,
      ),
      Promise.resolve(ALLOWED_POLICY),
    );
    // The host's places are in the root's CSS pixels, whatever the zoom.
    await tab.sendPaired("touchStart", [FIRST], 100);
    await tab.sendPaired("touchStart", [FIRST, SECOND], 100.01);
    expect(tab.embedSession()).toBeDefined();
    const landed = tab.sentTo(tab.embedSession()).length;

    await tab.sendPaired(
      "touchMove",
      [
        { id: 1, x: FIRST.x - 74, y: FIRST.y },
        { id: 2, x: SECOND.x + 74, y: SECOND.y },
      ],
      100.2,
    );

    const sent = tab.sentTo(tab.embedSession()).slice(landed - 1);
    // As many as for 74 px at zoom 1.
    expect(sent.slice(1)).toHaveLength(Math.ceil(74 / 12));
    // In the embedded page's pixels. The command divides them by the zoom, and
    // tells the second finger that many times as far from the first.
    const places = sent.map(({ touchPoints }) =>
      touchPoints.map(
        (finger: { id: number; x: number; y: number }, _, all) => ({
          id: finger.id,
          x: all[0].x * ZOOM + (finger.x - all[0].x),
          y: all[0].y * ZOOM + (finger.y - all[0].y),
        }),
      ),
    );
    expect(longestStep(places)).toBeLessThanOrEqual(12);
    // The embedded page starts at (30, 210).
    expect(places.at(-1)).toEqual([
      { id: 0, x: expect.closeTo(6, 9), y: expect.closeTo(50, 9) },
      { id: 1, x: expect.closeTo(254, 9), y: expect.closeTo(50, 9) },
    ]);
  });

  it.each([
    {
      move: "a swipe of 60 px",
      words: [],
      first: { id: 1, x: 110, y: 200 },
      second: { id: 2, x: 210, y: 200 },
      // The first finger's start, then five, as 133 ms of the 190 remain.
      count: 6,
      y: -10,
    },
    {
      move: "a swipe of 60 px that parts the fingers by 20 px a side",
      words: [],
      first: { id: 1, x: 90, y: 200 },
      second: { id: 2, x: 230, y: 200 },
      // The first finger's start, then as many as the time left of 190 ms asks.
      count: 5,
      // Of the 60, what the parting accounts for is held back.
      y: 10,
    },
    {
      move: "a pinch of 74 px each way that the page keeps",
      words: ["landed", "joined", "kept"],
      first: { id: 1, x: 36, y: 260 },
      second: { id: 2, x: 284, y: 260 },
      count: 1,
      y: 50,
    },
  ])(
    "sends $move to an embedded page in $count",
    async ({ words, first, second, count, y }) => {
      const tab = await embedHoldTab(Promise.resolve(ALLOWED_POLICY));
      await tab.sendPaired("touchStart", [FIRST], 100);
      await tab.sendPaired("touchStart", [FIRST, SECOND], 100.01);
      tab.report(words);
      const landed = tab.sentTo(tab.embedSession()).length;

      await tab.sendPaired("touchMove", [first, second], 100.2);

      const moves = tab.sentTo(tab.embedSession()).slice(landed);
      expect(moves.map(({ type }) => type)).toEqual(
        Array.from({ length: count }, () => "touchMove"),
      );
      // The embedded page starts at (30, 210).
      expect(moves.at(-1)?.touchPoints).toMatchObject([{ y }, {}]);
    },
  );

  /** From a paired host, the second finger lands while the first scrolls. */
  async function joinedScroll(density: number) {
    const pinch = Promise.withResolvers<PinchPolicyValue>();
    const tab = await embedHoldTab(pinch.promise);
    if (density !== 1) {
      await tab.harness.session.setViewportDensityOverride({
        width: 390,
        height: 844,
        deviceScaleFactor: density,
        scale: density,
        boxScale: density,
      });
    }
    await tab.pairedStep("touchStart", [FIRST]);
    tab.report(["landed", "taken", "scroll"]);
    await tab.pairedStep("touchMove", [{ ...FIRST, y: 240 }]);
    const before = tab.harness.touchCommands().length;
    await tab.pairedStep("touchStart", [{ ...FIRST, y: 240 }, SECOND]);
    /** Every touch step since, with the lifts that even Chromium's count. */
    const commands = () =>
      tab.harness
        .touchCommands()
        .slice(before)
        .map(({ params }) => params);
    const sent = () =>
      commands().map(({ type, touchPoints }) => ({ type, touchPoints }));
    return { tab, commands, sent, answerPinch: pinch.resolve };
  }

  const JOINED = {
    type: "touchStart",
    touchPoints: [
      { id: 0, x: 80, y: 30 },
      { id: 1, x: 180, y: 50 },
    ],
  };
  const EVENED_OUT = {
    type: "touchEnd",
    touchPoints: [expect.objectContaining({ id: UNUSED_TOUCH_ID })],
  };

  it("lets a scroll go on with a second finger that joins it, for a host that sends both in one step", async () => {
    const { tab, sent } = await joinedScroll(1);

    await tab.pairedStep("touchMove", [
      { ...FIRST, y: 230 },
      { ...SECOND, y: 250 },
    ]);

    expect(sent()).toEqual([
      JOINED,
      EVENED_OUT,
      {
        type: "touchMove",
        touchPoints: [
          { id: 0, x: 80, y: 20 },
          { id: 1, x: 180, y: 40 },
        ],
      },
    ]);
  });

  it("lands both fingers anew at their true places once those that scrolled on together pinch, and then zooms the tab", async () => {
    const { tab, commands, sent, answerPinch } = await joinedScroll(2);
    answerPinch(ALLOWED_POLICY);
    tab.report(["joined"]);
    await tab.pairedStep("touchMove", [
      { id: 1, x: 100, y: 240 },
      { id: 2, x: 220, y: 260 },
    ]);

    expect(sent()).toEqual([
      {
        type: "touchStart",
        touchPoints: [
          { id: 0, x: 80, y: 40 },
          { id: 1, x: 180, y: 50 },
        ],
      },
      EVENED_OUT,
      { type: "touchCancel", touchPoints: [] },
      { type: "touchStart", touchPoints: JOINED.touchPoints.slice(0, 1) },
      JOINED,
      {
        type: "touchMove",
        touchPoints: [
          { id: 0, x: 70, y: 30 },
          { id: 1, x: 190, y: 50 },
        ],
      },
      EVENED_OUT,
    ]);
    // They land where and when they last were, so the move has a speed.
    const [joined, , ...anew] = commands().map(({ timestamp }) => timestamp);
    expect(joined).toBeLessThan(5.048);
    expect(anew.slice(0, 3)).toEqual([joined, joined, joined]);
    expect(anew[3]).toBeCloseTo(5.064);

    tab.report(["landed", "joined", "taken"]);
    await tab.pairedStep("touchMove", [
      { id: 1, x: 70, y: 240 },
      { id: 2, x: 250, y: 260 },
    ]);
    expect(
      tab.harness.webContents.debugger.commands.map(({ method }) => method),
    ).toContain("Emulation.setPageScaleFactor");
  });

  it("lands both fingers anew where they are, not where the held scroll before told them, and holds them from there", async () => {
    const tab = await embedHoldTab(Promise.resolve(ALLOWED_POLICY));
    await tab.pairedStep("touchStart", [FIRST]);
    tab.report(["landed", "taken", "scroll"]);
    await tab.pairedStep("touchMove", [{ ...FIRST, y: 240 }]);
    await tab.pairedStep("touchStart", [{ ...FIRST, y: 240 }, SECOND]);
    tab.report(["joined"]);
    // Too little for a pinch.
    await tab.pairedStep("touchMove", [{ id: 1, x: 108, y: 238 }, SECOND]);
    // The embedded page starts at (30, 210).
    const first = { id: 0, x: 78, y: expect.closeTo(28, 9) };
    const second = { id: 1, x: 180, y: 50 };
    const before = tab.sentTo(tab.embedSession());
    expect(before.at(-1)?.type).toBe("touchMove");
    expect(before.at(-1)?.touchPoints[0].x).toBeGreaterThan(first.x + 0.5);

    await tab.pairedStep("touchMove", [
      { id: 1, x: 96, y: 234 },
      { id: 2, x: 220, y: 256 },
    ]);

    expect(tab.sentTo(tab.embedSession()).slice(before.length)).toEqual([
      { type: "touchCancel", touchPoints: [] },
      { type: "touchStart", touchPoints: [first] },
      { type: "touchStart", touchPoints: [first, second] },
      {
        type: "touchMove",
        touchPoints: [
          // Without the 1 px to the left and 4 px up of their middle.
          { ...first, x: 67 },
          { ...second, x: 191 },
        ],
      },
    ]);
  });

  it.each([
    { busy: "the embedded page", says: "no", lands: false },
    { busy: "the embedded page", says: "yes", lands: true },
    { busy: "the page around it", says: "no", lands: false },
    { busy: "the page around it", says: "yes", lands: true },
  ])(
    "lets fingers that part scroll on until $busy says whether it allows a pinch: $says",
    async ({ busy, says, lands }) => {
      const { tab, sent, answerPinch } = await joinedScroll(1);
      const isAllowed = says === "yes";
      if (busy === "the embedded page") answerPinch(ALLOWED_POLICY);
      else tab.report(["joined"]);
      const part = (by: number) =>
        tab.pairedStep("touchMove", [
          { id: 1, x: 110 - by, y: 240 },
          { id: 2, x: 210 + by, y: 260 },
        ]);
      await part(20);
      await part(30);
      // The first step goes out in two parts.
      expect(sent().map(({ type }) => type)).toEqual([
        "touchStart",
        "touchEnd",
        "touchMove",
        "touchMove",
        "touchMove",
      ]);

      if (busy === "the embedded page")
        tab.report(isAllowed ? ["joined"] : ["joined", "refused"]);
      else
        answerPinch({
          ...ALLOWED_POLICY,
          allowed: isAllowed,
          isKept: !isAllowed,
        });
      await part(40);
      expect(sent().some(({ type }) => type === "touchCancel")).toBe(lands);
    },
  );

  it("leaves both fingers scrolling when they part on a page whose style keeps a pinch", async () => {
    const { tab, sent, answerPinch } = await joinedScroll(1);
    answerPinch(ALLOWED_POLICY);
    tab.report(["joined", "refused"]);

    await tab.pairedStep("touchMove", [
      { id: 1, x: 90, y: 240 },
      { id: 2, x: 230, y: 260 },
    ]);

    expect(sent().map(({ type }) => type)).toEqual([
      "touchStart",
      "touchEnd",
      "touchMove",
    ]);
  });

  it.each([
    {
      what: "lands both fingers of a pinch anew for a host that sends both in one step",
      isPaired: true,
      sent: ["touchCancel", "touchStart", "touchStart", "touchMove"],
    },
    {
      what: "lets the fingers of a pinch go on for an older host",
      isPaired: false,
      sent: ["touchMove"],
    },
  ])(
    "$what, where the page told only after the second one landed that Chromium has the first",
    async ({ isPaired, sent }) => {
      const tab = await embedHoldTab(Promise.resolve(ALLOWED_POLICY));
      const step = isPaired ? tab.pairedStep : tab.step;
      await step("touchStart", [FIRST]);
      await step("touchStart", [FIRST, SECOND]);
      tab.report(["landed", "taken", "joined"]);
      const before = tab.sentTo(tab.embedSession()).length;

      await step("touchMove", [
        { id: 1, x: 100, y: 260 },
        { id: 2, x: 220, y: 260 },
      ]);

      expect(
        tab
          .sentTo(tab.embedSession())
          .slice(before)
          .map(({ type }) => type),
      ).toEqual(sent);
    },
  );

  it("asks the page anew about a finger that joins two it had let go", async () => {
    const tab = await embedHoldTab(Promise.resolve(ALLOWED_POLICY));
    await tab.pairedStep("touchStart", [FIRST]);
    await tab.pairedStep("touchStart", [FIRST, SECOND]);
    tab.report(["landed", "joined", "taken", "scroll"]);
    await tab.pairedStep("touchEnd", [SECOND]);
    await tab.pairedStep("touchStart", [FIRST, { ...SECOND, id: 3 }]);
    const before = tab.sentTo(tab.embedSession()).length;

    await tab.pairedStep("touchMove", [
      { id: 1, x: 100, y: 260 },
      { id: 3, x: 220, y: 260 },
    ]);
    tab.report(["joined"]);
    await tab.pairedStep("touchMove", [
      { id: 1, x: 90, y: 260 },
      { id: 3, x: 230, y: 260 },
    ]);

    expect(
      tab
        .sentTo(tab.embedSession())
        .slice(before)
        .map(({ type }) => type),
    ).toEqual([
      "touchMove",
      "touchCancel",
      "touchStart",
      "touchStart",
      "touchMove",
    ]);
  });

  it("clears an earlier shift when a second finger lands anew after Chromium took the first", async () => {
    const tab = await embedHoldTab(Promise.resolve(ALLOWED_POLICY));
    await tab.step("touchStart", [FIRST]);
    await tab.step("touchStart", [FIRST, SECOND]);
    await tab.step("touchMove", [{ id: 1, x: 100, y: 260 }, SECOND]);
    await tab.step("touchEnd", [SECOND]);
    tab.report(["landed", "taken"]);
    const before = tab.sentTo(tab.embedSession()).length;

    await tab.step("touchStart", [
      { id: 1, x: 100, y: 260 },
      { id: 3, x: 210, y: 260 },
    ]);

    expect(tab.sentTo(tab.embedSession()).slice(before)).toEqual([
      { type: "touchCancel", touchPoints: [] },
      { type: "touchStart", touchPoints: [{ id: 0, x: 70, y: 50 }] },
      {
        type: "touchStart",
        touchPoints: [
          { id: 0, x: 70, y: 50 },
          { id: 1, x: 180, y: 50 },
        ],
      },
    ]);
  });
});

describe("a finger held in an embedded page", () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  const HELD = { id: 1, x: 100, y: 260 };

  /** `allowing` is the document that hears the finger; any other refuses. */
  async function heldTab(allowing: number) {
    const harness = new TouchSceneHarness(twoOopifScenes());
    await harness.ready();
    const { session, webContents } = harness;
    const asked: { sessionId: string | undefined; contextId: unknown }[] = [];
    const held = Promise.withResolvers<void>();
    const answer = webContents.debugger.sendCommand;
    webContents.debugger.sendCommand = async (method, params, sessionId) => {
      const sent = await answer(method, params, sessionId);
      if (!String(params["expression"]).includes("?.prepareLongPress("))
        return sent;
      const { contextId } = params;
      asked.push({ sessionId, contextId });
      if (asked.length === 1) await held.promise;
      const allowed = contextId === allowing;
      return {
        result: { value: { allowed, clientX: 0, clientY: 0, hadFocus: false } },
      };
    };
    session.subscribeTouchGestures({
      touchGesture: () => undefined,
      touchGlide: () => undefined,
    });
    await session.setTouchEmulation(true);
    vi.useFakeTimers();
    const step = async (
      type: TouchCommand["type"],
      points: TouchCommand["touchPoints"],
    ): Promise<void> => {
      const command = touchCommand(type, points);
      session.touchArrived(command, false);
      await expect(
        session.dispatch(ROOT_TARGET, command),
      ).resolves.toMatchObject({ ok: true });
    };
    await step("touchStart", [HELD]);
    const embedSession = harness.sessionByFrameId.get("oopif-a");
    /** The document of `contextId` tells that a finger landed in it. */
    const hears = (sessionId: string | undefined, contextId: number): void => {
      webContents.debugger.emitMessage(
        "Runtime.bindingCalled",
        {
          name: "traycerTouchGestureReport",
          payload: JSON.stringify({ type: "contact" }),
          executionContextId: contextId,
        },
        sessionId,
      );
    };
    const clicks = () =>
      webContents.debugger.commands
        .filter(
          ({ method, params }) =>
            method === "Input.dispatchMouseEvent" &&
            params["button"] === "right",
        )
        .map(({ params }) => ({
          type: params["type"],
          x: params["x"],
          y: params["y"],
        }));
    return { harness, embedSession, asked, hears, clicks, step, held };
  }

  it("asks the document of another site that says the finger landed there, however late, and clicks at the finger", async () => {
    const tab = await heldTab(7);
    tab.held.resolve();
    // The same number in the tab's own process is another document.
    tab.hears(undefined, 7);
    await vi.advanceTimersByTimeAsync(700);
    expect(tab.asked).toEqual([]);

    tab.hears(tab.embedSession, 7);
    await vi.advanceTimersByTimeAsync(0);
    expect(tab.asked).toEqual([{ sessionId: tab.embedSession, contextId: 7 }]);
    expect(tab.clicks()).toEqual([
      { type: "mousePressed", x: HELD.x, y: HELD.y },
      { type: "mouseReleased", x: HELD.x, y: HELD.y },
    ]);
    await tab.step("touchEnd", []);
    expect(tab.harness.touchCommands().at(-1)).toMatchObject({
      sessionId: tab.embedSession,
      params: { type: "touchCancel" },
    });
  });

  it("asks once more when a busy page first told of the finger before", async () => {
    const tab = await heldTab(8);
    tab.hears(tab.embedSession, 7);
    await vi.advanceTimersByTimeAsync(501);
    tab.hears(tab.embedSession, 8);
    tab.held.resolve();
    await vi.advanceTimersByTimeAsync(0);

    expect(tab.asked.map(({ contextId }) => contextId)).toEqual([7, 8]);
    expect(tab.clicks()).toHaveLength(2);
  });

  it("puts the script in an embedded page before it is asked what its first finger waits for", async () => {
    const tab = await heldTab(7);
    const { commands } = tab.harness.webContents.debugger;
    const first = (method: string): number =>
      commands.findIndex(
        (command) =>
          command.method === method &&
          command.sessionId === tab.embedSession &&
          !String(command.params["source"]).includes("EmbedScroll"),
      );
    expect(first("Page.addScriptToEvaluateOnNewDocument")).toBeGreaterThan(-1);
    expect(first("Page.addScriptToEvaluateOnNewDocument")).toBeLessThan(
      first("Emulation.setTouchEmulationEnabled"),
    );
  });
});

describe("two tabs of one window", () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  const OWN_POINT = { id: 1, x: 100, y: 600 };
  const SECOND_POINT = { id: 2, x: 200, y: 600 };
  const EMBED_POINT = { id: 7, x: 100, y: 260 };
  const OPEN_LINK_ACTION: BrowserCdpCommand = {
    kind: "cdpTouchMenuAction",
    frameDocument: null,
    action: "openLink",
    text: null,
  };
  const REFUSED_TOUCH_RESULT = {
    kind: "cdpDispatchTouchEvent",
    ok: false,
    error: {
      kind: "cdp_error",
      message: NATIVE_POINTER_DOCUMENT_CHANGED_MESSAGE,
      code: null,
    },
  };

  interface WindowTab {
    readonly harness: TouchSceneHarness;
    readonly release: () => void;
    readonly sentTypes: () => readonly unknown[];
  }

  interface HeldCommand {
    readonly reached: Promise<void>;
    readonly release: () => void;
  }

  function placeInWindow(
    harness: TouchSceneHarness,
    windowHost: object | null,
  ): void {
    Object.defineProperty(harness.webContents, "hostWebContents", {
      value: windowHost,
      configurable: true,
    });
  }

  async function openTab(windowHost: object): Promise<WindowTab> {
    const harness = new TouchSceneHarness(twoOopifScenes());
    placeInWindow(harness, windowHost);
    const release = await harness.ready();
    harness.webContents.debugger.commands.length = 0;
    return {
      harness,
      release,
      sentTypes: () =>
        harness.touchCommands().map(({ params }) => params["type"]),
    };
  }

  function settledOf<T>(work: Promise<T>): readonly T[] {
    const settled: T[] = [];
    void work.then((value) => {
      settled.push(value);
    });
    return settled;
  }

  /** Holds the next matching command without replacing earlier `sendCommand` wrappers. */
  function holdNextCommand(
    harness: TouchSceneHarness,
    matches: (command: RecordedCommand) => boolean,
  ): HeldCommand {
    const reached = Promise.withResolvers<void>();
    const released = Promise.withResolvers<void>();
    let matched = false;
    const previous = harness.webContents.debugger.sendCommand;
    harness.webContents.debugger.sendCommand = async (
      method,
      params,
      sessionId,
    ) => {
      const answer = await previous(method, params, sessionId);
      if (!matched && matches({ method, params, sessionId })) {
        matched = true;
        reached.resolve();
        await released.promise;
      }
      return answer;
    };
    return { reached: reached.promise, release: released.resolve };
  }

  /** Leaves the next matching command unanswered until the debugger detaches, which rejects it as Chromium does. */
  function leaveNextUnanswered(
    harness: TouchSceneHarness,
    matches: (command: RecordedCommand) => boolean,
  ): Promise<void> {
    const reached = Promise.withResolvers<void>();
    let matched = false;
    const previous = harness.webContents.debugger.sendCommand;
    harness.webContents.debugger.sendCommand = (method, params, sessionId) => {
      const answer = previous(method, params, sessionId);
      if (!matched && matches({ method, params, sessionId })) {
        matched = true;
        reached.resolve();
        return new Promise<never>((_resolve, reject) => {
          const onDetach = (): void => {
            harness.webContents.debugger.off("detach", onDetach);
            reject(new Error("target closed while handling command"));
          };
          harness.webContents.debugger.on("detach", onDetach);
        });
      }
      return answer;
    };
    return reached.promise;
  }

  const isTouchOfType =
    (type: "touchStart" | "touchMove" | "touchEnd" | "touchCancel") =>
    (command: RecordedCommand): boolean =>
      command.method === "Input.dispatchTouchEvent" &&
      command.params["type"] === type;

  function whenCommand(
    harness: TouchSceneHarness,
    matches: (command: RecordedCommand) => boolean,
  ): Promise<RecordedCommand> {
    const seen = Promise.withResolvers<RecordedCommand>();
    const previous = harness.webContents.debugger.sendCommand;
    harness.webContents.debugger.sendCommand = (method, params, sessionId) => {
      const command = { method, params, sessionId };
      if (matches(command)) seen.resolve(command);
      return previous(method, params, sessionId);
    };
    return seen.promise;
  }

  async function prepareLinkMenu(tab: WindowTab): Promise<void> {
    const { session, webContents } = tab.harness;
    const previous = webContents.debugger.sendCommand;
    webContents.debugger.sendCommand = async (method, params, sessionId) => {
      const answer = await previous(method, params, sessionId);
      if (
        method === "Runtime.evaluate" &&
        typeof params["expression"] === "string" &&
        params["expression"].includes("openLinkPoint(")
      ) {
        return { result: { value: { x: 120, y: 240 } } };
      }
      return answer;
    };
    await session.setTouchEmulation(true);
    for (const payload of [
      { type: "ready" },
      { type: "contact" },
      {
        type: "menu",
        id: 1,
        target: "link",
        href: "https://example.test/link",
        linkText: "Open",
        src: null,
        rect: { x: 100, y: 220, width: 40, height: 20 },
      },
    ]) {
      webContents.debugger.emitMessage(
        "Runtime.bindingCalled",
        {
          name: "traycerTouchGestureReport",
          executionContextId: 7,
          payload: JSON.stringify(payload),
        },
        undefined,
      );
    }
    webContents.debugger.commands.length = 0;
  }

  it("waits up to 1,499 ms for a finger on another tab of the window, then sends the press, move, and lift in order", async () => {
    vi.useFakeTimers();
    const windowHost = {};
    const a = await openTab(windowHost);
    const b = await openTab(windowHost);
    await a.harness.session.dispatch(
      ROOT_TARGET,
      touchCommand("touchStart", [OWN_POINT]),
    );

    const startB = b.harness.session.dispatch(
      ROOT_TARGET,
      touchCommand("touchStart", [OWN_POINT]),
    );
    const startSettled = settledOf(startB);
    await vi.advanceTimersByTimeAsync(1_499);
    expect(startSettled).toEqual([]);
    expect(b.sentTypes()).toEqual([]);

    await a.harness.session.dispatch(ROOT_TARGET, touchCommand("touchEnd", []));

    await expect(startB).resolves.toMatchObject({ ok: true });
    await expect(
      b.harness.session.dispatch(
        ROOT_TARGET,
        touchCommand("touchMove", [{ id: 1, x: 130, y: 620 }]),
      ),
    ).resolves.toMatchObject({ ok: true });
    await expect(
      b.harness.session.dispatch(ROOT_TARGET, touchCommand("touchEnd", [])),
    ).resolves.toMatchObject({ ok: true });
    expect(b.sentTypes()).toEqual(["touchStart", "touchMove", "touchEnd"]);
    a.release();
    b.release();
  });

  it.each([
    { start: "a finger without a time", points: [OWN_POINT], timestamp: null },
    {
      start: "two fingers at once",
      points: [OWN_POINT, SECOND_POINT],
      timestamp: 10,
    },
  ])(
    "refuses $start after 1,500 ms while another tab holds the window, without entering around, sending commands, or renewing",
    async ({ points, timestamp }) => {
      vi.useFakeTimers();
      const windowHost = {};
      const a = await openTab(windowHost);
      const b = await openTab(windowHost);
      const aroundCalls: number[] = [];
      const renew = vi.spyOn(b.harness.session, "renewAttachment");
      const detach = vi.spyOn(b.harness.webContents.debugger, "detach");
      await a.harness.session.dispatch(
        ROOT_TARGET,
        touchCommand("touchStart", [OWN_POINT]),
      );
      b.harness.webContents.debugger.commands.length = 0;

      const startB = b.harness.session.dispatchAround(
        ROOT_TARGET,
        { ...touchCommand("touchStart", points), timestamp },
        b.harness.session.inputResetCount(),
        (send) => {
          aroundCalls.push(1);
          return send(1);
        },
        () => null,
      );
      const startSettled = settledOf(startB);
      await vi.advanceTimersByTimeAsync(1_499);
      expect(startSettled).toEqual([]);

      await vi.advanceTimersByTimeAsync(1);
      await expect(startB).resolves.toEqual(REFUSED_TOUCH_RESULT);
      expect(b.harness.webContents.debugger.commands).toEqual([]);
      expect(aroundCalls).toEqual([]);
      expect(renew).not.toHaveBeenCalled();
      expect(detach).not.toHaveBeenCalled();
      a.release();
      b.release();
    },
  );

  /** A tab whose lone finger the window's other tab has kept out for 1.5 s. */
  async function openHeldTap() {
    vi.useFakeTimers();
    const windowHost = {};
    const a = await openTab(windowHost);
    const b = await openTab(windowHost);
    await a.harness.session.dispatch(
      ROOT_TARGET,
      touchCommand("touchStart", [OWN_POINT]),
    );
    const stepB = (
      type: TouchCommand["type"],
      points: readonly TouchCommand["touchPoints"][number][],
      timestamp: number,
    ) =>
      b.harness.session.dispatch(ROOT_TARGET, {
        ...touchCommand(type, points),
        timestamp,
      });
    let startRefusal: string | null = null;
    const start = b.harness.session.dispatchAround(
      ROOT_TARGET,
      { ...touchCommand("touchStart", [OWN_POINT]), timestamp: 10 },
      b.harness.session.inputResetCount(),
      (send) => send(1),
      () => startRefusal,
    );
    await vi.advanceTimersByTimeAsync(1_500);
    await expect(start).resolves.toMatchObject({ ok: true });
    return {
      a,
      b,
      stepB,
      invalidateStart: (message: string): void => {
        startRefusal = message;
      },
      release: (): void => {
        a.release();
        b.release();
      },
    };
  }

  it("holds a lone finger after 1,500 ms without the page or the window's touch, and has its tap clicked where it landed", async () => {
    const { a, b, stepB, release } = await openHeldTap();
    const issuedAt = b.harness.session.inputResetCount();
    await expect(
      stepB("touchMove", [{ ...OWN_POINT, x: OWN_POINT.x + 12 }], 10.2),
    ).resolves.toMatchObject({ ok: true });
    // The window is free for the other tab's next finger.
    for (const [type, points] of [
      ["touchEnd", []],
      ["touchStart", [OWN_POINT]],
    ] as const)
      await a.harness.session.dispatch(ROOT_TARGET, touchCommand(type, points));
    expect(a.sentTypes()).toEqual(["touchStart", "touchEnd", "touchStart"]);
    expect(b.harness.session.takeRefusedTap()).toBeNull();

    await expect(stepB("touchEnd", [], 10.499)).resolves.toMatchObject({
      ok: true,
    });

    const tap = b.harness.session.takeRefusedTap();
    expect(tap).toEqual({
      x: OWN_POINT.x,
      y: OWN_POINT.y,
      issuedAt,
      refusal: expect.any(Function),
    });
    if (tap === null) throw new Error("expected a refused tap");
    expect(tap.refusal()).toBeNull();
    expect(b.harness.session.takeRefusedTap()).toBeNull();
    expect(b.sentTypes()).toEqual([]);
    release();
  });

  it("preserves a held start's refusal until its fallback click", async () => {
    const { b, stepB, invalidateStart, release } = await openHeldTap();
    invalidateStart("the page changed before the fallback click");

    await expect(stepB("touchEnd", [], 10.2)).resolves.toMatchObject({
      ok: true,
    });

    const tap = b.harness.session.takeRefusedTap();
    if (tap === null) throw new Error("expected a refused tap");
    expect(tap.refusal()).toBe("the page changed before the fallback click");
    expect(b.sentTypes()).toEqual([]);
    release();
  });

  it.each([
    { how: "lifts after 500 ms", type: "touchEnd", points: [], at: 10.5 },
    { how: "is cancelled", type: "touchCancel", points: [], at: 10.1 },
    {
      how: "lifts beyond the slop",
      type: "touchEnd",
      points: [{ ...OWN_POINT, x: OWN_POINT.x + 13 }],
      at: 10.1,
    },
  ] as const)(
    "answers a held finger that $how without a click",
    async ({ type, points, at }) => {
      const { b, stepB, release } = await openHeldTap();

      await expect(stepB(type, points, at)).resolves.toMatchObject({
        ok: true,
      });

      expect(b.harness.session.takeRefusedTap()).toBeNull();
      expect(b.sentTypes()).toEqual([]);
      release();
    },
  );

  it.each([
    {
      how: "moves beyond the slop",
      type: "touchMove",
      points: [{ ...OWN_POINT, x: OWN_POINT.x + 13 }],
    },
    {
      how: "is joined by a second one",
      type: "touchStart",
      points: [OWN_POINT, SECOND_POINT],
    },
  ] as const)(
    "refuses a held finger that $how, and the rest of its press",
    async ({ type, points }) => {
      const { b, stepB, release } = await openHeldTap();

      await expect(stepB(type, points, 10.1)).resolves.toEqual(
        REFUSED_TOUCH_RESULT,
      );
      await expect(stepB("touchMove", [OWN_POINT], 10.12)).resolves.toEqual(
        REFUSED_TOUCH_RESULT,
      );
      await expect(
        stepB("touchStart", [OWN_POINT, SECOND_POINT], 10.14),
      ).resolves.toEqual(REFUSED_TOUCH_RESULT);
      await stepB("touchEnd", [], 10.16);

      expect(b.harness.session.takeRefusedTap()).toBeNull();
      expect(b.sentTypes()).not.toContain("touchStart");
      release();
    },
  );

  it("sends a new finger to the page in place of a held one once the window is free", async () => {
    const { a, b, stepB, release } = await openHeldTap();
    await a.harness.session.dispatch(ROOT_TARGET, touchCommand("touchEnd", []));

    await stepB("touchStart", [SECOND_POINT], 10.2);
    await stepB("touchEnd", [], 10.3);

    expect(b.sentTypes()).toEqual(["touchStart", "touchEnd"]);
    expect(b.harness.session.takeRefusedTap()).toBeNull();
    release();
  });

  it("forgets a held finger once the tab shows a new document", async () => {
    const { b, stepB, release } = await openHeldTap();

    b.harness.commitNavigation();
    await stepB("touchEnd", [], 10.1);

    expect(b.harness.session.takeRefusedTap()).toBeNull();
    release();
  });

  it.each(["touchEnd", "touchCancel"] as const)(
    "keeps another tab waiting before the first finger goes out, while touchStart is unanswered, and until %s is answered",
    async (finish) => {
      vi.useFakeTimers();
      const windowHost = {};
      const a = await openTab(windowHost);
      const b = await openTab(windowHost);
      const planHeld = holdNextCommand(
        a.harness,
        ({ method }) => method === "Page.getLayoutMetrics",
      );
      const startHeld = holdNextCommand(a.harness, isTouchOfType("touchStart"));
      const finishHeld = holdNextCommand(a.harness, isTouchOfType(finish));

      const startA = a.harness.session.dispatch(
        ROOT_TARGET,
        touchCommand("touchStart", [OWN_POINT]),
      );
      await planHeld.reached;

      const startB = b.harness.session.dispatch(
        ROOT_TARGET,
        touchCommand("touchStart", [OWN_POINT]),
      );
      const settledB = settledOf(startB);
      await vi.advanceTimersByTimeAsync(100);
      expect(settledB).toEqual([]);
      expect(b.sentTypes()).toEqual([]);

      planHeld.release();
      await startHeld.reached;
      await vi.advanceTimersByTimeAsync(100);
      expect(settledB).toEqual([]);
      expect(b.sentTypes()).toEqual([]);

      startHeld.release();
      await startA;
      const finishA = a.harness.session.dispatch(
        ROOT_TARGET,
        touchCommand(finish, []),
      );
      await finishHeld.reached;
      await vi.advanceTimersByTimeAsync(100);
      expect(settledB).toEqual([]);
      expect(b.sentTypes()).toEqual([]);

      finishHeld.release();
      await finishA;
      await expect(startB).resolves.toMatchObject({ ok: true });
      expect(b.sentTypes()).toEqual(["touchStart"]);
      a.release();
      b.release();
    },
  );

  it("blocks the first tab once the second holds the window, while letting a second finger on the holding tab straight through", async () => {
    vi.useFakeTimers();
    const windowHost = {};
    const a = await openTab(windowHost);
    const b = await openTab(windowHost);
    await a.harness.session.dispatch(
      ROOT_TARGET,
      touchCommand("touchStart", [OWN_POINT]),
    );
    await a.harness.session.dispatch(ROOT_TARGET, touchCommand("touchEnd", []));
    a.harness.webContents.debugger.commands.length = 0;

    await b.harness.session.dispatch(
      ROOT_TARGET,
      touchCommand("touchStart", [OWN_POINT]),
    );
    const refusedA = a.harness.session.dispatch(
      ROOT_TARGET,
      touchCommand("touchStart", [OWN_POINT]),
    );
    const settledA = settledOf(refusedA);

    await expect(
      b.harness.session.dispatch(
        ROOT_TARGET,
        touchCommand("touchStart", [OWN_POINT, SECOND_POINT]),
      ),
    ).resolves.toMatchObject({ ok: true });
    expect(b.sentTypes().filter((type) => type === "touchStart")).toEqual([
      "touchStart",
      "touchStart",
    ]);
    expect(settledA).toEqual([]);
    expect(a.sentTypes()).toEqual([]);

    await vi.advanceTimersByTimeAsync(1_500);
    await expect(refusedA).resolves.toEqual(REFUSED_TOUCH_RESULT);
    expect(a.sentTypes()).toEqual([]);

    const waitingA = a.harness.session.dispatch(
      ROOT_TARGET,
      touchCommand("touchStart", [OWN_POINT]),
    );
    await vi.advanceTimersByTimeAsync(200);
    expect(a.sentTypes()).toEqual([]);
    await b.harness.session.dispatch(ROOT_TARGET, touchCommand("touchEnd", []));
    await expect(waitingA).resolves.toMatchObject({ ok: true });
    expect(a.sentTypes()).toEqual(["touchStart"]);
    a.release();
    b.release();
  });

  it("hands the window to waiting tabs in the order they asked for it", async () => {
    vi.useFakeTimers();
    const windowHost = {};
    const a = await openTab(windowHost);
    const b = await openTab(windowHost);
    const c = await openTab(windowHost);
    const order: string[] = [];
    await a.harness.session.dispatch(
      ROOT_TARGET,
      touchCommand("touchStart", [OWN_POINT]),
    );

    const startB = b.harness.session
      .dispatch(ROOT_TARGET, touchCommand("touchStart", [OWN_POINT]))
      .then((result) => {
        order.push("B");
        return result;
      });
    await vi.advanceTimersByTimeAsync(10);
    const startC = c.harness.session
      .dispatch(ROOT_TARGET, touchCommand("touchStart", [OWN_POINT]))
      .then((result) => {
        order.push("C");
        return result;
      });
    const settledC = settledOf(startC);
    await vi.advanceTimersByTimeAsync(10);
    expect(b.sentTypes()).toEqual([]);
    expect(c.sentTypes()).toEqual([]);

    await a.harness.session.dispatch(ROOT_TARGET, touchCommand("touchEnd", []));
    await expect(startB).resolves.toMatchObject({ ok: true });
    await vi.advanceTimersByTimeAsync(100);
    expect(b.sentTypes()).toEqual(["touchStart"]);
    expect(settledC).toEqual([]);
    expect(c.sentTypes()).toEqual([]);

    const endBHeld = holdNextCommand(b.harness, isTouchOfType("touchEnd"));
    const endB = b.harness.session.dispatch(
      ROOT_TARGET,
      touchCommand("touchEnd", []),
    );
    await endBHeld.reached;
    await vi.advanceTimersByTimeAsync(10);
    expect(settledC).toEqual([]);

    endBHeld.release();
    await endB;
    await expect(startC).resolves.toMatchObject({ ok: true });
    expect(c.sentTypes()).toEqual(["touchStart"]);
    expect(order).toEqual(["B", "C"]);
    a.release();
    b.release();
    c.release();
  });

  it("keeps another tab out after a renewal starts on a hanging page until that page answers", async () => {
    vi.useFakeTimers();
    const windowHost = {};
    const a = await openTab(windowHost);
    const b = await openTab(windowHost);
    await a.harness.session.dispatch(
      ROOT_TARGET,
      touchCommand("touchStart", [OWN_POINT]),
    );
    const cancelHeld = holdNextCommand(a.harness, isTouchOfType("touchCancel"));
    const sizeHeld = holdNextCommand(
      a.harness,
      ({ method, sessionId }) =>
        method === "Page.getLayoutMetrics" && sessionId === undefined,
    );

    a.harness.session.renewAttachment();
    await cancelHeld.reached;

    const refusedB = b.harness.session.dispatch(
      ROOT_TARGET,
      touchCommand("touchStart", [OWN_POINT]),
    );
    await vi.advanceTimersByTimeAsync(1_500);
    await expect(refusedB).resolves.toEqual(REFUSED_TOUCH_RESULT);
    expect(b.sentTypes()).toEqual([]);

    const landingB = b.harness.session.dispatch(
      ROOT_TARGET,
      touchCommand("touchStart", [OWN_POINT]),
    );
    await vi.advanceTimersByTimeAsync(100);
    expect(b.sentTypes()).toEqual([]);

    cancelHeld.release();
    sizeHeld.release();
    await expect(landingB).resolves.toMatchObject({ ok: true });
    expect(b.sentTypes()).toEqual(["touchStart"]);
    a.release();
    b.release();
  });

  it.each([
    { state: "an unanswered touchStart", answered: false },
    { state: "a finger down after touchStart answered", answered: true },
  ])(
    "frees the window when the holding tab commits a new document with $state",
    async ({ answered }) => {
      vi.useFakeTimers();
      const windowHost = {};
      const a = await openTab(windowHost);
      const b = await openTab(windowHost);
      if (answered) {
        await a.harness.session.dispatch(
          ROOT_TARGET,
          touchCommand("touchStart", [OWN_POINT]),
        );
      } else {
        const startReached = leaveNextUnanswered(
          a.harness,
          isTouchOfType("touchStart"),
        );
        void a.harness.session.dispatch(
          ROOT_TARGET,
          touchCommand("touchStart", [OWN_POINT]),
        );
        await startReached;
      }

      const startB = b.harness.session.dispatch(
        ROOT_TARGET,
        touchCommand("touchStart", [OWN_POINT]),
      );
      await vi.advanceTimersByTimeAsync(100);
      expect(b.sentTypes()).toEqual([]);

      a.harness.session.notifyDocumentCommitted();

      await expect(startB).resolves.toMatchObject({ ok: true });
      expect(b.sentTypes()).toEqual(["touchStart"]);
      a.release();
      b.release();
    },
  );

  it("frees the window immediately when the holding tab disposes while owing an answer", async () => {
    vi.useFakeTimers();
    const windowHost = {};
    const a = await openTab(windowHost);
    const b = await openTab(windowHost);
    const startReached = leaveNextUnanswered(
      a.harness,
      isTouchOfType("touchStart"),
    );
    void a.harness.session.dispatch(
      ROOT_TARGET,
      touchCommand("touchStart", [OWN_POINT]),
    );
    await startReached;

    const startB = b.harness.session.dispatch(
      ROOT_TARGET,
      touchCommand("touchStart", [OWN_POINT]),
    );
    await vi.advanceTimersByTimeAsync(100);
    expect(b.sentTypes()).toEqual([]);

    a.harness.session.dispose();

    await expect(startB).resolves.toMatchObject({ ok: true });
    expect(b.sentTypes()).toEqual(["touchStart"]);
    a.release();
    b.release();
  });

  it("keeps another tab out when the holding tab detaches its debugger while owing an answer, until it has ended its old finger", async () => {
    vi.useFakeTimers();
    const windowHost = {};
    const a = await openTab(windowHost);
    const b = await openTab(windowHost);
    const startReached = leaveNextUnanswered(
      a.harness,
      isTouchOfType("touchStart"),
    );
    void a.harness.session.dispatch(
      ROOT_TARGET,
      touchCommand("touchStart", [OWN_POINT]),
    );
    await startReached;

    const startB = b.harness.session.dispatch(
      ROOT_TARGET,
      touchCommand("touchStart", [OWN_POINT]),
    );
    const settledB = settledOf(startB);
    await vi.advanceTimersByTimeAsync(100);
    expect(b.sentTypes()).toEqual([]);

    const metricsHeld = holdNextCommand(
      a.harness,
      ({ method }) => method === "Page.getLayoutMetrics",
    );
    a.harness.webContents.debugger.emitDetach("target closed");
    await vi.advanceTimersByTimeAsync(0);
    await metricsHeld.reached;
    await vi.advanceTimersByTimeAsync(100);
    expect(settledB).toEqual([]);
    expect(b.sentTypes()).toEqual([]);

    metricsHeld.release();
    await vi.advanceTimersByTimeAsync(350);
    await expect(startB).resolves.toMatchObject({ ok: true });
    await vi.advanceTimersByTimeAsync(0);
    expect(b.sentTypes()).toEqual(["touchStart"]);
    a.release();
    b.release();
  });

  it.each([
    {
      how: "takes the new window",
      finishOldWindow: async (tab: WindowTab) => {
        await expect(
          tab.harness.session.dispatch(
            ROOT_TARGET,
            touchCommand("touchStart", [OWN_POINT, SECOND_POINT]),
          ),
        ).resolves.toMatchObject({ ok: true });
      },
    },
    {
      how: "ends its touch",
      finishOldWindow: async (tab: WindowTab) => {
        await expect(
          tab.harness.session.dispatch(
            ROOT_TARGET,
            touchCommand("touchEnd", []),
          ),
        ).resolves.toMatchObject({ ok: true });
      },
    },
    {
      how: "disposes",
      finishOldWindow: (tab: WindowTab) => {
        tab.harness.session.dispose();
        return Promise.resolve();
      },
    },
  ])(
    "frees the original window when the holding tab moves to another window and $how, without blocking across windows",
    async ({ finishOldWindow }) => {
      vi.useFakeTimers();
      const firstWindow = {};
      const secondWindow = {};
      const a = await openTab(firstWindow);
      const b = await openTab(firstWindow);
      const otherWindowTab = await openTab(secondWindow);
      await a.harness.session.dispatch(
        ROOT_TARGET,
        touchCommand("touchStart", [OWN_POINT]),
      );

      // A tab in a different window touches freely while the first window is held.
      await expect(
        otherWindowTab.harness.session.dispatch(
          ROOT_TARGET,
          touchCommand("touchStart", [OWN_POINT]),
        ),
      ).resolves.toMatchObject({ ok: true });
      expect(otherWindowTab.sentTypes()).toEqual(["touchStart"]);
      await otherWindowTab.harness.session.dispatch(
        ROOT_TARGET,
        touchCommand("touchEnd", []),
      );

      const startB = b.harness.session.dispatch(
        ROOT_TARGET,
        touchCommand("touchStart", [OWN_POINT]),
      );
      await vi.advanceTimersByTimeAsync(100);
      expect(b.sentTypes()).toEqual([]);

      placeInWindow(a.harness, secondWindow);
      await finishOldWindow(a);

      await expect(startB).resolves.toMatchObject({ ok: true });
      expect(b.sentTypes()).toEqual(["touchStart"]);
      a.release();
      b.release();
      otherWindowTab.release();
    },
  );

  it("refuses moves and a joining second finger from a refused press even after the window is free, answers empty lifts unsent, and then takes a fresh tap", async () => {
    vi.useFakeTimers();
    const windowHost = {};
    const a = await openTab(windowHost);
    const b = await openTab(windowHost);
    let aroundCalls = 0;
    const renew = vi.spyOn(b.harness.session, "renewAttachment");
    const dispatchOnB = (command: BrowserCdpCommand) =>
      b.harness.session.dispatchAround(
        ROOT_TARGET,
        command,
        b.harness.session.inputResetCount(),
        (send) => {
          aroundCalls += 1;
          return send(1);
        },
        () => null,
      );
    await a.harness.session.dispatch(
      ROOT_TARGET,
      touchCommand("touchStart", [OWN_POINT]),
    );

    const refusedStart = dispatchOnB(touchCommand("touchStart", [OWN_POINT]));
    await vi.advanceTimersByTimeAsync(1_500);
    await expect(refusedStart).resolves.toEqual(REFUSED_TOUCH_RESULT);

    await a.harness.session.dispatch(ROOT_TARGET, touchCommand("touchEnd", []));
    b.harness.webContents.debugger.commands.length = 0;

    await expect(
      dispatchOnB(touchCommand("touchMove", [{ id: 1, x: 120, y: 610 }])),
    ).resolves.toEqual(REFUSED_TOUCH_RESULT);
    await expect(
      dispatchOnB(
        touchCommand("touchStart", [{ id: 1, x: 120, y: 610 }, SECOND_POINT]),
      ),
    ).resolves.toEqual(REFUSED_TOUCH_RESULT);
    expect(aroundCalls).toBe(0);
    expect(b.harness.webContents.debugger.commands).toEqual([]);

    // The refused second finger must not take the window.
    await expect(
      a.harness.session.dispatch(
        ROOT_TARGET,
        touchCommand("touchStart", [OWN_POINT]),
      ),
    ).resolves.toMatchObject({ ok: true });
    await a.harness.session.dispatch(ROOT_TARGET, touchCommand("touchEnd", []));

    await expect(
      b.harness.session.dispatch(ROOT_TARGET, touchCommand("touchEnd", [])),
    ).resolves.toEqual({ kind: "cdpDispatchTouchEvent", ok: true });
    await expect(
      b.harness.session.dispatch(ROOT_TARGET, touchCommand("touchCancel", [])),
    ).resolves.toEqual({ kind: "cdpDispatchTouchEvent", ok: true });
    expect(b.sentTypes()).toEqual([]);
    expect(renew).not.toHaveBeenCalled();

    await expect(
      b.harness.session.dispatch(
        ROOT_TARGET,
        touchCommand("touchStart", [OWN_POINT]),
      ),
    ).resolves.toMatchObject({ ok: true });
    expect(b.sentTypes()).toEqual(["touchStart"]);
    a.release();
    b.release();
  });

  it("lands the first fresh single-finger tap right after a refused press even when no lift was sent", async () => {
    vi.useFakeTimers();
    const windowHost = {};
    const a = await openTab(windowHost);
    const b = await openTab(windowHost);
    await a.harness.session.dispatch(
      ROOT_TARGET,
      touchCommand("touchStart", [OWN_POINT]),
    );

    const refusedStart = b.harness.session.dispatch(
      ROOT_TARGET,
      touchCommand("touchStart", [OWN_POINT]),
    );
    await vi.advanceTimersByTimeAsync(1_500);
    await expect(refusedStart).resolves.toEqual(REFUSED_TOUCH_RESULT);
    expect(b.sentTypes()).toEqual([]);

    await a.harness.session.dispatch(ROOT_TARGET, touchCommand("touchEnd", []));

    await expect(
      b.harness.session.dispatch(
        ROOT_TARGET,
        touchCommand("touchStart", [OWN_POINT]),
      ),
    ).resolves.toMatchObject({ ok: true });
    expect(b.sentTypes()).toEqual(["touchStart"]);
    a.release();
    b.release();
  });

  it("refuses the app's own open-link tap cleanly without sending to Chromium while another tab holds the window", async () => {
    vi.useFakeTimers();
    const windowHost = {};
    const a = await openTab(windowHost);
    const b = await openTab(windowHost);
    await prepareLinkMenu(b);
    await a.harness.session.dispatch(
      ROOT_TARGET,
      touchCommand("touchStart", [OWN_POINT]),
    );

    await expect(
      b.harness.session.dispatch(ROOT_TARGET, OPEN_LINK_ACTION),
    ).resolves.toEqual({
      kind: "cdpTouchMenuAction",
      ok: true,
      outcome: null,
    });
    expect(b.sentTypes()).toEqual([]);
    expect(
      b.harness.webContents.debugger.commands.some(
        ({ method, params }) =>
          method === "Runtime.evaluate" &&
          typeof params["expression"] === "string" &&
          params["expression"].includes("dropOpenGuard(1)"),
      ),
    ).toBe(true);
    a.release();
    b.release();
  });

  it("keeps another tab waiting from an unanswered open-link touchStart until its touchEnd is answered", async () => {
    vi.useFakeTimers();
    const windowHost = {};
    const a = await openTab(windowHost);
    const b = await openTab(windowHost);
    await prepareLinkMenu(b);
    const startHeld = holdNextCommand(b.harness, isTouchOfType("touchStart"));
    const endHeld = holdNextCommand(b.harness, isTouchOfType("touchEnd"));

    const openingB = b.harness.session.dispatch(ROOT_TARGET, OPEN_LINK_ACTION);
    await startHeld.reached;

    const startA = a.harness.session.dispatch(
      ROOT_TARGET,
      touchCommand("touchStart", [OWN_POINT]),
    );
    const settledA = settledOf(startA);
    await vi.advanceTimersByTimeAsync(100);
    expect(settledA).toEqual([]);
    expect(a.sentTypes()).toEqual([]);

    startHeld.release();
    await endHeld.reached;
    await vi.advanceTimersByTimeAsync(100);
    expect(settledA).toEqual([]);
    expect(a.sentTypes()).toEqual([]);

    endHeld.release();
    await openingB;
    await expect(startA).resolves.toMatchObject({ ok: true });
    expect(a.sentTypes()).toEqual(["touchStart"]);
    a.release();
    b.release();
  });

  it.each([
    {
      how: "closes",
      endWaiting: (tab: WindowTab) => tab.harness.session.dispose(),
    },
    {
      how: "detaches",
      endWaiting: (tab: WindowTab) =>
        tab.harness.webContents.debugger.emitDetach("target closed"),
    },
  ])(
    "settles a waiting tab promptly as detached when it $how instead of waiting out the 1.5 s limit",
    async ({ endWaiting }) => {
      vi.useFakeTimers();
      const windowHost = {};
      const a = await openTab(windowHost);
      const b = await openTab(windowHost);
      await a.harness.session.dispatch(
        ROOT_TARGET,
        touchCommand("touchStart", [OWN_POINT]),
      );

      const startB = b.harness.session.dispatch(
        ROOT_TARGET,
        touchCommand("touchStart", [OWN_POINT]),
      );
      const settledB = settledOf(startB);
      await vi.advanceTimersByTimeAsync(100);
      expect(settledB).toEqual([]);

      endWaiting(b);
      await vi.advanceTimersByTimeAsync(0);

      expect(settledB).toHaveLength(1);
      await expect(startB).resolves.toMatchObject({
        ok: false,
        error: { kind: "not_attached" },
      });
      expect(b.sentTypes()).toEqual([]);
      a.release();
      b.release();
    },
  );

  it("ends an unanswered finger in an embedded page on its own frame session after a forced renewal before letting another tab in", async () => {
    vi.useFakeTimers();
    const windowHost = {};
    const a = await openTab(windowHost);
    const b = await openTab(windowHost);
    await a.harness.session.dispatch(
      ROOT_TARGET,
      touchCommand("touchStart", [
        { id: 1, x: 100, y: 260 },
        { id: 2, x: 140, y: 260 },
      ]),
    );
    await a.harness.session.dispatch(
      ROOT_TARGET,
      touchCommand("touchMove", [
        { id: 1, x: 100, y: 260 },
        { id: 2, x: 140, y: 240 },
      ]),
    );
    a.harness.session.notifyTouchScrollStarted();
    await a.harness.session.dispatch(ROOT_TARGET, touchCommand("touchEnd", []));
    await vi.advanceTimersByTimeAsync(350);

    const oldEmbedSessionId = a.harness.sessionByFrameId.get("oopif-a");
    const startReached = leaveNextUnanswered(
      a.harness,
      isTouchOfType("touchStart"),
    );
    void leaveNextUnanswered(a.harness, isTouchOfType("touchCancel"));
    void a.harness.session.dispatch(
      ROOT_TARGET,
      touchCommand("touchStart", [EMBED_POINT]),
    );
    await startReached;

    a.harness.session.renewAttachment();
    await vi.advanceTimersByTimeAsync(499);
    a.harness.webContents.debugger.commands.length = 0;
    const settleMetrics = holdNextCommand(
      a.harness,
      ({ method, sessionId }) =>
        method === "Page.getLayoutMetrics" && sessionId !== undefined,
    );
    await vi.advanceTimersByTimeAsync(1);
    await letChromiumReturn();
    await settleMetrics.reached;

    const settleSessionId = a.harness.sessionByFrameId.get("oopif-a");
    expect(settleSessionId).toBeDefined();
    expect(settleSessionId).not.toBe(oldEmbedSessionId);
    expect(a.harness.webContents.debugger.commands).toContainEqual({
      method: "Target.attachToTarget",
      params: { targetId: "oopif-a", flatten: true },
      sessionId: undefined,
    });
    expect(a.harness.touchCommands()).toEqual([]);

    const refusedB = b.harness.session.dispatch(
      ROOT_TARGET,
      touchCommand("touchStart", [OWN_POINT]),
    );
    await vi.advanceTimersByTimeAsync(1_500);
    await expect(refusedB).resolves.toEqual(REFUSED_TOUCH_RESULT);
    expect(b.sentTypes()).toEqual([]);
    expect(a.harness.touchCommands()).toEqual([]);

    const detached = whenCommand(
      a.harness,
      ({ method }) => method === "Target.detachFromTarget",
    );
    settleMetrics.release();
    await letMicrotasksRun();
    expect(
      a.harness.webContents.debugger.commands.some(
        ({ method }) => method === "Target.detachFromTarget",
      ),
    ).toBe(false);
    await letChromiumReturn();
    await expect(detached).resolves.toEqual({
      method: "Target.detachFromTarget",
      params: { sessionId: settleSessionId },
      sessionId: undefined,
    });

    expect(a.harness.touchCommands()).toEqual([
      {
        method: "Input.dispatchTouchEvent",
        params: {
          type: "touchStart",
          touchPoints: [{ x: 70, y: 50, id: 1 }],
        },
        sessionId: settleSessionId,
      },
      ...Array.from({ length: 4 }, () => ({
        method: "Input.dispatchTouchEvent",
        params: {
          type: "touchEnd",
          touchPoints: [{ x: 70, y: 50, id: UNUSED_TOUCH_ID }],
        },
        sessionId: settleSessionId,
      })),
      {
        method: "Input.dispatchTouchEvent",
        params: {
          type: "touchCancel",
          touchPoints: [],
        },
        sessionId: settleSessionId,
      },
    ]);
    const commandsAfterRenewal = a.harness.webContents.debugger.commands;
    const cancelIndex = commandsAfterRenewal.findIndex(
      isTouchOfType("touchCancel"),
    );
    const detachIndex = commandsAfterRenewal.findIndex(
      ({ method }) => method === "Target.detachFromTarget",
    );
    expect(cancelIndex).toBeGreaterThanOrEqual(0);
    expect(detachIndex).toBeGreaterThan(cancelIndex);

    await expect(
      b.harness.session.dispatch(
        ROOT_TARGET,
        touchCommand("touchStart", [OWN_POINT]),
      ),
    ).resolves.toMatchObject({ ok: true });
    expect(b.sentTypes()).toEqual(["touchStart"]);
    a.release();
    b.release();
  });

  it("ends an unanswered finger on the tab's own page without attaching a child session after a forced renewal", async () => {
    vi.useFakeTimers();
    const windowHost = {};
    const a = await openTab(windowHost);
    const b = await openTab(windowHost);
    await a.harness.session.dispatch(
      ROOT_TARGET,
      touchCommand("touchStart", [OWN_POINT, SECOND_POINT]),
    );
    await a.harness.session.dispatch(
      ROOT_TARGET,
      touchCommand("touchMove", [OWN_POINT, { id: 2, x: 200, y: 560 }]),
    );
    a.harness.session.notifyTouchScrollStarted();
    await a.harness.session.dispatch(ROOT_TARGET, touchCommand("touchEnd", []));
    await vi.advanceTimersByTimeAsync(350);

    const startReached = leaveNextUnanswered(
      a.harness,
      isTouchOfType("touchStart"),
    );
    void leaveNextUnanswered(a.harness, isTouchOfType("touchCancel"));
    void a.harness.session.dispatch(
      ROOT_TARGET,
      touchCommand("touchStart", [{ id: 7, x: 100, y: 600 }]),
    );
    await startReached;

    a.harness.session.renewAttachment();
    await vi.advanceTimersByTimeAsync(499);
    a.harness.webContents.debugger.commands.length = 0;
    const settleMetrics = holdNextCommand(
      a.harness,
      ({ method }) => method === "Page.getLayoutMetrics",
    );
    await vi.advanceTimersByTimeAsync(1);
    await letChromiumReturn();
    await settleMetrics.reached;

    expect(a.harness.touchCommands()).toEqual([]);
    const refusedB = b.harness.session.dispatch(
      ROOT_TARGET,
      touchCommand("touchStart", [OWN_POINT]),
    );
    await vi.advanceTimersByTimeAsync(1_500);
    await expect(refusedB).resolves.toEqual(REFUSED_TOUCH_RESULT);
    expect(b.sentTypes()).toEqual([]);
    expect(a.harness.touchCommands()).toEqual([]);

    settleMetrics.release();
    await letChromiumReturn();
    await expect(
      b.harness.session.dispatch(
        ROOT_TARGET,
        touchCommand("touchStart", [OWN_POINT]),
      ),
    ).resolves.toMatchObject({ ok: true });

    const methods = a.harness.webContents.debugger.commands.map(
      ({ method }) => method,
    );
    expect(methods).not.toContain("Target.attachToTarget");
    expect(methods).not.toContain("Target.detachFromTarget");
    expect(a.harness.touchCommands()).toEqual([
      {
        method: "Input.dispatchTouchEvent",
        params: {
          type: "touchStart",
          touchPoints: [{ x: 100, y: 600, id: 1 }],
        },
        sessionId: undefined,
      },
      ...Array.from({ length: 4 }, () => ({
        method: "Input.dispatchTouchEvent",
        params: {
          type: "touchEnd",
          touchPoints: [{ x: 100, y: 600, id: UNUSED_TOUCH_ID }],
        },
        sessionId: undefined,
      })),
      {
        method: "Input.dispatchTouchEvent",
        params: {
          type: "touchCancel",
          touchPoints: [],
        },
        sessionId: undefined,
      },
    ]);
    expect(b.sentTypes()).toEqual(["touchStart"]);
    a.release();
    b.release();
  });

  it("lets landings on the holding tab go out during the hold and adds two lifts for each", async () => {
    vi.useFakeTimers();
    const windowHost = {};
    const a = await openTab(windowHost);
    const b = await openTab(windowHost);
    const startReached = leaveNextUnanswered(
      a.harness,
      isTouchOfType("touchStart"),
    );
    void leaveNextUnanswered(a.harness, isTouchOfType("touchCancel"));
    void a.harness.session.dispatch(
      ROOT_TARGET,
      touchCommand("touchStart", [OWN_POINT]),
    );
    await startReached;

    a.harness.session.renewAttachment();
    await vi.advanceTimersByTimeAsync(499);
    const settleMetrics = holdNextCommand(
      a.harness,
      ({ method }) => method === "Page.getLayoutMetrics",
    );
    await vi.advanceTimersByTimeAsync(1);
    await letChromiumReturn();
    await settleMetrics.reached;

    a.harness.webContents.debugger.commands.length = 0;
    for (let tap = 0; tap < 2; tap += 1) {
      await expect(
        a.harness.session.dispatch(
          ROOT_TARGET,
          touchCommand("touchStart", [OWN_POINT]),
        ),
      ).resolves.toMatchObject({ ok: true });
      await expect(
        a.harness.session.dispatch(ROOT_TARGET, touchCommand("touchEnd", [])),
      ).resolves.toMatchObject({ ok: true });
      await vi.advanceTimersByTimeAsync(350);
    }
    expect(a.sentTypes()).toEqual([
      "touchStart",
      "touchEnd",
      "touchStart",
      "touchEnd",
    ]);

    a.harness.webContents.debugger.commands.length = 0;
    settleMetrics.release();
    await letChromiumReturn();
    await expect(
      b.harness.session.dispatch(
        ROOT_TARGET,
        touchCommand("touchStart", [OWN_POINT]),
      ),
    ).resolves.toMatchObject({ ok: true });

    expect(a.sentTypes()).toEqual([
      "touchStart",
      ...Array.from({ length: 8 }, () => "touchEnd"),
      "touchCancel",
    ]);
    expect(b.sentTypes()).toEqual(["touchStart"]);
    a.release();
    b.release();
  });

  it("names both fingers in the settling touchStart when two fingers were down", async () => {
    vi.useFakeTimers();
    const windowHost = {};
    const a = await openTab(windowHost);
    const b = await openTab(windowHost);
    await a.harness.session.dispatch(
      ROOT_TARGET,
      touchCommand("touchStart", [OWN_POINT]),
    );
    const secondReached = leaveNextUnanswered(
      a.harness,
      isTouchOfType("touchStart"),
    );
    void leaveNextUnanswered(a.harness, isTouchOfType("touchCancel"));
    void a.harness.session.dispatch(
      ROOT_TARGET,
      touchCommand("touchStart", [OWN_POINT, SECOND_POINT]),
    );
    await secondReached;

    a.harness.session.renewAttachment();
    await vi.advanceTimersByTimeAsync(499);
    a.harness.webContents.debugger.commands.length = 0;
    await vi.advanceTimersByTimeAsync(1);
    await letChromiumReturn();
    await expect(
      b.harness.session.dispatch(
        ROOT_TARGET,
        touchCommand("touchStart", [OWN_POINT]),
      ),
    ).resolves.toMatchObject({ ok: true });
    await letChromiumReturn();

    expect(a.harness.touchCommands()[0]).toEqual({
      method: "Input.dispatchTouchEvent",
      params: {
        type: "touchStart",
        touchPoints: [
          { x: 100, y: 600, id: 0 },
          { x: 200, y: 600, id: 1 },
        ],
      },
      sessionId: undefined,
    });
    expect(a.sentTypes()).toEqual([
      "touchStart",
      ...Array.from({ length: 10 }, () => "touchEnd"),
      "touchCancel",
    ]);
    a.release();
    b.release();
  });

  it.each([
    {
      how: "Target.attachToTarget is refused",
      beforeRenewal: (tab: WindowTab) => {
        tab.harness.documents.delete("oopif-a");
      },
      whileQuestionOpen: null,
    },
    {
      how: "the own session detaches",
      beforeRenewal: null,
      whileQuestionOpen: (tab: WindowTab) => {
        tab.harness.detachFrame("oopif-a");
      },
    },
    {
      how: "a new document commits",
      beforeRenewal: null,
      whileQuestionOpen: (tab: WindowTab) => {
        tab.harness.session.notifyDocumentCommitted();
      },
    },
    {
      how: "the session is disposed",
      beforeRenewal: null,
      whileQuestionOpen: (tab: WindowTab) => {
        tab.harness.session.dispose();
      },
    },
  ])(
    "frees the window without sending any touch step when $how",
    async ({ beforeRenewal, whileQuestionOpen }) => {
      vi.useFakeTimers();
      const windowHost = {};
      const a = await openTab(windowHost);
      const b = await openTab(windowHost);
      const startReached = leaveNextUnanswered(
        a.harness,
        isTouchOfType("touchStart"),
      );
      void leaveNextUnanswered(a.harness, isTouchOfType("touchCancel"));
      void a.harness.session.dispatch(
        ROOT_TARGET,
        touchCommand("touchStart", [EMBED_POINT]),
      );
      await startReached;

      a.harness.session.renewAttachment();
      await vi.advanceTimersByTimeAsync(499);
      a.harness.webContents.debugger.commands.length = 0;
      beforeRenewal?.(a);
      const metricsHeld =
        whileQuestionOpen === null
          ? null
          : holdNextCommand(
              a.harness,
              ({ method, sessionId }) =>
                method === "Page.getLayoutMetrics" && sessionId !== undefined,
            );
      const startB = b.harness.session.dispatch(
        ROOT_TARGET,
        touchCommand("touchStart", [OWN_POINT]),
      );
      const settledB = settledOf(startB);
      await vi.advanceTimersByTimeAsync(1);
      await letChromiumReturn();

      if (metricsHeld !== null && whileQuestionOpen !== null) {
        await metricsHeld.reached;
        expect(settledB).toEqual([]);
        whileQuestionOpen(a);
        await letChromiumReturn();
      }

      await expect(startB).resolves.toMatchObject({ ok: true });
      if (beforeRenewal !== null) {
        expect(a.harness.webContents.debugger.commands).toContainEqual({
          method: "Target.attachToTarget",
          params: { targetId: "oopif-a", flatten: true },
          sessionId: undefined,
        });
      }
      expect(a.harness.touchCommands()).toEqual([]);
      expect(b.sentTypes()).toEqual(["touchStart"]);
      a.release();
      b.release();
    },
  );

  it("attaches without Runtime.enable or Network.enable when the last lease goes with a step unanswered, and detaches after the steps", async () => {
    vi.useFakeTimers();
    const windowHost = {};
    const a = await openTab(windowHost);
    const b = await openTab(windowHost);
    const startReached = leaveNextUnanswered(
      a.harness,
      isTouchOfType("touchStart"),
    );
    void a.harness.session.dispatch(
      ROOT_TARGET,
      touchCommand("touchStart", [OWN_POINT]),
    );
    await startReached;

    a.harness.webContents.debugger.commands.length = 0;
    const metricsHeld = holdNextCommand(
      a.harness,
      ({ method }) => method === "Page.getLayoutMetrics",
    );
    a.release();
    await letMicrotasksRun();
    expect(a.harness.webContents.debugger.isAttached()).toBe(false);
    expect(a.harness.webContents.debugger.commands).toEqual([]);
    await letChromiumReturn();
    await metricsHeld.reached;

    const startB = b.harness.session.dispatch(
      ROOT_TARGET,
      touchCommand("touchStart", [OWN_POINT]),
    );
    const settledB = settledOf(startB);
    await vi.advanceTimersByTimeAsync(350);
    expect(settledB).toEqual([]);
    expect(a.harness.webContents.debugger.isAttached()).toBe(true);

    metricsHeld.release();
    await expect(startB).resolves.toMatchObject({ ok: true });
    await vi.advanceTimersByTimeAsync(0);
    expect(a.harness.webContents.debugger.isAttached()).toBe(true);
    await vi.advanceTimersByTimeAsync(1);
    expect(a.harness.webContents.debugger.isAttached()).toBe(false);

    const methods = a.harness.webContents.debugger.commands.map(
      ({ method }) => method,
    );
    expect(methods).not.toContain("Runtime.enable");
    expect(methods).not.toContain("Network.enable");
    expect(a.sentTypes()).toEqual([
      "touchStart",
      "touchEnd",
      "touchEnd",
      "touchEnd",
      "touchEnd",
      "touchCancel",
    ]);
    expect(b.sentTypes()).toEqual(["touchStart"]);
    b.release();
  });

  it("asks the question again when the debugger leaves while it is open, and sends only one set of steps", async () => {
    vi.useFakeTimers();
    const windowHost = {};
    const a = await openTab(windowHost);
    const b = await openTab(windowHost);
    const startReached = leaveNextUnanswered(
      a.harness,
      isTouchOfType("touchStart"),
    );
    void a.harness.session.dispatch(
      ROOT_TARGET,
      touchCommand("touchStart", [OWN_POINT]),
    );
    await startReached;

    a.harness.webContents.debugger.commands.length = 0;
    const firstQuestion = holdNextCommand(
      a.harness,
      ({ method }) => method === "Page.getLayoutMetrics",
    );
    a.harness.webContents.debugger.emitDetach("target closed");
    await letChromiumReturn();
    await firstQuestion.reached;

    const startB = b.harness.session.dispatch(
      ROOT_TARGET,
      touchCommand("touchStart", [OWN_POINT]),
    );
    const settledB = settledOf(startB);
    const secondQuestion = holdNextCommand(
      a.harness,
      ({ method }) => method === "Page.getLayoutMetrics",
    );
    a.harness.webContents.debugger.emitDetach("target closed");
    await letChromiumReturn();
    await secondQuestion.reached;
    firstQuestion.release();
    await vi.advanceTimersByTimeAsync(100);
    expect(a.harness.touchCommands()).toEqual([]);
    expect(settledB).toEqual([]);

    secondQuestion.release();
    await vi.advanceTimersByTimeAsync(350);
    await expect(startB).resolves.toMatchObject({ ok: true });
    await letChromiumReturn();
    expect(
      a.harness.webContents.debugger.commands.filter(
        ({ method }) => method === "Page.getLayoutMetrics",
      ),
    ).toHaveLength(2);
    expect(a.sentTypes()).toEqual([
      "touchStart",
      "touchEnd",
      "touchEnd",
      "touchEnd",
      "touchEnd",
      "touchCancel",
    ]);
    expect(b.sentTypes()).toEqual(["touchStart"]);
    a.release();
    b.release();
  });

  it("gives up after 2,000 ms without an answer to the steps, releases the drawn hold without repeating by itself, and tries again on another tab's next wait", async () => {
    vi.useFakeTimers();
    const windowHost = {};
    const a = await openTab(windowHost);
    const b = await openTab(windowHost);
    let activeHolds = 0;
    let totalHolds = 0;
    a.harness.session.setDrawnHold(() => {
      activeHolds += 1;
      totalHolds += 1;
      let released = false;
      return {
        release: () => {
          if (released) return;
          released = true;
          activeHolds -= 1;
        },
      };
    });
    let silenceTouches = true;
    const baseSend = a.harness.webContents.debugger.sendCommand;
    const firstTouchReached = Promise.withResolvers<void>();
    const settleTouchesReached = Promise.withResolvers<void>();
    let silencedCount = 0;
    a.harness.webContents.debugger.sendCommand = (
      method,
      params,
      sessionId,
    ) => {
      const answer = baseSend(method, params, sessionId);
      if (silenceTouches && method === "Input.dispatchTouchEvent") {
        silencedCount += 1;
        if (silencedCount === 1) firstTouchReached.resolve();
        if (silencedCount === 7) settleTouchesReached.resolve();
        return new Promise<never>((_resolve, reject) => {
          const onDetach = (): void => {
            a.harness.webContents.debugger.off("detach", onDetach);
            reject(new Error("target closed while handling command"));
          };
          a.harness.webContents.debugger.on("detach", onDetach);
        });
      }
      return answer;
    };
    void a.harness.session.dispatch(
      ROOT_TARGET,
      touchCommand("touchStart", [OWN_POINT]),
    );
    await firstTouchReached.promise;

    a.harness.webContents.debugger.commands.length = 0;
    a.harness.webContents.debugger.emitDetach("target closed");
    await vi.advanceTimersByTimeAsync(350);
    await settleTouchesReached.promise;
    expect(activeHolds).toBe(1);
    expect(totalHolds).toBe(1);

    await vi.advanceTimersByTimeAsync(250);
    const refusedB = b.harness.session.dispatch(
      ROOT_TARGET,
      touchCommand("touchStart", [OWN_POINT]),
    );
    const refusedSettled = settledOf(refusedB);

    await vi.advanceTimersByTimeAsync(1_399);
    expect(activeHolds).toBe(1);
    await vi.advanceTimersByTimeAsync(1);
    await letChromiumReturn();
    expect(activeHolds).toBe(0);
    expect(refusedSettled).toEqual([]);

    await vi.advanceTimersByTimeAsync(100);
    await expect(refusedB).resolves.toEqual(REFUSED_TOUCH_RESULT);

    const countAfterTimeout = a.harness.webContents.debugger.commands.length;
    await vi.advanceTimersByTimeAsync(5_000);
    expect(a.harness.webContents.debugger.commands).toHaveLength(
      countAfterTimeout,
    );
    expect(totalHolds).toBe(1);

    silenceTouches = false;
    const nextB = b.harness.session.dispatch(
      ROOT_TARGET,
      touchCommand("touchStart", [OWN_POINT]),
    );
    await expect(nextB).resolves.toMatchObject({ ok: true });
    await letChromiumReturn();
    expect(totalHolds).toBe(2);
    expect(activeHolds).toBe(0);
    expect(b.sentTypes()).toEqual(["touchStart"]);
    a.release();
    b.release();
  });

  it("takes the drawn hold only after the page answers and releases it after the steps", async () => {
    vi.useFakeTimers();
    const windowHost = {};
    const a = await openTab(windowHost);
    const b = await openTab(windowHost);
    let holdsTaken = 0;
    let holdsReleased = 0;
    const holdReleased = Promise.withResolvers<void>();
    a.harness.session.setDrawnHold(() => {
      holdsTaken += 1;
      return {
        release: () => {
          holdsReleased += 1;
          holdReleased.resolve();
        },
      };
    });
    const startReached = leaveNextUnanswered(
      a.harness,
      isTouchOfType("touchStart"),
    );
    void a.harness.session.dispatch(
      ROOT_TARGET,
      touchCommand("touchStart", [OWN_POINT]),
    );
    await startReached;

    const metricsHeld = holdNextCommand(
      a.harness,
      ({ method }) => method === "Page.getLayoutMetrics",
    );
    const cancelHeld = holdNextCommand(a.harness, isTouchOfType("touchCancel"));
    a.harness.webContents.debugger.emitDetach("target closed");
    await letChromiumReturn();
    await metricsHeld.reached;
    await vi.advanceTimersByTimeAsync(500);
    expect(holdsTaken).toBe(0);

    metricsHeld.release();
    await cancelHeld.reached;
    expect(holdsTaken).toBe(1);
    expect(holdsReleased).toBe(0);

    cancelHeld.release();
    await letMicrotasksRun();
    expect(holdsReleased).toBe(0);
    await letChromiumReturn();
    await holdReleased.promise;
    expect(holdsReleased).toBe(1);
    await expect(
      b.harness.session.dispatch(
        ROOT_TARGET,
        touchCommand("touchStart", [OWN_POINT]),
      ),
    ).resolves.toMatchObject({ ok: true });
    a.release();
    b.release();
  });

  it("asks the page, holds it drawn, and sends no extra touch step when another tab waits on an unanswered cancel with no finger down", async () => {
    vi.useFakeTimers();
    const windowHost = {};
    const a = await openTab(windowHost);
    const b = await openTab(windowHost);
    let holdsTaken = 0;
    let holdsReleased = 0;
    const holdTaken = Promise.withResolvers<void>();
    const holdReleased = Promise.withResolvers<void>();
    a.harness.session.setDrawnHold(() => {
      holdsTaken += 1;
      holdTaken.resolve();
      return {
        release: () => {
          holdsReleased += 1;
          holdReleased.resolve();
        },
      };
    });
    await a.harness.session.dispatch(
      ROOT_TARGET,
      touchCommand("touchStart", [OWN_POINT]),
    );
    const cancelHeld = holdNextCommand(a.harness, isTouchOfType("touchCancel"));
    const cancelA = a.harness.session.dispatch(
      ROOT_TARGET,
      touchCommand("touchCancel", []),
    );
    await cancelHeld.reached;
    a.harness.webContents.debugger.commands.length = 0;

    const startB = b.harness.session.dispatch(
      ROOT_TARGET,
      touchCommand("touchStart", [OWN_POINT]),
    );
    const settledB = settledOf(startB);
    await holdTaken.promise;
    await vi.advanceTimersByTimeAsync(100);

    expect(
      a.harness.webContents.debugger.commands.map(({ method }) => method),
    ).toEqual(["Page.getLayoutMetrics"]);
    expect(a.harness.touchCommands()).toEqual([]);
    expect(holdsTaken).toBe(1);
    expect(holdsReleased).toBe(0);
    expect(settledB).toEqual([]);
    expect(b.sentTypes()).toEqual([]);

    cancelHeld.release();
    await cancelA;
    await letChromiumReturn();
    await holdReleased.promise;
    await expect(startB).resolves.toMatchObject({ ok: true });
    expect(a.harness.touchCommands()).toEqual([]);
    expect(holdsReleased).toBe(1);
    expect(b.sentTypes()).toEqual(["touchStart"]);
    a.release();
    b.release();
  });

  it("keeps another tab out when a finger lands between the settling steps and their answer until a later attempt ends it too", async () => {
    vi.useFakeTimers();
    const windowHost = {};
    const a = await openTab(windowHost);
    const b = await openTab(windowHost);
    const startReached = leaveNextUnanswered(
      a.harness,
      isTouchOfType("touchStart"),
    );
    void leaveNextUnanswered(a.harness, isTouchOfType("touchCancel"));
    void a.harness.session.dispatch(
      ROOT_TARGET,
      touchCommand("touchStart", [OWN_POINT]),
    );
    await startReached;

    a.harness.session.renewAttachment();
    await vi.advanceTimersByTimeAsync(499);
    const firstSettleCancel = holdNextCommand(
      a.harness,
      isTouchOfType("touchCancel"),
    );
    await vi.advanceTimersByTimeAsync(1);
    await letChromiumReturn();
    await vi.advanceTimersByTimeAsync(350);
    await firstSettleCancel.reached;

    await expect(
      a.harness.session.dispatch(
        ROOT_TARGET,
        touchCommand("touchStart", [OWN_POINT]),
      ),
    ).resolves.toMatchObject({ ok: true });
    await expect(
      a.harness.session.dispatch(ROOT_TARGET, touchCommand("touchEnd", [])),
    ).resolves.toMatchObject({ ok: true });

    firstSettleCancel.release();
    await vi.advanceTimersByTimeAsync(1);
    const secondAttemptMetrics = holdNextCommand(
      a.harness,
      ({ method }) => method === "Page.getLayoutMetrics",
    );
    const refusedB = b.harness.session.dispatch(
      ROOT_TARGET,
      touchCommand("touchStart", [OWN_POINT]),
    );
    await secondAttemptMetrics.reached;
    await vi.advanceTimersByTimeAsync(1_500);
    await expect(refusedB).resolves.toEqual(REFUSED_TOUCH_RESULT);
    expect(b.sentTypes()).toEqual([]);

    secondAttemptMetrics.release();
    await expect(
      b.harness.session.dispatch(
        ROOT_TARGET,
        touchCommand("touchStart", [OWN_POINT]),
      ),
    ).resolves.toMatchObject({ ok: true });
    await letChromiumReturn();
    expect(b.sentTypes()).toEqual(["touchStart"]);
    a.release();
    b.release();
  });

  it("takes no target session and no drawn hold for an ordinary tap on one tab followed by one on another", async () => {
    const windowHost = {};
    const a = await openTab(windowHost);
    const b = await openTab(windowHost);
    let drawnHolds = 0;
    const countHold = () => {
      drawnHolds += 1;
      return { release: () => undefined };
    };
    a.harness.session.setDrawnHold(countHold);
    b.harness.session.setDrawnHold(countHold);

    await expect(
      a.harness.session.dispatch(
        ROOT_TARGET,
        touchCommand("touchStart", [OWN_POINT]),
      ),
    ).resolves.toMatchObject({ ok: true });
    await expect(
      a.harness.session.dispatch(ROOT_TARGET, touchCommand("touchEnd", [])),
    ).resolves.toMatchObject({ ok: true });
    await expect(
      b.harness.session.dispatch(
        ROOT_TARGET,
        touchCommand("touchStart", [OWN_POINT]),
      ),
    ).resolves.toMatchObject({ ok: true });
    await expect(
      b.harness.session.dispatch(ROOT_TARGET, touchCommand("touchEnd", [])),
    ).resolves.toMatchObject({ ok: true });

    expect(a.sentTypes()).toEqual(["touchStart", "touchEnd"]);
    expect(b.sentTypes()).toEqual(["touchStart", "touchEnd"]);
    expect(
      [
        ...a.harness.webContents.debugger.commands,
        ...b.harness.webContents.debugger.commands,
      ].filter(({ method }) => method === "Target.attachToTarget"),
    ).toEqual([]);
    expect(drawnHolds).toBe(0);
    a.release();
    b.release();
  });

  it("does not cancel a new finger held on the tab while settle runs until that finger lifts and its lift is answered", async () => {
    vi.useFakeTimers();
    const windowHost = {};
    const a = await openTab(windowHost);
    const b = await openTab(windowHost);
    const startReached = leaveNextUnanswered(
      a.harness,
      isTouchOfType("touchStart"),
    );
    void leaveNextUnanswered(a.harness, isTouchOfType("touchCancel"));
    void a.harness.session.dispatch(
      ROOT_TARGET,
      touchCommand("touchStart", [OWN_POINT]),
    );
    await startReached;

    a.harness.session.renewAttachment();
    await vi.advanceTimersByTimeAsync(499);
    const settleMetrics = holdNextCommand(
      a.harness,
      ({ method }) => method === "Page.getLayoutMetrics",
    );
    await vi.advanceTimersByTimeAsync(1);
    await letChromiumReturn();
    await settleMetrics.reached;

    await expect(
      a.harness.session.dispatch(
        ROOT_TARGET,
        touchCommand("touchStart", [SECOND_POINT]),
      ),
    ).resolves.toMatchObject({ ok: true });
    a.harness.webContents.debugger.commands.length = 0;

    const refusedB = b.harness.session.dispatch(
      ROOT_TARGET,
      touchCommand("touchStart", [OWN_POINT]),
    );
    await vi.advanceTimersByTimeAsync(500);
    settleMetrics.release();
    await vi.advanceTimersByTimeAsync(1_000);

    expect(a.harness.touchCommands()).toEqual([]);
    await expect(refusedB).resolves.toEqual(REFUSED_TOUCH_RESULT);
    expect(b.sentTypes()).toEqual([]);

    const liftHeld = holdNextCommand(a.harness, isTouchOfType("touchEnd"));
    const liftA = a.harness.session.dispatch(
      ROOT_TARGET,
      touchCommand("touchEnd", []),
    );
    await liftHeld.reached;
    expect(a.harness.touchCommands()).toEqual([
      expect.objectContaining({
        params: { type: "touchEnd", touchPoints: [] },
      }),
    ]);

    liftHeld.release();
    await liftA;
    await vi.advanceTimersByTimeAsync(350);
    await expect(
      b.harness.session.dispatch(
        ROOT_TARGET,
        touchCommand("touchStart", [OWN_POINT]),
      ),
    ).resolves.toMatchObject({ ok: true });

    expect(a.harness.touchCommands()).toEqual([
      expect.objectContaining({
        params: { type: "touchEnd", touchPoints: [] },
      }),
      expect.objectContaining({
        params: {
          type: "touchStart",
          touchPoints: [{ x: 200, y: 600, id: 0 }],
        },
      }),
      ...Array.from({ length: 6 }, () =>
        expect.objectContaining({
          params: {
            type: "touchEnd",
            touchPoints: [expect.objectContaining({ id: UNUSED_TOUCH_ID })],
          },
        }),
      ),
      expect.objectContaining({
        params: { type: "touchCancel", touchPoints: [] },
      }),
    ]);
    expect(b.sentTypes()).toEqual(["touchStart"]);
    await letChromiumReturn();
    a.release();
    b.release();
  });

  it("sends no debugger command and no Target.detachFromTarget when an embedded frame goes away while its question is open, and lets another tab in", async () => {
    vi.useFakeTimers();
    const windowHost = {};
    const a = await openTab(windowHost);
    const b = await openTab(windowHost);
    const startReached = leaveNextUnanswered(
      a.harness,
      isTouchOfType("touchStart"),
    );
    void a.harness.session.dispatch(
      ROOT_TARGET,
      touchCommand("touchStart", [EMBED_POINT]),
    );
    await startReached;

    const metricsHeld = holdNextCommand(
      a.harness,
      ({ method, sessionId }) =>
        method === "Page.getLayoutMetrics" && sessionId !== undefined,
    );
    a.release();
    await letChromiumReturn();
    await metricsHeld.reached;

    const settleSessionId = a.harness.sessionByFrameId.get("oopif-a");
    expect(settleSessionId).toBeDefined();
    const startB = b.harness.session.dispatch(
      ROOT_TARGET,
      touchCommand("touchStart", [OWN_POINT]),
    );
    const settledB = settledOf(startB);
    await vi.advanceTimersByTimeAsync(100);
    expect(settledB).toEqual([]);

    a.harness.webContents.debugger.commands.length = 0;
    const detach = vi.spyOn(a.harness.webContents.debugger, "detach");
    a.harness.detachFrame("oopif-a");
    expect(a.harness.webContents.debugger.commands).toEqual([]);
    expect(detach).not.toHaveBeenCalled();

    await letMicrotasksRun();
    expect(a.harness.webContents.debugger.commands).toEqual([]);
    expect(detach).not.toHaveBeenCalled();
    expect(settledB).toEqual([]);

    await vi.advanceTimersByTimeAsync(0);
    expect(detach).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(1);
    await expect(startB).resolves.toMatchObject({ ok: true });
    expect(a.harness.webContents.debugger.commands).toEqual([]);
    expect(detach).toHaveBeenCalledTimes(1);
    expect(b.sentTypes()).toEqual(["touchStart"]);
    b.release();
  });
});

describe("two fingers on a tab drawn at 0.29, before Chromium's scroll begins", () => {
  const DRAWN = 0.29;
  type Finger = TouchCommand["touchPoints"][number];
  /** The viewer's two fingers, side by side as they land. */
  const pair = (
    x1: number,
    y1: number,
    x2: number,
    y2: number,
  ): readonly [Finger, Finger] => [
    { id: 1, x: x1, y: y1 },
    { id: 2, x: x2, y: y2 },
  ];
  const landing = pair(100, 200, 200, 200);
  /** Where the higher finger is told, nearer to the lower one. */
  const nearer = (lowest: number, place: number): number =>
    lowest + (place - lowest) * DRAWN;

  async function drawnTab(isPaired: boolean) {
    const harness = new TouchSceneHarness(twoOopifScenes());
    await harness.ready();
    const dispatch = (
      type: TouchCommand["type"],
      points: readonly Finger[],
    ) => {
      const command = touchCommand(type, points);
      harness.session.touchArrived(command, isPaired);
      return harness.session.dispatchAround(
        ROOT_TARGET,
        command,
        harness.session.inputResetCount(),
        (run) => run(DRAWN),
        () => null,
      );
    };
    /** What a step sent, without the lifts that set Chromium's finger count. */
    const step = async (
      type: TouchCommand["type"],
      points: readonly Finger[],
    ): Promise<ReadonlyArray<readonly Finger[]>> => {
      const before = harness.touchCommands().length;
      await expect(dispatch(type, points)).resolves.toMatchObject({ ok: true });
      return harness
        .touchCommands()
        .slice(before)
        .map((command) => {
          const fingers = command.params["touchPoints"];
          return Array.isArray(fingers)
            ? fingers.map(({ id, x, y }: Finger) => ({ id, x, y }))
            : [];
        })
        .filter((fingers) => !fingers.some(({ id }) => id === 31));
    };
    const land = async (): Promise<void> => {
      await step("touchStart", landing.slice(0, 1));
      await step("touchStart", landing);
    };
    return { harness, dispatch, step, land };
  }

  it("tells a leaning swipe up nothing to 18 window px, then the landing's x, part of the way back to 54, and then its real x", async () => {
    const { step, land } = await drawnTab(true);
    await land();
    let told = 100;

    for (let k = 1; k <= 22; k += 1) {
      // By how far the fingers were told to be a step before.
      const farthest = Math.hypot(told - 100, 10 * (k - 1)) * DRAWN;
      const share = Math.min(1, Math.max(0, (farthest - 18) / 36));
      const sent = await step(
        "touchMove",
        pair(100 + 0.3 * k, 200 - 10 * k, 200 + 0.3 * k, 200 - 10 * k),
      );

      if (k <= 6) {
        expect(sent).toEqual([]);
        continue;
      }
      expect(sent).toHaveLength(k === 7 ? 5 : 1);
      const [first, second] = sent.at(-1) ?? [];
      if (first === undefined || second === undefined)
        throw new Error("Expected two fingers.");
      told = first.x;
      expect([first.y, second.y]).toEqual([200 - 10 * k, 200 - 10 * k]);
      expect(first.x).toBeCloseTo(100 + 0.3 * k * share, 9);
      expect(second.x).toBeCloseTo(nearer(first.x, first.x + 100), 9);
      if (k === 7) {
        expect(first.x).toBe(100);
        expect(second.x).toBe(nearer(100, 200));
      } else if (k <= 19) {
        expect(first.x).toBeGreaterThan(100);
        expect(first.x).toBeLessThan(100 + 0.3 * k);
      } else {
        expect(first.x).toBeCloseTo(100 + 0.3 * k, 9);
      }
    }
  });

  it.each([
    { length: "past 54 window px", y: 0, x: 106, count: 15, isBack: true },
    {
      length: "short of 54 window px",
      y: 100,
      x: 103,
      count: 8,
      isBack: false,
    },
  ])(
    "splits a long leaning swipe $length into short parts, straight until 18 window px",
    async ({ y, x, count, isBack }) => {
      const { step, land } = await drawnTab(true);
      await land();

      const sent = await step("touchMove", pair(x, y, x + 100, y));

      expect(sent).toHaveLength(count);
      let previous = { x: 100, y: 200 };
      for (const [index, [first, second]] of sent.entries()) {
        if (first === undefined || second === undefined)
          throw new Error("Expected two fingers.");
        expect(first.y).toBeCloseTo(200 - ((200 - y) * (index + 1)) / count, 9);
        expect(
          Math.hypot(first.x - previous.x, first.y - previous.y),
        ).toBeLessThanOrEqual(10 / (1 - DRAWN));
        previous = first;
        // The fifth part is the first past 18 window px.
        if (index < 5) {
          expect(first.x).toBe(100);
          expect(second.x).toBe(nearer(100, 200));
        } else {
          expect(first.x).toBeGreaterThan(100);
        }
      }
      if (isBack) {
        expect(sent.at(-1)).toEqual([
          { id: 0, x, y },
          { id: 1, x: nearer(x, x + 100), y },
        ]);
      } else {
        expect(previous.x).toBeLessThan(x);
      }
    },
  );

  it("keeps telling the true places near the landing once the swipe has been past 54 window px", async () => {
    const { step, land } = await drawnTab(true);
    await land();
    await step("touchMove", pair(106, 0, 206, 0));

    const back = await step("touchMove", pair(101, 199, 201, 199));

    expect(back.at(-1)).toEqual([
      { id: 0, x: 101, y: 199 },
      { id: 1, x: nearer(101, 201), y: 199 },
    ]);
    expect(await step("touchMove", pair(100.5, 199.5, 200.5, 199.5))).toEqual([
      [
        { id: 0, x: 100.5, y: 199.5 },
        { id: 1, x: nearer(100.5, 200.5), y: 199.5 },
      ],
    ]);
  });

  it.each([
    { page: "takes the two fingers itself", isKept: true, x: 103, y: 190 },
    { page: "only refuses the zoom", isKept: false, x: 100, y: 130 },
  ])(
    "tells x $x to a tab page that answered at the landing that it $page",
    async ({ isKept, x, y }) => {
      const { harness, step, land } = await drawnTab(true);
      const questions = answerPinchPolicy(harness, () => ({
        allowed: false,
        isKept,
      }));
      await harness.session.setTouchEmulation(true);
      await land();

      const moved = await step("touchMove", pair(103, y, 203, y));

      expect(questions).toHaveLength(1);
      expect(moved.at(-1)).toEqual([
        { id: 0, x, y },
        { id: 1, x: nearer(x, x + 100), y },
      ]);
    },
  );

  it("holds y and tells the real x for a swipe sideways that leans a little up", async () => {
    const { step, land } = await drawnTab(true);
    await land();

    const sent = await step("touchMove", pair(30, 197.9, 130, 197.9));

    expect(sent.at(-1)).toEqual([
      { id: 0, x: 30, y: 200 },
      { id: 1, x: nearer(30, 130), y: 200 },
    ]);
    expect(sent.flat().every(({ y }) => y === 200)).toBe(true);
  });

  it.each([
    {
      who: "both go",
      short: [190, 190],
      far: [130, 130],
      second: { x: nearer(100, 200), y: 130 },
    },
    {
      who: "the first goes and the second rests",
      short: [190, 200],
      far: [130, 200],
      second: { x: nearer(100, 200), y: 200 },
    },
    {
      who: "the second goes and the first rests",
      short: [200, 190],
      far: [200, 130],
      second: { x: 200, y: 130 },
    },
  ] as const)(
    "tells two fingers nothing short of 18 window px, when $who",
    async ({ short, far, second }) => {
      const { step, land } = await drawnTab(true);
      await land();

      expect(
        await step("touchMove", pair(100, short[0], 200, short[1])),
      ).toEqual([]);
      const sent = await step("touchMove", pair(100, far[0], 200, far[1]));

      expect(sent.at(-1)?.[1]).toEqual({ id: 1, ...second });
    },
  );

  it("lifts two fingers where they are, with no move before, after a way too short to tell", async () => {
    const { step, land } = await drawnTab(true);
    await land();
    await step("touchMove", pair(100, 190, 200, 190));

    expect(await step("touchEnd", pair(100, 190, 200, 190))).toEqual([
      [
        { id: 0, x: 100, y: 190 },
        { id: 1, x: nearer(100, 200), y: 190 },
      ],
    ]);
  });

  it("holds neither axis, from the first step, for fingers that go apart", async () => {
    const { step, land } = await drawnTab(true);
    await land();

    expect(await step("touchMove", pair(95, 199.7, 205, 199.7))).toEqual([
      [
        { id: 0, x: 95, y: 199.7 },
        { id: 1, x: nearer(95, 205), y: 199.7 },
      ],
    ]);
    expect(await step("touchMove", pair(90, 199.4, 210, 199.4))).toEqual([
      [
        { id: 0, x: 90, y: 199.4 },
        { id: 1, x: nearer(90, 210), y: 199.4 },
      ],
    ]);
  });

  it("names the first finger at its landing's x again as the second lands, after it leaned 3 px on its way up", async () => {
    const { step } = await drawnTab(true);
    await step("touchStart", [{ id: 1, x: 100, y: 200 }]);
    await step("touchMove", [{ id: 1, x: 103, y: 188 }]);

    const sent = await step("touchStart", pair(103, 188, 200, 200));

    expect(sent).toEqual([
      [
        { id: 0, x: 100, y: 188 },
        { id: 1, x: nearer(100, 200), y: nearer(188, 200) },
      ],
    ]);
  });

  it.each([
    { first: { x: 103, y: 200 }, second: { x: 210, y: 215 } },
    { first: { x: 100, y: 200 }, second: { x: 215, y: 210 } },
    { first: { x: 90, y: 490 }, second: { x: 230, y: 500 } },
    { first: { x: 390, y: 180 }, second: { x: 500, y: 190 } },
  ])(
    "lands and swipes a second gesture where its own fingers are, $first and $second",
    async ({ first, second }) => {
      const { step, land } = await drawnTab(true);
      await land();
      await step("touchMove", pair(100, 130, 200, 130));
      await step("touchEnd", pair(100, 130, 200, 130));

      const sent = [
        ...(await step("touchStart", [{ id: 1, ...first }])),
        ...(await step(
          "touchStart",
          pair(first.x, first.y, second.x, second.y),
        )),
        ...(await step(
          "touchMove",
          pair(first.x, first.y - 70, second.x, second.y - 70),
        )),
      ];

      expect([...sent.slice(0, 2), sent.at(-1)]).toEqual([
        [{ id: 0, ...first }],
        [
          { id: 0, ...first },
          {
            id: 1,
            x: nearer(first.x, second.x),
            y: nearer(first.y, second.y),
          },
        ],
        [
          { id: 0, x: first.x, y: first.y - 70 },
          {
            id: 1,
            x: nearer(first.x, second.x),
            y: nearer(first.y - 70, second.y - 70),
          },
        ],
      ]);
    },
  );

  it.each([
    { x: 210, y: 300 },
    { x: 300, y: 210 },
  ])(
    "lands the second finger at ($x, $y) when it lifts and lands again while the first stays",
    async ({ x, y }) => {
      const { step, land } = await drawnTab(true);
      await land();
      await step("touchEnd", [{ id: 2, x: 200, y: 200 }]);

      expect(await step("touchStart", pair(100, 200, x, y))).toEqual([
        [
          { id: 0, x: 100, y: 200 },
          { id: 1, x: nearer(100, x), y: nearer(200, y) },
        ],
      ]);
    },
  );

  it.each([
    {
      way: "up",
      second: { x: 200.3, y: 130 },
      scrolledTold: [
        { id: 0, x: 100, y: 200.0625 },
        { id: 1, x: nearer(100, 200), y: nearer(200, 130) },
      ],
      unscrolledTold: [
        { id: 0, x: 100, y: 200 },
        { id: 1, x: 200, y: 130 },
      ],
    },
    {
      way: "sideways",
      second: { x: 130, y: 199.7 },
      scrolledTold: [
        { id: 0, x: 100.0625, y: 200 },
        { id: 1, x: nearer(100, 130), y: 200 },
      ],
      unscrolledTold: [
        { id: 0, x: 100, y: 200 },
        { id: 1, x: 130, y: 200 },
      ],
    },
  ])(
    "keeps a resting first finger still before a scroll steps and nudges it along $way once scrolled, while an axis is held",
    async ({ second, scrolledTold, unscrolledTold }) => {
      const beforeScroll = await drawnTab(true);
      await beforeScroll.land();
      expect(
        (
          await beforeScroll.step(
            "touchMove",
            pair(100, 200, second.x, second.y),
          )
        ).at(-1),
      ).toEqual(unscrolledTold);

      const whileScrolling = await drawnTab(true);
      await whileScrolling.land();
      whileScrolling.harness.session.notifyTouchScrollStepped();
      expect(
        (
          await whileScrolling.step(
            "touchMove",
            pair(100, 200, second.x, second.y),
          )
        ).at(-1),
      ).toEqual(scrolledTold);
    },
  );

  it.each([
    {
      when: "not taken, lower lifts",
      words: ["landed", "joined"],
      finger: { id: 1, x: 100, y: 260 },
      sends: [
        [
          { id: 0, x: 70, y: 50.0625 },
          { id: 1, x: expect.closeTo(nearer(70, 130) + 0.5, 9), y: 50 },
        ],
        [{ id: 0, x: 70, y: 50 }],
      ],
    },
    {
      when: "not taken, higher lifts",
      words: ["landed", "joined"],
      finger: { id: 2, x: 160, y: 260 },
      sends: [
        [
          { id: 0, x: 70.5, y: 50 },
          { id: 1, x: expect.closeTo(nearer(70, 130), 9), y: 50 },
        ],
        [{ id: 1, x: 130, y: 50 }],
      ],
    },
    {
      when: "taken, lower lifts",
      words: ["landed", "joined", "taken"],
      finger: { id: 1, x: 100, y: 260 },
      sends: [
        [
          { id: 0, x: 70, y: 50.0625 },
          { id: 1, x: expect.closeTo(nearer(70, 130) + 0.5, 9), y: 50 },
        ],
        [{ id: 0, x: 70, y: 50 }],
      ],
    },
    {
      when: "taken, higher lifts",
      words: ["landed", "joined", "taken"],
      finger: { id: 2, x: 160, y: 260 },
      sends: [
        [
          { id: 0, x: 70.5, y: 50 },
          { id: 1, x: expect.closeTo(nearer(70, 130), 9), y: 50 },
        ],
        [{ id: 1, x: 70, y: 50 }],
      ],
    },
    {
      when: "kept, lower lifts",
      words: ["landed", "joined", "kept"],
      finger: { id: 1, x: 100, y: 260 },
      sends: [[{ id: 0, x: 70, y: 50 }]],
    },
    {
      when: "kept, higher lifts",
      words: ["landed", "joined", "kept"],
      finger: { id: 2, x: 160, y: 260 },
      sends: [[{ id: 1, x: 130, y: 50 }]],
    },
  ])(
    "lifts on a smaller tab's embedded page when $when",
    async ({ words, finger, sends }) => {
      const { harness, step } = await drawnTab(true);
      await step("touchStart", [{ id: 1, x: 100, y: 260 }]);
      await step("touchStart", pair(100, 260, 160, 260));
      for (const payload of words)
        harness.webContents.debugger.emitMessage(
          "Runtime.bindingCalled",
          { name: "traycerEmbedScrollReport", payload },
          harness.sessionByFrameId.get("oopif-a"),
        );

      // The embedded page starts at (30, 210).
      expect(await step("touchEnd", [finger])).toEqual(sends);
    },
  );

  it("sends an embedded page a long step in parts, the first finger alone and held to its axis until its scroll begins", async () => {
    const { step } = await drawnTab(true);
    // The embedded page starts at (30, 210).
    await step("touchStart", [{ id: 1, x: 100, y: 260 }]);
    await step("touchStart", pair(100, 260, 160, 260));

    const sent = await step("touchMove", pair(103, 160, 163, 160));

    const way = Math.hypot(3, 100);
    // The first finger's way until it has gone far enough up.
    const start = (PASSES_PX / DRAWN / 100) * way;
    const quarters = [1, 2, 3, 4].map((quarter) => quarter / 4);
    const shares = [
      24,
      ...quarters.map((part) => 24 + (start - 24) * part),
      ...quarters.map((part) => start + (way - start) * part),
    ].map((gone) => gone / way);
    expect(sent).toHaveLength(shares.length);
    let told = { x: 70, y: 50 };
    for (const [index, share] of shares.entries()) {
      const farthest = Math.hypot(told.x - 70, told.y - 50) * DRAWN;
      const back = Math.min(1, Math.max(0, (farthest - 18) / 36));
      const [first, second] = sent[index] ?? [];
      if (first === undefined || second === undefined)
        throw new Error("Expected two fingers.");
      // The second one goes from where the first one passed the slop, and what
      // both lean to the side counts from there too.
      const gone = Math.max(0, share - start / way);
      const leant = (3 * gone) / (1 - start / way);
      expect(first.x).toBeCloseTo(70 + leant * back, 9);
      expect(first.y).toBeCloseTo(50 - 100 * share, 9);
      // Until then it rests, and is told where it landed.
      expect(second.y).toBeCloseTo(
        gone === 0 ? 50 : nearer(first.y, 50 - 100 * gone),
        9,
      );
      told = first;
    }
  });

  it.each([
    { begun: "is past 18 window px", x: 103, y: 130, scrolled: false },
    { begun: "has begun a scroll", x: 103, y: 188, scrolled: true },
  ])(
    "holds nothing when the first finger $begun as the second lands",
    async ({ x, y, scrolled }) => {
      const { harness, step } = await drawnTab(true);
      await step("touchStart", [{ id: 1, x: 100, y: 200 }]);
      await step("touchMove", [{ id: 1, x, y }]);
      if (scrolled) harness.session.notifyTouchScrollStarted();

      expect(await step("touchStart", pair(x, y, 200, 200))).toEqual([
        [
          { id: 0, x, y },
          { id: 1, x: nearer(x, 200), y: nearer(y, 200) },
        ],
      ]);
      expect(await step("touchMove", pair(106, y - 10, 203, 190))).toEqual([
        [
          { id: 0, x: 106, y: y - 10 },
          { id: 1, x: nearer(106, 203), y: nearer(y - 10, 190) },
        ],
      ]);
    },
  );

  it("sends a host of one finger a step the places it gave, whole and not held", async () => {
    const { step } = await drawnTab(false);
    await step("touchStart", [{ id: 1, x: 100, y: 200 }]);

    const sent = [
      ...(await step("touchStart", landing)),
      ...(await step("touchMove", pair(103, 100, 200, 200))),
      ...(await step("touchMove", pair(103, 100, 203, 100))),
      ...(await step("touchMove", pair(103, 100, 203.3, 90))),
    ];

    expect(sent).toEqual([
      [
        { id: 0, x: 100, y: 200 },
        { id: 1, x: nearer(100, 200), y: 200 },
      ],
      [
        { id: 0, x: 103, y: 100 },
        { id: 1, x: nearer(100, 200), y: 200 },
      ],
      [
        { id: 0, x: 103, y: 100 },
        { id: 1, x: 203, y: 100 },
      ],
      [
        { id: 0, x: 103, y: 100 },
        { id: 1, x: 203.3, y: 90 },
      ],
    ]);
  });

  it("still holds to the landing after Chromium refused a step that had gone past 54 window px", async () => {
    const { harness, dispatch, step, land } = await drawnTab(true);
    await land();
    const fake = harness.webContents.debugger;
    const answer = fake.sendCommand;
    let isRefusing = true;
    fake.sendCommand = async (method, params, sessionId) => {
      const answered = await answer(method, params, sessionId);
      if (isRefusing && params["type"] === "touchMove") {
        isRefusing = false;
        throw new Error("Refused.");
      }
      return answered;
    };
    await expect(
      dispatch("touchMove", pair(106, 0, 206, 0)),
    ).resolves.toMatchObject({ ok: false, error: { message: "Refused." } });

    const sent = await step("touchMove", pair(100.3, 130, 200.3, 130));

    expect(sent.at(-1)).toEqual([
      { id: 0, x: 100, y: 130 },
      { id: 1, x: nearer(100, 200), y: 130 },
    ]);
  });

  it.each([
    { word: "kept", x: 140, count: 1 },
    { word: "refused", x: 140, count: 1 },
    // A frame that can't see all styles: it may yet let Chromium scroll.
    { word: "unseen", x: 70, count: 8 },
  ])(
    "tells an embedded page that reports $word a slanted swipe's first finger at x $x",
    async ({ word, x, count }) => {
      const { harness, step } = await drawnTab(true);
      await step("touchStart", [{ id: 1, x: 100, y: 260 }]);
      await step("touchStart", pair(100, 260, 160, 260));
      for (const payload of ["landed", "joined", word])
        harness.webContents.debugger.emitMessage(
          "Runtime.bindingCalled",
          { name: "traycerEmbedScrollReport", payload },
          harness.sessionByFrameId.get("oopif-a"),
        );

      const sent = await step("touchMove", pair(170, 190, 230, 190));

      // The embedded page starts at (30, 210).
      expect(sent).toHaveLength(count);
      const [first, second] = sent[0] ?? [];
      expect(first?.x).toBe(x);
      expect(second?.x).toBe(nearer(x, x + 60));
      expect(sent.at(-1)?.map(({ y }) => y)).toEqual([-20, -20]);
    },
  );

  it("asks a tab page once after its first scrolling move, and tells the true places from the next when it keeps only the moves", async () => {
    const { harness, step, land } = await drawnTab(true);
    const questions = answerPinchPolicy(harness, (question) => {
      // Its landing tells nothing: only its touchmove listener refuses.
      const isKept = question.endsWith(", true) ?? null");
      return { allowed: !isKept, isKept };
    });
    await harness.session.setTouchEmulation(true);
    await land();
    expect(questions).toHaveLength(1);

    const first = await step("touchMove", pair(103, 130, 203, 130));
    const later = [
      ...(await step("touchMove", pair(106, 120, 206, 120))),
      ...(await step("touchMove", pair(109, 110, 209, 110))),
    ];

    expect(first.at(-1)).toEqual([
      { id: 0, x: 100, y: 130 },
      { id: 1, x: nearer(100, 200), y: 130 },
    ]);
    expect(later).toEqual([
      [
        { id: 0, x: 106, y: 120 },
        { id: 1, x: nearer(106, 206), y: 120 },
      ],
      [
        { id: 0, x: 109, y: 110 },
        { id: 1, x: nearer(109, 209), y: 110 },
      ],
    ]);
    expect(questions).toHaveLength(2);
    expect(questions[1]?.endsWith(", false, true) ?? null")).toBe(true);
  });

  it.each([
    {
      name: "lower finger stays while higher moves",
      start: pair(120, 150, 220, 150),
      move: pair(120, 150, 220, 80),
      expected: [
        { id: 0, x: 120, y: 150 },
        { id: 1, x: 220, y: 80 },
      ],
    },
    {
      name: "higher finger stays while lower moves",
      start: pair(140, 160, 240, 160),
      move: pair(140, 90, 240, 160),
      expected: [
        { id: 0, x: 140, y: 90 },
        { id: 1, x: nearer(140, 240), y: 160 },
      ],
    },
    {
      name: "both fingers move",
      start: pair(115, 170, 215, 170),
      move: pair(115, 100, 215, 100),
      expected: [
        { id: 0, x: 115, y: 100 },
        { id: 1, x: nearer(115, 215), y: 100 },
      ],
    },
  ])(
    "places only moved fingers and keeps a staying finger as last told when $name",
    async ({ start, move, expected }) => {
      const { step } = await drawnTab(true);
      await step("touchStart", start.slice(0, 1));
      await step("touchStart", start);

      expect((await step("touchMove", move)).at(-1)).toEqual(expected);
    },
  );

  it.each([
    {
      name: "lower finger rested while higher moved, then lower lifts",
      start: pair(130, 180, 230, 180),
      move: pair(130, 180, 230, 110),
      lifted: [{ id: 1, x: 130, y: 180 }],
      expectedMove: [
        { id: 0, x: 130, y: 180 },
        { id: 1, x: 230, y: 110 },
      ],
      expectedLift: [
        [
          { id: 0, x: 130, y: 180 },
          { id: 1, x: 230.5, y: 110 },
        ],
        [{ id: 0, x: 130, y: 180 }],
      ],
    },
    {
      name: "higher finger rested while lower moved, then higher lifts",
      start: pair(150, 190, 250, 190),
      move: pair(150, 120, 250, 190),
      lifted: [{ id: 2, x: 250, y: 190 }],
      expectedMove: [
        { id: 0, x: 150, y: 120 },
        { id: 1, x: nearer(150, 250), y: 190 },
      ],
      expectedLift: [
        [
          { id: 0, x: 150.5, y: 120 },
          { id: 1, x: nearer(150, 250), y: 190 },
        ],
        [{ id: 1, x: 250, y: 190 }],
      ],
    },
    {
      name: "both moved, then lower lifts",
      start: pair(125, 175, 225, 175),
      move: pair(125, 105, 225, 105),
      lifted: [{ id: 1, x: 125, y: 105 }],
      expectedMove: [
        { id: 0, x: 125, y: 105 },
        { id: 1, x: nearer(125, 225), y: 105 },
      ],
      expectedLift: [
        [
          { id: 0, x: 125, y: 105 },
          { id: 1, x: 225.5, y: 105 },
        ],
        [{ id: 0, x: 125, y: 105 }],
      ],
    },
  ])(
    "keeps the resting lifting finger untouched before and at its lift when $name",
    async ({ start, move, lifted, expectedMove, expectedLift }) => {
      const { step } = await drawnTab(true);
      await step("touchStart", start.slice(0, 1));
      await step("touchStart", start);

      expect((await step("touchMove", move)).at(-1)).toEqual(expectedMove);
      expect(await step("touchEnd", lifted)).toEqual(expectedLift);
    },
  );

  it("places a finger that drifts in sub-1/32 px steps while another moves once drift accumulates", async () => {
    const { step } = await drawnTab(true);
    await step("touchStart", [{ id: 1, x: 140, y: 200 }]);
    await step("touchStart", pair(140, 200, 240, 200));

    await step("touchMove", pair(140, 130, 240, 130));

    let last: readonly (readonly { id: number; x: number; y: number }[])[] = [];
    for (let i = 1; i <= 40; i += 1) {
      last = await step(
        "touchMove",
        pair(140, 130 - 0.02 * i, 240, 130 - 0.5 * i),
      );
      if (i === 1) {
        expect(last).toEqual([
          [
            { id: 0, x: 140, y: 130 },
            { id: 1, x: 240, y: 129.5 },
          ],
        ]);
      }
      if (i === 2) {
        expect(last).toEqual([
          [
            { id: 0, x: 140, y: 129.96 },
            { id: 1, x: nearer(140, 240), y: nearer(129.96, 129) },
          ],
        ]);
      }
    }

    expect(last[0]?.[0]?.y).toBeCloseTo(129.2, 5);
  });

  it.each([
    {
      name: "lower finger stayed while higher moved",
      start: pair(130, 180, 230, 180),
      move: pair(130, 180, 230, 110),
      expectedEnd: [
        { id: 0, x: 130, y: 180 },
        { id: 1, x: nearer(130, 230), y: nearer(180, 110) },
      ],
    },
    {
      name: "higher finger stayed while lower moved",
      start: pair(150, 190, 250, 190),
      move: pair(150, 120, 250, 190),
      expectedEnd: [
        { id: 0, x: 150, y: 120 },
        { id: 1, x: nearer(150, 250), y: nearer(120, 190) },
      ],
    },
  ])(
    "tells both fingers nearer on an unnamed lift after $name",
    async ({ start, move, expectedEnd }) => {
      const { step } = await drawnTab(true);
      await step("touchStart", start.slice(0, 1));
      await step("touchStart", start);
      await step("touchMove", move);

      expect(await step("touchEnd", [])).toEqual([expectedEnd]);
    },
  );
});
