import type { BrowserViewCropRect } from "../browser-view-port";
import { FRAME_FENCE_SCRIPT } from "../frame-fence";
import {
  invalidCdpResponse,
  numberValue,
  requireRecord,
  requireString,
} from "../guards";
import type { ResolvedTargetRoute } from "./browser-frame-routes";

export interface CssRect {
  readonly x: number;
  readonly y: number;
  readonly width: number;
  readonly height: number;
}

/** A part of the tab's viewport, and how large the tab draws it. */
export interface ViewportRegion {
  /** In the tab viewport's CSS px. */
  readonly rect: CssRect;
  readonly devicePixelsPerCssPixel: number;
}

/** Chromium's refusal of `DOM.getBoxModel` for a node with no box. */
const NO_BOX_MESSAGE = "Could not compute box model";

const INEXACT_FRAME_MESSAGE =
  "The frame cannot be measured exactly in the tab.";

/** The isolated world the laid-out reads run in, out of the page's reach. */
const WORLD_NAME = "traycer-frame-geometry";

/** Counts the object groups the reads hold nodes in, one per owner read. */
let objectGroups = 0;

/**
 * How far a drawn size may differ from its computed one and still be that
 * size untransformed: 1/64 of the owner's own CSS px. That covers computed
 * style's rounding of a size to six significant figures, under 0.005 px for a
 * box under 10,000 px. It is not Chromium's layout unit, which is 1/64 of a
 * device px.
 */
const COMPUTED_SIZE_ROUNDING = 1 / 64;

/**
 * An owner's CSS zoom, relative to its own frame's, the laid-out size in its
 * own CSS px of the box its computed `width` and `height` describe, before
 * zoom or transform, and whether that box is the border box.
 */
const READ_LAID_OUT_BOX = `function () {
  const style = getComputedStyle(this);
  return [
    this.currentCSSZoom,
    parseFloat(style.getPropertyValue("width")),
    parseFloat(style.getPropertyValue("height")),
    style.boxSizing === "border-box",
  ];
}`;

/**
 * What can cut a frame owner's box short in its own document, read on the
 * owner in an isolated world. It answers `[descriptor, ...elements]`: the
 * descriptor is a {@link ClipDescriptor} as JSON, and each clip or slot it
 * names is the element at that index of the answer.
 *
 * It walks the owner's ancestors in the flat tree, as they are laid out: an
 * absolutely positioned or fixed box skips the ancestors that do not contain
 * it, whose overflow does not cut it. A cut it cannot place exactly (a
 * rounded or shaped one, a mask, or one past an ancestor that may or may not
 * contain the box) sets `inexact`. Overflow on the root, and on a
 * body whose root's overflow is visible, belongs to the viewport, which the
 * frame above already cuts by.
 */
/** The reference boxes an `inset()` clip-path can name. */
const CLIP_BOXES = [
  "border-box",
  "padding-box",
  "content-box",
  "margin-box",
] as const;

