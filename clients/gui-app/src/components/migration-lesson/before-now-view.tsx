import {
  Fragment,
  useCallback,
  useId,
  useRef,
  type ComponentType,
  type ReactNode,
  type RefObject,
} from "react";
import { ChevronRight, MessageSquare } from "lucide-react";
import { EXAMPLE_BOT_LOOK } from "@/components/migration-lesson/before-now-example";
import {
  countChats,
  countsByKind,
  firstCounted,
  nowCounts,
  type BeforeNowChat,
  type BeforeNowPair,
  type BeforeNowRow,
  type NowGroup,
} from "@/components/migration-lesson/before-now-pairs";
import {
  countOld,
  foldsBefore,
  oldChatsInside,
  isListOfMany,
  shownRows,
  withAllShown,
  withLit,
  withToggled,
  type BeforeNowSide,
  type BeforeNowState,
  type ShownRows,
} from "@/components/migration-lesson/before-now-state";
import { BeforeNowTabs } from "@/components/migration-lesson/before-now-tabs";
import { TruncatedTextWithTooltip } from "@/components/settings/truncated-text-with-tooltip";
import { BotMascot } from "@/components/task-bots/bot-mascot";
import { ThreadMark } from "@/components/task-bots/thread-mark";
import { WorkerMark } from "@/components/task-bots/worker-mark";
import {
  useListPlace,
  type DrawnWait,
} from "@/components/migration-lesson/list-place";
import { useIsMobileViewport } from "@/hooks/ui/use-mobile-viewport";
import {
  LongList,
  RowsInSight,
  SkipList,
  type ListRow,
} from "@/components/migration-lesson/rows-in-sight";
import { countOf } from "@/lib/task-bots/bot-rules-copy";
import { cn } from "@/lib/utils";

/** What lets a chat under Now be pulled, and what shows while one is. */
export interface NowPull {
  /** Stands in the row of a chat that can be pulled. */
  readonly grip: (chat: BeforeNowChat) => ReactNode;
  /** The chat that is being pulled, and after it all that goes with it. */
  readonly pulled: readonly string[];
  /** What lies over the heading of Now. */
  readonly overHeading: ReactNode;
}

const LINE = "pointer-events-none absolute border-foreground/18";
// Half of the window, not of the list: a scrollbar takes its width from the
// right half alone, so the middle line stays straight.
const PAIR =
  "grid grid-cols-[50cqw_minmax(0,1fr)] border-border/60 not-first:border-t";
const HALF = "min-w-0 px-1 py-1.5 @2xl:px-3";
const PHONE_PAIR = cn(HALF, "border-border/60 not-first:border-t");
const ROW =
  "relative flex min-w-0 items-center gap-2 rounded-md pr-2 text-left outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring";
const POINTED_ROW = "hover:bg-foreground/5";
const LIT_ROW = "bg-info/14 hover:bg-info/14";
const TOP_ROW = "min-h-9";
const LOWER_ROW = "min-h-7";
// As high as a finger needs. Scrolled into sight it is clear of the tabs above
// and the buttons below.
const PHONE_ROW = "min-h-10 scroll-mt-24 scroll-mb-32";
/** What each of them gives, in rem. */
const HEIGHTS = { [TOP_ROW]: 2.25, [LOWER_ROW]: 1.75, [PHONE_ROW]: 2.5 };
const WORKERS_ROW = "pl-10.5 text-muted-foreground";
const PULLING = "cursor-grabbing";
/** The list still scrolls, and no row is pointed at. */
const ROWS_WHILE_PULLING = "*:pointer-events-none";
const GREY_ROW = "flex min-w-0 items-center gap-2 pr-2";

const NONE_ARCHIVED = { before: 0, now: 0 };

type NowTitle = "After" | "Now";

/** A chat's row on a phone, for what the caller puts at its end. */
export interface PhoneRow {
  /** Where the chat's name starts, for what is said under it. */
  readonly nameStart: string;
  /** What a tap on the row opens, `null` where it only lights the row. */
  readonly opens: RefObject<PhoneTap | null>;
}

/** `opener` is what was tapped: the focus comes back to it. */
export type PhoneTap = (opener: HTMLElement) => void;

type NowRowEnd = ComponentType<{
  readonly chatId: string;
  readonly phone: PhoneRow | null;
  readonly onSay: (() => void) | null;
}>;

/** Which side a phone shows, where there is room for one. */
export interface ShownSide {
  readonly side: BeforeNowSide;
  readonly onSideChange: (side: BeforeNowSide) => void;
}

interface Archived {
  readonly before: number;
  readonly now: number;
}

/**
 * A task's chats as they stood before on the left, and as bots with their
 * threads and workers on the right. On a phone the two are tabs. It draws the
 * pairs it is given. Only a face with an icon of a sheet reads something:
 * `BotMascot` loads that sheet.
 */
