import type { MouseEvent, ReactNode } from "react";
import { TreeChevron, TreeChevronSpacer } from "@/components/ui/tree-chevron";
import { useChatTreeSurface } from "@/components/epic-canvas/sidebar/chat-tree-surface";

export interface NodeChevronProps {
  readonly hasChildren: boolean;
  readonly expanded: boolean;
  readonly onToggle: (event: MouseEvent<HTMLSpanElement>) => void;
}

/**
 * The expand/collapse control of one tree row, shared by the local chat row
 * and the cloud chat row so a nested subagent looks and toggles the same
 * whichever list its parent arrived from.
 *
 * A childless row draws the spacer, which keeps its icon in the same column
 * as its siblings' chevrons.
 */
export function NodeChevron(props: NodeChevronProps): ReactNode {
  const { hasChildren, expanded, onToggle } = props;
  const surface = useChatTreeSurface();
  if (!hasChildren) return <TreeChevronSpacer />;
  if (surface === null) {
    return <TreeChevron expanded={expanded} onToggle={onToggle} />;
  }
  return <FingerChevron expanded={expanded} onToggle={onToggle} />;
}

/**
 * A chevron for a surface a finger uses (the phone's tab switcher and task
 * drawer), shared by both trees.
 *
 * Desktop's chevron is an 11.25px glyph INSIDE the row button, which is fine
 * for a cursor and not for a thumb: a near-miss lands on the row instead, and
 * on a surface that closes itself on activation that miss dismisses the sheet
 * rather than merely doing nothing. So the hit box grows and the glyph does
 * not - an absolutely-positioned pseudo takes no space in flow, so the column
 * stays desktop's exact width and the density ruling is untouched. `onToggle`
 * moves to this wrapper so one handler owns the whole enlarged box; it
 * already stops propagation, which is what keeps the row from opening.
 */
export function FingerChevron(props: {
  readonly expanded: boolean;
  readonly onToggle: (event: MouseEvent<HTMLSpanElement>) => void;
}): ReactNode {
  return (
    <span
      // Same `aria-hidden` the glyph inside already carries: this wrapper adds
      // hit area and nothing else, so exposing a second nameless control would
      // be noise rather than access.
      //
      // It does NOT claim keyboard reachability. Expansion in this tree is
      // pointer-only on BOTH form factors - desktop binds no ArrowRight/Left
      // and neither does the row button - so a keyboard-only user cannot open
      // a collapsed branch here. That gap is desktop's and predates this
      // mount.
      aria-hidden="true"
      data-testid="tree-finger-chevron"
      onClick={props.onToggle}
      // To 1px short of the row's edges above and below (rows can sit at
      // fractional positions), 12px into the indent on the left, and only
      // across the 6px gap on the right: past it the box would take taps on
      // the row's icon, which open the row.
      className="relative inline-flex cursor-pointer before:absolute before:inset-y-[calc(-0.5rem_+_1px)] before:-left-3 before:-right-1.5 before:content-['']"
    >
      <TreeChevron expanded={props.expanded} onToggle={undefined} />
    </span>
  );
}