const READ_CLIPS = `function () {
  const XHTML = "http://www.w3.org/1999/xhtml";
  const BOX = "(${CLIP_BOXES.join("|")})";
  const elements = [];
  const out = { inexact: false, viewport: null, clips: [], slots: [] };
  const answer = () => [JSON.stringify(out), ...elements];
  const fail = () => { out.inexact = true; return answer(); };
  const at = (element) => elements.push(element);
  const none = (value) => value === "none";
  const px = (value) => parseFloat(value);
  if (!this.checkVisibility({ visibilityProperty: true, opacityProperty: true, contentVisibilityAuto: true })) {
    return answer();
  }
  const root = document.documentElement;
  const body = document.body;
  const rootStyle = getComputedStyle(root);
  out.viewport = [innerWidth, innerHeight, visualViewport.width, visualViewport.height,
    rootStyle.direction === "rtl" || (body !== null && getComputedStyle(body).direction === "rtl")];
  const positioned = (s) => s.position === "absolute" || s.position === "fixed" ? s.position : null;
  const topLayer = (element) => element.matches(":modal, :popover-open, :fullscreen");
  const rounded = (s) => s.borderTopLeftRadius !== "0px" || s.borderTopRightRadius !== "0px" ||
    s.borderBottomRightRadius !== "0px" || s.borderBottomLeftRadius !== "0px";
  const paints = (s) => /\\b(paint|strict|content)\\b/.test(s.contain) || s.contentVisibility !== "visible";
  const cuts = (s) => s.overflowX !== "visible" || s.overflowY !== "visible" || paints(s);
  const masked = (s) => !none(s.maskImage) || !none(s.webkitMaskBoxImageSource) ||
    (positioned(s) !== null && s.clip !== "auto");
  const shapes = (s) => masked(s) || !none(s.clipPath);
  const containsFixed = (s, element) => !none(s.transform) || !none(s.translate) || !none(s.rotate) ||
    !none(s.scale) || !none(s.perspective) || !none(s.backdropFilter) || s.transformStyle === "preserve-3d" ||
    (!none(s.filter) && element !== root) || paints(s) || /\\blayout\\b/.test(s.contain) ||
    /\\b(transform|translate|rotate|scale|perspective|filter|backdrop-filter)\\b/.test(s.willChange);
  const mayContain = (s) => s.containerType !== "normal" || !none(s.offsetPath) || s.willChange !== "auto";
  const sized = (s) => [s.boxSizing === "border-box", px(s.width), px(s.height)];
  const inset = (element, s) => {
    const shape = new RegExp("^(?:" + BOX + " )?inset\\\\(([^()]*)\\\\)(?: " + BOX + ")?$").exec(s.clipPath);
    if (shape === null || shape[2].includes("round")) return false;
    const parts = shape[2].trim().split(/\\s+/);
    if (parts.length > 4 || !parts.every((part) => /^-?\\d+(\\.\\d+)?(px|%)$/.test(part))) return false;
    const [top, right = top, bottom = top, left = right] = parts;
    out.clips.push({ kind: "inset", at: at(element), box: shape[1] || shape[3] || "border-box",
      sized: sized(s), insets: [top, right, bottom, left].map((part) => [px(part), part.endsWith("%")]) });
    return true;
  };
  // Records an inset() clip-path as a cut; true for any shape no rectangle gives.
  const shaped = (element, s) => masked(s) || (!none(s.clipPath) && !inset(element, s));
  const parentOf = (node) => {
    if (node.assignedSlot !== null) return node.assignedSlot;
    const parent = node.parentNode;
    if (parent === null) return null;
    if (parent.nodeType === 11) return parent.host;
    if (parent.nodeType !== 1) return null;
    // A slot in a closed shadow tree is not visible here: the debugger is
    // asked whether one holds the node.
    if (parent.shadowRoot === null && (parent.localName.includes("-") ||
      /^(article|aside|blockquote|body|div|footer|h[1-6]|header|main|nav|p|section|span)$/.test(parent.localName))) {
      out.slots.push(at(node));
    }
    return parent;
  };
  const owner = getComputedStyle(this);
  if (rounded(owner) || shaped(this, owner)) return fail();
  if (topLayer(this)) return answer();
  let escape = positioned(owner);
  let unsure = false;
  for (let node = parentOf(this); node !== null; node = parentOf(node)) {
    if (node.namespaceURI !== XHTML) return fail();
    const s = getComputedStyle(node);
    if (s.display === "contents") continue;
    const skipped = escape !== null && !containsFixed(s, node) && !(escape === "absolute" && s.position !== "static");
    // An ancestor that may contain the box makes every cut above it
    // unplaceable.
    if (skipped && mayContain(s)) unsure = true;
    if ((unsure && cuts(s)) || ((skipped || unsure) && shapes(s))) return fail();
    if (skipped) continue;
    if (shaped(node, s)) return fail();
    const viewport = node === root || (node === body && !cuts(rootStyle) && node.parentNode === root);
    if (cuts(s)) {
      if (viewport ? paints(s) : rounded(s)) return fail();
      if ((s.overflowX === "clip" || s.overflowY === "clip" || paints(s)) && s.overflowClipMargin !== "0px") {
        return fail();
      }
      if (!viewport) {
        out.clips.push({ kind: "overflow", at: at(node), sized: sized(s),
          axes: [s.overflowX !== "visible" || paints(s), s.overflowY !== "visible" || paints(s)],
          padding: [s.paddingTop, s.paddingRight, s.paddingBottom, s.paddingLeft].map(px) });
      }
    }
    if (topLayer(node)) break;
    escape = positioned(s);
  }
  return answer();
}`;

export interface FrameGeometryPort {
  /** The recorded parent, null for the tab's own frame; throws for a gone frame. */
  readonly parentOf: (frameId: string) => string | null;
  readonly resolve: (frameId: string) => Promise<ResolvedTargetRoute>;
  readonly send: (
    method: string,
    params: Record<string, unknown>,
    sessionId: string | undefined,
  ) => Promise<unknown>;
}

/**
 * Where a box Chromium reports in a frame's document shows in the tab
 * viewport's CSS px: at `(x + scale * x', y + scale * y')`.
 */
