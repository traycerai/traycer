import type { CSSProperties } from "react";
import type { ScreencastFrameSize } from "@/lib/browser-view/sessions/screencast-input-encoding";
import type { FrameRegion } from "@/lib/browser-view/tiles/frame-region-crop";
import type { SafeAreaInsets } from "@/lib/safe-area-insets";
import type { TouchUiPlatform } from "./browser-touch-labels";

/** The touch layer's own box, in CSS pixels. */
export interface LayerSize {
  readonly width: number;
  readonly height: number;
}

/**
 * Where a bar or menu floats from: the anchor box in frame coordinates and the
 * side. Collisions stay on in every branch so horizontal shifting and safe-area
 * insets keep actions inside the tile even on tall, narrow edge targets.
 */
export interface FloatPlacement {
  readonly anchor: FrameRegion;
  readonly side: "top" | "bottom";
  readonly sideOffset: number;
  /** Handle clearance above the anchor in CSS px (iOS start knob). */
  readonly clearAbove: number;
  /** Handle clearance below the anchor in CSS px (Android teardrops, iOS end knob). */
  readonly clearBelow: number;
}

/** Android's 44px handle hit box and 20px teardrop inside the painted frame. */
const ANDROID_HANDLE_HIT_PX = 44;
const ANDROID_HANDLE_DROP_PX = 20;
/** iOS's 44px handle hit box around the caret stem. */
const IOS_HANDLE_HIT_PX = 44;

export interface AndroidHandlePlacement {
  /** The hit target's box inside the painted frame, in CSS px. */
  readonly box: {
    readonly left: number;
    readonly top: number;
    readonly width: number;
    readonly height: number;
  };
  /** The 20px teardrop's offset relative to `box`, in CSS px. */
  readonly drop: { readonly left: number; readonly top: number };
  /** Which upper corner of the teardrop points at the caret. */
  readonly pointSide: "left" | "right";
}

/** The gap between what floats and what it is about. */
const FLOAT_GAP_PX = 8;
/** Minimum inset from the tile's edges when floating a touch bar or menu. */
const FLOAT_COLLISION_EDGE_PX = 8;

/**
 * Keeps floating touch bars and menus at least 8px inside the tile while
 * honouring any larger device safe-area inset (such as the iPhone home
 * indicator when the tile reaches the bottom of the screen).
 */
export function touchFloatCollisionPadding(
  insets: SafeAreaInsets,
): SafeAreaInsets {
  return {
    top: Math.max(insets.top, FLOAT_COLLISION_EDGE_PX),
    right: Math.max(insets.right, FLOAT_COLLISION_EDGE_PX),
    bottom: Math.max(insets.bottom, FLOAT_COLLISION_EDGE_PX),
    left: Math.max(insets.left, FLOAT_COLLISION_EDGE_PX),
  };
}

function clamp(value: number, min: number, max: number): number {
  return Math.min(Math.max(value, min), max);
}

/** A frame-coordinate point as a position inside the painted frame's box. */
export function placeAt(
  frameSize: ScreencastFrameSize,
  x: number,
  y: number,
): CSSProperties {
  return {
    left: `${String((100 * x) / frameSize.width)}%`,
    top: `${String((100 * y) / frameSize.height)}%`,
  };
}

/** A frame-coordinate box inside the painted frame's box. */
export function boxAt(
  frameSize: ScreencastFrameSize,
  region: FrameRegion,
): CSSProperties {
  return {
    ...placeAt(frameSize, region.x, region.y),
    width: `${String((100 * region.width) / frameSize.width)}%`,
    height: `${String((100 * region.height) / frameSize.height)}%`,
  };
}

/**
 * Whether `region` intersects the visible frame `[0, width] × [0, height]`.
 * Touching a frame edge counts as visible so edge-aligned carets keep their
 * handles; an endpoint scrolled wholly past any edge is omitted rather than
 * pinned onto the tile.
 */
export function regionInFrame(
  region: FrameRegion,
  frameSize: ScreencastFrameSize,
): boolean {
  return (
    region.x + region.width >= 0 &&
    region.x <= frameSize.width &&
    region.y + region.height >= 0 &&
    region.y <= frameSize.height
  );
}

/**
 * The part of `region` on the page in view: Select all on a long page, or a
 * link card taller than the tile, reaches far past the frame.
 */
export function visibleRegion(
  region: FrameRegion,
  frameSize: ScreencastFrameSize,
): FrameRegion {
  const left = Math.min(Math.max(region.x, 0), frameSize.width);
  const top = Math.min(Math.max(region.y, 0), frameSize.height);
  const right = Math.max(
    Math.min(region.x + region.width, frameSize.width),
    left,
  );
  const bottom = Math.max(
    Math.min(region.y + region.height, frameSize.height),
    top,
  );
  return { x: left, y: top, width: right - left, height: bottom - top };
}

