import {
  Fragment,
  memo,
  useCallback,
  useId,
  useLayoutEffect,
  useMemo,
  useRef,
  type ComponentType,
  type ReactNode,
  type RefObject,
} from "react";
import { ChevronRight, MessageSquare } from "lucide-react";
import { EXAMPLE_BOT_LOOK } from "@/components/migration-lesson/before-now-example";
import {
  chatsOfGroups,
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
  allOf,
  countOld,
  foldsBefore,
  isListOfMany,
  MORE_AT_ONCE,
  oldChatsInside,
  shownRows,
  withLit,
  withMoreShown,
  withSeen,
  withToggled,
  workersOf,
  type BeforeNowSide,
  type BeforeNowState,
  type OpenableList,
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
import { PressedRowStays } from "@/components/migration-lesson/pressed-row-stays";
import { SkipList } from "@/components/migration-lesson/skip-list";
import type {
  Found,
  FoundThere,
} from "@/components/migration-lesson/use-search";
import { useIsMobileViewport } from "@/hooks/ui/use-mobile-viewport";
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
const WORKERS_ROW = "pl-10.5 text-muted-foreground";
const PULLING = "cursor-grabbing";
/** The list still scrolls, and no row is pointed at. */
const ROWS_WHILE_PULLING = "*:pointer-events-none";
const GREY_ROW = "flex min-w-0 items-center gap-2 pr-2";

const NONE_ARCHIVED = { before: 0, now: 0 };
const SIDE_TITLE = { before: "Before", now: "Now" } as const;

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
  readonly found: Found | null;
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
  const { shown, pairs, found, state, showsNumbers } = props;
  const isPhone = useIsMobileViewport();
  const list = useList({
    pairs,
    areWhole: showsNumbers,
    state,
    onStateChange: props.onStateChange,
    shown,
    onSay: () => {
      shown.onSideChange("now");
    },
    pull: props.pull,
    showsNumbers,
    foldsBefore: foldsBefore(state, pairs),
    isSearched: found !== null,
    showsOtherRow: true,
    notKnownLine: props.notKnownLine,
    nowRowEnd: props.nowRowEnd,
  });
  const spoken = changeOf(groupsOf(pairs), state);
  if (isPhone)
    return (
      <PhoneSides
        spoken={spoken}
        shown={shown}
        pairs={pairs}
        found={found}
        nowTitle="Now"
        nowSlot={props.nowSlot}
        showsNumbers={showsNumbers}
        isEmpty={false}
        archived={props.archived}
        list={list}
      />
    );
  return (
    <BeforeNowHalves
      spoken={spoken}
      beforeCount={showsNumbers ? beforeCounts(pairs) : null}
      nowTitle="Now"
      nowCount={showsNumbers ? nowCounts(pairs) : null}
      nowSlot={props.nowSlot}
      list={list}
      wait={null}
    >
      {(found?.pairs ?? pairs).map((pair) => (
        <PairRows key={pair.id} pair={pair} nowTitle="Now" list={list} />
      ))}
      {found === null ? null : <EndOfFound there={found.both} none={null} />}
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
  readonly spoken: string | null;
}): ReactNode {
  const { pairs, shown, state, showsNumbers, archived } = props;
  const isPhone = useIsMobileViewport();
  const isEmpty =
    showsNumbers && pairs.length === 0 && archived.before + archived.now === 0;
  const nowSlot = isEmpty ? null : props.nowSlot;
  const list = useList({
    pairs,
    areWhole: showsNumbers,
    state,
    onStateChange: props.onStateChange,
    shown,
    onSay: null,
    pull: null,
    // The workers of a bot are told from its roles alone.
    showsNumbers: true,
    foldsBefore: foldsBefore(state, pairs),
    isSearched: false,
    // In a wide window an answer can draw that row anew, and it would scroll the
    // list to it then.
    showsOtherRow: isPhone,
    notKnownLine: null,
    nowRowEnd: null,
  });
  if (isPhone)
    return (
      <PhoneSides
        spoken={props.spoken}
        shown={shown}
        pairs={pairs}
        found={null}
        nowTitle="After"
        nowSlot={nowSlot}
        showsNumbers={showsNumbers}
        isEmpty={isEmpty}
        archived={archived}
        list={list}
      />
    );
  return (
    <BeforeNowHalves
      spoken={props.spoken}
      beforeCount={showsNumbers && !isEmpty ? beforeCounts(pairs) : null}
      nowTitle="After"
      nowCount={showsNumbers && !isEmpty ? nowCounts(pairs) : null}
      nowSlot={nowSlot}
      list={list}
      wait={{ pairs, state }}
    >
      {pairs.length === 0 && !showsNumbers ? (
        <GreyShapes />
      ) : (
        pairs.map((pair) => (
          <PairRows key={pair.id} pair={pair} nowTitle="After" list={list} />
        ))
      )}
      {showsNumbers ? <ArchivedPair archived={archived} /> : null}
      {isEmpty ? <NoChats /> : null}
    </BeforeNowHalves>
  );
}

