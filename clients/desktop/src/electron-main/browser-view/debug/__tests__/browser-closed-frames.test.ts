import { runInNewContext } from "node:vm";
import { afterEach, describe, expect, it, vi, type Mock } from "vitest";
import {
  findAt,
  layOutFrame,
  zoomPage,
} from "../../../../ipc-contracts/__tests__/guest-frame-layout";
import { registerClosedFrames } from "../browser-closed-frames";

const QUESTION = "question-1";
const LATER_QUESTION = "question-2";

interface Target {
  readonly type: string;
  readonly targetId: string;
}

type FakeSend = Mock<
  (method: string, params: Record<string, unknown>) => Promise<unknown>
>;

/**
 * The tab's debugger with `targets` on Chromium's list. `another-tabs` has no
 * owner in this tab.
 */
function debuggerListing(targets: readonly Target[]): FakeSend {
  return vi.fn(
    (method: string, params: Record<string, unknown>): Promise<unknown> => {
      switch (method) {
        case "Target.getTargets":
          return Promise.resolve({ targetInfos: targets });
        case "Page.getFrameTree":
          return Promise.resolve({ frameTree: { frame: { id: "main" } } });
        case "Page.createIsolatedWorld":
          return Promise.resolve({ executionContextId: 7 });
        case "DOM.getFrameOwner":
          return params["frameId"] === "another-tabs"
            ? Promise.reject(new Error("No frame with the given id."))
            : Promise.resolve({ backendNodeId: 11 });
        case "DOM.resolveNode":
          return Promise.resolve({ object: { objectId: "owner" } });
        default:
          return Promise.resolve({});
      }
    },
  );
}

/**
 * A tab's debugger that forgets an object once its group is released, and can
 * hold back the answer to a command.
 */
function debuggerKeepingObjects() {
  const listed = debuggerListing([{ type: "iframe", targetId: "embedded" }]);
  /** Each object's group. */
  const objects = new Map<unknown, unknown>();
  const held = new Map<
    string,
    { readonly reached: () => void; readonly released: Promise<void> }
  >();
  let resolved = 0;
  const answer = (
    method: string,
    params: Record<string, unknown>,
  ): Promise<unknown> => {
    switch (method) {
      case "DOM.resolveNode": {
        resolved += 1;
        const objectId = `owner-${String(resolved)}`;
        objects.set(objectId, params["objectGroup"]);
        return Promise.resolve({ object: { objectId } });
      }
      case "Runtime.callFunctionOn":
        return objects.has(params["objectId"])
          ? Promise.resolve({})
          : Promise.reject(new Error("Could not find object with given id"));
      case "Runtime.releaseObjectGroup":
        for (const [objectId, group] of objects) {
          if (group === params["objectGroup"]) objects.delete(objectId);
        }
        return Promise.resolve({});
      default:
        return listed(method, params);
    }
  };
  const send: FakeSend = vi.fn(
    async (method: string, params: Record<string, unknown>) => {
      const answered = answer(method, params);
      const hold = held.get(method);
      if (hold !== undefined) {
        held.delete(method);
        hold.reached();
        await hold.released;
      }
      return answered;
    },
  );
  /** Holds back the answer to the next `method` until it is released. */
  const holdNext = (method: string) => {
    const reached = Promise.withResolvers<void>();
    const released = Promise.withResolvers<void>();
    held.set(method, {
      reached: () => reached.resolve(),
      released: released.promise,
    });
    return { reached: reached.promise, release: () => released.resolve() };
  };
  return { send, holdNext };
}

function paramsOf(send: FakeSend, method: string): Record<string, unknown>[] {
  return send.mock.calls
    .filter(([sent]) => sent === method)
    .map(([, params]) => params);
}

let page = new AbortController();

/** An isolated world of the page, with the function main sends to run there. */
async function pageWorld() {
  const send = debuggerListing([{ type: "iframe", targetId: "embedded" }]);
  await registerClosedFrames(send, QUESTION);
  const declaration = paramsOf(send, "Runtime.callFunctionOn")[0]?.[
    "functionDeclaration"
  ];
  if (typeof declaration !== "string") throw new Error("No function was sent.");
  const onElement: (this: Element, question: string) => void = runInNewContext(
    `(${declaration})`,
    {
      ShadowRoot,
      PointerEvent,
      crypto,
      document,
      addEventListener: (type: string, listener: EventListener): void => {
        window.addEventListener(type, listener, { signal: page.signal });
      },
      getComputedStyle: (element: Element) => window.getComputedStyle(element),
    },
  );
  const register = (frame: Element, question: string): void => {
    onElement.call(frame, question);
  };
  return { register };
}

interface HiddenFrame {
  readonly frame: HTMLElement;
  readonly root: Document | ShadowRoot;
  /** The root's `elementFromPoint`, which finds the frame. */
  readonly found: Mock;
}

/** An iframe inside a shadow root of each of `modes`, the outermost first. */
function frameWithin(modes: readonly ShadowRootMode[]): HiddenFrame {
  let parent: HTMLElement | ShadowRoot = document.body;
  let root: Document | ShadowRoot = document;
  for (const mode of modes) {
    const host = document.createElement("div");
    parent.append(host);
    root = host.attachShadow({ mode });
    parent = root;
  }
  const frame = document.createElement("iframe");
  parent.append(frame);
  layOutFrame(frame, 1);
  const found = findAt(root, frame, 200, 150);
  return { frame, root, found };
}