interface FrameUnits {
  readonly x: number;
  readonly y: number;
  readonly scale: number;
}

interface Placement {
  /**
   * Null when no exact map exists, as for a frame drawn transformed, and
   * unread for the frame measured and for one that does not show.
   */
  readonly units: FrameUnits | null;
  readonly visible: CssRect | null;
  /** Where the frame's own viewport starts in the tab viewport's CSS px. */
  readonly origin: { readonly x: number; readonly y: number };
  readonly isTab: boolean;
  /**
   * Where a classic scrollbar of a document above the frame may be, in the
   * tab viewport's CSS px; see {@link scrollbarBands}.
   */
  readonly scrollbars: readonly Edges[];
}

/**
 * A document's viewport in its own CSS px, as its script reads it: whole px,
 * with and without classic scrollbars, and whether its vertical scrollbar
 * may sit on the left.
 */
type DocumentViewport = readonly [
  outerWidth: number,
  outerHeight: number,
  width: number,
  height: number,
  rightToLeft: boolean,
];

/**
 * How far a whole-px viewport size may be from the scrollbar's edge, in the
 * document's CSS px: each size is rounded to a whole px, once each way.
 */
const SCROLLBAR_EDGE_SLACK = 2;

interface Edges {
  readonly left: number;
  readonly top: number;
  readonly right: number;
  readonly bottom: number;
}

interface ClipDescriptor {
  /** Some cut cannot be placed exactly. */
  readonly inexact: boolean;
  /** Null when the owner's document does not show it at all. */
  readonly viewport: DocumentViewport | null;
  readonly clips: readonly Clip[];
  /** Answer indices of nodes a closed shadow tree's slot may hold. */
  readonly slots: readonly number[];
}

/** `[border-box sizing, computed width, computed height]`, in its own px. */
type ComputedSize = readonly [boolean, number, number];

type Clip =
  | {
      readonly kind: "overflow";
      readonly at: number;
      readonly sized: ComputedSize;
      /** Whether it cuts across, and down. */
      readonly axes: readonly [boolean, boolean];
      /** Top, right, bottom, left, in its own px. */
      readonly padding: readonly [number, number, number, number];
    }
  | {
      readonly kind: "inset";
      readonly at: number;
      readonly sized: ComputedSize;
      readonly box: (typeof CLIP_BOXES)[number];
      /** Top, right, bottom, left: a length in its own px, or a percentage. */
      readonly insets: readonly (readonly [number, boolean])[];
    };

interface OwnerBox {
  /** The owner's content box as drawn, in its frame's reported px. */
  readonly rect: CssRect;
  /** The part of `rect` its own document does not cut away; null for none. */
  readonly shown: CssRect | null;
  /** The viewport of the document the owner is in. */
  readonly viewport: DocumentViewport;
  /** Null when not read: nothing is measured inside the frame. */
  readonly laidOut: {
    /** The owner's CSS zoom, which the frame it holds is drawn at too. */
    readonly zoom: number;
    /** Whether the drawn box is its laid-out box, zoomed and moved only. */
    readonly untransformed: boolean;
  } | null;
}

/**
 * Where a frame's content box shows in the tab: its owner element's box,
 * measured by the session that holds the parent frame, clipped by the
 * viewport and by every frame above it. Chromium reports a box as drawn, with
 * every transform in its session applied, so it is exact while it is still an
 * upright rectangle. It reports the box in its own frame's px, which a CSS
 * zoom on that frame's owner scales; and in an out-of-process frame's session,
 * in that frame's own px, which are where it shows only while nothing but a
 * zoom or a move transforms that frame. Null when none of the frame shows,
 * which includes an owner with no box at all (`display: none`). Throws
 * {@link INEXACT_FRAME_MESSAGE} when no exact rectangle gives its place.
 */
