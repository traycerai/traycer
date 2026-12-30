import { Component, createRef, type ReactNode } from "react";
import type { BeforeNowState } from "@/components/migration-lesson/before-now-state";

interface Pressed {
  /** The pressed chat, `null` while none of its rows has to stay. */
  readonly lit: BeforeNowState["lit"];
}

/**
 * Keeps a pressed row in its place, only where Before is folded: there a press on a
 * chat of a second bot opens the old group, and so the first bot above that row.
 *
 * It stands before the rows, so it is done before the list goes to the chat's other
 * row. A class because `getSnapshotBeforeUpdate` is the one place React reads the
 * DOM before a commit changes it.
 */
export class PressedRowStays extends Component<
  Pressed,
  unknown,
  number | null
> {
  private readonly mark = createRef<HTMLSpanElement>();

  override getSnapshotBeforeUpdate(prev: Pressed): number | null {
    if (this.props.lit === prev.lit) return null;
    return this.row()?.getBoundingClientRect().top ?? null;
  }

  override componentDidUpdate(
    _: Pressed,
    __: unknown,
    top: number | null,
  ): void {
    const row = this.row();
    if (row === null || top === null) return;
    let way = row.getBoundingClientRect().top - top;
    // The list stops at its ends: what is around it goes the rest.
    for (
      let around = row.parentElement;
      around !== null && Math.abs(way) >= 1;
      around = around.parentElement
    ) {
      const from = around.scrollTop;
      around.scrollTop += way;
      way -= around.scrollTop - from;
    }
  }

  private row(): Element | null {
    const { lit } = this.props;
    if (lit === null) return null;
    const side = lit.from === "now" ? "data-now-row" : "data-old-row";
    return (
      this.mark.current?.parentElement?.querySelector(
        `[${side}="${CSS.escape(lit.chatId)}"]`,
      ) ?? null
    );
  }

  override render(): ReactNode {
    return <span ref={this.mark} hidden />;
  }
}
