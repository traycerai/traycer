/**
 * How a graph's tile is laid out, for both canvases.
 *
 * Everything that must not lie over something else is laid out after it, so
 * that it holds in any font and at any text size: the transport bar takes the
 * rows it needs, the notice its line, and the detail panel what is left.
 */
import {
  useMemo,
  useRef,
  useState,
  type ComponentProps,
  type ReactNode,
} from "react";
import { CommGraphTileContext } from "@/components/epic-canvas/comm-graph/use-comm-graph-cover-bar";
import { cn } from "@/lib/utils";

/** A canvas (`children`) with the transport bar below it. */
export function CommGraphTileLayout(props: {
  readonly bar: ReactNode;
  readonly children: ReactNode;
}) {
  const { bar, children } = props;
  const tileRef = useRef<HTMLDivElement | null>(null);
  const barRef = useRef<HTMLDivElement | null>(null);
  const [isBarCovered, setIsBarCovered] = useState(false);
  const tile = useMemo(() => ({ tileRef, barRef, setIsBarCovered }), []);
  return (
    <div
      ref={tileRef}
      data-comm-graph-tile=""
      className="relative flex h-full min-h-0 w-full min-w-0 flex-col"
    >
      <div className="min-h-0 min-w-0 flex-1">
        <CommGraphTileContext value={tile}>{children}</CommGraphTileContext>
      </div>
      <div
        ref={barRef}
        // Covered, it keeps the height it would take, to be measured by.
        className={cn(
          "shrink-0",
          isBarCovered && "invisible absolute inset-x-0 bottom-0",
        )}
      >
        {bar}
      </div>
    </div>
  );
}

/**
 * The part of the tile above the bar: `CommGraphNoticeFrame` with a canvas in
 * it, and beside it the detail panel. In a narrow tile (`styles/comm-graph.css`)
 * the panel covers the canvas and begins where the notice ends: the notice takes
 * the first row, and the panel the other.
 */
export function CommGraphBody(props: Omit<ComponentProps<"div">, "className">) {
  return (
    <div
      {...props}
      className="relative grid h-full min-h-0 w-full min-w-0 grid-cols-[minmax(0,1fr)_auto] grid-rows-[auto_minmax(0,1fr)] [container:comm-graph-tile/inline-size]"
    />
  );
}