/** Whether the question about a point of the page is cancelled. */
function isCancelledAt(question: string, x: number, y: number): boolean {
  return !window.dispatchEvent(
    new CustomEvent(question, { cancelable: true, detail: { x, y } }),
  );
}

afterEach(() => {
  page.abort();
  page = new AbortController();
  document.body.replaceChildren();
  vi.restoreAllMocks();
});

describe("registerClosedFrames", () => {
  it("makes no world for a tab with no embedded page", async () => {
    const send = debuggerListing([{ type: "page", targetId: "tab" }]);

    await registerClosedFrames(send, QUESTION);

    expect(send.mock.calls).toEqual([["Target.getTargets", {}]]);
  });

  it("registers its own embedded page beside another tab's, and releases what it held", async () => {
    const send = debuggerListing([
      { type: "iframe", targetId: "another-tabs" },
      { type: "iframe", targetId: "embedded" },
    ]);

    await registerClosedFrames(send, QUESTION);

    const [resolved] = paramsOf(send, "DOM.resolveNode");
    expect(resolved).toEqual({
      backendNodeId: 11,
      executionContextId: 7,
      objectGroup: expect.any(String),
    });
    expect(paramsOf(send, "Runtime.callFunctionOn")).toEqual([
      {
        objectId: "owner",
        functionDeclaration: expect.any(String),
        arguments: [{ value: QUESTION }],
      },
    ]);
    const methods = send.mock.calls.map(([method]) => method);
    // Released only once the function has run on the element.
    expect(methods.at(-1)).toBe("Runtime.releaseObjectGroup");
    expect(paramsOf(send, "Runtime.releaseObjectGroup")).toEqual([
      { objectGroup: resolved?.["objectGroup"] },
    ]);
    expect(methods.filter((method) => method.endsWith(".enable"))).toEqual([]);
  });

  it("frees only its own objects when it ends during a later search", async () => {
    const { send, holdNext } = debuggerKeepingObjects();
    const stuck = holdNext("Runtime.callFunctionOn");
    const earlier = registerClosedFrames(send, QUESTION);
    await stuck.reached;
    const resolving = holdNext("DOM.resolveNode");
    const later = registerClosedFrames(send, LATER_QUESTION);
    await resolving.reached;

    stuck.release();
    await earlier;
    resolving.release();
    await later;

    const ran = send.mock.results.filter(
      (_, index) => send.mock.calls[index]?.[0] === "Runtime.callFunctionOn",
    );
    await expect(Promise.all(ran.map(({ value }) => value))).resolves.toEqual([
      {},
      {},
    ]);
    expect(paramsOf(send, "Runtime.releaseObjectGroup")).toEqual(
      paramsOf(send, "DOM.resolveNode").map(({ objectGroup }) => ({
        objectGroup,
      })),
    );
  });
});

describe("the script registered on an element that holds an embedded page", () => {
  it.each([
    { where: "in a closed root", modes: ["closed"], isAnswered: true },
    {
      where: "in an open root inside a closed one",
      modes: ["closed", "open"],
      isAnswered: true,
    },
    { where: "in an open root only", modes: ["open"], isAnswered: false },
  ] as const)(
    "answers for a frame $where: $isAnswered",
    async ({ modes, isAnswered }) => {
      const { register } = await pageWorld();
      const { frame } = frameWithin(modes);

      register(frame, QUESTION);

      expect(isCancelledAt(QUESTION, 200, 150)).toBe(isAnswered);
    },
  );

  it.each([
    {
      when: "something else is on top",
      x: 200,
      change: ({ root }: HiddenFrame) => {
        findAt(root, document.createElement("div"), 200, 150);
      },
    },
    {
      when: "the point is on its border",
      x: 102,
      change: ({ root, frame }: HiddenFrame) => {
        findAt(root, frame, 102, 150);
      },
    },
    {
      // With the root around it, which still finds the frame at the point.
      when: "it has been removed",
      x: 200,
      change: () => {
        document.body.replaceChildren();
      },
    },
  ])("does not answer when $when", async ({ x, change }) => {
    const { register } = await pageWorld();
    const hidden = frameWithin(["closed"]);
    register(hidden.frame, QUESTION);
    expect(isCancelledAt(QUESTION, 200, 150)).toBe(true);

    change(hidden);

    expect(isCancelledAt(QUESTION, x, 150)).toBe(false);
  });

  it("answers for a point of a frame's content on a page the desktop has zoomed", async () => {
    const { register } = await pageWorld();
    const { frame, root } = frameWithin(["closed"]);
    register(frame, QUESTION);
    zoomPage(1.25);
    // Just inside its content's first corner.
    findAt(root, frame, 120, 70);

    expect(isCancelledAt(QUESTION, 120, 70)).toBe(true);
  });

  it("keeps the frame once when it is registered twice", async () => {
    const { register } = await pageWorld();
    const { frame, found } = frameWithin(["closed"]);

    register(frame, QUESTION);
    register(frame, QUESTION);
    isCancelledAt(QUESTION, 200, 150);

    expect(found).toHaveBeenCalledTimes(1);
  });

  it("answers every question it is given, keeping the frame once", async () => {
    const { register } = await pageWorld();
    const { frame, found } = frameWithin(["closed"]);

    register(frame, QUESTION);
    register(frame, LATER_QUESTION);

    expect(isCancelledAt(LATER_QUESTION, 200, 150)).toBe(true);
    expect(isCancelledAt(QUESTION, 200, 150)).toBe(true);
    expect(found).toHaveBeenCalledTimes(2);
  });
});