export function BeforeNowView(props: {
  readonly shown: ShownSide;
  readonly pairs: readonly BeforeNowPair[];
  /** What a search left of them, `null` without one. */
  readonly found: readonly BeforeNowPair[] | null;
  readonly state: BeforeNowState;
  readonly onStateChange: (state: BeforeNowState) => void;
  /** What stands at the end of the heading of Now. */
  readonly nowSlot: ReactNode;
  /** Whether every chat is there, so that they can be counted. */
  readonly showsNumbers: boolean;
  /** How many archived chats each side leaves out. */
  readonly archived: Archived | null;
  /** What stands under the name of a chat not known yet, on the right. */
  readonly notKnownLine: ((chat: BeforeNowChat) => ReactNode) | null;
  /** What stands at the end of a chat's row, on the right. */
  readonly nowRowEnd: NowRowEnd | null;
  /** `null` where no chat can be pulled. */
  readonly pull: NowPull | null;
}): ReactNode {
  const { pairs, found, shown, showsNumbers } = props;
  const isPhone = useIsMobileViewport();
  const groups = pairs.flatMap((pair) => pair.now);
  const list: List = {
    ...listActions(pairs, props.state, props.onStateChange),
    notKnownLine: props.notKnownLine,
    nowRowEnd: props.nowRowEnd,
    onSay: () => {
      shown.onSideChange("now");
    },
    pull: props.pull,
    showsNumbers,
    foldsBefore: foldsBefore(pairs),
    isSearched: found !== null,
    isPhone,
    showOtherRow: scrollIntoSight,
    keptSide: isPhone ? shown.side : "before",
  };
  if (isPhone)
    return (
      <PhoneSides
        spoken={changeOf(groups, props.state)}
        shown={shown}
        pairs={pairs}
        found={found}
        nowTitle="Now"
        nowSlot={props.nowSlot}
        showsNumbers={showsNumbers}
        archived={props.archived}
        list={list}
      />
    );
  return (
    <BeforeNowHalves
      spoken={changeOf(groups, props.state)}
      beforeCount={showsNumbers ? beforeCounts(pairs) : null}
      nowTitle="Now"
      nowCount={showsNumbers ? nowCounts(pairs) : null}
      nowSlot={props.nowSlot}
      pull={props.pull}
      wait={null}
      pairs={rowsOfPairs(found ?? pairs, "Now", list)}
    >
      {found?.length === 0 ? <NoneFound /> : null}
      {showsNumbers && found === null ? (
        <ArchivedPair archived={props.archived} />
      ) : null}
    </BeforeNowHalves>
  );
}

/**
 * The same view while the task migrates, with the chats whose names are known.
 * Grey shapes stand there while there are none and more can come.
 */
export function BeforeNowWait(props: {
  readonly shown: ShownSide;
  readonly pairs: readonly BeforeNowPair[];
  readonly state: BeforeNowState;
  readonly onStateChange: (state: BeforeNowState) => void;
  /** What stands at the end of the heading of After. */
  readonly nowSlot: ReactNode;
  /** Whether every chat is there and it is known what each becomes. */
  readonly showsNumbers: boolean;
  readonly archived: Archived;
  /** What stands at the end of a chat's row, on the right. */
  readonly nowRowEnd: NowRowEnd | null;
  readonly spoken: string | null;
}): ReactNode {
  const { pairs, shown, state, showsNumbers } = props;
  const isPhone = useIsMobileViewport();
  const list: List = {
    ...listActions(pairs, state, props.onStateChange),
    notKnownLine: null,
    nowRowEnd: props.nowRowEnd,
    onSay: null,
    pull: null,
    // The workers of a bot are told from its roles alone.
    showsNumbers: true,
    foldsBefore: foldsBefore(pairs),
    isSearched: false,
    isPhone,
    showOtherRow: isPhone ? scrollIntoSight : null,
    keptSide: isPhone ? shown.side : "before",
  };
  if (isPhone)
    return (
      <PhoneSides
        spoken={props.spoken}
        shown={shown}
        pairs={pairs}
        found={null}
        nowTitle="After"
        nowSlot={props.nowSlot}
        showsNumbers={showsNumbers}
        archived={props.archived}
        list={list}
      />
    );
  return (
    <BeforeNowHalves
      spoken={props.spoken}
      beforeCount={showsNumbers ? beforeCounts(pairs) : null}
      nowTitle="After"
      nowCount={showsNumbers ? nowCounts(pairs) : null}
      nowSlot={props.nowSlot}
      pull={null}
      wait={{ pairs, state }}
      pairs={rowsOfPairs(pairs, "After", list)}
    >
      {pairs.length === 0 && !showsNumbers ? <GreyShapes /> : null}
      {showsNumbers ? <ArchivedPair archived={props.archived} /> : null}
    </BeforeNowHalves>
  );
}

/** The rows of both sides of a pair. */
interface PairOfRows {
  readonly id: string;
  readonly before: readonly ListRow[];
  readonly now: readonly ListRow[];
}

function rowsOfPairs(
  pairs: readonly BeforeNowPair[],
  nowTitle: NowTitle,
  list: List,
): readonly PairOfRows[] {
  return pairs.map((pair) => ({
    id: pair.id,
    before: oldRows(pair, list),
    now: [...nowRows(pair, nowTitle, list), ...movedRow(pair, nowTitle)],
  }));
}

function rowCount(pairs: readonly PairOfRows[]): number {
  return pairs.reduce(
    (n, { before, now }) => n + before.length + now.length,
    0,
  );
}

function PairRows(props: {
  readonly pair: PairOfRows;
  readonly nowTitle: NowTitle;
}): ReactNode {
  const { before, now } = props.pair;
  return (
    <div className={PAIR}>
      <RowsInSight group="Before" className={HALF} rows={before} />
      <RowsInSight group={props.nowTitle} className={HALF} rows={now} />
    </div>
  );
}

/** One side of a phone: each pair with rows on it, and what stands at its end. */
function PhoneRows(props: {
  readonly pairs: readonly PairOfRows[];
  readonly side: BeforeNowSide;
  readonly archived: number;
  readonly isSearched: boolean;
}): ReactNode {
  const pairs = props.pairs.filter((pair) => pair[props.side].length > 0);
  return (
    <>
      {pairs.map((pair) => (
        <RowsInSight
          key={pair.id}
          group={null}
          className={PHONE_PAIR}
          rows={pair[props.side]}
        />
      ))}
      {props.isSearched && pairs.length === 0 ? <NoneFound /> : null}
      {props.archived > 0 && !props.isSearched ? (
        <ArchivedLine count={props.archived} />
      ) : null}
    </>
  );
}

/** What stands in a list where no chat has the name that was searched for. */
export function NoneFound(): ReactNode {
  return (
    <p role="status" className="px-3 py-2 text-muted-foreground @2xl:px-5">
      No chat with that name.
    </p>
  );
}

/**
 * The chats as they are now, alone and in the whole width. It fills the height
 * its flex column leaves.
 */
