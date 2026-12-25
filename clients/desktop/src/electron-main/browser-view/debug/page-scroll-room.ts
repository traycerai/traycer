import { z } from "zod";
import { recordValue, stringValue } from "../guards";

/**
 * Page script shared by what asks a page who scrolls when a finger drags. A box
 * hands a drag on only when it is certain that it takes none of it. `forward` is
 * a finger that goes up or left.
 */
export const SCROLL_ROOM = String.raw`
  /** The next thing outward that a finger's drag goes on to. */
  const outOf = (node) => {
    const parent = node.assignedSlot || node.parentNode || node.host;
    if (parent) return parent;
    try { return node.defaultView.frameElement; } catch { return null; }
  };
  /**
   * The element that can hide boxes around the node, in a shadow root no script
   * is shown. What an open <details> puts there has a style that can be read.
   */
  const unsureHost = (node) => {
    const host = node.parentNode;
    return host && host.nodeType === 1 && host.localName !== "details" && !node.assignedSlot ? host : null;
  };
  /** Whether a box only moves and sizes what is in it: no turn, no mirror. */
  const isPlain = ({ transform, rotate, scale, offsetPath }) => {
    if ([rotate, offsetPath].some((value) => value && value !== "none")) return false;
    if (scale && scale !== "none" && !scale.split(" ").every((part) => parseFloat(part) > 0)) return false;
    if (!transform || transform === "none") return true;
    const parts = transform.slice(transform.indexOf("(") + 1, -1).split(",").map(Number);
    const [moves, diagonal] = parts.length === 16 ? [12, 5] : [4, 3];
    return parts.slice(0, moves).every((part, index) => (index % diagonal === 0 ? part > 0 : part === 0));
  };
  /** Whether the box's touch-action leaves a drag this way to the browser. */
  const takesPan = (style, vertical, forward) => {
    const action = style.touchAction || "auto";
    const pans = vertical ? ["pan-y", forward ? "pan-down" : "pan-up"] : ["pan-x", forward ? "pan-right" : "pan-left"];
    return action === "auto" || action === "manipulation" || action.split(" ").some((part) => pans.includes(part));
  };
  // The page's own scroll goes by its root, and by its body where the root leaves it open.
  const flowOf = (el, view, vertical) => {
    const axis = vertical ? "overflowY" : "overflowX";
    const page = el.ownerDocument;
    const rootFlow = view.getComputedStyle(page.documentElement)[axis];
    if (el === page.body && rootFlow === "visible") return "visible";
    if (el !== page.documentElement) return view.getComputedStyle(el)[axis];
    const flow = rootFlow === "visible" && page.body ? view.getComputedStyle(page.body)[axis] : rootFlow;
    return flow === "hidden" || flow === "clip" ? "hidden" : "auto";
  };
  const usual = new Set(["", "ltr", "horizontal-tb", "row", "column", "nowrap", "wrap", "normal", "start", "flex-start", "stretch", "space-between"]);
  /** Whether a box that scrolls this way starts at its top or left, where it reads 0. */
  const startsAtZero = (el, view, vertical) => {
    const page = el.ownerDocument;
    return (el === page.documentElement && page.body ? [el, page.body] : [el]).every((box) => {
      const style = view.getComputedStyle(box);
      return [vertical ? "" : style.direction, style.writingMode, style.flexDirection, style.flexWrap, style.alignContent, style.justifyContent]
        .every((value) => usual.has(value || ""));
    });
  };
  const hasRoom = (el, view, vertical, forward) => {
    const page = el.ownerDocument;
    const box = el === page.documentElement ? page.scrollingElement || el : el;
    const most = vertical ? box.scrollHeight - box.clientHeight : box.scrollWidth - box.clientWidth;
    const at = vertical ? box.scrollTop : box.scrollLeft;
    if (most < 1) return false;
    if (at >= 1) return !forward || most - at >= 1;
    if (at <= -1) return forward || most + at >= 1;
    return forward || !startsAtZero(el, view, vertical);
  };
  /** What such an element shows is not in this page. */
  const isFrame = (node) => ["iframe", "frame", "embed", "object", "fencedframe"].includes(node.localName);
  /** Whether a drag that comes to this box is certain to scroll it. */
  const isSureToScroll = (el, view, vertical, forward) =>
    takesPan(view.getComputedStyle(el), vertical, forward) &&
    ["auto", "scroll"].includes(flowOf(el, view, vertical)) &&
    hasRoom(el, view, vertical, forward) &&
    startsAtZero(el, view, vertical);
  /** Whether a drag that comes to this box, and is the browser's, may end here. */
  const mayKeep = (el, view, vertical, forward) => {
    const style = view.getComputedStyle(el);
    if (!isPlain(style)) return true;
    const axis = vertical ? "Y" : "X";
    // A slider never scrolls. The box in it takes the drags along its track, by its touch-action.
    if (el.localName === "input" && el.type !== "range" && hasRoom(el, view, vertical, forward)) return true;
    if (el.localName === "details") {
      const content = view.getComputedStyle(el, "::details-content");
      if (!isPlain(content) || !["visible", "hidden", "clip"].includes(content["overflow" + axis])) return true;
    }
    if (el === el.ownerDocument.documentElement && view === view.top)
      // Between snap points Chromium takes the page back after each wheel.
      return style.scrollSnapType !== "none" && !style.scrollSnapType.startsWith(vertical ? "x" : "y");
    const flow = flowOf(el, view, vertical);
    if (flow === "visible" || flow === "clip") return false;
    return (flow !== "hidden" && hasRoom(el, view, vertical, forward)) || style["overscrollBehavior" + axis] !== "auto";
  };
`;