function PairRows(props: {
  readonly pair: BeforeNowPair;
  readonly nowTitle: NowTitle;
  readonly list: List;
}): ReactNode {
  const { pair, nowTitle, list } = props;
  return (
    <div className={PAIR}>
      <div role="group" aria-label="Before" className={HALF}>
        <OldRows pair={pair} list={list} />
      </div>
      <div role="group" aria-label={nowTitle} className={HALF}>
        <NowRows pair={pair} nowTitle={nowTitle} list={list} />
        <MovedLine pair={pair} nowTitle={nowTitle} />
      </div>
    </div>
  );
}

/** The rows of one side on a phone. */
function PhoneRows(props: {
  readonly side: BeforeNowSide;
  readonly pairs: readonly BeforeNowPair[];
  readonly found: Found | null;
  readonly isEmpty: boolean;
  readonly archived: number;
  readonly list: List;
}): ReactNode {
  const { side, found, list } = props;
  const there = found?.[side] ?? null;
  const pairs = there?.isNone === true ? [] : (found?.pairs ?? props.pairs);
  const hasRows = (pair: BeforeNowPair): boolean => pair[side].length > 0;
  return (
    <>
      {pairs.filter(hasRows).map((pair) => (
        <div key={pair.id} className={PHONE_PAIR}>
          {side === "before" ? (
            <OldRows pair={pair} list={list} />
          ) : (
            <NowRows pair={pair} nowTitle={null} list={list} />
          )}
        </div>
      ))}
      {there === null ? null : (
        <EndOfFound
          there={there}
          none={found?.both.isNone === true ? null : SIDE_TITLE[side]}
        />
      )}
      {props.archived > 0 ? <ArchivedLine count={props.archived} /> : null}
      {props.isEmpty ? <NoChats /> : null}
    </>
  );
}

function NoChats(): ReactNode {
  return (
    <p className="px-3 py-2 text-muted-foreground @2xl:px-5">
      No chats to show for this task.
    </p>
  );
}

/** What stands under what a search found on a side. */
function EndOfFound(props: {
  readonly there: FoundThere;
  /** What it says of a side without one, `null` for that no chat was found. */
  readonly none: "Before" | "Now" | null;
}): ReactNode {
  const { isNone, more, last, showMore, searchStatus, retry, hasMorePages } =
    props.there;
  if (searchStatus !== undefined)
    return (
      <div role="status" className="px-3 py-2 text-muted-foreground @2xl:px-5">
        {searchStatus === "loading" ? "Searching…" : "Search failed."}
        {searchStatus === "error" ? (
          <button type="button" className="ml-2 underline" onClick={retry}>
            Retry
          </button>
        ) : null}
      </div>
    );
  if (isNone && !hasMorePages)
    return (
      <p role="status" className="px-3 py-2 text-muted-foreground @2xl:px-5">
        {props.none === null
          ? "No chat with that name."
          : `No match in ${props.none}.`}
      </p>
    );
  return more === 0 && !hasMorePages ? null : (
    <MoreRow
      more={more}
      last={last}
      showsNumbers={!hasMorePages}
      onPress={showMore}
      className="min-h-9 px-3 @2xl:px-5"
    />
  );
}

/**
 * The chats as they are now, alone and in the whole width. It fills the height
 * its flex column leaves.
 */