export function NowView(props: {
  readonly groups: readonly NowGroup[];
  /** `groups` hold what was searched for: all of it is shown. */
  readonly isSearched: boolean;
  readonly state: BeforeNowState;
  readonly onStateChange: (state: BeforeNowState) => void;
  /** "5 bots, 2 threads", `null` while not every chat is there. */
  readonly count: string | null;
  /** What stands at the end of the heading. */
  readonly slot: ReactNode;
  readonly notKnownLine: (chat: BeforeNowChat) => ReactNode;
  readonly nowRowEnd: NowRowEnd;
  readonly pull: NowPull;
  /** What stands under the last chat. */
  readonly children: ReactNode;
}): ReactNode {
  const { groups, state, pull } = props;
  const isPhone = useIsMobileViewport();
  const isPulling = pull.overHeading !== null;
  const pairs = groups.map((group) => ({
    id: group.top.id,
    before: [],
    now: [group],
    movedUnder: null,
  }));
  const list: List = {
    ...listActions(pairs, state, props.onStateChange),
    notKnownLine: props.notKnownLine,
    nowRowEnd: props.nowRowEnd,
    onSay: null,
    pull,
    showsNumbers: props.count !== null,
    foldsBefore: false,
    isSearched: props.isSearched,
    isPhone,
    showOtherRow: scrollIntoSight,
    keptSide: "before",
  };
  const rows = groups.flatMap((group) =>
    groupRows(group, rowHeight(isPhone, true), list),
  );
  return (
    <div
      className={cn(
        "@container flex min-h-0 flex-1 flex-col",
        // With the keyboard open a phone on its side has room for the list alone.
        isPhone && "short-landscape:overflow-y-auto",
        isPulling && PULLING,
      )}
    >
      <p role="status" className="sr-only">
        {changeOf(groups, state)}
      </p>
      <div
        className={cn(
          "relative shrink-0 border-b border-border/60",
          isPhone && "px-2 @2xl:px-0",
        )}
      >
        <Heading title={null} count={props.count}>
          <HeadingEnd isPhone={isPhone}>{props.slot}</HeadingEnd>
        </Heading>
        {pull.overHeading}
      </div>
      <SkipList rows={rows.length} />
      <div
        className={cn(
          "min-h-0 flex-1 overflow-y-auto overscroll-contain",
          isPhone &&
            "short-landscape:flex-none short-landscape:overflow-visible",
          isPulling && ROWS_WHILE_PULLING,
        )}
      >
        <LongList rows={rows.length}>
          <RowsInSight group={null} className={HALF} rows={rows} />
        </LongList>
        {props.children}
      </div>
    </div>
  );
}

/**
 * The three words, and under them two halves with their headings: the rows are
 * the caller's.
 *
 * It fills the height its flex column leaves. With little of it, the whole view
 * scrolls and the list keeps a readable part, so nothing runs over what stands
 * below.
 */
function BeforeNowHalves(props: {
  /** What a screen reader says as it changes. */
  readonly spoken: string | null;
  readonly beforeCount: string | null;
  readonly nowTitle: NowTitle;
  readonly nowCount: string | null;
  readonly nowSlot: ReactNode;
  readonly pull: NowPull | null;
  /** What the wait draws, `null` in the lesson. */
  readonly wait: DrawnWait | null;
  readonly pairs: readonly PairOfRows[];
  /** What stands under them. */
  readonly children: ReactNode;
}): ReactNode {
  const { pairs } = props;
  const count = rowCount(pairs);
  const { viewRef, listRef, onScroll } = useListPlace(props.wait);
  const overHeading = props.pull?.overHeading ?? null;
  const isPulling = overHeading !== null;
  return (
    <div
      ref={viewRef}
      onScroll={onScroll}
      className={cn(
        "@container flex min-h-40 flex-1 flex-col overflow-y-auto overscroll-contain",
        isPulling && PULLING,
      )}
    >
      <p role="status" className="sr-only">
        {props.spoken}
      </p>
      <ThreeWords />
      <div className="relative flex flex-1 flex-col border-t border-border/60">
        <div
          aria-hidden
          className="absolute inset-y-0 left-0 w-1/2 border-r border-border/60 bg-foreground/3"
        />
        <div
          className={cn(
            "grid shrink-0 grid-cols-2 border-b border-border/60",
            // In sight also when the whole view is scrolled.
            isPulling ? "sticky top-0 z-10 bg-popover" : "relative",
          )}
        >
          <div
            className={cn(
              "grid min-w-0",
              isPulling && "border-r border-border/60 bg-foreground/3",
            )}
          >
            <Heading title="Before" count={props.beforeCount} />
          </div>
          <div className="relative grid min-w-0">
            <Heading title={props.nowTitle} count={props.nowCount}>
              <HeadingEnd isPhone={false}>{props.nowSlot}</HeadingEnd>
            </Heading>
            {overHeading}
          </div>
        </div>
        <SkipList rows={count} />
        <div
          ref={listRef}
          onScroll={onScroll}
          className={cn(
            // Its own least height: a heading of many lines takes none of it.
            "relative min-h-45 grow basis-0 overflow-y-auto",
            props.wait !== null && "[overflow-anchor:none]",
            isPulling && ROWS_WHILE_PULLING,
          )}
        >
          <LongList rows={count}>
            {pairs.map((pair) => (
              <PairRows key={pair.id} pair={pair} nowTitle={props.nowTitle} />
            ))}
          </LongList>
          {props.children}
        </div>
      </div>
    </div>
  );
}