/**
 * The elements outward from a node that could hide a box around it. The last is
 * the root of the page the way ends in.
 */
const LIST_UNSURE_HOSTS = String.raw`function () {
  ${SCROLL_ROOM}
  const hosts = [];
  let last = this;
  for (let node = this; node; node = outOf(node)) {
    const host = unsureHost(node);
    if (host) hosts.push(host);
    last = node;
  }
  const root = last.documentElement;
  if (root && !hosts.includes(root)) hosts.push(root);
  return hosts;
}`;

const listSchema = z.object({
  result: z.array(
    z.object({
      name: z.string(),
      value: z.object({ objectId: z.string().optional() }).optional(),
    }),
  ),
});
const describedSchema = z.object({
  node: z.object({
    shadowRoots: z
      .array(
        z.object({ backendNodeId: z.number(), shadowRootType: z.string() }),
      )
      .optional(),
    frameId: z.string().optional(),
  }),
});
/** The way outward from a node, once nothing on it hides from the page script. */
export interface SureWay {
  readonly sessionId: string | undefined;
  readonly nodeId: string;
  readonly hostsId: string;
}

/** Any way outward, with the closed shadow roots around what is slotted there. */
export interface OutwardWay extends SureWay {
  readonly isSure: boolean;
  readonly closedRoots: readonly number[];
}

/** Null when the page doesn't answer. */
type AskPage = (
  method: string,
  params: Record<string, unknown>,
  sessionId: string | undefined,
) => Promise<Record<string, unknown> | null>;

/**
 * A page script isn't told of a closed shadow root, nor of Chromium's own, so
 * a list in one goes unseen between a node and its parent. The debugger tells.
 *
 * Nor does a script get past a frame of another origin, though its process may
 * hold the page around it too. With `rootFrameId` the way has to end there.
 */
export async function sureWay(
  ...asked: Parameters<typeof wayOutward>
): Promise<SureWay | null> {
  const way = await wayOutward(...asked);
  return way?.isSure === true ? way : null;
}

export async function wayOutward(
  ask: AskPage,
  node: Record<string, unknown>,
  sessionId: string | undefined,
  rootFrameId: string | null,
  objectGroup: string,
): Promise<OutwardWay | null> {
  // What the finger before this one was asked about.
  void ask("Runtime.releaseObjectGroup", { objectGroup }, sessionId);
  const nodeId = objectIdOf(
    (await ask("DOM.resolveNode", { ...node, objectGroup }, sessionId))?.[
      "object"
    ],
  );
  if (nodeId === null) return null;
  const hostsId = objectIdOf(
    (
      await ask(
        "Runtime.callFunctionOn",
        {
          objectId: nodeId,
          functionDeclaration: LIST_UNSURE_HOSTS,
          objectGroup,
        },
        sessionId,
      )
    )?.["result"],
  );
  if (hostsId === null) return null;
  const listed = listSchema.safeParse(
    await ask(
      "Runtime.getProperties",
      { objectId: hostsId, ownProperties: true },
      sessionId,
    ),
  );
  if (!listed.success) return null;
  const described = await Promise.all(
    listed.data.result
      .filter(({ name }) => /^\d+$/.test(name))
      .map(({ value }) =>
        ask(
          "DOM.describeNode",
          { objectId: value?.objectId, depth: 0 },
          sessionId,
        ),
      ),
  );
  const hosts = described.map((answer) => describedSchema.safeParse(answer));
  if (!hosts.every(({ success }) => success)) return null;
  const roots = hosts.flatMap(({ data }) => data?.node.shadowRoots ?? []);
  const endsIn = hosts.at(-1)?.data?.node.frameId;
  if (rootFrameId !== null && endsIn !== rootFrameId) return null;
  return {
    sessionId,
    nodeId,
    hostsId,
    isSure: roots.length === 0,
    closedRoots: roots
      .filter(({ shadowRootType }) => shadowRootType === "closed")
      .map(({ backendNodeId: id }) => id),
  };
}

function objectIdOf(remote: unknown): string | null {
  return stringValue(recordValue(remote)?.["objectId"]);
}
