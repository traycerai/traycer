import { useMemo, useSyncExternalStore, type CSSProperties } from "react";
import { MousePointer2 } from "lucide-react";
import type { Viewport } from "@xyflow/react";
import type {
  CanvasRecordsPresencePort,
  CanvasRemoteCursor,
} from "./canvas-layout-store";
import { cn } from "@/lib/utils";
import { CANVAS_UNSTRETCH_CLASS } from "./canvas-wheel";

function cursorStore(presence: CanvasRecordsPresencePort, page: string) {
  const read = (): readonly CanvasRemoteCursor[] =>
    presence.getSnapshot().cursors.filter((cursor) => cursor.page === page);
  let snapshot = read();
  return {
    getSnapshot: (): readonly CanvasRemoteCursor[] => snapshot,
    subscribe: (notify: () => void): (() => void) => {
      const update = (): void => {
        snapshot = read();
        notify();
      };
      const unsubscribe = presence.subscribe(update);
      update();
      return unsubscribe;
    },
  };
}
export function CanvasCursors({
  presence,
  page,
  viewport,
}: {
  readonly presence: CanvasRecordsPresencePort;
  readonly page: string;
  readonly viewport: Viewport;
}) {
  const store = useMemo(() => cursorStore(presence, page), [presence, page]);
  const cursors = useSyncExternalStore(
    store.subscribe,
    store.getSnapshot,
    store.getSnapshot,
  );
  return (
    <div
      // Clips only where the stage cannot; see `CanvasCommentPointPins`.
      className="pointer-events-none absolute inset-0 overflow-hidden supports-[overflow:clip]:overflow-visible"
      aria-hidden="true"
    >
      {cursors.map((cursor) => (
        <div
          key={cursor.key}
          // Keeps its size through a zoom gesture, which stretches the layer
          // it is in.
          className={cn(
            CANVAS_UNSTRETCH_CLASS,
            "absolute flex origin-top-left items-start gap-1 text-(--canvas-cursor-color)",
          )}
          style={
            {
              transform: `translate(${cursor.x * viewport.zoom + viewport.x}px, ${cursor.y * viewport.zoom + viewport.y}px) scale(var(--canvas-unstretch, 1))`,
              "--canvas-cursor-color": cursor.user.color,
            } as CSSProperties
          }
        >
          <MousePointer2 className="size-4 fill-current" />
          <span className="rounded-sm bg-popover px-1.5 py-0.5 text-ui-xs shadow-sm">
            {cursor.user.name}
          </span>
        </div>
      ))}
    </div>
  );
}