export async function measureFrameInViewport(
  frameId: string,
  port: FrameGeometryPort,
): Promise<ViewportRegion | null> {
  const viewport = readViewport(port);
  const memo = <T>(
    read: (id: string) => Promise<T>,
  ): ((id: string) => Promise<T>) => {
    const reads = new Map<string, Promise<T>>();
    return (id) => {
      let value = reads.get(id);
      if (value === undefined) {
        value = read(id);
        reads.set(id, value);
      }
      return value;
    };
  };
  const resolve = memo(port.resolve);
  const place = memo(async (id: string): Promise<Placement> => {
    const parentFrameId = port.parentOf(id);
    if (parentFrameId === null) {
      return {
        units: { x: 0, y: 0, scale: 1 },
        visible: (await viewport).rect,
        origin: { x: 0, y: 0 },
        isTab: true,
        scrollbars: [],
      };
    }
    const measured = id === frameId;
    // Every level of the walk is measured at once; each waits only for its
    // own reads.
    const [box, parent, route] = await Promise.all([
      resolve(parentFrameId).then(({ sessionId }) =>
        measureOwnerBox(port, {
          frameId: id,
          parentFrameId,
          sessionId: sessionId ?? undefined,
          readLaidOut: !measured,
        }),
      ),
      place(parentFrameId),
      measured ? null : resolve(id),
    ]);
    if (box === null || parent.visible === null) {
      return {
        units: null,
        visible: null,
        origin: { x: 0, y: 0 },
        isTab: false,
        scrollbars: [],
      };
    }
    if (parent.units === null) throw new Error(INEXACT_FRAME_MESSAGE);
    const { x, y, scale } = parent.units;
    const toTab = (local: CssRect): CssRect => ({
      x: x + scale * local.x,
      y: y + scale * local.y,
      width: scale * local.width,
      height: scale * local.height,
    });
    const rect = toTab(box.rect);
    const visible =
      box.shown === null ? null : intersect(toTab(box.shown), parent.visible);
    const placed = {
      visible,
      origin: { x: rect.x, y: rect.y },
      isTab: false,
      scrollbars: [
        ...parent.scrollbars,
        ...scrollbarBands(box.viewport, { ...parent, scale }),
      ],
    };
    if (box.laidOut === null || route === null) {
      return { ...placed, units: null };
    }
    const { zoom, untransformed } = box.laidOut;
    if (route.childTargetId !== id) {
      return { ...placed, units: { x, y, scale: scale * zoom } };
    }
    // An out-of-process frame's session reports from its own origin.
    return {
      ...placed,
      units: untransformed
        ? { x: rect.x, y: rect.y, scale: scale * zoom }
        : null,
    };
  });

  const [{ devicePixelsPerCssPixel }, { visible, scrollbars }] =
    await Promise.all([viewport, place(frameId)]);
  if (visible === null) return null;
  // Only the frame measured has to be clear of them: each level's visible
  // part holds the next one's.
  if (scrollbars.some((band) => cutTo(visible, band) !== null)) {
    throw new Error(INEXACT_FRAME_MESSAGE);
  }
  return { rect: visible, devicePixelsPerCssPixel };
}

/**
 * The device-px rect of the copy a frame shows in, or null if it is off the
 * copy. Each edge is the nearest device pixel to Chromium's unsnapped box, as
 * Chromium's own clip rounds it; rounding outward would take a row or column
 * of the owner's border.
 */
export function frameRectInImage(
  frame: ViewportRegion,
  image: { readonly width: number; readonly height: number },
): BrowserViewCropRect | null {
  const scale = frame.devicePixelsPerCssPixel;
  const left = Math.round(frame.rect.x * scale);
  const top = Math.round(frame.rect.y * scale);
  return intersect(
    {
      x: left,
      y: top,
      width: Math.round((frame.rect.x + frame.rect.width) * scale) - left,
      height: Math.round((frame.rect.y + frame.rect.height) * scale) - top,
    },
    { x: 0, y: 0, ...image },
  );
}

/**
 * Settles once every renderer a frame is measured in, its parent's and each
 * one above, has drawn a frame that includes every change made before the
 * call: each draws on its own, so the tab's own fence does not wait for an
 * out-of-process one. Documents that share a session share a renderer, so the
 * shallowest of each is fenced.
 */
export async function settleFrameDocuments(
  frameId: string,
  port: FrameGeometryPort,
): Promise<void> {
  const documents: string[] = [];
  for (let id = port.parentOf(frameId); id !== null; id = port.parentOf(id)) {
    documents.push(id);
  }
  const routes = await Promise.all(documents.map(port.resolve));
  // Deepest first, so each session keeps its shallowest document.
  const shallowest = new Map<string | undefined, string>(
    routes.map(({ sessionId }, index) => [
      sessionId ?? undefined,
      documents[index] ?? "",
    ]),
  );
  await Promise.all(
    [...shallowest].map(async ([sessionId, id]) => {
      const fenced = requireRecord(
        await port.send(
          "Runtime.evaluate",
          {
            expression: FRAME_FENCE_SCRIPT,
            contextId: await isolatedWorld(port, id, sessionId),
            awaitPromise: true,
            returnByValue: true,
          },
          sessionId,
        ),
        "Runtime.evaluate",
      );
      if (fenced.exceptionDetails !== undefined) {
        throw invalidCdpResponse("Runtime.evaluate.result");
      }
    }),
  );
}

