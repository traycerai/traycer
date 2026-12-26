import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
} from "react";
import { useDroppable } from "@dnd-kit/core";
import { useEpicDndStore } from "@/components/epic-canvas/dnd/dnd-store";
import {
  revealMemberAlongAxis,
  type StripAxis,
} from "@/components/epic-canvas/dnd/strip-axis";
import { watchAfterLayout } from "@/lib/dom/after-layout";
import { runHeaderStripCommitHandoff } from "./header-strip-commit-handoff";
import { readTranslate } from "./header-strip-geometry";
import {
  HEADER_TAB_SLOT_DND_TYPE,
  HEADER_TAB_TRAILING_SLOT_DROP_ID,
  type HeaderTabSlotDropData,
} from "./header-tab-dnd";

/**
 * The DOM mechanics every tab strip's scroller shares, along the strip's own
 * axis: the commit re-base over every strip item, keeping the active member
 * in view (L-146), and the trailing drop slot. Returns the callback ref for
 * the scrolling element; `extraRef` also receives it.
 */
export function useStripScroller(input: {
  readonly axis: StripAxis;
  readonly activeItemId: string | null;
  readonly itemCount: number;
  readonly extraRef: ((node: HTMLDivElement | null) => void) | null;
}): (node: HTMLDivElement | null) => void {
  const { axis, activeItemId, itemCount, extraRef } = input;
  // Parent layout effects run AFTER every child's, so by here every strip item
  // has registered and published its current target. Driving the re-base from
  // this one boundary is what makes it reach EVERY item whose baseline moved -
  // an earlier per-item version reached only the items React happened to
  // re-render, which is one tab per commit.
  useLayoutEffect(() => {
    runHeaderStripCommitHandoff(axis);
  });
  const scrollerRef = useRef<HTMLDivElement | null>(null);
  // The strip may not cut the tab that holds the selection in half.
  //
  // The scroller overflows along the strip's axis, and nothing scrolled a tab
  // into view - so with enough tabs open the layout editor's own tab was
  // appended past the edge and CLIPPED there. That single clip produced all
  // three things the owner's third live pass reported as one broken tab: the
  // label read "Sample" because the glyphs past the edge were gone, the amber
  // outline covered only part of the silhouette, and the mark inside it ended
  // on a razor edge. None of them was a paint bug; the tab was simply half
  // off-screen.
  //
  // That fix was scoped to the session tab's marker, which left the general
  // case - any tab that becomes active while clipped - exactly as broken, and
  // worst where there is no pointer to say where the tab went: a keyboard walk
  // through the strip, a leader chord, a palette jump, a tab activated by a
  // close. The reveal is the selection's, not the editing indicator's (L-146).
  //
  // Instant, never smooth: activation is frequent and often held down on a
  // keyboard, and an animated strip under a repeating chord is a strip that is
  // permanently mid-flight and never at the tab the user is on.
  const revealActiveMember = useCallback((): void => {
    const scroller = scrollerRef.current;
    if (scroller !== null) revealSelectedMember(scroller, axis);
  }, [axis]);
  // On the activation CHANGE, and in the same paint as the newly active tab.
  // Deliberately NOT on every render: the strip is a scroller the user also
  // drives by hand, and a per-commit reveal would haul their position back on
  // every unrelated re-render. The item count rides along because opening or
  // closing a tab moves the active one without changing which tab it is.
  //
  // A plain switch in a vertical strip is revealed once the page is laid out:
  // the same commit builds the arriving tile, and asking the strip's sizes
  // there would lay that page out half built. Every other reveal runs here:
  // focus recovery after a close reads the revealed strip, and so does a
  // horizontal strip's selection travel.
  const drawnCount = useRef<number | null>(null);
  const pending = useRef<PendingReveal | null>(null);
  useLayoutEffect(() => {
    const switched = drawnCount.current === itemCount;
    drawnCount.current = itemCount;
    // A second switch before the frame: the first one's row is revealed first,
    // so the strip ends where revealing each in turn leaves it.
    pending.current?.now();
    pending.current = null;
    const scroller = scrollerRef.current;
    if (scroller === null) return;
    if (axis.id === "x" || !switched) {
      revealActiveMember();
      return;
    }
    pending.current = revealAfterLayout(scroller, axis);
  }, [activeItemId, itemCount, axis, revealActiveMember]);
  useEffect(
    () => () => {
      pending.current?.cancel();
    },
    [],
  );
  // The other way a whole tab becomes a clipped one, with no activation to key
  // on: the strip shrinks under it - a window resize, a panel opening beside
  // it, a collapse. Writing the scroll offset changes no box, so this cannot
  // re-enter.
  useEffect(() => {
    const scroller = scrollerRef.current;
    if (scroller === null) return;
    const observer = new ResizeObserver(() => {
      revealActiveMember();
    });
    observer.observe(scroller);
    return () => {
      observer.disconnect();
    };
  }, [revealActiveMember]);
  // Trailing slot: the strip's empty space after the last item accepts drops
  // at index `itemCount` (both reorder and tear-off).
  const trailingSlotData = useMemo<HeaderTabSlotDropData>(
    () => ({
      kind: HEADER_TAB_SLOT_DND_TYPE,
      index: itemCount,
      isTrailing: true,
    }),
    [itemCount],
  );
  const { setNodeRef: trailingSlotRef } = useDroppable({
    id: HEADER_TAB_TRAILING_SLOT_DROP_ID,
    data: trailingSlotData,
  });
  // One stable callback ref for all three owners: a fresh callback ref on
  // every render detaches and re-attaches the node on every owner every
  // commit - which for dnd-kit means the drop slot is momentarily
  // unregistered mid-drag.
  return useCallback(
    (node: HTMLDivElement | null): void => {
      trailingSlotRef(node);
      scrollerRef.current = node;
      if (extraRef !== null) extraRef(node);
    },
    [trailingSlotRef, extraRef],
  );
}

