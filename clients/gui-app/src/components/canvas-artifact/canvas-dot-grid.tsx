import { useId, useLayoutEffect, useRef } from "react";
import { cn } from "@/lib/utils";
import type { CanvasSeenViewport } from "./canvas-seen-viewport";

/** Canvas units between two dots. */
const DOT_GAP = 20;
/** A dot's diameter in canvas units. */
const DOT_SIZE = 1;

/**
 * Move and scale only the pattern with the visible viewport on every frame.
 * Scaling the stage-sized box with the boards would leave bare edges on
 * zoom-out.
 */
export function CanvasDotGrid({
  seen,
  className,
}: {
  readonly seen: CanvasSeenViewport;
  readonly className: string | undefined;
}) {
  const patternId = useId();
  const patternRef = useRef<SVGPatternElement>(null);
  useLayoutEffect(() => {
    const pattern = patternRef.current;
    if (pattern === null) return;
    const place = (): void => {
      const { x, y, zoom } = seen.current();
      pattern.setAttribute(
        "patternTransform",
        `translate(${x} ${y}) scale(${zoom}) translate(${-DOT_GAP / 2} ${-DOT_GAP / 2})`,
      );
    };
    place();
    return seen.subscribe(place);
  }, [seen]);
  return (
    <svg
      aria-hidden="true"
      data-testid="canvas-dot-grid"
      className={cn(
        "pointer-events-none absolute inset-0 -z-1 size-full",
        className,
      )}
    >
      <pattern
        ref={patternRef}
        id={patternId}
        width={DOT_GAP}
        height={DOT_GAP}
        patternUnits="userSpaceOnUse"
      >
        <circle
          cx={DOT_SIZE / 2}
          cy={DOT_SIZE / 2}
          r={DOT_SIZE / 2}
          className="fill-border"
        />
      </pattern>
      <rect width="100%" height="100%" fill={`url(#${patternId})`} />
    </svg>
  );
}
