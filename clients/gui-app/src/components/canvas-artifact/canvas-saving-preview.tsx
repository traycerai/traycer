import { useEffect, useSyncExternalStore } from "react";
import { AgentSpinningDots } from "@/components/ui/agent-spinning-dots";
import { cn } from "@/lib/utils";
import type { CanvasFrameRegistry } from "./canvas-frame-registry";
import { useCanvasSelectionStore } from "./canvas-selection-store";

/** Longer than any save takes. A preview still there by then is wrong. */
const LONGEST_PREVIEW_MS = 60_000;

/**
 * The size or place a person just gave an element, from letting go until the
 * board shows it. It belongs to the board, not to the selection, so it stays
 * when the person clicks elsewhere meanwhile.
 */
export function CanvasSavingPreview({
  boardPath,
  registry,
}: {
  readonly boardPath: string;
  readonly registry: CanvasFrameRegistry;
}) {
  const saving = useSyncExternalStore(
    registry.subscribe,
    () => registry.get(boardPath).saving,
  );
  const capturing = useCanvasSelectionStore((state) => state.capturing);
  const id = saving?.id ?? null;
  useEffect(() => {
    if (id === null) return;
    const clear = (): void => registry.clearSaving(boardPath, id);
    const timer = window.setTimeout(clear, LONGEST_PREVIEW_MS);
    return () => {
      window.clearTimeout(timer);
      clear();
    };
  }, [boardPath, id, registry]);
  if (saving === null) return null;
  const { shape, box, unanswered } = saving;
  return (
    <div
      className={cn(
        "pointer-events-none absolute inset-0 z-10",
        capturing && "invisible",
      )}
    >
      <div
        data-canvas-saving-preview=""
        className={cn(
          "absolute",
          shape === "line" ? "bg-primary" : "border border-primary",
          shape === "box" && (unanswered ? "border-dashed" : "bg-primary/20"),
        )}
        style={{
          left: box.x,
          top: box.y,
          width: box.width,
          height: box.height,
        }}
      >
        {unanswered ? null : (
          <div className="absolute left-1 top-1 flex items-center gap-1 whitespace-nowrap rounded border bg-popover px-1.5 py-0.5 text-ui-xs text-popover-foreground">
            <AgentSpinningDots
              className={undefined}
              testId={undefined}
              variant={undefined}
              tone="muted"
            />
            <span role="status">Saving…</span>
          </div>
        )}
      </div>
    </div>
  );
}