/**
 * The strip member that holds the selection as the strip PAINTED it - no
 * second reading of `activeItemId` that could disagree with the tab that drew
 * itself active. Exactly one node inside the scroller carries it: a split
 * group's halves are selected only while the group itself holds the
 * selection, and Home is drawn outside the scroller. A member is a child of
 * the scroller, or of a section the strip draws a run of members in
 * (`data-strip-section`), so a tall section never stands in for the row
 * selected in it. `null` mid-drag: the
 * strip's geometry then belongs to dnd-kit, whose members carry displacement
 * transforms and whose drag model reads the scroll offset as its content
 * origin, so a drag is not a moment to reveal anything.
 */
export function selectedStripMember(scroller: HTMLElement): HTMLElement | null {
  if (useEpicDndStore.getState().activeHeaderTab !== null) return null;
  const selected = scroller.querySelector<HTMLElement>(
    '[aria-selected="true"]',
  );
  // The strip MEMBER, not the selected node: inside a split group the
  // selected node is one half of the member. Walking to the scroller's own
  // child, or a section's, is what gets the element whose box is the whole
  // item.
  let member: HTMLElement | null = selected;
  while (member !== null && !holdsMembers(member.parentElement, scroller)) {
    member = member.parentElement;
  }
  return member;
}

function holdsMembers(
  parent: HTMLElement | null,
  scroller: HTMLElement,
): boolean {
  return parent === scroller || parent?.dataset.stripSection !== undefined;
}

/**
 * Scroll the strip the least amount that brings the selected member into view.
 * Exported for the strip's slot animations, which move the selection after
 * the activation reveal has already run: a slot opening beside it, or the
 * selected slot itself growing from nothing.
 */
export function revealSelectedMember(
  scroller: HTMLElement,
  axis: StripAxis,
): void {
  const member = selectedStripMember(scroller);
  if (member !== null) revealMember(scroller, member, axis);
}

/** A reveal waiting for the page to be laid out. */
interface PendingReveal {
  /** Runs it at once, if it has not run. */
  readonly now: () => void;
  readonly cancel: () => void;
}

/**
 * Reveals the member selected now once the page is laid out, before it is
 * painted. Which member that is takes no layout to tell.
 */
function revealAfterLayout(
  scroller: HTMLElement,
  axis: StripAxis,
): PendingReveal | null {
  const member = selectedStripMember(scroller);
  if (member === null) return null;
  let done = false;
  const now = (): void => {
    if (done) return;
    done = true;
    watch.stop();
    // A header drag can take ownership of the scroll offset while we wait.
    if (useEpicDndStore.getState().activeHeaderTab !== null) return;
    if (member.isConnected) revealMember(scroller, member, axis);
  };
  const watch = watchAfterLayout([scroller], () => {
    // Writing the scroll offset changes no box, so it can be written here.
    now();
    return null;
  });
  return {
    now,
    cancel: () => {
      done = true;
      watch.stop();
    },
  };
}

function revealMember(
  scroller: HTMLElement,
  member: HTMLElement,
  axis: StripAxis,
): void {
  // When vertical sections manage independent scrollports (stacked panel mode),
  // reveal inside the active member's own section scroll host rather than the
  // non-scrolling outer stack container.
  const scrollHost =
    axis.id === "y"
      ? (member.closest<HTMLElement>("[data-strip-section-scroll]") ?? scroller)
      : scroller;
  // Each activation can change the scroll position inherited by the next,
  // even when both happen before paint. Keep that ordering, but skip the
  // transform and both rectangles when the strip has no room to scroll.
  const horizontal = axis.id === "x";
  const extent = horizontal ? scrollHost.clientWidth : scrollHost.clientHeight;
  if (
    extent > 0 &&
    (horizontal ? scrollHost.scrollWidth : scrollHost.scrollHeight) <= extent
  )
    return;
  revealMemberAlongAxis(scrollHost, member, axis, readTranslate(member, axis));
}