/**
 * Whether a measure after the copy places the frame exactly where the one
 * before it did, at the same scale.
 */
export function sameRegion(
  before: ViewportRegion,
  after: ViewportRegion | null,
): boolean {
  return (
    after !== null &&
    before.devicePixelsPerCssPixel === after.devicePixelsPerCssPixel &&
    before.rect.x === after.rect.x &&
    before.rect.y === after.rect.y &&
    before.rect.width === after.rect.width &&
    before.rect.height === after.rect.height
  );
}

/** The execution context of the desktop's isolated world in a frame. */
async function isolatedWorld(
  port: FrameGeometryPort,
  frameId: string,
  sessionId: string | undefined,
): Promise<number> {
  return requireNumber(
    requireRecord(
      await port.send(
        "Page.createIsolatedWorld",
        { frameId, worldName: WORLD_NAME },
        sessionId,
      ),
      "Page.createIsolatedWorld",
    ).executionContextId,
    "executionContextId",
  );
}

async function readViewport(port: FrameGeometryPort): Promise<ViewportRegion> {
  const metrics = requireRecord(
    await port.send("Page.getLayoutMetrics", {}, undefined),
    "Page.getLayoutMetrics",
  );
  const css = requireRecord(
    metrics.cssVisualViewport,
    "Page.getLayoutMetrics.cssVisualViewport",
  );
  // The deprecated viewport is in device px: the ratio is device scale and
  // zoom together.
  const device = requireRecord(
    metrics.visualViewport,
    "Page.getLayoutMetrics.visualViewport",
  );
  const width = requirePositive(css.clientWidth, "cssVisualViewport");
  return {
    rect: {
      x: 0,
      y: 0,
      width,
      height: requirePositive(css.clientHeight, "cssVisualViewport"),
    },
    devicePixelsPerCssPixel:
      requirePositive(device.clientWidth, "visualViewport") / width,
  };
}

/**
 * A frame owner's content box, in its frame's reported px, and what its own
 * document cuts away. Null when the owner has no box, or its document does
 * not show it.
 */
async function measureOwnerBox(
  port: FrameGeometryPort,
  owner: {
    readonly frameId: string;
    readonly parentFrameId: string;
    readonly sessionId: string | undefined;
    readonly readLaidOut: boolean;
  },
): Promise<OwnerBox | null> {
  const { frameId, parentFrameId, sessionId } = owner;
  const [node, contextId] = await Promise.all([
    port.send("DOM.getFrameOwner", { frameId }, sessionId),
    isolatedWorld(port, parentFrameId, sessionId),
  ]);
  const backendNodeId = requireNumber(
    requireRecord(node, "DOM.getFrameOwner").backendNodeId,
    "backendNodeId",
  );
  const objectGroup = `${WORLD_NAME}:${String((objectGroups += 1))}`;
  const objectId = resolveOwner(
    port,
    backendNodeId,
    contextId,
    objectGroup,
    sessionId,
  );
  const laidOut = owner.readLaidOut
    ? objectId.then((id) => readLaidOutBox(port, id, sessionId))
    : null;
  const cut = objectId.then((id) =>
    readClips(port, id, objectGroup, sessionId),
  );
  // An owner with no box has no laid-out size or cut to read either.
  void laidOut?.catch(() => undefined);
  void cut.catch(() => undefined);
  try {
    const boxModel = await port
      .send("DOM.getBoxModel", { backendNodeId }, sessionId)
      .catch((error: unknown) => {
        if (error instanceof Error && error.message.includes(NO_BOX_MESSAGE)) {
          return null;
        }
        throw error;
      });
    if (boxModel === null) return null;
    const model = requireRecord(
      requireRecord(boxModel, "DOM.getBoxModel").model,
      "DOM.getBoxModel.model",
    );
    const content = uprightQuad(model.content, "DOM.getBoxModel.model.content");
    const { viewport, edges } = await cut;
    if (viewport === null) return null;
    const shown = edges.reduce<CssRect | null>(
      (rect, edge) => (rect === null ? null : cutTo(rect, edge)),
      content.rect,
    );
    const placed = { rect: content.rect, shown, viewport };
    if (laidOut === null) return { ...placed, laidOut: null };
    const [zoom, width, height, borderBox] = await laidOut;
    // The box computed style sizes, compared whole: rebuilding the other from
    // computed padding and borders would drift from how they are laid out.
    const { across, down } = borderBox
      ? uprightQuad(model.border, "DOM.getBoxModel.model.border")
      : content;
    return {
      ...placed,
      laidOut: {
        zoom,
        untransformed:
          Math.abs(across / zoom - width) <= COMPUTED_SIZE_ROUNDING &&
          Math.abs(down / zoom - height) <= COMPUTED_SIZE_ROUNDING,
      },
    };
  } finally {
    void port
      .send("Runtime.releaseObjectGroup", { objectGroup }, sessionId)
      .catch(() => undefined);
  }
}

