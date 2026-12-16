import { cn } from "@/lib/utils";
import { TREE_GUIDE_CLASS, treeGuideLeft } from "./epic-sidebar-tree-shared";

/**
 * A single vertical indent-guide rail spanning a `<ul role="group">`.
 *
 * One rail is rendered per group, aligned to the chevron column of the group's
 * parent (`parentDepth`). Because groups nest, each ancestor group contributes
 * its own rail, so a deeply nested row sits to the right of a continuous stack
 * of ancestor rails - giving an unambiguous read of what is nested under what.
 *
 * The host `<ul>` must be `relative` for the rail to position against it.
 */
export function TreeGroupGuide({ parentDepth }: { parentDepth: number }) {
  return (
    <span
      aria-hidden
      className={cn(TREE_GUIDE_CLASS, "inset-y-0")}
      style={{ left: `${treeGuideLeft(parentDepth)}px` }}
    />
  );
}

/**
 * The same rails for a tree drawn as a flat run of rows (a windowed tree,
 * where a parent and its children are siblings and there is no group element
 * to span): each row draws one rail per level above it, across its own full
 * height, so consecutive rows join into the rails `TreeGroupGuide` draws.
 *
 * The host row must be `relative` and include the gap below it.
 */
export function TreeRowGuides({ depth }: { readonly depth: number }) {
  return (
    <>
      {Array.from({ length: depth }, (_unused, level) => (
        <span
          key={level}
          aria-hidden
          className={cn(TREE_GUIDE_CLASS, "inset-y-0")}
          style={{ left: `${treeGuideLeft(level)}px` }}
        />
      ))}
    </>
  );
}