/**
 * Above the anchor when the tile has room there (clearing iOS's start knob),
 * else below it (clearing Android's teardrops or iOS's end knob), and the
 * popper flips and shifts it within the tile. When neither side has room, as
 * with a selection or link card that fills the tile, Android puts it inside
 * the anchor below a visible start handle's teardrop (or at the anchor's top
 * when none is in view), and iOS centres it on the anchor.
 */
export function floatPlacement(input: {
  readonly anchor: FrameRegion;
  readonly frameSize: ScreencastFrameSize;
  readonly layer: LayerSize;
  readonly floatHeight: number;
  readonly clearAbove: number;
  readonly clearBelow: number;
  readonly startHandle: FrameRegion | null;
  readonly platform: TouchUiPlatform;
}): FloatPlacement {
  const { anchor, frameSize, layer, floatHeight, clearAbove, clearBelow } =
    input;
  const scale =
    frameSize.width > 0 && frameSize.height > 0
      ? Math.min(layer.width / frameSize.width, layer.height / frameSize.height)
      : 0;
  const frameTop = (layer.height - frameSize.height * scale) / 2;
  const top = frameTop + anchor.y * scale;
  const bottom = frameTop + (anchor.y + anchor.height) * scale;
  const needed = floatHeight + FLOAT_GAP_PX;
  const fitsAbove = top - clearAbove >= needed;
  const fitsBelow = layer.height - bottom - clearBelow >= needed;
  if (fitsAbove || fitsBelow) {
    return {
      anchor,
      side: fitsAbove ? "top" : "bottom",
      sideOffset: FLOAT_GAP_PX,
      clearAbove,
      clearBelow,
    };
  }
  if (input.platform === "android") {
    let desiredTop = top;
    if (
      scale > 0 &&
      input.startHandle !== null &&
      regionInFrame(input.startHandle, frameSize)
    ) {
      const frameHeight = frameSize.height * scale;
      const startDropY = clamp(
        (input.startHandle.y + input.startHandle.height) * scale,
        0,
        Math.max(0, frameHeight - ANDROID_HANDLE_DROP_PX),
      );
      const startDropTop = frameTop + startDropY;
      const startDropBottom = startDropTop + ANDROID_HANDLE_DROP_PX;
      const barAtTopBottom =
        clamp(top, 0, Math.max(0, layer.height - needed)) + needed;
      if (startDropTop < barAtTopBottom && startDropBottom > desiredTop) {
        desiredTop = startDropBottom;
      }
    }
    const clampedTop =
      scale > 0
        ? clamp(desiredTop, 0, Math.max(0, layer.height - needed))
        : desiredTop;
    return {
      anchor: {
        ...anchor,
        y: scale > 0 ? (clampedTop - frameTop) / scale : anchor.y,
        height: 0,
      },
      side: "bottom",
      sideOffset: FLOAT_GAP_PX,
      clearAbove: 0,
      clearBelow: 0,
    };
  }
  const fallbackY =
    scale > 0
      ? (clamp(
          (top + bottom) / 2,
          Math.min(floatHeight / 2, layer.height / 2),
          Math.max(layer.height - floatHeight / 2, layer.height / 2),
        ) -
          frameTop) /
        scale
      : anchor.y + anchor.height / 2;
  return {
    anchor: { ...anchor, y: fallbackY, height: 0 },
    side: "bottom",
    sideOffset: -floatHeight / 2,
    clearAbove: 0,
    clearBelow: 0,
  };
}

interface RawAndroidHandle {
  readonly anchorX: number;
  readonly boxLeft: number;
  readonly boxTop: number;
  readonly boxWidth: number;
  readonly boxHeight: number;
  readonly dropX: number;
  readonly dropY: number;
  readonly pointSide: "left" | "right";
}

interface ScaledFrame {
  readonly scale: number;
  readonly width: number;
  readonly height: number;
}