async function resolveOwner(
  port: FrameGeometryPort,
  backendNodeId: number,
  executionContextId: number,
  objectGroup: string,
  sessionId: string | undefined,
): Promise<string> {
  const node = requireRecord(
    await port.send(
      "DOM.resolveNode",
      { backendNodeId, objectGroup, executionContextId },
      sessionId,
    ),
    "DOM.resolveNode",
  );
  return requireString(
    requireRecord(node.object, "DOM.resolveNode.object").objectId,
    "DOM.resolveNode.object.objectId",
  );
}

/**
 * {@link READ_LAID_OUT_BOX} on the owner, run in an isolated world in the
 * owner's frame, where the page cannot replace what it calls.
 */
async function readLaidOutBox(
  port: FrameGeometryPort,
  objectId: string,
  sessionId: string | undefined,
): Promise<readonly [number, number, number, boolean]> {
  const field = "Runtime.callFunctionOn.result.value";
  const value = requireRecord(
    requireRecord(
      await port.send(
        "Runtime.callFunctionOn",
        {
          objectId,
          functionDeclaration: READ_LAID_OUT_BOX,
          returnByValue: true,
        },
        sessionId,
      ),
      "Runtime.callFunctionOn",
    ).result,
    field,
  ).value;
  if (
    !Array.isArray(value) ||
    value.length !== 4 ||
    typeof value[3] !== "boolean"
  ) {
    throw invalidCdpResponse(field);
  }
  return [
    requirePositive(value[0], field),
    requireNumber(value[1], field),
    requireNumber(value[2], field),
    value[3],
  ];
}

/**
 * {@link READ_CLIPS} on the owner, with each cut it names placed in the
 * owner's reported px. `viewport` is null when the owner's document does not
 * show it at all. Throws {@link INEXACT_FRAME_MESSAGE} for a cut no rectangle
 * gives, and for a node a closed shadow tree's slot holds, whose ancestors
 * there the read cannot walk.
 */
async function readClips(
  port: FrameGeometryPort,
  objectId: string,
  objectGroup: string,
  sessionId: string | undefined,
): Promise<{
  viewport: DocumentViewport | null;
  edges: readonly Edges[];
}> {
  const answer = requireString(
    requireRecord(
      requireRecord(
        await port.send(
          "Runtime.callFunctionOn",
          { objectId, functionDeclaration: READ_CLIPS, objectGroup },
          sessionId,
        ),
        "Runtime.callFunctionOn",
      ).result,
      "Runtime.callFunctionOn.result",
    ).objectId,
    "Runtime.callFunctionOn.result.objectId",
  );
  const properties = new Map<string, Record<string, unknown>>();
  const listed = requireRecord(
    await port.send(
      "Runtime.getProperties",
      { objectId: answer, ownProperties: true },
      sessionId,
    ),
    "Runtime.getProperties",
  ).result;
  if (!Array.isArray(listed)) throw invalidCdpResponse("Runtime.getProperties");
  for (const property of listed) {
    const entry = requireRecord(property, "Runtime.getProperties.result");
    properties.set(
      requireString(entry.name, "Runtime.getProperties.result.name"),
      requireRecord(entry.value, "Runtime.getProperties.result.value"),
    );
  }
  const element = (index: number): string =>
    requireString(
      properties.get(String(index))?.objectId,
      "Runtime.getProperties.result.value.objectId",
    );
  const descriptor = parseClipDescriptor(
    requireString(properties.get("0")?.value, "Runtime.getProperties.result"),
  );
  if (descriptor.inexact) throw new Error(INEXACT_FRAME_MESSAGE);
  if (descriptor.viewport === null) return { viewport: null, edges: [] };
  const [slotted, edges] = await Promise.all([
    Promise.all(
      descriptor.slots.map(async (index) => {
        const described = requireRecord(
          await port.send(
            "DOM.describeNode",
            { objectId: element(index) },
            sessionId,
          ),
          "DOM.describeNode",
        );
        return (
          requireRecord(described.node, "DOM.describeNode.node")
            .assignedSlot !== undefined
        );
      }),
    ),
    Promise.all(
      descriptor.clips.map(async (clip) => {
        const boxModel = requireRecord(
          await port.send(
            "DOM.getBoxModel",
            { objectId: element(clip.at) },
            sessionId,
          ),
          "DOM.getBoxModel",
        );
        return clipEdges(
          requireRecord(boxModel.model, "DOM.getBoxModel.model"),
          clip,
        );
      }),
    ),
  ]);
  if (slotted.includes(true)) throw new Error(INEXACT_FRAME_MESSAGE);
  return { viewport: descriptor.viewport, edges };
}

