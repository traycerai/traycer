import { useEffect, useState } from "react";
import { createRoot } from "react-dom/client";
import { BrowserTouchLayer } from "@/components/browser-tile/browser-touch-selection";
import type { TouchUiPlatform } from "@/components/browser-tile/browser-touch-labels";
import type {
  ScreencastClientPoint,
  ScreencastSelectionHandle,
  ScreencastTouchGestures,
} from "@/lib/browser-view/sessions/screencast-controller";
import type { FrameRegion } from "@/lib/browser-view/tiles/frame-region-crop";
import "@/lib/theme-applier";
import "@/index.css";

/**
 * The page in view, in frame coordinates: 520 by 800 fills the 390 by 600
 * tile at a scale of 0.75, so a frame point is three quarters of a CSS pixel
 * from the tile's corner.
 */
const FRAME = { width: 520, height: 800 } as const;

/** One long press's touch UI, as the tile would hand it to the layer. */
interface TouchBarScene {
  readonly platform: TouchUiPlatform;
  readonly frameSize?: { readonly width: number; readonly height: number };
  readonly gestures: ScreencastTouchGestures;
  readonly fieldCaret: FrameRegion | null;
}

interface HandleBeginRecord {
  readonly which: ScreencastSelectionHandle;
  readonly clientX: number;
  readonly clientY: number;
}

declare global {
  interface Window {
    /** Draws `scene` in the tile, remounting the layer for a fresh scene. */
    __touchBarScene?: (scene: TouchBarScene | null) => void;
    /** Updates `scene` in place without remounting the layer. */
    __touchBarUpdate?: (scene: TouchBarScene | null) => void;
    /** Recorded `onBeginHandle` calls for the active scene. */
    __touchBarHandleBegins?: HandleBeginRecord[];
  }
}

const noop = (): void => undefined;

export function TouchBarFixture() {
  const [state, setState] = useState<{
    readonly epoch: number;
    readonly scene: TouchBarScene | null;
  }>({ epoch: 0, scene: null });
  useEffect(() => {
    window.__touchBarHandleBegins = [];
    window.__touchBarScene = (next) => {
      window.__touchBarHandleBegins = [];
      setState((prev) => ({ epoch: prev.epoch + 1, scene: next }));
    };
    window.__touchBarUpdate = (next) => {
      setState((prev) => ({ epoch: prev.epoch, scene: next }));
    };
    return () => {
      window.__touchBarScene = undefined;
      window.__touchBarUpdate = undefined;
      window.__touchBarHandleBegins = undefined;
    };
  }, []);
  const { epoch, scene } = state;
  return (
    <div
      data-testid="tile"
      className="relative overflow-hidden bg-canvas text-foreground"
      style={{ width: 390, height: 600 }}
    >
      {scene === null ? null : (
        <BrowserTouchLayer
          key={epoch}
          gestures={scene.gestures}
          frameSize={scene.frameSize ?? FRAME}
          platform={scene.platform}
          interactive
          fieldCaret={scene.fieldCaret}
          onBeginHandle={(
            which: ScreencastSelectionHandle,
            _pointerId: number,
            point: ScreencastClientPoint,
          ) => {
            window.__touchBarHandleBegins?.push({
              which,
              clientX: point.clientX,
              clientY: point.clientY,
            });
          }}
          onMoveHandle={noop}
          onEndHandle={noop}
          onAction={noop}
          onDismissMenu={noop}
          onDismissSelection={noop}
          cropShownFrame={() => null}
        />
      )}
    </div>
  );
}

const root = document.querySelector("#root");
if (root === null) throw new Error("fixture root missing");
createRoot(root).render(<TouchBarFixture />);