function rawAndroidHandle(
  which: "start" | "end",
  rect: FrameRegion,
  frame: ScaledFrame,
): RawAndroidHandle {
  const start = which === "start";
  const anchorX = (start ? rect.x : rect.x + rect.width) * frame.scale;
  const anchorY = (rect.y + rect.height) * frame.scale;
  const boxWidth = Math.min(ANDROID_HANDLE_HIT_PX, frame.width);
  const boxHeight = Math.min(ANDROID_HANDLE_HIT_PX, frame.height);
  const boxLeft = clamp(
    start ? anchorX - boxWidth : anchorX,
    0,
    Math.max(0, frame.width - boxWidth),
  );
  const boxTop = clamp(anchorY, 0, Math.max(0, frame.height - boxHeight));
  const pointsRight = start
    ? anchorX >= ANDROID_HANDLE_DROP_PX
    : anchorX + ANDROID_HANDLE_DROP_PX > frame.width;
  const dropX = clamp(
    pointsRight ? anchorX - ANDROID_HANDLE_DROP_PX : anchorX,
    0,
    Math.max(0, frame.width - ANDROID_HANDLE_DROP_PX),
  );
  const dropY = clamp(
    anchorY,
    0,
    Math.max(0, frame.height - ANDROID_HANDLE_DROP_PX),
  );
  return {
    anchorX,
    boxLeft,
    boxTop,
    boxWidth,
    boxHeight,
    dropX,
    dropY,
    pointSide: pointsRight ? "right" : "left",
  };
}

function toAndroidPlacement(raw: RawAndroidHandle): AndroidHandlePlacement {
  return {
    box: {
      left: raw.boxLeft,
      top: raw.boxTop,
      width: raw.boxWidth,
      height: raw.boxHeight,
    },
    drop: {
      left: raw.dropX - raw.boxLeft,
      top: raw.dropY - raw.boxTop,
    },
    pointSide: raw.pointSide,
  };
}

function trimX(
  item: RawAndroidHandle,
  newLeft: number,
  newRight: number,
): RawAndroidHandle {
  return {
    ...item,
    boxLeft: newLeft,
    boxWidth: Math.max(0, newRight - newLeft),
  };
}

function trimY(
  item: RawAndroidHandle,
  newTop: number,
  newBottom: number,
): RawAndroidHandle {
  return {
    ...item,
    boxTop: newTop,
    boxHeight: Math.max(0, newBottom - newTop),
  };
}

/**
 * When two visible teardrops overlap or collapse onto the same point (e.g.
 * reversed carets on the same row or bottom-clamped adjacent rows), nudges
 * them apart horizontally inside `[0, frameW]`—keeping the left-most caret on
 * the left (or `start` left on an exact tie)—and realigns each handle's hit
 * box around its nudged teardrop before partitioning.
 */
function separateOverlappingDrops(
  start: RawAndroidHandle,
  end: RawAndroidHandle,
  frameW: number,
): readonly [RawAndroidHandle, RawAndroidHandle] {
  const drop = ANDROID_HANDLE_DROP_PX;
  const dropsOverlap =
    Math.abs(start.dropX - end.dropX) < drop &&
    Math.abs(start.dropY - end.dropY) < drop;
  if (!dropsOverlap) return [start, end];

  const startFirst = start.anchorX <= end.anchorX;
  const left = startFirst ? start : end;
  const right = startFirst ? end : start;
  const mid = (left.dropX + right.dropX) / 2 + drop / 2;
  const leftDropX =
    frameW >= 2 * drop ? clamp(mid - drop, 0, frameW - 2 * drop) : 0;
  const rightDropX =
    frameW >= 2 * drop ? leftDropX + drop : Math.max(0, frameW - drop);

  const nextLeft: RawAndroidHandle = {
    ...left,
    dropX: leftDropX,
    boxLeft: clamp(
      leftDropX + drop - left.boxWidth,
      0,
      Math.max(0, frameW - left.boxWidth),
    ),
  };
  const nextRight: RawAndroidHandle = {
    ...right,
    dropX: rightDropX,
    boxLeft: clamp(rightDropX, 0, Math.max(0, frameW - right.boxWidth)),
  };
  return startFirst ? [nextLeft, nextRight] : [nextRight, nextLeft];
}

/**
 * Partitions two overlapping handle hit boxes at the midpoint between their
 * visible teardrop centers along the dominant separation axis so neither
 * handle's transparent hit padding can cover the other's knob.
 */
