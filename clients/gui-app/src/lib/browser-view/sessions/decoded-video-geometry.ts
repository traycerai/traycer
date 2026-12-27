import type { ScreencastFrameSize as Size } from "./screencast-input-encoding";
import { isPictureFrom, type PagePicture } from "./video-page-marks";
import type { VideoPlaneSession } from "./video-plane-session";

// Uniform scaling preserves aspect. Allow rounding to even dimensions and
// small block padding (e.g. 1920×1088 for 1920×1080), bounded on tiny
// pictures too. A different aspect cannot be repaired by cropping.
export function fitsViewport(
  width: number,
  height: number,
  viewport: Size,
): boolean {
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
  /** The host has named the current page's first picture, or it is counted. */
  readonly pageNamed: () => void;
  /** The document became visible or hidden. */
  readonly visibilityChanged: () => void;
  /** Whether input still needs a mark for the current page. */
  readonly awaitsNamedPage: () => boolean;
  readonly changeEpoch: (sameSurface: boolean) => void;
  readonly changeSelection: () => void;
  readonly beforeInput: () => void;
  readonly canSnapshot: (video: HTMLVideoElement) => boolean;
}

/** One attachment only. Resize and frame callbacks can arrive in either order. */
export function decodedVideoGeometry(options: {
  readonly video: HTMLVideoElement;
  readonly media: MediaStream;
  /** A passive PiP sink has no signaling or playback deadline. */
  readonly plane: VideoPlaneSession | null;
  /** Undefined until the first epoch. A legacy epoch has no logical size. */
  readonly viewport: () => Size | null | undefined;
  /** How the first picture of the page the last epoch announced is told. */
  readonly pagePicture: () => PagePicture;
  /** Whether the engine draws the element, and so reports its pictures. */
  readonly drawn: () => boolean;
  /** Whether a drawn picture awaits only `pagePicture` for input. */
  readonly onHeld: (held: boolean) => void;
  readonly onUsable: () => void;
  readonly onMismatch: (keepVideo: boolean) => void;
}): DecodedVideoGeometry {
  const { video, media, plane } = options;
  // Only an unpresented sample may cross the next epoch boundary. A
  // previously shown frame cannot prove a later document, even at the same size.
  let sample: "none" | "pending" | "accepted" = "none";
  let pendingLayout: Size | null = null;
  let rejected = false;
  let awaitingPage = false;
  let lastFrame: VideoFrameCallbackMetadata | null = null;
  // The latest `presentedFrames` of any callback, also of a refused one.
  let presentedFrames: number | null = null;
  // The latest picture of any callback, and whether the counters place it after
  // the last epoch. A mark can arrive after the picture it names.
  let onScreen: {
    readonly metadata: VideoFrameCallbackMetadata;
    readonly counted: boolean;
  } | null = null;
  // Whether this engine gives pictures their RTP timestamp; decided once, by
  // the first callback. Without callbacks nothing ever will.
  let picturesNamed: boolean | null =
    typeof video.requestVideoFrameCallback === "function" ? null : false;
  // The first decode of a drawn element, until a callback reports it.
  let unreportedDecode = false;
  // Once the named picture was shown, every later one is of the page too.
  let pageReached = false;

  const usesMark = (): boolean =>
    picturesNamed !== false && options.pagePicture().by !== "counted";

  const showsPage = (picture: NonNullable<typeof onScreen>): boolean => {
    if (!usesMark()) return picture.counted;
    const { rtpTimestamp } = picture.metadata;
    if (rtpTimestamp === undefined) return false;
    const page = options.pagePicture();
    if (page.by === "named" && isPictureFrom(rtpTimestamp, page.rtpTimestamp))
      pageReached = true;
    return pageReached;
  };

  const noteHold = (): void => {
    options.onHeld(
      sample === "none" &&
        !pageReached &&
        (onScreen !== null || unreportedDecode) &&
        options.drawn() &&
        usesMark(),
    );
  };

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
    awaitingPage = false;
    rejected = true;
    if (plane !== null && !plane.noteIncompatibleFrame(media)) return;
    // A compositor can paint before JS sees the callback. Hide immediately
    // on detection, without waiting for the next React commit.
    video.style.opacity = "0";
    if (blockInput) options.onMismatch(false);
  };

  const recheck = (): void => {
    if ((sample === "none" && !awaitingPage) || video.srcObject !== media)
      return;
    if (!compatible()) {
      if (sample === "accepted") sample = "none";
      reject(true);
      return;
    }
    if (
      sample !== "pending" ||
      (plane !== null && !plane.noteVideoFrame(media, lastFrame))
    )
      return;
    awaitingPage = false;
    sample = "accepted";
    pendingLayout = null;
    if (rejected) video.style.removeProperty("opacity");
    rejected = false;
    options.onUsable();
  };

  const noteSample = (metadata: VideoFrameCallbackMetadata | null): void => {
    lastFrame = metadata;
    sample = "pending";
    pendingLayout = null;
    recheck();
    if (!rejected) return;
    // A callback waiting only on intrinsic resize already fits this
    // document. Only a different aspect can be evidence of a rotation.
    const viewport = options.viewport();
    const width = metadata?.width ?? video.videoWidth;
    const height = metadata?.height ?? video.videoHeight;
    if (
      viewport !== undefined &&
      viewport !== null &&
      !fitsViewport(width, height, viewport)
    )
      pendingLayout = { width, height };
  };

  // One decoded picture may fire resize, loadeddata, playing and timeupdate
  // in any order. Keep its identity even after an epoch retires the sample.
  let intrinsicFrame: {
    readonly count: number | null;
    readonly time: number;
  } | null = null;
  let hasEpoch = options.viewport() !== undefined;
  let boundary: {
    readonly at: number;
    readonly count: number;
    /** Also refuse a picture received before `at` and shown after it. */
    readonly byReceipt: boolean;
  } | null = null;

  const recordBoundary = (): void => {
    // Events can still be queued for pixels already on screen. Sample the
    // element itself even when the previous epoch never became usable.
    const at = performance.now();
    // Playback quality and callbacks count differently: in WebKit the quality
    // count runs ahead for good once pictures move. A callback measured
    // against it would wait that many pictures, a second each on a still page.
    const quality = presentedCount(video) ?? 0;
    const floor =
      presentedFrames ?? Math.max(quality, intrinsicFrame?.count ?? 0);
    // Where the quality count runs ahead, a picture can be received well
    // before it is shown, so one of the old document can still come. Elsewhere
    // this test would only keep a still page covered until its next picture.
    const byReceipt = presentedFrames !== null && quality > presentedFrames;
    boundary = { at, count: floor, byReceipt };
    intrinsicFrame = {
      count: floor > 0 ? floor : null,
      time: Math.max(video.currentTime, intrinsicFrame?.time ?? 0),
    };
  };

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
    // A drawn element reports this picture with its timestamp next. An undrawn
    // one doesn't, and its round still needs proof that it decodes.
    if (usesMark() && options.drawn()) {
      unreportedDecode = true;
      noteHold();
      return;
    }
    noteSample(null);
  };

  const countsAsLater = (metadata: VideoFrameCallbackMetadata): boolean => {
    const previous = presentedFrames ?? intrinsicFrame?.count ?? 0;
    presentedFrames = Math.max(presentedFrames ?? 0, metadata.presentedFrames);
    // A higher counter can still describe an earlier presentation.
    // Callback delivery time says nothing about when the frame was shown.
    if (
      boundary !== null &&
      (metadata.presentationTime <= boundary.at ||
        metadata.presentedFrames <= boundary.count ||
        (boundary.byReceipt &&
          metadata.receiveTime !== undefined &&
          metadata.receiveTime <= boundary.at))
    ) {
      // A count taken before the first callback may be the quality count.
      // It can hold this picture back, but not the ones after it.
      const count = Math.min(boundary.count, metadata.presentedFrames);
      boundary = { ...boundary, count };
      return false;
    }
    // The callback of a decode already seen repeats its count.
    return (
      sample !== "none" ||
      unreportedDecode ||
      metadata.presentedFrames > previous
    );
  };

  const pageNamed = (): void => {
    if (video.srcObject !== media) return;
    if (sample === "none") {
      if (onScreen !== null) {
        if (showsPage(onScreen)) noteSample(onScreen.metadata);
      } else if (unreportedDecode && !usesMark()) noteSample(null);
    }
    noteHold();
  };

  // A page change retires the input sample. The live track can still
  // paint while the viewer waits for the next page on the same surface.
  const retirePageSample = (sameSurface: boolean): void => {
    if (awaitingPage) {
      if (!sameSurface || !compatible()) reject(true);
      return;
    }
    if (
      sameSurface &&
      sample === "accepted" &&
      compatible() &&
      plane?.expectPageFrame(media) === true
    ) {
      sample = "none";
      awaitingPage = true;
      options.onMismatch(true);
    }
  };

  const leavePage = (): void => {
    pageReached = false;
    unreportedDecode = false;
    if (onScreen !== null) onScreen = { ...onScreen, counted: false };
  };

  return {
    frame: (metadata) => {
      if (video.srcObject !== media) return;
      picturesNamed ??= metadata.rtpTimestamp !== undefined;
      onScreen = { metadata, counted: countsAsLater(metadata) };
      unreportedDecode = false;
      if (!showsPage(onScreen)) {
        if (awaitingPage) {
          lastFrame = metadata;
          recheck();
        }
        // Taken without its timestamp while undrawn, and now known to be of
        // the page before.
        if (usesMark() && !pageReached && sample === "accepted") {
          sample = "none";
          reject(true);
        }
        noteHold();
        return;
      }
      noteSample(metadata);
      noteHold();
    },
    intrinsic,
    resize: (event) => {
      if (video.readyState >= HTMLMediaElement.HAVE_CURRENT_DATA)
        intrinsic(event);
      else recheck();
    },
    changeEpoch: (sameSurface) => {
      if (video.srcObject !== media) return;
      // The initial layout can arrive after an idle decode. Later layouts
      // may inherit only a pending sample that raced its matching viewport.
      if (!hasEpoch) {
        hasEpoch = true;
        recheck();
        return;
      }
      recordBoundary();
      leavePage();
      retirePageSample(sameSurface);
      if (sample === "none") {
        pageNamed();
        return;
      }
      const viewport = options.viewport();
      if (
        !usesMark() &&
        sample === "pending" &&
        pendingLayout !== null &&
        viewport !== null &&
        viewport !== undefined &&
        fitsViewport(pendingLayout.width, pendingLayout.height, viewport)
      ) {
        pendingLayout = null;
        recheck();
        return;
      }
      sample = "none";
      // Legacy epochs carry no size. The subscription already holds new
      // presses, so leave ordered releases stamped with their press epoch.
      reject(plane === null || options.viewport() !== null);
      // The mark can arrive before its epoch, and its picture before both.
      pageNamed();
    },
    changeSelection: () => {
      if (video.srcObject !== media) return;
      // The same stream can be selected again. Even a matching pending
      // rotation belongs to the old selection, so keep only its progress.
      recordBoundary();
      leavePage();
      hasEpoch = options.viewport() !== undefined;
      pendingLayout = null;
      sample = "none";
      reject(true);
      noteHold();
    },
    beforeInput: () => {
      if (sample === "accepted" || awaitingPage) recheck();
    },
    recheck,
    pageNamed,
    visibilityChanged: noteHold,
    awaitsNamedPage: () => sample !== "accepted" && usesMark(),
    canSnapshot: (element) =>
      element === video &&
      video.srcObject === media &&
      sample === "accepted" &&
      !rejected &&
      compatible(),
  };
}