/** The three words, and under them the two sides as tabs. */
function PhoneSides(props: {
  readonly spoken: string | null;
  readonly shown: ShownSide;
  readonly pairs: readonly BeforeNowPair[];
  readonly found: readonly BeforeNowPair[] | null;
  readonly nowTitle: NowTitle;
  readonly nowSlot: ReactNode;
  readonly showsNumbers: boolean;
  readonly archived: Archived | null;
  readonly list: List;
}): ReactNode {
  const { shown, pairs, nowTitle, showsNumbers, list } = props;
  const { isSearched } = list;
  const oldList: List = {
    ...list,
    press: (chatId, from) => {
      list.light(chatId, from);
      shown.onSideChange("now");
    },
  };
  const rows = (props.found ?? pairs).map((pair) => ({
    id: pair.id,
    before: oldRows(pair, oldList),
    now: nowRows(pair, nowTitle, list),
  }));
  const count = rowCount(rows);
  const archived = (showsNumbers ? props.archived : null) ?? NONE_ARCHIVED;
  const bots = pairs.flatMap(({ now }) =>
    now.flatMap(({ top }) => (top.kind === "bot" ? [top] : [])),
  );
  const isGrey = nowTitle === "After" && pairs.length === 0 && !showsNumbers;
  return (
    <div className="@container flex shrink-0 grow flex-col">
      <p role="status" className="sr-only">
        {props.spoken}
      </p>
      <ThreeWords />
      <SkipList rows={count} />
      <LongList rows={count}>
        <BeforeNowTabs
          side={shown.side}
          onSideChange={shown.onSideChange}
          before={{
            title: "Before",
            count: showsNumbers ? beforeCounts(pairs) : null,
            rows: isGrey ? (
              SHAPES.map(({ id, before }) => (
                <div key={id} aria-hidden className={PHONE_PAIR}>
                  <OldShapes rows={before} isPhone />
                </div>
              ))
            ) : (
              <PhoneRows
                pairs={rows}
                side="before"
                archived={archived.before}
                isSearched={isSearched}
              />
            ),
          }}
          now={{
            title: nowTitle,
            count: showsNumbers && bots.length > 0 ? countsByKind(bots) : null,
            rows: isGrey ? (
              SHAPES.map(({ id, after }) => (
                <div key={id} aria-hidden className={PHONE_PAIR}>
                  <NewShapes groups={after} isPhone />
                </div>
              ))
            ) : (
              <PhoneRows
                pairs={rows}
                side="now"
                archived={archived.now}
                isSearched={isSearched}
              />
            ),
          }}
          nowSlot={props.nowSlot}
        />
      </LongList>
      {/* It draws nothing on a phone, and ends a pull that a wide window began. */}
      {list.pull?.overHeading}
    </div>
  );
}

/** How long the grey bars are, in rem. They stand for no chat in particular. */
const SHAPES = [
  {
    id: "first",
    before: [
      { depth: 0, name: 9.5 },
      { depth: 1, name: 7.5 },
      { depth: 2, name: 7 },
      { depth: 1, name: 8 },
      { depth: 1, name: 10.5 },
    ],
    after: [
      { name: 9.5, workers: 4 },
      { name: 10.5, workers: null },
    ],
  },
  {
    id: "second",
    before: [
      { depth: 0, name: 10 },
      { depth: 1, name: 8.75 },
    ],
    after: [{ name: 10, workers: 3.5 }],
  },
  {
    id: "third",
    before: [{ depth: 0, name: 4.5 }],
    after: [{ name: 4.5, workers: null }],
  },
];

type Shapes = (typeof SHAPES)[number];

function GreyShapes(): ReactNode {
  return (
    <div aria-hidden>
      {SHAPES.map(({ id, before, after }) => (
        <div key={id} className={PAIR}>
          <div className={HALF}>
            <OldShapes rows={before} isPhone={false} />
          </div>
          <div className={HALF}>
            <NewShapes groups={after} isPhone={false} />
          </div>
        </div>
      ))}
    </div>
  );
}

function OldShapes(props: {
  readonly rows: Shapes["before"];
  readonly isPhone: boolean;
}): ReactNode {
  return props.rows.map(({ depth, name }) => (
    <div
      key={name}
      style={{ paddingLeft: rowStart(0.5, 1.25, depth) }}
      className={cn(GREY_ROW, rowHeight(props.isPhone, depth === 0))}
    >
      <MessageSquare className="size-3.5 shrink-0 text-muted-foreground" />
      <GreyBar rem={name} />
    </div>
  ));
}

function NewShapes(props: {
  readonly groups: Shapes["after"];
  readonly isPhone: boolean;
}): ReactNode {
  const { isPhone } = props;
  return props.groups.map(({ name, workers }) => (
    <Fragment key={name}>
      <div className={cn(GREY_ROW, rowHeight(isPhone, true), "pl-2")}>
        <GreySquare />
        <GreyBar rem={name} />
      </div>
      {workers === null ? null : (
        <div className={cn(GREY_ROW, rowHeight(isPhone, false), WORKERS_ROW)}>
          <ChevronRight className="size-3 shrink-0" />
          <WorkerMark className="size-3.5" />
          <GreyBar rem={workers} />
        </div>
      )}
    </Fragment>
  ));
}

type RowHeight = keyof typeof HEIGHTS;

function rowHeight(isPhone: boolean, isTop: boolean): RowHeight {
  if (isPhone) return PHONE_ROW;
  return isTop ? TOP_ROW : LOWER_ROW;
}

interface ListActions extends BeforeNowState {
  readonly light: (chatId: string, from: BeforeNowSide) => void;
  /** Lights the chat, or puts it out again. */
  readonly press: (chatId: string, from: BeforeNowSide) => void;
  /** Opens or folds what stands under a chat, on both sides. */
  readonly toggle: (topId: string) => void;
  /** Shows every chat of an open list, on both sides. */
  readonly showAll: (topId: string) => void;
}

interface List extends ListActions {
  readonly notKnownLine: ((chat: BeforeNowChat) => ReactNode) | null;
  readonly nowRowEnd: NowRowEnd | null;
  /**
   * A row under Now is about to say how a press went. A phone shows that side
   * then, also a window that gets narrow later.
   */
  readonly onSay: (() => void) | null;
  readonly pull: NowPull | null;
  readonly showsNumbers: boolean;
  /** The chats inside an old top chat are folded away until it is opened. */
  readonly foldsBefore: boolean;
  /** It holds what was searched for, and shows all of it. */
  readonly isSearched: boolean;
  readonly isPhone: boolean;
  /**
   * Brings the other row of the pressed chat into sight. Not in the wait of a wide
   * window: an answer can draw that row anew, and it would scroll the list to it
   * then.
   */
  readonly showOtherRow: ((row: HTMLButtonElement) => void) | null;
  /** Whose rows stay where they are as the list changes. */
  readonly keptSide: BeforeNowSide;
}