function separateHandlePair(
  startInput: RawAndroidHandle,
  endInput: RawAndroidHandle,
  frameW: number,
): readonly [RawAndroidHandle, RawAndroidHandle] {
  const [start, end] = separateOverlappingDrops(startInput, endInput, frameW);
  const overlapsX =
    Math.max(start.boxLeft, end.boxLeft) <
    Math.min(start.boxLeft + start.boxWidth, end.boxLeft + end.boxWidth);
  const overlapsY =
    Math.max(start.boxTop, end.boxTop) <
    Math.min(start.boxTop + start.boxHeight, end.boxTop + end.boxHeight);
  if (!overlapsX || !overlapsY) return [start, end];

  const half = ANDROID_HANDLE_DROP_PX / 2;
  const startCx = start.dropX + half;
  const startCy = start.dropY + half;
  const endCx = end.dropX + half;
  const endCy = end.dropY + half;

  if (Math.abs(startCx - endCx) >= Math.abs(startCy - endCy)) {
    const splitX = (startCx + endCx) / 2;
    if (startCx <= endCx) {
      return [
        trimX(
          start,
          start.boxLeft,
          Math.min(start.boxLeft + start.boxWidth, splitX),
        ),
        trimX(end, Math.max(end.boxLeft, splitX), end.boxLeft + end.boxWidth),
      ];
    }
    return [
      trimX(
        start,
        Math.max(start.boxLeft, splitX),
        start.boxLeft + start.boxWidth,
      ),
      trimX(end, end.boxLeft, Math.min(end.boxLeft + end.boxWidth, splitX)),
    ];
  }

  const splitY = (startCy + endCy) / 2;
  if (startCy <= endCy) {
    return [
      trimY(
        start,
        start.boxTop,
        Math.min(start.boxTop + start.boxHeight, splitY),
      ),
      trimY(end, Math.max(end.boxTop, splitY), end.boxTop + end.boxHeight),
    ];
  }
  return [
    trimY(
      start,
      Math.max(start.boxTop, splitY),
      start.boxTop + start.boxHeight,
    ),
    trimY(end, end.boxTop, Math.min(end.boxTop + end.boxHeight, splitY)),
  ];
}

/**
 * Places visible Android teardrop handles inside the painted frame so each hit
 * target and 20px teardrop stay inside `[0, frameW] × [0, frameH]` under
 * `overflow-hidden`, and partitions overlapping hit targets at the midpoint
 * between the two visible teardrops so pressing either knob hits its own
 * handle. Offscreen endpoints are omitted (`null`). Returns `null` when the
 * layer has not been measured yet.
 */
export function androidHandlePlacements(input: {
  readonly start: FrameRegion | null;
  readonly end: FrameRegion | null;
  readonly frameSize: ScreencastFrameSize;
  readonly layer: LayerSize | null;
}): {
  readonly start: AndroidHandlePlacement | null;
  readonly end: AndroidHandlePlacement | null;
} | null {
  const { start, end, frameSize, layer } = input;
  if (
    layer === null ||
    layer.width <= 0 ||
    layer.height <= 0 ||
    frameSize.width <= 0 ||
    frameSize.height <= 0
  ) {
    return null;
  }
  const scale = Math.min(
    layer.width / frameSize.width,
    layer.height / frameSize.height,
  );
  const frame: ScaledFrame = {
    scale,
    width: frameSize.width * scale,
    height: frameSize.height * scale,
  };
  const rawStart =
    start !== null ? rawAndroidHandle("start", start, frame) : null;
  const rawEnd = end !== null ? rawAndroidHandle("end", end, frame) : null;
  if (rawStart !== null && rawEnd !== null) {
    const [sepStart, sepEnd] = separateHandlePair(
      rawStart,
      rawEnd,
      frame.width,
    );
    return {
      start: toAndroidPlacement(sepStart),
      end: toAndroidPlacement(sepEnd),
    };
  }
  return {
    start: rawStart !== null ? toAndroidPlacement(rawStart) : null,
    end: rawEnd !== null ? toAndroidPlacement(rawEnd) : null,
  };
}

export interface IosHandlePlacement {
  /** The hit target's box inside the painted frame, in CSS px. */
  readonly box: {
    readonly left: number;
    readonly top: number;
    readonly width: number;
    readonly height: number;
  };
  /** The caret stem's position inside `box`, in CSS px (`left` is its centre). */
  readonly stem: {
    readonly left: number;
    readonly top: number;
    readonly height: number;
  };
  /**
   * Polygon clip-path that splits only the shared vertical overlap band between
   * start and end handles at the midpoint of the two carets, keeping full 44px
   * reach above the line for `start` and below the line for `end`.
   */
  readonly clipPath: string | null;
}

interface RawIosHandle {
  readonly cx: number;
  readonly y: number;
  readonly h: number;
  readonly left: number;
  readonly right: number;
  readonly top: number;
  readonly bottom: number;
}

function rawIosHandle(
  which: "start" | "end",
  rect: FrameRegion,
  scale: number,
): RawIosHandle {
  const cx = (rect.x + rect.width / 2) * scale;
  const y = rect.y * scale;
  const h = rect.height * scale;
  const half = IOS_HANDLE_HIT_PX / 2;
  return {
    cx,
    y,
    h,
    left: cx - half,
    right: cx + half,
    top: which === "start" ? y - IOS_HANDLE_HIT_PX : y,
    bottom: which === "start" ? y + h : y + h + IOS_HANDLE_HIT_PX,
  };
}

