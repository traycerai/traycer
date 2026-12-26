import { createContext } from "react";

export interface GitListScrollerValue {
  /** The element that scrolls the panel; `null` until it is attached. */
  readonly scroller: HTMLDivElement | null;
  /** Everything inside it, whose height changes when a list moves. */
  readonly content: HTMLDivElement | null;
}

/**
 * The scroller the panel's stacked file lists share. `null` outside one, where
 * a list draws all of its rows.
 */
export const GitListScrollerContext =
  createContext<GitListScrollerValue | null>(null);