function listActions(
  pairs: readonly BeforeNowPair[],
  state: BeforeNowState,
  onStateChange: (state: BeforeNowState) => void,
): ListActions {
  const { lit } = state;
  const light = (chatId: string, from: BeforeNowSide): void => {
    onStateChange(withLit(state, pairs, { chatId, from }));
  };
  return {
    ...state,
    light,
    press: (chatId, from) => {
      if (lit?.chatId === chatId) onStateChange({ ...state, lit: null });
      else light(chatId, from);
    },
    toggle: (topId) => {
      onStateChange(withToggled(state, topId));
    },
    showAll: (topId) => {
      onStateChange(withAllShown(state, pairs, topId));
    },
  };
}

/**
 * What a chat is now, in words: a row says it only with its mark and place.
 * `null` for a chat not known yet, whose row says so itself.
 */
function roleNow(chat: BeforeNowChat, top: BeforeNowChat): string | null {
  if (chat.kind === "not-known") return null;
  if (chat.id === top.id) return `a ${chat.kind}`;
  return chat.kind === "thread"
    ? `a thread of ${top.name}`
    : `a worker for ${top.name}`;
}

/** The sentence spoken for a pressed chat: its other row is lit unspoken. */
function changeOf(
  groups: readonly NowGroup[],
  { lit }: BeforeNowState,
): string | null {
  if (lit === null) return null;
  for (const { top, threads, workers } of groups) {
    const chat = [top, ...[...threads, ...workers].map((row) => row.chat)].find(
      ({ id }) => id === lit.chatId,
    );
    if (chat === undefined) continue;
    const role = roleNow(chat, top);
    return role === null
      ? `${chat.name} is not updated yet.`
      : `${chat.name} is now ${role}.`;
  }
  return null;
}

function scrollIntoSight(row: HTMLButtonElement): void {
  row.scrollIntoView({ block: "nearest" });
  // A phone hides the row that was pressed: the focus goes on to this one.
  if (document.activeElement?.closest("[hidden]")) {
    row.focus({ preventScroll: true });
  }
}

/** The ref of a chat's row on `side`, for a press on its other row. */
function useShowsOtherRow(
  { lit, showOtherRow }: List,
  chatId: string,
  side: BeforeNowSide,
): (row: HTMLButtonElement | null) => void {
  // Each press makes a new one, also on the same chat.
  const pressed = lit?.chatId === chatId && lit.from !== side ? lit : null;
  return useCallback(
    (row) => {
      if (row !== null && pressed !== null) showOtherRow?.(row);
    },
    [pressed, showOtherRow],
  );
}

interface RowUnderNow {
  readonly grip: ReactNode;
  readonly notKnownLine: ReactNode;
  readonly RowEnd: NowRowEnd | null;
  readonly className: string;
}

const ROW_UNDER_BEFORE: RowUnderNow = {
  grip: null,
  notKnownLine: null,
  RowEnd: null,
  className: "",
};

/** What only a row under Now has. */
function rowUnderNow(chat: BeforeNowChat, list: List): RowUnderNow {
  const { pull } = list;
  const pulled = pull?.pulled ?? [];
  const isPulled = pulled.includes(chat.id);
  return {
    grip: pull?.grip(chat),
    notKnownLine: chat.kind === "not-known" ? list.notKnownLine?.(chat) : null,
    RowEnd: isPulled ? null : list.nowRowEnd,
    // Its row under Before stays as it is: the list there would jump to it.
    className: cn(
      isPulled && "opacity-40",
      pulled.at(0) === chat.id && LIT_ROW,
    ),
  };
}

function ChatRow(props: {
  readonly chat: BeforeNowChat;
  readonly side: BeforeNowSide;
  readonly list: List;
  /** Spoken after the name. */
  readonly description: string | null;
  readonly className: string;
  readonly paddingLeft: string;
  /** The mark in front of the name, and the lines that lead to it. */
  readonly children: ReactNode;
}): ReactNode {
  const { chat, side, list } = props;
  const descriptionId = useId();
  const opens = useRef<PhoneTap | null>(null);
  const lit = list.lit?.chatId === chat.id;
  const showsOtherRow = useShowsOtherRow(list, chat.id, side);
  const hasLargeMark = chat.kind === "bot" || chat.kind === "not-known";
  const phone: PhoneRow | null = list.isPhone
    ? {
        // After the mark and its gap.
        nameStart: `calc(${props.paddingLeft} + ${hasLargeMark ? "2rem" : "1.375rem"})`,
        opens,
      }
    : null;
  const { RowEnd, ...now } =
    side === "now" ? rowUnderNow(chat, list) : ROW_UNDER_BEFORE;
  return (
    <div
      data-lit={lit || undefined}
      className={cn(
        "group/chat-row relative flex flex-wrap items-center rounded-md",
        POINTED_ROW,
        lit && LIT_ROW,
        now.className,
      )}
    >
      <button
        ref={showsOtherRow}
        type="button"
        data-old-row={side === list.keptSide ? chat.id : undefined}
        aria-pressed={lit}
        aria-describedby={
          props.description === null ? undefined : descriptionId
        }
        onClick={(event) => {
          const open = opens.current;
          if (open === null) {
            list.press(chat.id, side);
            return;
          }
          list.light(chat.id, side);
          open(event.currentTarget);
        }}
        style={{ paddingLeft: props.paddingLeft }}
        className={cn(
          ROW,
          "grow basis-56 has-data-pull:cursor-grab has-data-pull:select-none",
          props.className,
          chat.isArchived && "opacity-50 grayscale",
          lit && "text-foreground",
        )}
      >
        {now.grip}
        {props.children}
        <span className="flex min-w-0 flex-col">
          <TruncatedTextWithTooltip text={chat.name} className="truncate" />
          {now.notKnownLine}
        </span>
        {props.description === null ? null : (
          <span id={descriptionId} hidden>
            {props.description}
          </span>
        )}
      </button>
      {RowEnd === null ? null : (
        <RowEnd chatId={chat.id} phone={phone} onSay={list.onSay} />
      )}
    </div>
  );
}

