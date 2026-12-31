import type { ReactElement, ReactNode, RefObject } from "react";
import type { ScreencastSession } from "@/lib/browser-view/sessions/use-screencast-session";
import type {
  AgentCursorPosition,
  ScreencastFrameSize,
} from "@/lib/browser-view/sessions/screencast-input-encoding";
import { AgentSpinningDots } from "@/components/ui/agent-spinning-dots";
import { cn } from "@/lib/utils";
import { AgentCursorOverlay } from "./agent-cursor-overlay";
import { BrowserVideoStatsOverlay } from "./browser-video-stats-overlay";

/**
 * The pixels of a browser mirror: a JPEG frame, an optional video track over
 * it, the agent's ghost cursor, and a loader for the gaps.
 *
 * Shared by the tile ({@link ScreencastSurface}) and by PiP
 * (`pip-preview-surface.tsx`). The two differ only in what feeds them - the
 * tile hands over its `ScreencastSession`, PiP its own subscription plus the
 * tile's borrowed track - and in which of them keeps a live JPEG under the
 * video (the tile's host stops its cast for the whole video attempt, PiP's
 * never stops). Both are `object-contain` in one box, which is what lets one
 * cursor mapping serve either plane.
 */
export function ScreencastPixels(props: {
  readonly imageSrc: string | null;
  readonly imageAlt: string;
  readonly imageRef: RefObject<HTMLImageElement | null> | null;
  readonly imageClassName: string | null;
  readonly onImageLoad: (() => void) | null;
  readonly videoRef: RefObject<HTMLVideoElement | null>;
  readonly videoMounted: boolean;
  readonly relaySurfaces?: ScreencastSession["relaySurfaces"];
  readonly videoActive: boolean;
  readonly videoTestId: string;
  readonly onVideoLoadedData: (() => void) | null;
  readonly loader: ReactNode;
  readonly cursor: AgentCursorPosition | null;
  readonly frameSize: ScreencastFrameSize | null;
}): ReactElement {
  // Destructured to locals before they reach a `ref` prop: `react-hooks/refs`
  // rejects a member expression there.
  const { imageRef, videoRef } = props;
  const active = props.relaySurfaces?.active ?? 0;
  const prepare = props.relaySurfaces?.prepare ?? null;
  const painting = props.videoActive || props.imageSrc !== null;
  return (
    <>
      {painting ? null : props.loader}
      {props.imageSrc === null ? null : (
        <div
          className="pointer-events-none absolute inset-0 overflow-hidden"
          style={{ containerType: "size" }}
        >
          <img
            ref={imageRef}
            src={props.imageSrc}
            alt={props.imageAlt}
            hidden={props.videoActive}
            style={
              props.frameSize === null
                ? undefined
                : {
                    width: `min(100cqw, ${String((100 * props.frameSize.width) / props.frameSize.height)}cqh)`,
                    height: `min(100cqh, ${String((100 * props.frameSize.height) / props.frameSize.width)}cqw)`,
                    left: "50%",
                    top: "50%",
                    transform: "translate(-50%, -50%)",
                  }
            }
            className={cn(
              "absolute inset-0 h-full w-full object-contain object-left-top",
              props.imageClassName,
            )}
            draggable={false}
            onLoad={props.onImageLoad ?? undefined}
          />
        </div>
      )}
      {props.videoMounted ? (
        <div
          className="pointer-events-none absolute inset-0 overflow-hidden"
          style={{ containerType: "size" }}
        >
          {[0, 1].map((slot) =>
            slot === active || prepare !== null ? (
              <video
                key={slot}
                ref={slot === active ? videoRef : prepare}
                data-testid={slot === active ? props.videoTestId : undefined}
                aria-hidden={slot !== active}
                data-viewport-width={props.frameSize?.width}
                data-viewport-height={props.frameSize?.height}
                style={
                  props.frameSize === null
                    ? undefined
                    : {
                        width: `min(100cqw, ${String((100 * props.frameSize.width) / props.frameSize.height)}cqh)`,
                        height: `min(100cqh, ${String((100 * props.frameSize.height) / props.frameSize.width)}cqw)`,
                        left: "50%",
                        top: "50%",
                        transform: "translate(-50%, -50%)",
                      }
                }
                autoPlay
                playsInline
                muted
                className={cn(
                  "absolute inset-0 h-full w-full object-contain object-left-top",
                  props.videoActive && slot === active ? null : "opacity-0",
                )}
                onLoadedData={
                  slot === active
                    ? (props.onVideoLoadedData ?? undefined)
                    : undefined
                }
              />
            ) : null,
          )}
        </div>
      ) : null}
      <AgentCursorOverlay cursor={props.cursor} frameSize={props.frameSize} />
    </>
  );
}

/**
 * JPEG stays visible while an incoming track decodes. Both planes share the
 * overlay and its hit-test geometry, which follows the plane on screen.
 */
export function ScreencastSurface(props: {
  readonly session: ScreencastSession;
  readonly showLoader: boolean;
  readonly videoSnapshot: string | null;
}) {
  const { session } = props;
  const { image, video } = session;
  const { imageRef, videoRef } = session.refs;
  return (
    <>
      <ScreencastPixels
        imageSrc={image?.src ?? null}
        imageAlt="Browser screencast"
        imageRef={imageRef}
        imageClassName={null}
        onImageLoad={
          image === null
            ? null
            : () => {
                session.notePresented(image);
              }
        }
        videoRef={videoRef}
        videoMounted={video.media !== null}
        relaySurfaces={session.relaySurfaces}
        videoActive={video.active}
        videoTestId="browser-screencast-video"
        onVideoLoadedData={null}
        loader={null}
        cursor={session.presentation === "live" ? session.agentCursor : null}
        frameSize={session.frameSize}
      />
      {props.videoSnapshot !== null && !video.active ? (
        <div
          className="pointer-events-none absolute inset-0 overflow-hidden"
          style={{ containerType: "size" }}
        >
          <img
            src={props.videoSnapshot}
            alt=""
            style={
              session.frameSize === null
                ? undefined
                : {
                    width: `min(100cqw, ${String((100 * session.frameSize.width) / session.frameSize.height)}cqh)`,
                    height: `min(100cqh, ${String((100 * session.frameSize.height) / session.frameSize.width)}cqw)`,
                    left: "50%",
                    top: "50%",
                    transform: "translate(-50%, -50%)",
                  }
            }
            className="absolute inset-0 h-full w-full object-contain object-left-top"
            draggable={false}
          />
        </div>
      ) : null}
      {props.showLoader ? (
        <div
          className={cn(
            "absolute inset-0 flex items-center justify-center",
            session.presentation === "opening" &&
              (image !== null || props.videoSnapshot !== null)
              ? "bg-background/60"
              : "bg-background",
          )}
        >
          <AgentSpinningDots
            className={undefined}
            testId="screencast-connecting"
            variant={undefined}
            tone="muted"
          />
        </div>
      ) : null}
      {import.meta.env.DEV ? (
        <BrowserVideoStatsOverlay session={session} />
      ) : null}
    </>
  );
}
