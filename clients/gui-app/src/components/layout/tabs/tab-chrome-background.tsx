import { useState, type CSSProperties } from "react";
import { usePublishSheetJoin } from "./sheet-join-context";
import { cn } from "@/lib/utils";
import type { SheetJoinPane } from "./side-strip/side-tab-join";
import { TAB_BOX_CLASS } from "./tab-chrome-tokens";
import { useWhollyInTabStrip } from "./use-wholly-in-tab-strip";

/**
 * From md up, a joined tab takes its pane's fill and opens at the bottom.
 * The column's bridge connects it to the sheet in index.css.
 * Joined, the whole outline - the box's sides and top, then the bridge's sides
 * and its two feet - is drawn in `borderColor` (`--join-outline`), so a
 * coloured tab traces its full silhouette in its colour exactly as an
 * uncoloured one does in the sheets' border. Unjoined - the layout editor's
 * session tab, or below md - it is the self-contained box in the sheets' own
 * material.
 */
export function TabChromeBackground(props: {
  readonly fill: string;
  readonly borderColor: string;
  readonly joined: SheetJoinPane | null;
  readonly className: string | undefined;
}) {
  const [node, setNode] = useState<HTMLSpanElement | null>(null);
  const inStrip = useWhollyInTabStrip(node, props.joined !== null);
  const pane = inStrip ? props.joined : null;
  usePublishSheetJoin(pane, props.borderColor);
  return (
    <span
      ref={setNode}
      aria-hidden
      data-testid="tab-chrome-box"
      {...(pane === null
        ? {}
        : { "data-sheet-joined": "top", "data-join-pane": pane })}
      className={cn(
        TAB_BOX_CLASS,
        "border border-(--swatch-border) bg-(--swatch)",
        props.className,
      )}
      style={
        {
          "--swatch": props.fill,
          "--swatch-border": props.borderColor,
          "--join-outline": props.borderColor,
        } as CSSProperties
      }
    />
  );
}

/**
 * Without a box, a coloured tab shows an edge-to-edge line along the bottom,
 * whether alone or part of a split.
 *
 * It lies on the sheets' top border, 3px under the tab's frame (the frame
 * sits 2px up in the 40px header, and the border is 1px), which is where the
 * joined active tab's outline turns out into its feet. Along the frame's own
 * bottom it floated 3px over the feet, so neighbouring lines broke at the
 * active tab. The strip's scroller reaches down that far so as not to clip it.
 */
export function TabColorEdgeLine(props: { readonly color: string }) {
  return (
    <span
      aria-hidden
      data-testid="tab-color-edge-line"
      className="pointer-events-none absolute inset-x-0 -bottom-0.75 h-[1.5px] bg-(--swatch)"
      style={{ "--swatch": props.color } as CSSProperties}
    />
  );
}
