import {
  useEffect,
  useImperativeHandle,
  useState,
  type ReactNode,
  type Ref,
} from "react";
import { isChromiumBrowser } from "@/lib/chromium-browser";
import { GitListScrollerContext } from "./git-list-scroller-context";

/**
 * The panel's scroller. In Chromium its long lists draw only the rows near the
 * screen. Elsewhere every row is drawn: WebKit does not reliably keep the view
 * in place when rows arrive above such a list, and Firefox is untested.
 */
export function GitListScroller(props: {
  readonly scrollerRef: Ref<HTMLDivElement | null> | undefined;
  readonly testId: string;
  readonly children: ReactNode;
}): ReactNode {
  const [drawsNearRowsOnly] = useState(isChromiumBrowser);
  const [scroller, setScroller] = useState<HTMLDivElement | null>(null);
  const [content, setContent] = useState<HTMLDivElement | null>(null);
  useImperativeHandle<HTMLDivElement | null, HTMLDivElement | null>(
    props.scrollerRef,
    () => scroller,
    [scroller],
  );
  // When rows are added above the screen, Chromium keeps what is in view in
  // place by holding on to one element of it. After a jump longer than the rows
  // drawn beyond the screen it picks before the new rows exist, and holds a box
  // that never moves. A scroll that goes nowhere makes it pick again. WebKit
  // would cut a wheel's own scrolling short on such a write.
  useEffect(() => {
    if (!drawsNearRowsOnly || scroller === null) return;
    let nudgedAt: number | null = null;
    const pickAgain = (): void => {
      const top = scroller.scrollTop;
      const ownScrollEnd = top === nudgedAt;
      nudgedAt = null;
      if (ownScrollEnd) return;
      nudgedAt = top;
      scroller.scrollTo({ top: top > 0 ? top - 1 : top + 1 });
      scroller.scrollTo({ top });
    };
    // Never during a scroll: a write then would stop a fling.
    scroller.addEventListener("scrollend", pickAgain);
    return () => scroller.removeEventListener("scrollend", pickAgain);
  }, [drawsNearRowsOnly, scroller]);
  return (
    <div
      ref={setScroller}
      className="flex min-h-0 flex-1 flex-col overflow-y-auto pb-1"
      data-testid={props.testId}
    >
      {drawsNearRowsOnly ? (
        <div ref={setContent} className="flex flex-none flex-col">
          <GitListScrollerContext value={{ scroller, content }}>
            {props.children}
          </GitListScrollerContext>
        </div>
      ) : (
        props.children
      )}
    </div>
  );
}