/**
 * Where a row starts: `first` on the first step, and further in with each one.
 * Far steps stop where the name would have less than 6rem.
 */
function rowStart(first: number, step: number, depth: number): string {
  const room = `max(0rem, 100% - ${String(first + 6)}rem)`;
  return `calc(${String(first)}rem + min(${String(depth * step)}rem, ${room}))`;
}

/** "row 200 of 340", in a list long enough to lose one's place in it. */
function placeAmong(
  rows: readonly BeforeNowRow[],
  row: BeforeNowRow,
): string | null {
  return isListOfMany(rows)
    ? `row ${String(rows.indexOf(row) + 1)} of ${String(rows.length)}`
    : null;
}

/** The row of a chat, as the list around needs it. */
function chatRow(
  list: List,
  side: BeforeNowSide,
  row: {
    readonly chat: BeforeNowChat;
    readonly height: RowHeight;
    readonly draw: ListRow["draw"];
  },
): ListRow {
  const { chat, height, draw } = row;
  return {
    key: chat.id,
    placeOf: side === list.keptSide ? chat.id : null,
    height: HEIGHTS[height],
    isKept: list.lit?.chatId === chat.id,
    draw,
  };
}

/** A row that is no chat's. */
function betweenRow(
  key: string,
  height: RowHeight,
  draw: ListRow["draw"],
): ListRow {
  return { key, placeOf: null, height: HEIGHTS[height], isKept: false, draw };
}

/** What is shown of the chats inside an old top chat. */
function shownInside(pair: BeforeNowPair, list: List): ShownRows {
  const rows = oldChatsInside(pair);
  if (!list.foldsBefore || list.isSearched) return { rows, more: 0 };
  return list.open.has(pair.id)
    ? shownRows(list, pair.id, rows)
    : { rows: [], more: 0 };
}

function oldRows(pair: BeforeNowPair, list: List): readonly ListRow[] {
  const { id, before } = pair;
  const lower = rowHeight(list.isPhone, false);
  const inside = oldChatsInside(pair);
  const { rows, more } = shownInside(pair, list);
  const rowOf = (row: BeforeNowRow, description: string | null): ListRow => {
    const height = rowHeight(list.isPhone, row.depth === 0);
    const draw = (): ReactNode => (
      <OldRow row={row} height={height} description={description} list={list} />
    );
    return chatRow(list, "before", { chat: row.chat, height, draw });
  };
  const drawn = before.slice(0, 1).map((row) => rowOf(row, null));
  if (list.foldsBefore && !list.isSearched && inside.length > 0) {
    const count = `${countOf(countChats(inside), "chat")} inside`;
    drawn.push(
      betweenRow(`inside ${id}`, lower, () => (
        <FoldRow
          isOpen={list.open.has(id)}
          onToggle={() => {
            list.toggle(id);
          }}
          className={cn(lower, "pl-7")}
          elbow={null}
          mark={<MessageSquare aria-hidden className="size-3.5 shrink-0" />}
        >
          {list.showsNumbers ? count : "Chats inside"}
        </FoldRow>
      )),
    );
  }
  drawn.push(...rows.map((row) => rowOf(row, placeAmong(inside, row))));
  if (more > 0) drawn.push(moreRow(id, more, "pl-7", list));
  return drawn;
}

function OldRow(props: {
  readonly row: BeforeNowRow;
  readonly height: RowHeight;
  readonly description: string | null;
  readonly list: List;
}): ReactNode {
  const { chat, depth } = props.row;
  const start = rowStart(0.5, 1.25, depth);
  return (
    <ChatRow
      chat={chat}
      side="before"
      list={props.list}
      description={props.description}
      className={cn("text-foreground/75", props.height)}
      paddingLeft={start}
    >
      <span
        aria-hidden
        style={{ width: start }}
        className="pointer-events-none absolute inset-y-0 left-0 overflow-hidden"
      >
        {Array.from({ length: depth }, (_, step) => (
          <span
            key={step}
            style={{ left: `${String(step * 1.25 + 0.9375)}rem` }}
            className="absolute inset-y-0 border-l border-border"
          />
        ))}
      </span>
      <MessageSquare
        aria-hidden
        className="size-3.5 shrink-0 text-muted-foreground"
      />
    </ChatRow>
  );
}

export function ChatMark(props: { readonly chat: BeforeNowChat }): ReactNode {
  const { id, kind, appearance } = props.chat;
  switch (kind) {
    case "bot":
      return (
        <BotMascot
          chatId={id}
          appearance={appearance}
          taskId={null}
          size="sm"
        />
      );
    case "thread":
      return <ThreadMark className="size-3.5" />;
    case "worker":
      return <WorkerMark className="size-3.5" />;
    case "not-known":
      return <GreySquare />;
  }
}

function GreySquare(): ReactNode {
  return (
    <span aria-hidden className="size-6 shrink-0 rounded-md bg-foreground/15" />
  );
}

function GreyBar(props: { readonly rem: number }): ReactNode {
  return (
    <span
      style={{ width: `${String(props.rem)}rem` }}
      className="h-2 min-w-0 rounded-full bg-foreground/15"
    />
  );
}

function threadStart(depth: number): string {
  return rowStart(2.625, 1.8125, depth);
}

function nowRows(
  pair: BeforeNowPair,
  nowTitle: NowTitle,
  list: List,
): readonly ListRow[] {
  // A chat not known yet stands there as it stood before, so it is folded away
  // with its old row. In the wait it is as high as that one too, so the two are
  // level while nothing is known of the pair.
  const inside = new Set(oldChatsInside(pair).map(({ chat }) => chat));
  const shown = new Set(shownInside(pair, list).rows.map(({ chat }) => chat));
  return pair.now.flatMap((group) => {
    const { top } = group;
    const isAsBefore = top.kind === "not-known" && inside.has(top);
    if (isAsBefore && !shown.has(top)) return [];
    const isLower = isAsBefore && nowTitle === "After";
    return groupRows(group, rowHeight(list.isPhone, !isLower), list);
  });
}

