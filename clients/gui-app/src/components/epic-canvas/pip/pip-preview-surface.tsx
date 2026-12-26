import { useLayoutEffect, useRef, useState, type ReactElement } from "react";
import { AgentSpinningDots } from "@/components/ui/agent-spinning-dots";
import { ScreencastPixels } from "@/components/epic-canvas/renderers/screencast-surface";
import type { PipPreview } from "@/lib/browser-view/pip/pip-frame-capture";
import {
  decodedVideoGeometry,
  type DecodedVideoGeometry,
} from "@/lib/browser-view/sessions/decoded-video-geometry";
import { COUNTED_PAGE_PICTURE } from "@/lib/browser-view/sessions/video-page-marks";
import { startPlayback } from "@/lib/browser-view/sessions/video-plane-session";

/**
 * The pixels of the PiP mirror: the JPEG frame its own subscription delivers,
 * with the tile's shared video track painted over it when one exists.
 *
 * PiP never attaches to the video broker, so its own JPEG cast runs for the
 * whole life of the mirror - there is a live frame under the borrowed track,
 * not a stale one, which is why this one keeps the layering the tile dropped.
 * Downscaling is CSS only: the shared track carries the TILE's geometry, and
 * `object-contain` in the PiP box is the whole of "PiP downscales" (spec
 * decision 13).
 */
export function PipPreviewSurface(props: {
  readonly preview: PipPreview;
  readonly stream: MediaStream | null;
}): ReactElement {
  const { preview, stream } = props;
  const videoRef = useRef<HTMLVideoElement | null>(null);
  const [decoded, setDecoded] = useState<MediaStream | null>(null);
  const { selectionId, viewportEpoch, logicalViewport } = preview;
  const scope = useRef({ selectionId, viewportEpoch, logicalViewport });
  const geometry = useRef<DecodedVideoGeometry | null>(null);
  const videoActive = stream !== null && decoded === stream;
  // The JPEG may be capped independently. Only the displayed tab's
  // logical viewport describes the borrowed track.
  useLayoutEffect(() => {
    const previous = scope.current;
    scope.current = { selectionId, viewportEpoch, logicalViewport };
    if (selectionId !== previous.selectionId)
      geometry.current?.changeSelection();
    else if (
      viewportEpoch !== previous.viewportEpoch ||
      logicalViewport?.width !== previous.logicalViewport?.width ||
      logicalViewport?.height !== previous.logicalViewport?.height
    )
      geometry.current?.changeEpoch(false);
  }, [selectionId, viewportEpoch, logicalViewport]);
  const frameSize =
    videoActive && preview.logicalViewport !== null
      ? preview.logicalViewport
      : preview.frameSize;

  useLayoutEffect(() => {
    const element = videoRef.current;
    if (element === null || stream === null) return;
    element.srcObject = stream;
    const guard = decodedVideoGeometry({
      video: element,
      media: stream,
      plane: null,
      viewport: () => {
        const current = scope.current;
        if (
          current.selectionId === null ||
          (current.viewportEpoch === null && current.logicalViewport === null)
        )
          return undefined;
        return current.logicalViewport;
      },
      // The host names pictures for the tile's subscription only. This one
      // takes no input, so counting is enough.
      pagePicture: () => COUNTED_PAGE_PICTURE,
      drawn: () => element.ownerDocument.visibilityState === "visible",
      onHeld: () => undefined,
      onUsable: () => setDecoded(stream),
      onMismatch: () => setDecoded(null),
    });
    geometry.current = guard;
    const progress = guard.intrinsic;
    element.addEventListener("loadeddata", progress);
    element.addEventListener("resize", guard.resize);
    let handle: number | null = null;
    const onFrame: VideoFrameRequestCallback = (_now, metadata) => {
      if (geometry.current !== guard) return;
      guard.frame(metadata);
      handle = element.requestVideoFrameCallback(onFrame);
    };
    if (typeof element.requestVideoFrameCallback === "function")
      handle = element.requestVideoFrameCallback(onFrame);
    else element.addEventListener("timeupdate", progress);
    // A source attached after mount still needs the kick: a paused element can
    // still flip `decoded` on `loadeddata` and hide the live JPEG behind it.
    startPlayback(element);
    return () => {
      geometry.current = null;
      if (handle !== null) element.cancelVideoFrameCallback(handle);
      element.removeEventListener("loadeddata", progress);
      element.removeEventListener("timeupdate", progress);
      element.removeEventListener("resize", guard.resize);
      element.style.removeProperty("opacity");
      element.srcObject = null;
      setDecoded(null);
    };
  }, [stream]);

  return (
    <ScreencastPixels
      imageSrc={preview.src}
      imageAlt="Browser preview"
      imageRef={null}
      imageClassName="outline outline-1 -outline-offset-1 outline-black/10 dark:outline-white/10"
      onImageLoad={null}
      videoRef={videoRef}
      videoMounted={stream !== null}
      videoActive={videoActive}
      videoTestId="agent-browser-pip-video"
      onVideoLoadedData={null}
      loader={
        <span className="absolute inset-0 flex items-center justify-center text-muted-foreground">
          <AgentSpinningDots
            className={undefined}
            testId="agent-browser-pip-loading"
            variant={undefined}
          />
        </span>
      }
      cursor={preview.cursor}
      frameSize={frameSize}
    />
  );
}
