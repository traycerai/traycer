import { useRef, type ReactElement } from "react";
import { createRoot } from "react-dom/client";
import { ScreencastPixels } from "@/components/epic-canvas/renderers/screencast-surface";
import "@/lib/theme-applier";
import "@/index.css";

/** The pane the phone measured, and the layout of the picture the host sent first. */
const PANE = { width: 402, height: 691 } as const;
const PICTURE = { width: 217, height: 666 } as const;
const MARK = 12;

/**
 * A white picture of another shape than the pane, with a red square in its
 * bottom-right corner and a blue one in its top-right: shown whole, both stay
 * in view, and shown cut to fill the pane, the red one is lost.
 */
function pictureWithCornerMarks(): string {
  const canvas = document.createElement("canvas");
  canvas.width = PICTURE.width;
  canvas.height = PICTURE.height;
  const context = canvas.getContext("2d");
  if (context === null) throw new Error("no 2d context");
  context.fillStyle = "#ffffff";
  context.fillRect(0, 0, PICTURE.width, PICTURE.height);
  context.fillStyle = "#ff0000";
  context.fillRect(PICTURE.width - MARK, PICTURE.height - MARK, MARK, MARK);
  context.fillStyle = "#0000ff";
  context.fillRect(PICTURE.width - MARK, 0, MARK, MARK);
  return canvas.toDataURL("image/png");
}

const imageSrc = pictureWithCornerMarks();

export function Fixture(): ReactElement {
  const videoRef = useRef<HTMLVideoElement | null>(null);
  return (
    <div
      data-testid="box"
      className="relative overflow-hidden bg-neutral-300"
      style={{ width: PANE.width, height: PANE.height }}
    >
      <ScreencastPixels
        imageSrc={imageSrc}
        imageAlt="Browser screencast"
        imageRef={null}
        imageClassName={null}
        onImageLoad={null}
        videoRef={videoRef}
        videoMounted={false}
        videoActive={false}
        videoTestId="screencast-video"
        onVideoLoadedData={null}
        loader={null}
        cursor={null}
        frameSize={PANE}
      />
    </div>
  );
}

const root = document.getElementById("root");
if (root === null) throw new Error("missing #root");
createRoot(root).render(<Fixture />);
