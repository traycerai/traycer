import { Component, createRef, type ReactNode } from "react";
import type {
  BeforeNowSide,
  BeforeNowState,
} from "@/components/migration-lesson/before-now-state";
import {
  ListPlaceContext,
  placesOfRows,
  startOf,
  wayOfTopRow,
  type ListPlace,
} from "@/components/migration-lesson/list-place";

interface Shown {
  readonly side: BeforeNowSide;
  readonly view: Pick<BeforeNowState, "lit" | "sought">;
  readonly children: ReactNode;
}

/**
 * Holds the place of the list, so a lesson that opens later starts at its top.
 * On a phone, whose window scrolls as a whole, each `side` has its own: the first
 * row under the tabs stays there as the wait changes and turns into the lesson,
 * and a side comes back where it was left. A press that shows its chat on the
 * other side goes first, and so does a chat that was just changed.
 *
 * A class because `getSnapshotBeforeUpdate` is the one place React reads the DOM
 * before a commit changes it. What the last scroll said is old on a turned phone.
 */
export class WindowPlaces extends Component<Shown, unknown, number> {
  private readonly wide = createRef<ListPlace>();
  private readonly mark = createRef<HTMLSpanElement>();
  private readonly sides = new Map<BeforeNowSide, Omit<ListPlace, "list">>();

  override getSnapshotBeforeUpdate({ side }: Shown): number {
    const phone = phoneAround(this.mark.current);
    if (phone === null) return 0;
    const { scroller, tabs, bar } = phone;
    const view = scroller.scrollTop;
    const rows = placesOfRows(scroller);
    const top = Math.max(view, startOf(tabs, scroller)) + bar.offsetHeight;
    // At the start of the window its title is in sight, and stays. Grey shapes
    // have no place: the last one with names stays.
    const kept = view === 0 ? new Map() : rows;
    if (rows.size > 0) this.sides.set(side, { view, top, rows: kept });
    return view;
  }

  override componentDidUpdate(prev: Shown, _: unknown, view: number): void {
    const { side, view: shown } = this.props;
    const { lit, sought } = shown;
    const showsRow =
      (lit !== null && lit !== prev.view.lit && lit.from !== side) ||
      (sought !== null && sought !== prev.view.sought);
    const phone = phoneAround(this.mark.current);
    // The other form starts at its beginning, each time.
    if (phone === null) this.sides.clear();
    else this.wide.current = null;
    if (showsRow || phone === null) return;
    const { scroller, tabs } = phone;
    const rows = placesOfRows(scroller);
    if (rows.size === 0) return;
    const last = this.sides.get(side);
    const place = last === undefined ? 0 : last.view + wayOfTopRow(last, rows);
    // Tabs that are at the top stay there.
    const next = Math.max(place, Math.min(view, startOf(tabs, scroller)));
    // Untouched where nothing moved: a write ends a scroll that is under way.
    if (next !== scroller.scrollTop) scroller.scrollTop = next;
  }

  override render(): ReactNode {
    return (
      <ListPlaceContext value={this.wide}>
        {this.props.children}
        <span ref={this.mark} hidden />
      </ListPlaceContext>
    );
  }
}

/** The window around `mark` with its tabs, `null` for a wide one without. */
function phoneAround(mark: HTMLElement | null) {
  const scroller = mark?.closest<HTMLElement>('[data-slot="dialog-content"]');
  const tabs = scroller?.querySelector<HTMLElement>('[data-slot="tabs"]');
  const bar = tabs?.querySelector<HTMLElement>("[data-tabs-bar]");
  return scroller && tabs && bar ? { scroller, tabs, bar } : null;
}
