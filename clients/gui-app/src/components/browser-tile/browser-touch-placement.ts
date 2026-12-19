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
 * Where a bar or menu floats from: the anchor box in frame coordinates, the
 * side, and whether the popper may still flip and shift it inside the tile.
 */
export interface FloatPlacement {
  readonly anchor: FrameRegion;
  readonly side: "top" | "bottom";
  readonly sideOffset: number;
  readonly avoidCollisions: boolean;
  /** A bar below must clear Android's teardrop handles under the anchor. */
  readonly clearBelow: boolean;
}

/** The gap between what floats and what it is about. */
const FLOAT_GAP_PX = 8;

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
  const scale = Math.min(
    layer.width / frameSize.width,
    layer.height / frameSize.height,
  );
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
      avoidCollisions: true,
      clearBelow: clearBelow > 0,
    };
  }
  if (input.platform === "android") {
    return {
      anchor: { ...anchor, height: 0 },
      side: "bottom",
      sideOffset: FLOAT_GAP_PX,
      avoidCollisions: false,
      clearBelow: false,
    };
  }
  return {
    anchor: { ...anchor, y: anchor.y + anchor.height / 2, height: 0 },
    side: "bottom",
    sideOffset: -floatHeight / 2,
    avoidCollisions: false,
    clearBelow: false,
  };
}