function px(value: number): string {
  return `${String(value)}px`;
}

function notchClipPath(input: {
  readonly raw: RawIosHandle;
  readonly overlapTop: number;
  readonly overlapBottom: number;
  readonly splitX: number;
  readonly keepSide: "left" | "right";
}): string {
  const { raw, overlapTop, overlapBottom, splitX, keepSide } = input;
  const width = Math.max(0, raw.right - raw.left);
  const height = Math.max(0, raw.bottom - raw.top);
  const bandTop = clamp(overlapTop - raw.top, 0, height);
  const bandBottom = clamp(overlapBottom - raw.top, bandTop, height);
  const cutX = clamp(splitX - raw.left, 0, width);
  const points: readonly (readonly [number, number])[] =
    keepSide === "left"
      ? [
          [0, 0],
          ...(bandTop > 0
            ? ([
                [width, 0],
                [width, bandTop],
                [cutX, bandTop],
              ] as const)
            : ([[cutX, 0]] as const)),
          [cutX, bandBottom],
          ...(bandBottom < height
            ? ([
                [width, bandBottom],
                [width, height],
              ] as const)
            : ([] as const)),
          [0, height],
        ]
      : [
          [width, 0],
          [width, height],
          ...(bandBottom < height
            ? ([
                [0, height],
                [0, bandBottom],
                [cutX, bandBottom],
              ] as const)
            : ([[cutX, height]] as const)),
          [cutX, bandTop],
          ...(bandTop > 0
            ? ([
                [0, bandTop],
                [0, 0],
              ] as const)
            : ([] as const)),
        ];
  return `polygon(${points.map(([x, y]) => `${px(x)} ${px(y)}`).join(", ")})`;
}

function toIosPlacement(
  raw: RawIosHandle,
  clipPath: string | null,
): IosHandlePlacement {
  return {
    box: {
      left: raw.left,
      top: raw.top,
      width: Math.max(0, raw.right - raw.left),
      height: Math.max(0, raw.bottom - raw.top),
    },
    stem: {
      left: raw.cx - raw.left,
      top: raw.y - raw.top,
      height: raw.h,
    },
    clipPath,
  };
}

/**
 * Places visible iOS handle hit boxes at full 44px width and clips only the
 * shared vertical overlap band halfway between the two carets so neither
 * handle covers the other on a very short selection while each dot keeps full
 * reach outside the line band. Returns `null` before the layer is measured.
 */
export function iosHandlePlacements(input: {
  readonly start: FrameRegion | null;
  readonly end: FrameRegion | null;
  readonly frameSize: ScreencastFrameSize;
  readonly layer: LayerSize | null;
}): {
  readonly start: IosHandlePlacement | null;
  readonly end: IosHandlePlacement | null;
} | null {
  const { start, end, frameSize, layer } = input;
  if (
    layer === null ||
    layer.width <= 0 ||
    layer.height <= 0 ||
    frameSize.width <= 0 ||
    frameSize.height <= 0
  ) {
    return null;
  }
  const scale = Math.min(
    layer.width / frameSize.width,
    layer.height / frameSize.height,
  );
  const rawStart = start !== null ? rawIosHandle("start", start, scale) : null;
  const rawEnd = end !== null ? rawIosHandle("end", end, scale) : null;
  let startClip: string | null = null;
  let endClip: string | null = null;
  if (rawStart !== null && rawEnd !== null) {
    const overlapLeft = Math.max(rawStart.left, rawEnd.left);
    const overlapRight = Math.min(rawStart.right, rawEnd.right);
    const overlapTop = Math.max(rawStart.top, rawEnd.top);
    const overlapBottom = Math.min(rawStart.bottom, rawEnd.bottom);
    if (overlapLeft < overlapRight && overlapTop < overlapBottom) {
      const splitX = (rawStart.cx + rawEnd.cx) / 2;
      const startLeft = rawStart.cx <= rawEnd.cx;
      startClip = notchClipPath({
        raw: rawStart,
        overlapTop,
        overlapBottom,
        splitX,
        keepSide: startLeft ? "left" : "right",
      });
      endClip = notchClipPath({
        raw: rawEnd,
        overlapTop,
        overlapBottom,
        splitX,
        keepSide: startLeft ? "right" : "left",
      });
    }
  }
  return {
    start: rawStart !== null ? toIosPlacement(rawStart, startClip) : null,
    end: rawEnd !== null ? toIosPlacement(rawEnd, endClip) : null,
  };
}
