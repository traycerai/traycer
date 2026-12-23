import { useEffect, useRef, useState } from "react";
import { createRoot } from "react-dom/client";
import { BrowserTouchLayer } from "@/components/browser-tile/browser-touch-selection";
import { BrowserViewportHandles } from "@/components/browser-tile/browser-viewport-handles";
import { BrowserTileToolbarCompact } from "@/components/epic-canvas/renderers/browser-tile-toolbar";
import type { TileController } from "@/components/epic-canvas/renderers/tile-controller";
import { TooltipProvider } from "@/components/ui/tooltip";
import type { TouchUiPlatform } from "@/components/browser-tile/browser-touch-labels";
import type {
  ScreencastClientPoint,
  ScreencastSelectionHandle,
  ScreencastTouchGestures,
} from "@/lib/browser-view/sessions/screencast-controller";
import type { FrameRegion } from "@/lib/browser-view/tiles/frame-region-crop";
import "@/lib/theme-applier";
import "@/index.css";
import { TILE, VIEWPORT } from "./browser-controller-stubs";

/**
 * The page in view, in frame coordinates: 520 by 800 fills the 390 by 600
 * tile at a scale of 0.75, so a frame point is three quarters of a CSS pixel
 * from the tile's corner.
 */
const FRAME = { width: 520, height: 800 } as const;

/** A viewport opened for resizing, which is when its five handles show. */
const RESIZABLE_VIEWPORT = {
  ...VIEWPORT,
  expanded: true,
  size: { width: 390, height: 600 },
};

/** A tab this viewer cannot steer shows its address as text, not a field. */
const READ_ONLY_TILE = {
  ...TILE,
  capabilities: { ...TILE.capabilities, navigate: false },
};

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
    /** Draws the tile's viewport resize handles. */
    __touchBarResizeHandles?: () => void;
    /** Draws the tile's compact toolbar. */
    __touchBarCompactToolbar?: () => void;
    /** As `__touchBarCompactToolbar`, with the address read-only. */
    __touchBarReadOnlyToolbar?: () => void;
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
  const [resizing, setResizing] = useState(false);
  const [toolbar, setToolbar] = useState<TileController | null>(null);
  const scrollRef = useRef<HTMLDivElement | null>(null);
  useEffect(() => {
    window.__touchBarHandleBegins = [];
    window.__touchBarScene = (next) => {
      window.__touchBarHandleBegins = [];
      setState((prev) => ({ epoch: prev.epoch + 1, scene: next }));
    };
    window.__touchBarUpdate = (next) => {
      setState((prev) => ({ epoch: prev.epoch, scene: next }));
    };
    window.__touchBarResizeHandles = () => {
      setResizing(true);
    };
    window.__touchBarCompactToolbar = () => {
      setToolbar(TILE);
    };
    window.__touchBarReadOnlyToolbar = () => {
      setToolbar(READ_ONLY_TILE);
    };
    return () => {
      window.__touchBarCompactToolbar = undefined;
      window.__touchBarReadOnlyToolbar = undefined;
      window.__touchBarResizeHandles = undefined;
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
      {toolbar === null ? null : (
        <TooltipProvider>
          <BrowserTileToolbarCompact
            controller={toolbar}
            loading={false}
            openOnPhone={null}
          />
        </TooltipProvider>
      )}
      {resizing ? (
        // Inset, so the handles that hang outside the frame stay in the tile.
        <div ref={scrollRef} className="absolute inset-12">
          <BrowserViewportHandles
            controller={RESIZABLE_VIEWPORT}
            scrollRef={scrollRef}
          />
        </div>
      ) : null}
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