/** Where a cut runs, in the reported px its box model is in. */
function clipEdges(model: Record<string, unknown>, clip: Clip): Edges {
  const content = drawnBox(model.content, "DOM.getBoxModel.model.content");
  const [borderBox, width, height] = clip.sized;
  const sizing = borderBox
    ? drawnBox(model.border, "DOM.getBoxModel.model.border")
    : content;
  // Own px to reported px, along each axis; unknown for a box sized zero.
  const scaled = (length: number, drawn: number, own: number): number => {
    if (length === 0) return 0;
    if (!(own > 0)) throw new Error(INEXACT_FRAME_MESSAGE);
    return (length * drawn) / own;
  };
  const across = (length: number): number =>
    scaled(length, sizing.width, width);
  const down = (length: number): number =>
    scaled(length, sizing.height, height);
  if (clip.kind === "overflow") {
    // The scrollport: the padding box less any classic scrollbar, which the
    // content box already leaves out on whichever side it sits.
    const [top, right, bottom, left] = clip.padding;
    const [cutsAcross, cutsDown] = clip.axes;
    return {
      left: cutsAcross ? content.x - across(left) : -Infinity,
      right: cutsAcross ? content.x + content.width + across(right) : Infinity,
      top: cutsDown ? content.y - down(top) : -Infinity,
      bottom: cutsDown ? content.y + content.height + down(bottom) : Infinity,
    };
  }
  const box = drawnBox(
    model[clip.box.slice(0, -"-box".length)],
    `DOM.getBoxModel.model.${clip.box}`,
  );
  const [top, right, bottom, left] = clip.insets.map(
    ([length, percent], side) => {
      const vertical = side % 2 === 0;
      const reference = vertical ? box.height : box.width;
      if (percent) return (length / 100) * reference;
      return vertical ? down(length) : across(length);
    },
  );
  return {
    left: box.x + left,
    right: box.x + box.width - right,
    top: box.y + top,
    bottom: box.y + box.height - bottom,
  };
}

/** A box drawn upright and unmirrored, as the cuts' edges assume. */
function drawnBox(value: unknown, field: string): CssRect {
  const { rect, across, down } = uprightQuad(value, field);
  if (!(across > 0 && down > 0)) throw new Error(INEXACT_FRAME_MESSAGE);
  return rect;
}

/** `rect` within `edges`, which may be infinite; null when none of it is. */
function cutTo(rect: CssRect, edges: Edges): CssRect | null {
  const left = Math.max(rect.x, edges.left);
  const top = Math.max(rect.y, edges.top);
  const right = Math.min(rect.x + rect.width, edges.right);
  const bottom = Math.min(rect.y + rect.height, edges.bottom);
  if (right <= left || bottom <= top) return null;
  return { x: left, y: top, width: right - left, height: bottom - top };
}

/**
 * Where a classic scrollbar of a document may be, in the tab viewport's CSS
 * px. A document's script reads its viewport in whole px only, so the
 * scrollbar's edge is known to within {@link SCROLLBAR_EDGE_SLACK}. The tab's
 * own viewport is measured exactly already, except where its vertical
 * scrollbar sits on the left.
 */
function scrollbarBands(
  [outerWidth, outerHeight, width, height, rightToLeft]: DocumentViewport,
  document: {
    readonly origin: { readonly x: number; readonly y: number };
    readonly scale: number;
    readonly isTab: boolean;
  },
): Edges[] {
  const { origin, scale, isTab } = document;
  const across = (length: number): number => origin.x + scale * length;
  const everywhere = {
    left: -Infinity,
    top: -Infinity,
    right: Infinity,
    bottom: Infinity,
  };
  const bands: Edges[] = [];
  if (width < outerWidth) {
    if (rightToLeft) {
      bands.push({
        ...everywhere,
        right: across(outerWidth - width + SCROLLBAR_EDGE_SLACK),
      });
    }
    if (rightToLeft || !isTab) {
      bands.push({ ...everywhere, left: across(width - SCROLLBAR_EDGE_SLACK) });
    }
  }
  if (height < outerHeight && !isTab) {
    bands.push({
      ...everywhere,
      top: origin.y + scale * (height - SCROLLBAR_EDGE_SLACK),
    });
  }
  return bands;
}