export function NowView(props: {
  /** Each with one group. */
  readonly pairs: readonly BeforeNowPair[];
  /** What a search left of them, `null` without one. */
  readonly found: Found | null;
  readonly state: BeforeNowState;
  readonly onStateChange: (state: BeforeNowState) => void;
  /** "5 bots, 2 threads", `null` while not every chat is there. */
  readonly count: string | null;
  /** What stands at the end of the heading. */
  readonly slot: ReactNode;
  readonly notKnownLine: (chat: BeforeNowChat) => ReactNode;
  readonly nowRowEnd: NowRowEnd;
  readonly pull: NowPull;
  /** The archived chats that are left out. */
  readonly archived: number;
}): ReactNode {
  const { pairs, found, state, pull } = props;
  const isPhone = useIsMobileViewport();
  const isPulling = pull.overHeading !== null;
  const groups = groupsOf(pairs);
  const list = useList({
    pairs,
    areWhole: props.count !== null,
    state,
    onStateChange: props.onStateChange,
    shown: null,
    onSay: null,
    pull,
    showsNumbers: props.count !== null,
    foldsBefore: false,
    isSearched: found !== null,
    showsOtherRow: true,
    notKnownLine: props.notKnownLine,
    nowRowEnd: props.nowRowEnd,
  });
  const viewRef = useRef<HTMLDivElement>(null);
  useShowsSought(viewRef, state.sought);
  return (
    <div
      ref={viewRef}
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
      <SkipList chats={list.chats} />
      <div
        className={cn(
          "min-h-0 flex-1 overflow-y-auto overscroll-contain",
          isPhone &&
            "short-landscape:flex-none short-landscape:overflow-visible",
          isPulling && ROWS_WHILE_PULLING,
        )}
      >
        <div className={HALF}>
          {(found === null ? groups : groupsOf(found.pairs)).map((group) => (
            <GroupRows
              key={group.top.id}
              group={group}
              topRow={rowHeight(isPhone, true)}
              list={list}
            />
          ))}
        </div>
        {found === null ? null : <EndOfFound there={found.now} none={null} />}
        {found === null && props.count !== null && props.archived > 0 ? (
          <ArchivedLine count={props.archived} />
        ) : null}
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
  readonly list: List;
  /** What the wait draws, `null` in the lesson. */
  readonly wait: DrawnWait | null;
  readonly children: ReactNode;
}): ReactNode {
  const { pull, state, chats, foldsBefore } = props.list;
  const { viewRef, listRef, onScroll } = useListPlace(props.wait);
  // After the list has its place.
  useShowsSought(viewRef, state.sought);
  const overHeading = pull?.overHeading ?? null;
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
      <PressedRowStays lit={foldsBefore ? state.lit : null} />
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
        <SkipList chats={chats} />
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
  readonly found: Found | null;
  readonly nowTitle: NowTitle;
  readonly nowSlot: ReactNode;
  readonly showsNumbers: boolean;
  /** Whether the lists have answered, with no chat to show. */
  readonly isEmpty: boolean;
  readonly archived: Archived | null;
  readonly list: List;
}): ReactNode {
  const { shown, pairs, found, nowTitle, showsNumbers, isEmpty, list } = props;
  const archived =
    (showsNumbers && found === null ? props.archived : null) ?? NONE_ARCHIVED;
  const viewRef = useRef<HTMLDivElement>(null);
  const { lit, sought } = list.state;
  useShowsSought(viewRef, sought);
  const bots = pairs.flatMap(({ now }) =>
    now.flatMap(({ top }) => (top.kind === "bot" ? [top] : [])),
  );
  const isGrey = nowTitle === "After" && pairs.length === 0 && !showsNumbers;
  return (
    <div ref={viewRef} className="@container flex shrink-0 grow flex-col">
      <p role="status" className="sr-only">
        {props.spoken}
      </p>
      <ThreeWords />
      {/* A press on Before goes to Now. */}
      <PressedRowStays
        lit={list.foldsBefore && lit?.from === "now" ? lit : null}
      />
      <SkipList chats={list.chats} />
      <BeforeNowTabs
        side={shown.side}
        onSideChange={shown.onSideChange}
        before={{
          title: "Before",
          count: showsNumbers && !isEmpty ? beforeCounts(pairs) : null,
          rows: isGrey ? (
            SHAPES.map(({ id, before }) => (
              <div key={id} aria-hidden className={PHONE_PAIR}>
                <OldShapes rows={before} isPhone />
              </div>
            ))
          ) : (
            <PhoneRows
              side="before"
              pairs={pairs}
              found={found}
              isEmpty={isEmpty}
              archived={archived.before}
              list={list}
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
              side="now"
              pairs={pairs}
              found={found}
              isEmpty={isEmpty}
              archived={archived.now}
              list={list}
            />
          ),
        }}
        nowSlot={props.nowSlot}
      />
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

function rowHeight(isPhone: boolean, isTop: boolean): string {
  if (isPhone) return PHONE_ROW;
  return isTop ? TOP_ROW : LOWER_ROW;
}

/**
 * What a row needs of its list, the same for all. It is one object for as long as
 * nothing of it changed: a row that did not change is not drawn again then.
 */
interface RowUse {
  readonly isPhone: boolean;
  readonly light: (chatId: string, from: BeforeNowSide) => void;
  /** Lights the chat, or puts it out again. */
  readonly press: (chatId: string, from: BeforeNowSide) => void;
  /**
   * A row under Now is about to say how a press went. A phone shows that side
   * then, also a window that gets narrow later.
   */
  readonly onSay: () => void;
  readonly notKnownLine: ((chat: BeforeNowChat) => ReactNode) | null;
  readonly nowRowEnd: NowRowEnd | null;
  readonly grip: NowPull["grip"] | null;
  /** Whether a press brings the other row of its chat into sight. */
  readonly showsOtherRow: boolean;
  /** Whose rows stay where they are as the list changes. */
  readonly keptSide: BeforeNowSide;
}

interface List {
  readonly use: RowUse;
  readonly state: BeforeNowState;
  /** Opens or folds what stands under a chat, on both sides. */
  readonly toggle: (list: OpenableList) => void;
  /** Shows more chats of an open list, on both sides. */
  readonly showMore: (list: OpenableList) => void;
  readonly pull: NowPull | null;
  /** How many chats there are now. */
  readonly chats: number;
  readonly showsNumbers: boolean;
  /** The chats inside an old top chat are folded away until it is opened. */
  readonly foldsBefore: boolean;
  /** It holds what was searched for, and shows all of it. */
  readonly isSearched: boolean;
}

function useList(
  view: Omit<List, "use" | "toggle" | "showMore" | "chats"> &
    Pick<RowUse, "notKnownLine" | "nowRowEnd" | "showsOtherRow"> & {
      readonly pairs: readonly BeforeNowPair[];
      /** Whether no chat is still to come. */
      readonly areWhole: boolean;
      readonly onStateChange: (state: BeforeNowState) => void;
      /** `null` where there is one side. */
      readonly shown: ShownSide | null;
      readonly onSay: (() => void) | null;
    },
): List {
  const { pairs, areWhole, state, onStateChange, shown, pull } = view;
  const { notKnownLine, nowRowEnd, showsOtherRow } = view;
  const isPhone = useIsMobileViewport();
  const grip = pull?.grip ?? null;
  const keptSide = isPhone && shown !== null ? shown.side : "before";
  const seen = useMemo(
    () => withSeen(state, pairs, areWhole),
    [state, pairs, areWhole],
  );
  // Before the next answer can take one of the rows away.
  useLayoutEffect(() => {
    if (seen !== state) onStateChange(seen);
  }, [seen, state, onStateChange]);
  const light = (chatId: string, from: BeforeNowSide): void => {
    onStateChange(withLit(state, pairs, { chatId, from }));
  };
  const presses: Pick<RowUse, "light" | "press" | "onSay"> = {
    light,
    press: (chatId, from) => {
      if (isPhone && from === "before") {
        light(chatId, from);
        shown?.onSideChange("now");
      } else if (state.lit?.chatId === chatId)
        onStateChange({ ...state, lit: null });
      else light(chatId, from);
    },
    onSay: () => {
      view.onSay?.();
    },
  };
  const latest = useRef(presses);
  useLayoutEffect(() => {
    latest.current = presses;
  });
  const use = useMemo(
    (): RowUse => ({
      isPhone,
      light: (chatId, from) => {
        latest.current.light(chatId, from);
      },
      press: (chatId, from) => {
        latest.current.press(chatId, from);
      },
      onSay: () => {
        latest.current.onSay();
      },
      notKnownLine,
      nowRowEnd,
      grip,
      showsOtherRow,
      keptSide,
    }),
    [isPhone, notKnownLine, nowRowEnd, grip, showsOtherRow, keptSide],
  );
  return {
    use,
    state,
    toggle: (list) => {
      onStateChange(withToggled(state, list));
    },
    showMore: (list) => {
      onStateChange(withMoreShown(state, list));
    },
    pull,
    chats: chatsOfGroups(groupsOf(pairs)).length,
    showsNumbers: view.showsNumbers,
    foldsBefore: view.foldsBefore,
    isSearched: view.isSearched,
  };
}

/** Brings the row of a chat into sight that was just changed, or refused. */
function useShowsSought(
  viewRef: RefObject<HTMLElement | null>,
  sought: BeforeNowState["sought"],
): void {
  useLayoutEffect(() => {
    if (sought === null) return;
    const show = (): void => {
      const row = viewRef.current?.querySelector<HTMLButtonElement>(
        `[data-now-row="${CSS.escape(sought.chatId)}"]`,
      );
      if (row) scrollIntoSight(row);
    };
    // A field scrolls itself into sight right after each key, and on a phone that
    // takes the row out of it again. In the next frame that is over, and nothing
    // is painted yet.
    if (document.activeElement instanceof HTMLInputElement) {
      const frame = requestAnimationFrame(show);
      return () => {
        cancelAnimationFrame(frame);
      };
    }
    show();
  }, [viewRef, sought]);
}

function groupsOf(pairs: readonly BeforeNowPair[]): readonly NowGroup[] {
  return pairs.flatMap((pair) => pair.now);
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
  lit: BeforeNowState["lit"],
  side: BeforeNowSide,
  showsOtherRow: boolean,
): (row: HTMLButtonElement | null) => void {
  // Each press makes a new one, also on the same chat.
  const pressed = lit !== null && lit.from !== side ? lit : null;
  return useCallback(
    (row) => {
      if (row !== null && pressed !== null && showsOtherRow)
        scrollIntoSight(row);
    },
    [pressed, showsOtherRow],
  );
}

/** What of the list only one chat's row has. */
interface OwnOfRow {
  /** `null` for each chat that is not lit. */
  readonly lit: BeforeNowState["lit"];
  /** Whether it is pulled itself, or goes with one that is. */
  readonly pulled: "itself" | "with" | null;
}

function ownOfRow(
  chat: BeforeNowChat,
  side: BeforeNowSide,
  { state, pull }: List,
): OwnOfRow {
  // Its row under Before stays as it is: the list there would jump to it.
  const pulled = side === "now" ? (pull?.pulled ?? []) : [];
  const goesWithIt = pulled.includes(chat.id) ? "with" : null;
  return {
    lit: state.lit?.chatId === chat.id ? state.lit : null,
    pulled: pulled.at(0) === chat.id ? "itself" : goesWithIt,
  };
}

interface RowUnderNow {
  readonly grip: ReactNode;
  readonly notKnownLine: ReactNode;
  readonly RowEnd: NowRowEnd | null;
}

const ROW_UNDER_BEFORE: RowUnderNow = {
  grip: null,
  notKnownLine: null,
  RowEnd: null,
};

/** What only a row under Now has. */
function rowUnderNow(chat: BeforeNowChat, use: RowUse): RowUnderNow {
  if (chat.searchOnly) return ROW_UNDER_BEFORE;
  return {
    grip: use.grip?.(chat),
    notKnownLine: chat.kind === "not-known" ? use.notKnownLine?.(chat) : null,
    RowEnd: use.nowRowEnd,
  };
}

function ChatRow(
  props: OwnOfRow & {
    readonly chat: BeforeNowChat;
    readonly side: BeforeNowSide;
    readonly use: RowUse;
    /** Spoken after the name. */
    readonly description: string | null;
    readonly className: string;
    readonly paddingLeft: string;
    /** The mark in front of the name, and the lines that lead to it. */
    readonly children: ReactNode;
  },
): ReactNode {
  const { chat, side, use, pulled } = props;
  const descriptionId = useId();
  const opens = useRef<PhoneTap | null>(null);
  const lit = props.lit !== null;
  const showsOtherRow = useShowsOtherRow(props.lit, side, use.showsOtherRow);
  const phone: PhoneRow | null = use.isPhone
    ? {
        // After the small mark and its gap: only such a chat says something.
        nameStart: `calc(${props.paddingLeft} + 1.375rem)`,
        opens,
      }
    : null;
  const { RowEnd, ...now } =
    side === "now" ? rowUnderNow(chat, use) : ROW_UNDER_BEFORE;
  return (
    <div
      data-lit={lit || undefined}
      className={cn(
        "group/chat-row relative flex flex-wrap items-center rounded-md",
        POINTED_ROW,
        lit && LIT_ROW,
        pulled !== null && "opacity-40",
        pulled === "itself" && LIT_ROW,
      )}
    >
      <button
        ref={showsOtherRow}
        type="button"
        data-old-row={side === use.keptSide ? chat.id : undefined}
        data-now-row={side === "now" ? chat.id : undefined}
        aria-pressed={lit}
        aria-describedby={
          props.description === null ? undefined : descriptionId
        }
        onClick={(event) => {
          const open = opens.current;
          if (open === null) {
            use.press(chat.id, side);
            return;
          }
          use.light(chat.id, side);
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
      {RowEnd === null || pulled !== null ? null : (
        <RowEnd chatId={chat.id} phone={phone} onSay={use.onSay} />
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

/**
 * "row 200 of 340" for each chat of a list long enough to lose one's place in it.
 * One that only holds the place of the next is not counted, and has none.
 */
function placesIn(
  rows: readonly BeforeNowRow[],
): ReadonlyMap<BeforeNowChat, string> {
  if (!isListOfMany(rows)) return new Map();
  const chats = rows.flatMap(({ chat }) => (chat.isArchived ? [] : [chat]));
  const all = String(chats.length);
  return new Map(
    chats.map((chat, at) => [chat, `row ${String(at + 1)} of ${all}`]),
  );
}

/** What is shown of the chats inside an old top chat. */
function shownInside(pair: BeforeNowPair, list: List): ShownRows {
  const inside = oldChatsInside(pair);
  if (!list.foldsBefore || list.isSearched) return allOf(inside.rows);
  return list.state.open.has(inside.topId)
    ? shownRows(list.state, inside)
    : allOf([]);
}

/** Whether a side has a fold for the chats inside an old top chat. */
function hasFoldInside(pair: BeforeNowPair, list: List): boolean {
  return list.foldsBefore && !list.isSearched && pair.before.length > 1;
}

/** The fold of the chats inside an old top chat. */
function InsideFold(props: {
  readonly pair: BeforeNowPair;
  readonly list: List;
}): ReactNode {
  const { list } = props;
  const inside = oldChatsInside(props.pair);
  return (
    <FoldRow
      isOpen={list.state.open.has(inside.topId)}
      onToggle={() => {
        list.toggle(inside);
      }}
      className={cn(rowHeight(list.use.isPhone, false), "pl-7")}
      elbow={null}
      mark={<MessageSquare aria-hidden className="size-3.5 shrink-0" />}
    >
      {list.showsNumbers
        ? `${countOf(countChats(inside.rows), "chat")} inside`
        : "Chats inside"}
    </FoldRow>
  );
}

/** What shows the next of the chats inside an old top chat. */
function MoreInside(props: {
  readonly pair: BeforeNowPair;
  readonly list: List;
}): ReactNode {
  const { pair, list } = props;
  const { more, last } = shownInside(pair, list);
  return more === 0 ? null : (
    <MoreRow
      more={more}
      last={last}
      showsNumbers={list.showsNumbers}
      onPress={() => {
        list.showMore(oldChatsInside(pair));
      }}
      className={cn(rowHeight(list.use.isPhone, false), "pl-7")}
    />
  );
}

/** An old top chat, and what stood under it. */
function OldRows(props: {
  readonly pair: BeforeNowPair;
  readonly list: List;
}): ReactNode {
  const { pair, list } = props;
  const places = placesIn(pair.before.slice(1));
  const rowOf = ({ chat, depth }: BeforeNowRow): ReactNode => (
    <OldRow
      key={chat.id}
      chat={chat}
      depth={depth}
      description={places.get(chat) ?? null}
      use={list.use}
      {...ownOfRow(chat, "before", list)}
    />
  );
  return (
    <>
      {pair.before.slice(0, 1).map(rowOf)}
      {hasFoldInside(pair, list) ? (
        <InsideFold pair={pair} list={list} />
      ) : null}
      {shownInside(pair, list).rows.map(rowOf)}
      <MoreInside pair={pair} list={list} />
    </>
  );
}

const OldRow = memo(function OldRow(
  props: OwnOfRow & {
    readonly chat: BeforeNowChat;
    readonly depth: number;
    readonly description: string | null;
    readonly use: RowUse;
  },
): ReactNode {
  const { depth, ...row } = props;
  const start = rowStart(0.5, 1.25, depth);
  return (
    <ChatRow
      {...row}
      side="before"
      className={cn(
        "text-foreground/75",
        rowHeight(props.use.isPhone, depth === 0),
      )}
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
});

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

/**
 * What came out of an old top chat.
 *
 * A chat not known yet stands here as it stood before, so it is folded away with
 * its old row. While the bot has no workers, and so no fold of its own, the fold of
 * the old chats is here too: they are one list, and a phone shows this side alone.
 */
function NowRows(props: {
  readonly pair: BeforeNowPair;
  /** `null` on a phone, where nothing stands beside them. */
  readonly nowTitle: NowTitle | null;
  readonly list: List;
}): ReactNode {
  const { pair, nowTitle, list } = props;
  const shown = new Set(shownInside(pair, list).rows.map(({ chat }) => chat));
  const notKnown = new Set(
    pair.before
      .slice(1)
      .flatMap(({ chat }) => (chat.kind === "not-known" ? [chat] : [])),
  );
  const leftOut = new Set([...notKnown].filter((chat) => !shown.has(chat)));
  const itsBot = pair.now.filter(({ top }) => top.id === pair.id);
  const others = pair.now.filter(({ top }) => top.id !== pair.id);
  const hasFold =
    notKnown.size > 0 &&
    hasFoldInside(pair, list) &&
    itsBot.every(({ workers }) => workers.length === 0);
  const rowsOf = (group: NowGroup): ReactNode => (
    <GroupRows
      key={group.top.id}
      group={group}
      topRow={rowHeight(
        list.use.isPhone,
        // In the wait it is as high as its old row, so the two are level while
        // nothing is known of the pair.
        !(nowTitle === "After" && notKnown.has(group.top)),
      )}
      list={list}
    />
  );
  return (
    <>
      {itsBot.map(rowsOf)}
      {hasFold ? <InsideFold pair={pair} list={list} /> : null}
      {others.filter(({ top }) => !leftOut.has(top)).map(rowsOf)}
      {leftOut.size > 0 ? <MoreInside pair={pair} list={list} /> : null}
    </>
  );
}

function GroupRows(props: {
  readonly group: NowGroup;
  readonly topRow: string;
  readonly list: List;
}): ReactNode {
  const { list } = props;
  const { top, threads, workers } = props.group;
  const workerList = workersOf(props.group);
  const isOpen = list.state.open.has(workerList.topId);
  const { isPhone } = list.use;
  const lowerRow = rowHeight(isPhone, false);
  const hasFold = workers.length > 0 && !list.isSearched;
  const depths = threads.map(({ depth }) => depth);
  if (hasFold) depths.push(0);
  const steps = stepsBelow(depths);
  const places = placesIn(threads);
  return (
    <>
      <NowRow
        chat={top}
        description={roleNow(top, top)}
        className={cn(
          props.topRow,
          top.kind === "not-known" ? "text-muted-foreground" : "font-medium",
        )}
        paddingLeft="0.5rem"
        elbow={null}
        use={list.use}
        {...ownOfRow(top, "now", list)}
      />
      {threads.map(({ chat, depth }, index) => (
        <div key={chat.id} className="relative">
          <LinesBelow depth={depth} steps={steps[index]} isPhone={isPhone} />
          <NowRow
            chat={chat}
            description={describe(chat, top, places)}
            className={lowerRow}
            paddingLeft={threadStart(depth)}
            elbow={index === 0 ? "first" : "next"}
            use={list.use}
            {...ownOfRow(chat, "now", list)}
          />
        </div>
      ))}
      {hasFold ? (
        <FoldRow
          isOpen={isOpen}
          onToggle={() => {
            list.toggle(workerList);
          }}
          className={cn(lowerRow, WORKERS_ROW)}
          elbow={<Elbow isFirst={threads.length === 0} />}
          mark={<WorkerMark className="size-3.5" />}
        >
          {list.showsNumbers
            ? countsByKind(workers.map(({ chat }) => chat))
            : "Workers"}
        </FoldRow>
      ) : null}
      {isOpen || list.isSearched ? (
        <WorkerRows group={props.group} list={list} />
      ) : null}
    </>
  );
}

/** What is under the fold of a bot. */
function WorkerRows(props: {
  readonly group: NowGroup;
  readonly list: List;
}): ReactNode {
  const { list } = props;
  const { top, workers, archivedWorkers } = props.group;
  const { isSearched, showsNumbers } = list;
  const workerList = workersOf(props.group);
  const { rows, more, last } = isSearched
    ? allOf(workers)
    : shownRows(list.state, workerList);
  const lowerRow = rowHeight(list.use.isPhone, false);
  const places = placesIn(workers);
  return (
    <>
      {rows.map(({ chat, depth }) => (
        <NowRow
          key={chat.id}
          chat={chat}
          description={describe(chat, top, places)}
          className={cn(lowerRow, "text-foreground/75")}
          paddingLeft={rowStart(3.75, 1.375, depth)}
          elbow={null}
          use={list.use}
          {...ownOfRow(chat, "now", list)}
        />
      ))}
      {more > 0 ? (
        <MoreRow
          more={more}
          last={last}
          showsNumbers={showsNumbers}
          onPress={() => {
            list.showMore(workerList);
          }}
          className={cn(lowerRow, "pl-15")}
        />
      ) : null}
      {workers.length > 0 &&
      archivedWorkers > 0 &&
      showsNumbers &&
      !isSearched ? (
        <p className={cn(ROW, "pl-15 text-muted-foreground", lowerRow)}>
          {`${String(archivedWorkers)} archived`}
        </p>
      ) : null}
    </>
  );
}

const NowRow = memo(function NowRow(
  props: OwnOfRow & {
    readonly chat: BeforeNowChat;
    readonly description: string | null;
    readonly className: string;
    readonly paddingLeft: string;
    /** The line that leads to it, `null` for none. */
    readonly elbow: "first" | "next" | null;
    readonly use: RowUse;
  },
): ReactNode {
  const { elbow, ...row } = props;
  return (
    <ChatRow {...row} side="now">
      {elbow === null ? null : <Elbow isFirst={elbow === "first"} />}
      <ChatMark chat={props.chat} />
    </ChatRow>
  );
});

/** What is spoken after the name of a chat under `top`. */
function describe(
  chat: BeforeNowChat,
  top: BeforeNowChat,
  places: ReadonlyMap<BeforeNowChat, string>,
): string | null {
  const words = [roleNow(chat, top), places.get(chat) ?? null];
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

/** "Show 50 more", the last time with what is left. */
function MoreRow(props: {
  readonly more: number;
  /** The chat before the first new one. */
  readonly last: string | null;
  readonly showsNumbers: boolean;
  readonly onPress: () => void;
  readonly className: string;
}): ReactNode {
  const { more, last, showsNumbers, onPress } = props;
  return (
    <button
      type="button"
      onClick={(event) => {
        // It moves on or goes, so the focus waits on the chat before the new ones.
        const id = CSS.escape(last ?? "");
        const rows =
          event.currentTarget.parentElement?.querySelectorAll<HTMLElement>(
            `[data-old-row="${id}"], [data-now-row="${id}"]`,
          );
        [...(rows ?? [])].at(-1)?.focus({ preventScroll: true });
        onPress();
      }}
      className={cn(
        ROW,
        "w-full text-ui-xs text-muted-foreground underline decoration-foreground/30 underline-offset-3 hover:decoration-current",
        props.className,
      )}
    >
      {showsNumbers
        ? `Show ${String(Math.min(more, MORE_AT_ONCE))} more`
        : "Show more"}
    </button>
  );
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
function MovedLine(props: {
  readonly pair: BeforeNowPair;
  readonly nowTitle: NowTitle;
}): ReactNode {
  const { before, movedUnder } = props.pair;
  if (movedUnder === null) return null;
  const { name } = movedUnder;
  const isThread = firstCounted(before)?.kind === "thread";
  const words =
    props.nowTitle === "After"
      ? {
          thread: `Will be a thread of ${name}`,
          worker: `Will work for ${name}`,
        }
      : { thread: `A thread of ${name} now`, worker: `Works for ${name} now` };
  return (
    <p className={cn("flex items-center px-2 text-muted-foreground", TOP_ROW)}>
      <TruncatedTextWithTooltip
        text={isThread ? words.thread : words.worker}
        className="truncate"
      />
    </p>
  );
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
function ArchivedLine(props: { readonly count: number }): ReactNode {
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
