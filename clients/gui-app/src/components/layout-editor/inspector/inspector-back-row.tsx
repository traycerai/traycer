import { useEffect, useRef, type ReactNode } from "react";
import { ChevronRight } from "lucide-react";

interface InspectorBackRowProps {
  /** The parent level's name, "All settings" for a section. */
  readonly label: string;
  readonly onBack: () => void;
}

/**
 * The way back out of every level below the index (L-89): `.backrow` in the
 * prototype, drawn above whatever the level renders.
 *
 * Share the back button so each level has a way out. Focus it on mount
 * because selecting a region unmounts the focused index row and would
 * otherwise send the next key press to the document body.
 */
export function InspectorBackRow(props: InspectorBackRowProps): ReactNode {
  const ref = useRef<HTMLButtonElement | null>(null);

  useEffect(() => {
    // `preventScroll`: the row is already at the top of the level it belongs
    // to, and a scroll container that jumps as a level opens reads as the
    // panel moving under the pointer.
    ref.current?.focus({ preventScroll: true });
  }, []);

  return (
    <button
      ref={ref}
      type="button"
      data-layout-inspector-back
      className="flex w-full items-center gap-1.5 border-b border-border px-3.5 py-2.5 text-left text-ui-sm text-muted-foreground transition-colors duration-120 hover:text-foreground focus-visible:text-foreground focus-visible:outline-none"
      onClick={props.onBack}
    >
      <ChevronRight aria-hidden className="size-3.5 rotate-180" />
      <span className="min-w-0 truncate">{props.label}</span>
    </button>
  );
}