function parseClipDescriptor(json: string): ClipDescriptor {
  const field = "Runtime.callFunctionOn.result";
  const malformed = (): never => {
    throw invalidCdpResponse(field);
  };
  let value: unknown;
  try {
    value = JSON.parse(json);
  } catch {
    malformed();
  }
  const record = requireRecord(value, field);
  const list = (item: unknown, length: number | null): unknown[] =>
    Array.isArray(item) && (length === null || item.length === length)
      ? item
      : malformed();
  const number = (item: unknown): number => requireNumber(item, field);
  const flag = (item: unknown): boolean =>
    typeof item === "boolean" ? item : malformed();
  const sized = (item: unknown): ComputedSize => {
    const [borderBox, width, height] = list(item, 3);
    // A size computed style gives as no length reads NaN, sent as null.
    const length = (part: unknown): number => numberValue(part) ?? Number.NaN;
    return [flag(borderBox), length(width), length(height)];
  };
  const sides = (item: unknown): [number, number, number, number] => {
    const [top, right, bottom, left] = list(item, 4).map(number);
    return [top ?? 0, right ?? 0, bottom ?? 0, left ?? 0];
  };
  const clip = (item: unknown): Clip => {
    const entry = requireRecord(item, field);
    const at = number(entry.at);
    if (entry.kind === "overflow") {
      const [across, down] = list(entry.axes, 2).map(flag);
      return {
        kind: "overflow",
        at,
        sized: sized(entry.sized),
        axes: [across ?? false, down ?? false],
        padding: sides(entry.padding),
      };
    }
    const box = CLIP_BOXES.find((name) => name === entry.box);
    if (entry.kind !== "inset" || box === undefined) return malformed();
    return {
      kind: "inset",
      at,
      sized: sized(entry.sized),
      box,
      insets: list(entry.insets, 4).map((inset) => {
        const [length, percent] = list(inset, 2);
        return [number(length), flag(percent)] as const;
      }),
    };
  };
  const viewport = (item: unknown): DocumentViewport | null => {
    if (item === null) return null;
    const [outerWidth, outerHeight, width, height, rightToLeft] = list(item, 5);
    return [
      number(outerWidth),
      number(outerHeight),
      number(width),
      number(height),
      flag(rightToLeft),
    ];
  };
  return {
    inexact: flag(record.inexact),
    viewport: viewport(record.viewport),
    clips: list(record.clips, null).map(clip),
    slots: list(record.slots, null).map(number),
  };
}

function intersect(a: CssRect, b: CssRect): CssRect | null {
  return cutTo(a, {
    left: b.x,
    top: b.y,
    right: b.x + b.width,
    bottom: b.y + b.height,
  });
}

/**
 * A box model quad that is still an upright rectangle as drawn: its
 * points run from the box's own top-left, along its top edge, then down its
 * side. `across` and `down` are those two edges, negative where the box is
 * mirrored and zero where it is turned a quarter. Throws
 * {@link INEXACT_FRAME_MESSAGE} for a rotated or skewed quad.
 */
function uprightQuad(
  value: unknown,
  field: string,
): {
  rect: CssRect;
  across: number;
  down: number;
} {
  if (!Array.isArray(value) || value.length !== 8) {
    throw invalidCdpResponse(field);
  }
  const [x1, y1, x2, y2, x3, y3, x4, y4] = value.map((point) =>
    requireNumber(point, field),
  );
  const level = y1 === y2 && x2 === x3 && y3 === y4 && x4 === x1;
  const turned = x1 === x2 && y2 === y3 && x3 === x4 && y4 === y1;
  if (!level && !turned) throw new Error(INEXACT_FRAME_MESSAGE);
  const x = Math.min(x1, x3);
  const y = Math.min(y1, y3);
  return {
    rect: { x, y, width: Math.max(x1, x3) - x, height: Math.max(y1, y3) - y },
    across: x2 - x1,
    down: y4 - y1,
  };
}

function requireNumber(value: unknown, field: string): number {
  const number = numberValue(value);
  if (number === null) throw invalidCdpResponse(field);
  return number;
}

function requirePositive(value: unknown, field: string): number {
  const number = requireNumber(value, field);
  if (number <= 0) throw invalidCdpResponse(field);
  return number;
}
