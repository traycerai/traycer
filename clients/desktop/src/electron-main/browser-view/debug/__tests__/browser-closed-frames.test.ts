import { runInNewContext } from "node:vm";
import { afterEach, describe, expect, it, vi, type Mock } from "vitest";
import {
  findAt,
  layOutFrame,
} from "../../../../ipc-contracts/__tests__/guest-frame-layout";
import { registerClosedFrames } from "../browser-closed-frames";

const QUESTION = "question-1";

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
  const listening = vi.fn((type: string, listener: EventListener) => {
    window.addEventListener(type, listener, { signal: page.signal });
  });
  const onElement: (this: Element, question: string) => void = runInNewContext(
    `(${declaration})`,
    {
      ShadowRoot,
      addEventListener: listening,
      getComputedStyle: (element: Element) => window.getComputedStyle(element),
    },
  );
  const register = (frame: Element): void => {
    onElement.call(frame, QUESTION);
  };
  return { register, listening };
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
function isCancelledAt(x: number, y: number): boolean {
  return !window.dispatchEvent(
    new CustomEvent(QUESTION, { cancelable: true, detail: { x, y } }),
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

      register(frame);

      expect(isCancelledAt(200, 150)).toBe(isAnswered);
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
    register(hidden.frame);
    expect(isCancelledAt(200, 150)).toBe(true);

    change(hidden);

    expect(isCancelledAt(x, 150)).toBe(false);
  });

  it("listens once, and keeps the frame once, when it is registered twice", async () => {
    const { register, listening } = await pageWorld();
    const { frame, found } = frameWithin(["closed"]);

    register(frame);
    register(frame);
    isCancelledAt(200, 150);

    expect(listening).toHaveBeenCalledTimes(1);
    expect(found).toHaveBeenCalledTimes(1);
  });
});
