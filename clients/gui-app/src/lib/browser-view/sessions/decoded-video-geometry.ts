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

function presentedCount(video: HTMLVideoElement): number | null {
  if (typeof video.getVideoPlaybackQuality !== "function") return null;
  const quality = video.getVideoPlaybackQuality();
  const count = quality.totalVideoFrames - quality.droppedVideoFrames;
  return count > 0 ? count : null;
}

export interface DecodedVideoGeometry {
  readonly frame: (metadata: VideoFrameCallbackMetadata) => void;
  readonly intrinsic: (event: Event) => void;
  readonly resize: (event: Event) => void;
  readonly recheck: () => void;
  readonly changeEpoch: () => void;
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
  // Only an unpresented sample may cross the next epoch boundary. A
  // previously shown frame cannot prove a later document, even at the same size.
  let sample: "none" | "pending" | "accepted" = "none";
  let awaitingEpoch = false;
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

  const reject = (blockInput: boolean): void => {
    rejected = true;
    if (!plane.noteIncompatibleFrame(media)) return;
    // A compositor can paint before JS sees the callback. Hide immediately
    // on detection, without waiting for the next React commit.
    video.style.opacity = "0";
    if (blockInput) options.onMismatch();
  };

  const recheck = (): void => {
    if (sample === "none" || video.srcObject !== media) return;
    if (!compatible()) {
      if (sample === "accepted") sample = "none";
      reject(true);
      return;
    }
    if (sample !== "pending" || !plane.noteVideoFrame(media, lastFrame)) return;
    sample = "accepted";
    awaitingEpoch = false;
    if (rejected) video.style.removeProperty("opacity");
    rejected = false;
    options.onUsable();
  };

  // One decoded picture may fire resize, loadeddata, playing and timeupdate
  // in any order. Keep its identity even after an epoch retires the sample.
  let intrinsicFrame: {
    readonly count: number | null;
    readonly time: number;
  } | null = null;
  let retiredAt = 0;
  const intrinsic = (event: Event): void => {
    if (video.srcObject !== media) return;
    if (lastFrame !== null) {
      // Intrinsic size can catch up with a callback, never replace it.
      recheck();
      return;
    }
    const count = presentedCount(video);
    const time = video.currentTime;
    if (intrinsicFrame !== null) {
      const advanced =
        count !== null && intrinsicFrame.count !== null
          ? count > intrinsicFrame.count
          : event.type === "timeupdate" && time > intrinsicFrame.time;
      if (typeof video.requestVideoFrameCallback === "function" || !advanced) {
        recheck();
        return;
      }
    }
    intrinsicFrame = { count, time };
    sample = "pending";
    awaitingEpoch = true;
    recheck();
  };

  return {
    frame: (metadata) => {
      if (video.srcObject !== media) return;
      // A delayed first callback can describe the very picture accepted
      // through loadeddata before the epoch changed.
      if (
        sample === "none" &&
        (lastFrame !== null || intrinsicFrame !== null)
      ) {
        const retired = lastFrame?.presentedFrames ?? intrinsicFrame?.count;
        if (
          retired === null || retired === undefined
            ? metadata.presentationTime <= retiredAt
            : metadata.presentedFrames <= retired
        )
          return;
      }
      lastFrame = metadata;
      sample = "pending";
      awaitingEpoch = true;
      recheck();
    },
    intrinsic,
    resize: (event) => {
      if (video.readyState >= HTMLMediaElement.HAVE_CURRENT_DATA)
        intrinsic(event);
      else recheck();
    },
    changeEpoch: () => {
      if (video.srcObject !== media || sample === "none") return;
      if (sample === "pending" && awaitingEpoch) {
        awaitingEpoch = false;
        recheck();
        return;
      }
      sample = "none";
      retiredAt = performance.now();
      // Legacy epochs carry no size. The subscription already holds new
      // presses, so leave ordered releases stamped with their press epoch.
      reject(options.viewport() !== null);
    },
    beforeInput: () => {
      if (sample === "accepted") recheck();
    },
    recheck,
    canSnapshot: (element) =>
      element === video &&
      video.srcObject === media &&
      sample === "accepted" &&
      !rejected &&
      compatible(),
  };
}
