import type { CSSProperties } from "react";
import type { ScreencastFrameSize } from "@/lib/browser-view/sessions/screencast-input-encoding";
import type { FrameRegion } from "@/lib/browser-view/tiles/frame-region-crop";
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
  /** A bar below must clear Android's teardrop handles under the anchor. */
  readonly clearBelow: boolean;
}

/** Android's 44px handle hit box and 20px teardrop inside the painted frame. */
const ANDROID_HANDLE_HIT_PX = 44;
const ANDROID_HANDLE_DROP_PX = 20;

export interface AndroidHandlePlacement {
  /** The 44px hit target's offset inside the painted frame, in CSS px. */
  readonly box: { readonly left: number; readonly top: number };
  /** The 20px teardrop's offset inside the 44px hit target, in CSS px. */
  readonly drop: { readonly left: number; readonly top: number };
  /** Which upper corner of the teardrop points at the caret. */
  readonly pointSide: "left" | "right";
}

/** The gap between what floats and what it is about. */
const FLOAT_GAP_PX = 8;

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
 * Above the anchor when the tile has room there, else below it (clearing
 * Android's handles), and the popper flips and shifts it within the tile.
 * When neither side has room, as with a selection or link card that fills
 * the tile, Android puts it inside the anchor at the anchor's top, and iOS
 * centres it on the anchor.
 */
export function floatPlacement(input: {
  readonly anchor: FrameRegion;
  readonly frameSize: ScreencastFrameSize;
  readonly layer: LayerSize;
  readonly floatHeight: number;
  readonly clearBelow: number;
  readonly platform: TouchUiPlatform;
}): FloatPlacement {
  const { anchor, frameSize, layer, floatHeight, clearBelow } = input;
  const scale =
    frameSize.width > 0 && frameSize.height > 0
      ? Math.min(layer.width / frameSize.width, layer.height / frameSize.height)
      : 0;
  const frameTop = (layer.height - frameSize.height * scale) / 2;
  const top = frameTop + anchor.y * scale;
  const bottom = frameTop + (anchor.y + anchor.height) * scale;
  const needed = floatHeight + FLOAT_GAP_PX;
  const fitsAbove = top >= needed;
  const fitsBelow = layer.height - bottom - clearBelow >= needed;
  if (fitsAbove || fitsBelow) {
    return {
      anchor,
      side: fitsAbove ? "top" : "bottom",
      sideOffset: FLOAT_GAP_PX,
      clearBelow: clearBelow > 0,
    };
  }
  if (input.platform === "android") {
    const clampedTop =
      scale > 0 ? clamp(top, 0, Math.max(0, layer.height - needed)) : top;
    return {
      anchor: {
        ...anchor,
        y: scale > 0 ? (clampedTop - frameTop) / scale : anchor.y,
        height: 0,
      },
      side: "bottom",
      sideOffset: FLOAT_GAP_PX,
      clearBelow: false,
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
    clearBelow: false,
  };
}

/**
 * Places an Android teardrop handle inside the painted frame so the 44px hit
 * target and 20px teardrop stay inside `[0, frameW] × [0, frameH]` under
 * `overflow-hidden`. Near an edge where the teardrop cannot hang on its usual
 * side of the caret, it flips to the opposite side so it stays beside the caret
 * and inside the hit target. Returns `null` when the layer has not been
 * measured yet.
 */
export function androidHandlePlacement(input: {
  readonly which: "start" | "end";
  readonly rect: FrameRegion;
  readonly frameSize: ScreencastFrameSize;
  readonly layer: LayerSize | null;
}): AndroidHandlePlacement | null {
  const { which, rect, frameSize, layer } = input;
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
  const frameW = frameSize.width * scale;
  const frameH = frameSize.height * scale;
  const start = which === "start";
  const anchorX = (start ? rect.x : rect.x + rect.width) * scale;
  const anchorY = (rect.y + rect.height) * scale;
  const boxLeft = clamp(
    start ? anchorX - ANDROID_HANDLE_HIT_PX : anchorX,
    0,
    Math.max(0, frameW - ANDROID_HANDLE_HIT_PX),
  );
  const boxTop = clamp(anchorY, 0, Math.max(0, frameH - ANDROID_HANDLE_HIT_PX));
  const pointsRight = start
    ? anchorX >= ANDROID_HANDLE_DROP_PX
    : anchorX + ANDROID_HANDLE_DROP_PX > frameW;
  const dropX = clamp(
    pointsRight ? anchorX - ANDROID_HANDLE_DROP_PX : anchorX,
    0,
    Math.max(0, frameW - ANDROID_HANDLE_DROP_PX),
  );
  const dropY = clamp(anchorY, 0, Math.max(0, frameH - ANDROID_HANDLE_DROP_PX));
  const maxOffset = ANDROID_HANDLE_HIT_PX - ANDROID_HANDLE_DROP_PX;
  return {
    box: { left: boxLeft, top: boxTop },
    drop: {
      left: clamp(dropX - boxLeft, 0, maxOffset),
      top: clamp(dropY - boxTop, 0, maxOffset),
    },
    pointSide: pointsRight ? "right" : "left",
  };
}