function groupRows(
  group: NowGroup,
  topRow: RowHeight,
  list: List,
): readonly ListRow[] {
  const { top, threads, workers } = group;
  const lower = rowHeight(list.isPhone, false);
  const hasFold = workers.length > 0 && !list.isSearched;
  const depths = threads.map(({ depth }) => depth);
  if (hasFold) depths.push(0);
  const steps = stepsBelow(depths);
  const drawn = [
    chatRow(list, "now", {
      chat: top,
      height: topRow,
      draw: () => (
        <ChatRow
          chat={top}
          side="now"
          list={list}
          description={roleNow(top, top)}
          className={cn(
            topRow,
            top.kind === "not-known" ? "text-muted-foreground" : "font-medium",
          )}
          paddingLeft="0.5rem"
        >
          <ChatMark chat={top} />
        </ChatRow>
      ),
    }),
    ...threads.map((row, index) =>
      chatRow(list, "now", {
        chat: row.chat,
        height: lower,
        draw: () => (
          <div className="relative">
            <LinesBelow
              depth={row.depth}
              steps={steps[index]}
              isPhone={list.isPhone}
            />
            <ChatRow
              chat={row.chat}
              side="now"
              list={list}
              description={describe(row, top, threads)}
              className={lower}
              paddingLeft={threadStart(row.depth)}
            >
              <Elbow isFirst={index === 0} />
              <ChatMark chat={row.chat} />
            </ChatRow>
          </div>
        ),
      }),
    ),
  ];
  if (hasFold)
    drawn.push(
      betweenRow(`workers of ${top.id}`, lower, () => (
        <FoldRow
          isOpen={list.open.has(top.id)}
          onToggle={() => {
            list.toggle(top.id);
          }}
          className={cn(lower, WORKERS_ROW)}
          elbow={<Elbow isFirst={threads.length === 0} />}
          mark={<WorkerMark className="size-3.5" />}
        >
          {list.showsNumbers
            ? countsByKind(workers.map(({ chat }) => chat))
            : "Workers"}
        </FoldRow>
      )),
    );
  if (list.isSearched || list.open.has(top.id))
    drawn.push(...workerRows(group, list));
  return drawn;
}

/** What is under the fold of a bot. */
function workerRows(
  { top, workers, archivedWorkers }: NowGroup,
  list: List,
): readonly ListRow[] {
  const lower = rowHeight(list.isPhone, false);
  const { rows, more } = list.isSearched
    ? { rows: workers, more: 0 }
    : shownRows(list, top.id, workers);
  const drawn = rows.map((row) =>
    chatRow(list, "now", {
      chat: row.chat,
      height: lower,
      draw: () => (
        <ChatRow
          chat={row.chat}
          side="now"
          list={list}
          description={describe(row, top, workers)}
          className={cn(lower, "text-foreground/75")}
          paddingLeft={rowStart(3.75, 1.375, row.depth)}
        >
          <ChatMark chat={row.chat} />
        </ChatRow>
      ),
    }),
  );
  if (more > 0) drawn.push(moreRow(top.id, more, "pl-15", list));
  const hasArchived = workers.length > 0 && archivedWorkers > 0;
  if (hasArchived && list.showsNumbers && !list.isSearched)
    drawn.push(
      betweenRow(`archived of ${top.id}`, lower, () => (
        <p className={cn(ROW, "pl-15 text-muted-foreground", lower)}>
          {`${String(archivedWorkers)} archived`}
        </p>
      )),
    );
  return drawn;
}

/** What is spoken after the name of a chat under `top`. */
function describe(
  row: BeforeNowRow,
  top: BeforeNowChat,
  among: readonly BeforeNowRow[],
): string | null {
  const words = [roleNow(row.chat, top), placeAmong(among, row)];
  return words.filter((each) => each !== null).join(", ") || null;
}

/** Opens and folds what stands under a chat. */
function FoldRow(props: {
  readonly isOpen: boolean;
  readonly onToggle: () => void;
  readonly className: string;
  /** The line that leads to it, `null` for none. */
  readonly elbow: ReactNode;
  readonly mark: ReactNode;
  readonly children: string;
}): ReactNode {
  return (
    <button
      type="button"
      aria-expanded={props.isOpen}
      onClick={props.onToggle}
      className={cn(
        ROW,
        POINTED_ROW,
        "w-full text-muted-foreground hover:text-foreground",
        props.className,
      )}
    >
      {props.elbow}
      <ChevronRight
        aria-hidden
        className={cn(
          "size-3 shrink-0 transition-transform motion-reduce:transition-none",
          props.isOpen && "rotate-90",
        )}
      />
      {props.mark}
      <span className="truncate">{props.children}</span>
    </button>
  );
}

/** "Show 330 more", where an open list shows only its first chats. */
function moreRow(
  id: string,
  more: number,
  indent: string,
  list: List,
): ListRow {
  const lower = rowHeight(list.isPhone, false);
  return betweenRow(`more of ${id}`, lower, () => (
    <button
      type="button"
      onClick={(event) => {
        // It goes, so the focus waits on the row above the first new one.
        event.currentTarget.previousElementSibling
          ?.querySelector("button")
          ?.focus({ preventScroll: true });
        list.showAll(id);
      }}
      className={cn(
        ROW,
        "w-full text-ui-xs text-muted-foreground underline decoration-foreground/30 underline-offset-3 hover:decoration-current",
        lower,
        indent,
      )}
    >
      {list.showsNumbers ? `Show ${String(more)} more` : "Show more"}
    </button>
  ));
}

/** Where the line of a step stands. */
function lineStart(depth: number): string {
  return `calc(${threadStart(depth)} - 1.375rem)`;
}

/**
 * The line that leads to a row's mark. The first hangs under the bot. It has no
 * `left`: the row's button is narrower than what {@link lineStart} counts with.
 */
function Elbow(props: { readonly isFirst: boolean }): ReactNode {
  return (
    <span
      aria-hidden
      className={cn(
        LINE,
        "-ml-5.5 bottom-1/2 w-4 rounded-bl-md border-b-[1.5px] border-l-[1.5px]",
        props.isFirst ? "-top-1" : "top-0",
      )}
    />
  );
}

