import type { BrowserViewCropRect } from "../browser-view-port";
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

interface FrameGeometryPort {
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
}

interface OwnerBox {
  /** The owner's content box as drawn, in its frame's reported px. */
  readonly rect: CssRect;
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
      return { units: null, visible: null };
    }
    if (parent.units === null) throw new Error(INEXACT_FRAME_MESSAGE);
    const { x, y, scale } = parent.units;
    const rect = {
      x: x + scale * box.rect.x,
      y: y + scale * box.rect.y,
      width: scale * box.rect.width,
      height: scale * box.rect.height,
    };
    const visible = intersect(rect, parent.visible);
    if (box.laidOut === null || route === null) return { units: null, visible };
    const { zoom, untransformed } = box.laidOut;
    if (route.childTargetId !== id) {
      return { units: { x, y, scale: scale * zoom }, visible };
    }
    // An out-of-process frame's session reports from its own origin.
    return {
      units: untransformed
        ? { x: rect.x, y: rect.y, scale: scale * zoom }
        : null,
      visible,
    };
  });

  const [{ devicePixelsPerCssPixel }, { visible }] = await Promise.all([
    viewport,
    place(frameId),
  ]);
  return visible === null ? null : { rect: visible, devicePixelsPerCssPixel };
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
 * A frame owner's content box, in its frame's reported px. Null when the
 * owner has no box.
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
  const [node, world] = await Promise.all([
    port.send("DOM.getFrameOwner", { frameId }, sessionId),
    owner.readLaidOut
      ? port.send(
          "Page.createIsolatedWorld",
          { frameId: parentFrameId, worldName: WORLD_NAME },
          sessionId,
        )
      : null,
  ]);
  const backendNodeId = requireNumber(
    requireRecord(node, "DOM.getFrameOwner").backendNodeId,
    "backendNodeId",
  );
  const laidOut =
    world === null
      ? null
      : readLaidOutBox(port, backendNodeId, world, sessionId);
  // An owner with no box has no laid-out size to read either.
  void laidOut?.catch(() => undefined);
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
  if (laidOut === null) return { rect: content.rect, laidOut: null };
  const [zoom, width, height, borderBox] = await laidOut;
  // The box computed style sizes, compared whole: rebuilding the other from
  // computed padding and borders would drift from how they are laid out.
  const { across, down } = borderBox
    ? uprightQuad(model.border, "DOM.getBoxModel.model.border")
    : content;
  return {
    rect: content.rect,
    laidOut: {
      zoom,
      untransformed:
        Math.abs(across / zoom - width) <= COMPUTED_SIZE_ROUNDING &&
        Math.abs(down / zoom - height) <= COMPUTED_SIZE_ROUNDING,
    },
  };
}

/**
 * {@link READ_LAID_OUT_BOX} on the owner, run in `world`, an isolated world
 * in the owner's frame, where the page cannot replace what it calls.
 */
async function readLaidOutBox(
  port: FrameGeometryPort,
  backendNodeId: number,
  world: unknown,
  sessionId: string | undefined,
): Promise<readonly [number, number, number, boolean]> {
  const node = requireRecord(
    await port.send(
      "DOM.resolveNode",
      {
        backendNodeId,
        executionContextId: requireNumber(
          requireRecord(world, "Page.createIsolatedWorld").executionContextId,
          "executionContextId",
        ),
      },
      sessionId,
    ),
    "DOM.resolveNode",
  );
  const objectId = requireString(
    requireRecord(node.object, "DOM.resolveNode.object").objectId,
    "DOM.resolveNode.object.objectId",
  );
  const reply = port.send(
    "Runtime.callFunctionOn",
    { objectId, functionDeclaration: READ_LAID_OUT_BOX, returnByValue: true },
    sessionId,
  );
  void reply
    .finally(() => port.send("Runtime.releaseObject", { objectId }, sessionId))
    .catch(() => undefined);
  const field = "Runtime.callFunctionOn.result.value";
  const value = requireRecord(
    requireRecord(await reply, "Runtime.callFunctionOn").result,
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

function intersect(a: CssRect, b: CssRect): CssRect | null {
  const left = Math.max(a.x, b.x);
  const top = Math.max(a.y, b.y);
  const right = Math.min(a.x + a.width, b.x + b.width);
  const bottom = Math.min(a.y + a.height, b.y + b.height);
  if (right <= left || bottom <= top) return null;
  return { x: left, y: top, width: right - left, height: bottom - top };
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
