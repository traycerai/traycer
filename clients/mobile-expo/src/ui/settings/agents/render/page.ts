import {
  createContext,
  useContext,
  useEffect,
  useLayoutEffect,
  useRef,
  type ReactNode,
} from "react";
import type { Entry } from "./collect";

export interface HeaderAction {
  readonly entry: Entry;
  readonly press: () => void;
}

/** The navigation bar over a page, which the page's own parts fill in. */
export interface PageBar {
  /** Each answers how to take it away again. */
  readonly setActions: (actions: readonly HeaderAction[]) => () => void;
  readonly setTitle: (title: string) => () => void;
  /** What the system's back button and swipe do, while a page is in a part. */
  readonly setBack: (back: () => void) => () => void;
  /** Drawn under the page, where it stays while the page scrolls. */
  readonly setFooter: (footer: ReactNode) => () => void;
}

export const PageBarContext = createContext<PageBar | null>(null);

export const usePageBar = (): PageBar | null => useContext(PageBarContext);

/** Names the bar after the part of the page that is open. */
export function usePageTitle(title: string | null): void {
  const bar = usePageBar();
  useLayoutEffect(
    () => (title === null ? undefined : bar?.setTitle(title)),
    [bar, title],
  );
}

/** Whether the bar's back button does `back`, so the page need not draw it. */
export function usePageBack(back: (() => void) | null): boolean {
  const bar = usePageBar();
  const latest = useRef(back);
  useEffect(() => {
    latest.current = back;
  });
  const wanted = back !== null;
  useLayoutEffect(
    () => (wanted ? bar?.setBack(() => latest.current?.()) : undefined),
    [bar, wanted],
  );
  return wanted && bar !== null;
}

/** Set around a page's own way back to its list; hides it once the bar has it. */
export const BackSlotContext = createContext<((taken: boolean) => void) | null>(
  null,
);

/** Hands a page's own back button to the bar. */
export function useBackButton(isBack: boolean, press: () => void): void {
  const slot = useContext(BackSlotContext);
  const taken = usePageBack(isBack && slot !== null ? press : null);
  useLayoutEffect(() => {
    if (!taken) return undefined;
    slot?.(true);
    return () => slot?.(false);
  }, [taken, slot]);
}
