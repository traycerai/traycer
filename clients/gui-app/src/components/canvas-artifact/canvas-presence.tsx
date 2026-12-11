import { useMemo, useSyncExternalStore, type CSSProperties } from "react";
import type { Awareness } from "y-protocols/awareness";
import { z } from "zod";
import { MousePointer2 } from "lucide-react";
import type { Viewport } from "@xyflow/react";
import type { CollabUser } from "@/editor-core/awareness/derive-collab-user";
import type { CanvasRecordsPresencePort } from "./canvas-layout-store";
import { cn } from "@/lib/utils";
import { CANVAS_UNSTRETCH_CLASS } from "./canvas-wheel";

const cursorSchema = z.object({
  artifactId: z.string(),
  page: z.string(),
  x: z.number(),
  y: z.number(),
  user: z.object({
    name: z.string().max(200),
    color: z.string().regex(/^#[\da-f]{6}$/i),
  }),
});
interface CanvasCursor {
  readonly key: string;
  readonly x: number;
  readonly y: number;
  readonly user: CollabUser;
}
const EMPTY: readonly CanvasCursor[] = [];
function cursorStore(
  awareness: Awareness | null,
  presence: CanvasRecordsPresencePort | null,
  artifactId: string,
  page: string,
) {
  let snapshot: readonly CanvasCursor[] = EMPTY;
  const read = (): void => {
    if (presence !== null) {
      const next: CanvasCursor[] = [];
      for (const entry of presence.getSnapshot().cursors) {
        if (entry.page === page) {
          next.push({
            key: entry.key,
            x: entry.x,
            y: entry.y,
            user: entry.user,
          });
        }
      }
      snapshot = next;
      return;
    }
    if (awareness === null) {
      snapshot = EMPTY;
      return;
    }
    const next: CanvasCursor[] = [];
    for (const [clientId, state] of awareness.getStates()) {
      if (clientId === awareness.clientID) continue;
      const parsed = cursorSchema.safeParse(state["canvasCursor"]);
      if (
        parsed.success &&
        parsed.data.artifactId === artifactId &&
        parsed.data.page === page
      ) {
        next.push({
          key: String(clientId),
          x: parsed.data.x,
          y: parsed.data.y,
          user: parsed.data.user,
        });
      }
    }
    snapshot = next;
  };
  read();
  return {
    getSnapshot: (): readonly CanvasCursor[] => snapshot,
    subscribe: (notify: () => void): (() => void) => {
      const update = (): void => {
        read();
        notify();
      };
      if (presence !== null) {
        const unsubscribe = presence.subscribe(update);
        update();
        return unsubscribe;
      }
      awareness?.on("change", update);
      update();
      return () => awareness?.off("change", update);
    },
  };
}
export function CanvasCursors({
  awareness,
  presence,
  artifactId,
  page,
  viewport,
}: {
  readonly awareness: Awareness | null;
  readonly presence: CanvasRecordsPresencePort | null;
  readonly artifactId: string;
  readonly page: string;
  readonly viewport: Viewport;
}) {
  const store = useMemo(
    () => cursorStore(awareness, presence, artifactId, page),
    [awareness, presence, artifactId, page],
  );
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