/** For each row, the steps whose line goes on below it. */
function stepsBelow(depths: readonly number[]): readonly (readonly number[])[] {
  const all: (readonly number[])[] = [];
  let below: readonly number[] = [];
  for (const depth of depths.toReversed()) {
    all.push(below);
    // The line of a step further in ends above this row.
    below = [depth, ...below.filter((step) => step < depth)];
  }
  return all.reverse();
}

/** Lines to the rows below, however high this row at `depth` is. */
function LinesBelow(props: {
  readonly depth: number;
  readonly steps: readonly number[];
  readonly isPhone: boolean;
}): ReactNode {
  const { depth, steps, isPhone } = props;
  return steps.map((step) => (
    <span
      key={step}
      aria-hidden
      style={{ left: lineStart(step) }}
      className={cn(
        LINE,
        "bottom-0 border-l-[1.5px]",
        step < depth && "top-0",
        // On from the bend.
        step === depth && (isPhone ? "top-3.5" : "top-2"),
        // From under the mark.
        step > depth && (isPhone ? "top-7.5" : "top-6"),
      )}
    />
  ));
}

/** Where the chats of a pair went that has none left of its own. */
function movedRow(pair: BeforeNowPair, nowTitle: NowTitle): readonly ListRow[] {
  const { id, before, movedUnder } = pair;
  if (movedUnder === null) return [];
  const { name } = movedUnder;
  const isThread = firstCounted(before)?.kind === "thread";
  const words =
    nowTitle === "After"
      ? {
          thread: `Will be a thread of ${name}`,
          worker: `Will work for ${name}`,
        }
      : { thread: `A thread of ${name} now`, worker: `Works for ${name} now` };
  return [
    betweenRow(`moved ${id}`, TOP_ROW, () => (
      <p
        className={cn("flex items-center px-2 text-muted-foreground", TOP_ROW)}
      >
        <TruncatedTextWithTooltip
          text={isThread ? words.thread : words.worker}
          className="truncate"
        />
      </p>
    )),
  ];
}

/** How many chats stood there before. */
function beforeCounts(pairs: readonly BeforeNowPair[]): string {
  return countOf(countOld(pairs), "chat");
}

/** The last line, with the archived chats that are left out. */
function ArchivedPair(props: {
  readonly archived: Archived | null;
}): ReactNode {
  const { archived } = props;
  if (archived === null || archived.before + archived.now === 0) return null;
  return (
    <div className={PAIR}>
      <ArchivedLine count={archived.before} />
      <ArchivedLine count={archived.now} />
    </div>
  );
}

/** The archived chats a list leaves out, at its end. */
export function ArchivedLine(props: { readonly count: number }): ReactNode {
  return (
    <p
      className={cn(
        "flex items-center px-3 text-muted-foreground @2xl:px-5",
        TOP_ROW,
      )}
    >
      {props.count === 0 ? null : `${String(props.count)} archived`}
    </p>
  );
}

function Heading(props: {
  readonly title: string | null;
  readonly count: string | null;
  readonly children?: ReactNode;
}): ReactNode {
  return (
    <div className="flex min-h-11 min-w-0 flex-wrap items-center gap-x-2.5 px-3 py-2 @2xl:px-5">
      {props.title === null ? null : (
        <h3 className="text-ui font-semibold">{props.title}</h3>
      )}
      {props.count === null ? null : (
        <span className="text-muted-foreground">{props.count}</span>
      )}
      {props.children}
    </div>
  );
}

function HeadingEnd(props: {
  readonly isPhone: boolean;
  readonly children: ReactNode;
}): ReactNode {
  return (
    <div
      className={cn(
        "min-w-0 text-muted-foreground",
        props.isPhone ? "basis-full empty:hidden" : "@2xl:ml-auto",
      )}
    >
      {props.children}
    </div>
  );
}

/** What a bot, a thread and a worker are, as the small tree they form. */
function ThreeWords(): ReactNode {
  return (
    <dl className="mx-3 my-3 grid shrink-0 grid-cols-[max-content_minmax(0,1fr)] gap-x-3 rounded-lg bg-reasoning-max-accent/12 px-3 py-2 ring-1 ring-reasoning-max-accent/25 ring-inset @2xl:mx-5 @2xl:my-4 @2xl:gap-x-7">
      <Word
        word="Bot"
        mark={
          <BotMascot
            chatId="bot"
            appearance={EXAMPLE_BOT_LOOK}
            taskId={null}
            size="sm"
          />
        }
        place="first"
      >
        You write to it. It has its own row in your sidebar.
      </Word>
      <Word
        word="Thread"
        mark={<ThreadMark className="size-4" />}
        place="middle"
      >
        A side chat with that bot. You can write in it too.
      </Word>
      <Word word="Worker" mark={<WorkerMark className="size-4" />} place="last">
        Does jobs for that bot. It is not in your sidebar, so write to the bot.
      </Word>
    </dl>
  );
}

function Word(props: {
  readonly word: string;
  readonly mark: ReactNode;
  readonly place: "first" | "middle" | "last";
  readonly children: ReactNode;
}): ReactNode {
  const { place } = props;
  return (
    <>
      <dt className={cn("relative font-semibold", place !== "first" && "pl-8")}>
        {place === "last" ? null : (
          <span
            aria-hidden
            className={cn(
              LINE,
              "bottom-0 left-3 border-l-[1.5px]",
              place === "first" ? "top-6.5" : "top-2.25",
            )}
          />
        )}
        {place === "first" ? null : (
          <span
            aria-hidden
            className={cn(
              LINE,
              "top-0 left-3 h-3.75 w-3.5 rounded-bl-md border-b-[1.5px] border-l-[1.5px]",
            )}
          />
        )}
        <span className="flex h-7.5 items-center gap-2">
          {props.mark}
          {props.word}
        </span>
      </dt>
      <dd className="self-center py-0.5 text-muted-foreground">
        {props.children}
      </dd>
    </>
  );
}
