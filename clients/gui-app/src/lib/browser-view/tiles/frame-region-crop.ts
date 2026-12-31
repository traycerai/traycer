import type { ScreencastFrameSize } from "@/lib/browser-view/sessions/screencast-input-encoding";

/** The longest edge, in CSS pixels, of a cropped region's picture. */
const REGION_MAX_EDGE_PX = 192;

export interface FrameRegion {
  readonly x: number;
  readonly y: number;
  readonly width: number;
  readonly height: number;
}

/**
 * A region of the page as the tile is showing it, cut from the picture
 * already on screen: the JPEG still or the current video frame. Nothing is
 * fetched, so a picture behind the home's sign-ins and network policy shows
 * as the person saw it, and no request leaves this device for it.
 *
 * `region` is in viewport DIP, the space `frameSize` spans. Both sources hold
 * the page at its own aspect in their top-left corner (a video frame pads to
 * the right and below), so one scale maps a DIP point to a source pixel.
 * `null` when the source has no decoded picture, the region lies outside the
 * page, or drawing is unavailable.
 */
export function cropFrameRegion(
  source: HTMLImageElement | HTMLVideoElement,
  frameSize: ScreencastFrameSize,
  region: FrameRegion,
): string | null {
  const sourceWidth =
    source instanceof HTMLVideoElement
      ? source.videoWidth
      : source.naturalWidth;
  const sourceHeight =
    source instanceof HTMLVideoElement
      ? source.videoHeight
      : source.naturalHeight;
  if (sourceWidth <= 0 || sourceHeight <= 0) return null;
  const left = Math.max(0, region.x);
  const top = Math.max(0, region.y);
  const right = Math.min(frameSize.width, region.x + region.width);
  const bottom = Math.min(frameSize.height, region.y + region.height);
  if (right <= left || bottom <= top) return null;
  const scale = Math.min(
    sourceWidth / frameSize.width,
    sourceHeight / frameSize.height,
  );
  const fit = Math.min(
    1,
    REGION_MAX_EDGE_PX / Math.max(right - left, bottom - top),
  );
  const canvas = document.createElement("canvas");
  canvas.width = Math.max(1, Math.round((right - left) * fit));
  canvas.height = Math.max(1, Math.round((bottom - top) * fit));
  const context = canvas.getContext("2d");
  if (context === null) return null;
  context.drawImage(
    source,
    left * scale,
    top * scale,
    (right - left) * scale,
    (bottom - top) * scale,
    0,
    0,
    canvas.width,
    canvas.height,
  );
  return canvas.toDataURL("image/png");
}
