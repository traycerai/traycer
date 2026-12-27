import { useLayoutEffect, useRef, type ReactNode } from "react";
import type { BeforeNowSide } from "@/components/migration-lesson/before-now-state";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";

interface Tab {
  readonly title: string;
  /** "9 chats", `null` while they cannot be counted. */
  readonly count: string | null;
  readonly rows: ReactNode;
}

interface Chosen {
  readonly side: BeforeNowSide;
  readonly onSideChange: (side: BeforeNowSide) => void;
}

/**
 * The two sides on a phone, one at a time. The window around scrolls as a
 * whole, and the tabs stay at its top.
 */
export function BeforeNowTabs(
  props: Chosen & {
    readonly before: Tab;
    readonly now: Tab;
    /** The line under the tabs while Now is shown. */
    readonly nowSlot: ReactNode;
  },
): ReactNode {
  const { side, before, now } = props;
  return (
    <Tabs
      value={side}
      onValueChange={(value) => {
        props.onSideChange(value === "before" ? "before" : "now");
      }}
      className="grow gap-0"
    >
      <Bar side={side} before={before} now={now} nowSlot={props.nowSlot} />
      <Rows side="before" shown={side} tab={before} />
      <Rows side="now" shown={side} tab={now} />
    </Tabs>
  );
}

function Bar(props: {
  readonly side: BeforeNowSide;
  readonly before: Tab;
  readonly now: Tab;
  readonly nowSlot: ReactNode;
}): ReactNode {
  const { side } = props;
  const bar = useRef<HTMLDivElement>(null);
  const places = useRef<Record<BeforeNowSide, number>>({ before: 0, now: 0 });
  // Each side comes back where it was left. The bar stands before the rows, so
  // this runs before a chat that is lit from the other side scrolls into sight.
  useLayoutEffect(() => {
    const tabs = bar.current?.parentElement;
    const scroller = tabs?.closest('[data-slot="dialog-content"]');
    if (!tabs || !scroller) return;
    const top =
      scroller.scrollTop +
      tabs.getBoundingClientRect().top -
      scroller.getBoundingClientRect().top;
    // Tabs that are at the top stay there.
    scroller.scrollTop = Math.max(
      places.current[side],
      Math.min(scroller.scrollTop, top),
    );
    const keep = (): void => {
      places.current[side] = scroller.scrollTop;
    };
    scroller.addEventListener("scroll", keep, { passive: true });
    return () => {
      scroller.removeEventListener("scroll", keep);
    };
  }, [side]);
  return (
    <div
      ref={bar}
      className="sticky top-0 z-10 border-b border-border/60 bg-popover px-3 pt-1 pb-2 @2xl:px-5"
    >
      <TabsList className="w-full group-data-[orientation=horizontal]/tabs:h-10">
        <Trigger side="before" tab={props.before} />
        <Trigger side="now" tab={props.now} />
      </TabsList>
      <div
        hidden={side !== "now"}
        className="px-2 pt-2.5 text-muted-foreground empty:hidden @2xl:px-0"
      >
        {props.nowSlot}
      </div>
    </div>
  );
}

function Trigger(props: {
  readonly side: BeforeNowSide;
  readonly tab: Tab;
}): ReactNode {
  const { title, count } = props.tab;
  return (
    <TabsTrigger value={props.side} className="min-w-0">
      {title}
      {count === null ? null : (
        <span className="truncate font-normal text-muted-foreground">
          {count}
        </span>
      )}
    </TabsTrigger>
  );
}

/** Both stay, so that what is open and lit in them does. */
function Rows(props: {
  readonly side: BeforeNowSide;
  readonly shown: BeforeNowSide;
  readonly tab: Tab;
}): ReactNode {
  return (
    <TabsContent
      value={props.side}
      forceMount
      hidden={props.shown !== props.side}
      className="grow basis-auto"
    >
      {props.tab.rows}
    </TabsContent>
  );
}
