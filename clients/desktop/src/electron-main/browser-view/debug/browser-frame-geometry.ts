import type { BrowserViewCropRect } from "../browser-view-port";
import { invalidCdpResponse, numberValue, requireRecord } from "../guards";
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

interface Placement {
  /** The frame's content box origin, in the tab viewport's CSS px; null when drawn scaled. */
  readonly origin: { readonly x: number; readonly y: number } | null;
  readonly visible: CssRect | null;
}

interface OwnerBox {
  /** The owner's content box, as drawn. */
  readonly rect: CssRect;
  readonly unscaled: boolean;
}

/**
 * Where a frame's content box shows in the tab: its owner element's box,
 * measured by the session that holds the parent frame, clipped by the
 * viewport and by every frame above it. Chromium reports a box as drawn, with
 * every transform in its session applied, so a box is exact only while it is
 * still an upright rectangle. A session measures in its own top frame's
 * coordinates, so a box measured in an out-of-process frame's session is
 * moved by that frame's own origin, which is exact only while that frame is
 * drawn at its laid-out size. Null when none of the frame shows, which
 * includes an owner with no box at all (`display: none`). Throws
 * {@link INEXACT_FRAME_MESSAGE} when no exact rectangle gives its place.
 */
export async function measureFrameInViewport(
  frameId: string,
  port: FrameGeometryPort,
): Promise<ViewportRegion | null> {
  const viewport = readViewport(port);
  const placements = new Map<string, Promise<Placement>>();
  const place = (id: string): Promise<Placement> => {
    let placement = placements.get(id);
    if (placement === undefined) {
      placement = placeFrame(id);
      placements.set(id, placement);
    }
    return placement;
  };
  const placeFrame = async (id: string): Promise<Placement> => {
    const parentFrameId = port.parentOf(id);
    if (parentFrameId === null) {
      return { origin: { x: 0, y: 0 }, visible: (await viewport).rect };
    }
    // Every level of the walk is measured at once; each waits only for its
    // own reads.
    const [box, { visible }] = await Promise.all([
      placeOwnerBox(id, parentFrameId),
      place(parentFrameId),
    ]);
    // The origin goes unread: nothing inside a frame with no box shows.
    if (box === null) return { origin: { x: 0, y: 0 }, visible: null };
    const { rect, unscaled } = box;
    return {
      origin: unscaled ? { x: rect.x, y: rect.y } : null,
      visible: visible === null ? null : intersect(rect, visible),
    };
  };
  const placeOwnerBox = async (
    id: string,
    parentFrameId: string,
  ): Promise<OwnerBox | null> => {
    const parent = await port.resolve(parentFrameId);
    const [local, session] = await Promise.all([
      measureOwnerBox(port, id, parent.sessionId ?? undefined),
      parent.childTargetId === null ? null : place(parent.childTargetId),
    ]);
    if (local === null || session === null) return local;
    if (session.origin === null) throw new Error(INEXACT_FRAME_MESSAGE);
    return {
      ...local,
      rect: {
        ...local.rect,
        x: local.rect.x + session.origin.x,
        y: local.rect.y + session.origin.y,
      },
    };
  };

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
 * A frame owner's content box, in its session's top frame's CSS px. Null
 * when the owner has no box.
 */
async function measureOwnerBox(
  port: FrameGeometryPort,
  frameId: string,
  sessionId: string | undefined,
): Promise<OwnerBox | null> {
  const owner = requireRecord(
    await port.send("DOM.getFrameOwner", { frameId }, sessionId),
    "DOM.getFrameOwner",
  );
  const boxModel = await port
    .send(
      "DOM.getBoxModel",
      { backendNodeId: requireNumber(owner.backendNodeId, "backendNodeId") },
      sessionId,
    )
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
  const border = uprightQuad(model.border, "DOM.getBoxModel.model.border");
  // The box model's size is laid out, so untransformed, and snapped to whole
  // px: a drawn border box within a px of it, and not mirrored, is unscaled.
  const unscaled =
    Math.abs(border.across - requireNumber(model.width, "width")) < 1 &&
    Math.abs(border.down - requireNumber(model.height, "height")) < 1;
  return {
    rect: uprightQuad(model.content, "DOM.getBoxModel.model.content").rect,
    unscaled,
  };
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
 * A box model quad that is still an upright rectangle as drawn: its points
 * run from the box's own top-left, along its top edge, then down its side.
 * `across` and `down` are those edges, negative where the box is mirrored.
 * Throws {@link INEXACT_FRAME_MESSAGE} for a rotated or skewed quad.
 */
function uprightQuad(
  value: unknown,
  field: string,
): { rect: CssRect; across: number; down: number } {
  if (!Array.isArray(value) || value.length !== 8) {
    throw invalidCdpResponse(field);
  }
  const [x1, y1, x2, y2, x3, y3, x4, y4] = value.map((point) =>
    requireNumber(point, field),
  );
  if (y1 !== y2 || x2 !== x3 || y3 !== y4 || x4 !== x1) {
    throw new Error(INEXACT_FRAME_MESSAGE);
  }
  return {
    rect: {
      x: Math.min(x1, x2),
      y: Math.min(y1, y3),
      width: Math.abs(x2 - x1),
      height: Math.abs(y3 - y1),
    },
    across: x2 - x1,
    down: y3 - y1,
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
