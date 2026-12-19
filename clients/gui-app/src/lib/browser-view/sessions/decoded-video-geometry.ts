import type { ScreencastFrameSize as Size } from "./screencast-input-encoding";
import type { VideoPlaneSession } from "./video-plane-session";

// Uniform scaling preserves aspect. Allow rounding to even dimensions and
// small block padding (e.g. 1920×1088 for 1920×1080), bounded on tiny
// pictures too. A different aspect cannot be repaired by cropping.
function fitsViewport(width: number, height: number, viewport: Size): boolean {
  if (width <= 0 || height <= 0) return false;
  const scale = Math.min(width / viewport.width, height / viewport.height);
  const tolerance = Math.min(8, Math.max(2, Math.min(width, height) * 0.01));
  return (
    width - viewport.width * scale <= tolerance &&
    height - viewport.height * scale <= tolerance
  );
}

export interface DecodedVideoGeometry {
  readonly frame: (metadata: VideoFrameCallbackMetadata | null) => void;
  readonly resize: () => void;
  readonly recheck: () => void;
  readonly beforeInput: () => void;
  readonly canSnapshot: (video: HTMLVideoElement) => boolean;
}

/** One attachment only. Resize and frame callbacks can arrive in either order. */
export function decodedVideoGeometry(options: {
  readonly video: HTMLVideoElement;
  readonly media: MediaStream;
  readonly plane: VideoPlaneSession;
  /** Undefined until the first epoch. A legacy epoch has no logical size. */
  readonly viewport: () => Size | null | undefined;
  readonly onUsable: () => void;
  readonly onMismatch: () => void;
}): DecodedVideoGeometry {
  const { video, media, plane } = options;
  let decoded = false;
  let rejected = false;
  let lastFrame: VideoFrameCallbackMetadata | null = null;

  const compatible = (): boolean => {
    const viewport = options.viewport();
    if (viewport === undefined) return false;
    // Older hosts do not send a logical viewport.
    if (viewport === null) return true;
    if (
      lastFrame !== null &&
      !fitsViewport(lastFrame.width, lastFrame.height, viewport)
    )
      return false;
    // Intrinsic dimensions can lag the callback by a resize event.
    if (video.videoWidth === 0 && video.videoHeight === 0)
      return lastFrame !== null;
    return fitsViewport(video.videoWidth, video.videoHeight, viewport);
  };

  const reject = (): void => {
    rejected = true;
    if (!plane.noteIncompatibleFrame(media)) return;
    // A compositor can paint before JS sees the callback. Hide immediately
    // on detection, without waiting for the next React commit.
    video.style.opacity = "0";
    options.onMismatch();
  };

  const frame = (metadata: VideoFrameCallbackMetadata | null): void => {
    if (video.srcObject !== media) return;
    decoded = true;
    lastFrame = metadata;
    if (!compatible()) {
      reject();
      return;
    }
    if (!plane.noteVideoFrame(media, metadata)) return;
    if (rejected) video.style.removeProperty("opacity");
    rejected = false;
    options.onUsable();
  };

  return {
    frame,
    resize: () => {
      if (video.srcObject !== media) return;
      if (video.readyState >= HTMLMediaElement.HAVE_CURRENT_DATA) frame(null);
      else if (decoded && !compatible()) reject();
    },
    beforeInput: () => {
      if (decoded && !rejected && video.srcObject === media && !compatible())
        reject();
    },
    recheck: () => {
      if (!decoded || video.srcObject !== media) return;
      if (!compatible()) reject();
      else if (rejected) frame(lastFrame);
    },
    canSnapshot: (element) =>
      element === video &&
      video.srcObject === media &&
      decoded &&
      !rejected &&
      compatible(),
  };
}
