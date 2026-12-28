import { Fragment, useId, type ReactNode } from "react";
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
  openWithChat,
  type BeforeNowSide,
  type BeforeNowState,
} from "@/components/migration-lesson/before-now-state";
import { TruncatedTextWithTooltip } from "@/components/settings/truncated-text-with-tooltip";
import { BotMascot } from "@/components/task-bots/bot-mascot";
import { ThreadMark } from "@/components/task-bots/thread-mark";
import { WorkerMark } from "@/components/task-bots/worker-mark";
import {
  useListPlace,
  type DrawnWait,
} from "@/components/migration-lesson/list-place";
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
const ROW =
  "relative flex min-w-0 items-center gap-2 rounded-md pr-2 text-left outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring";
const POINTED_ROW = "hover:bg-foreground/5";
const LIT_ROW = "bg-info/14 hover:bg-info/14";
const TOP_ROW = "min-h-9";
const LOWER_ROW = "min-h-7";
const WORKERS_ROW = "pl-10.5 text-muted-foreground";
const PULLING = "cursor-grabbing";
/** The list still scrolls, and no row is pointed at. */
const ROWS_WHILE_PULLING = "*:pointer-events-none";
const GREY_ROW = "flex min-w-0 items-center gap-2 pr-2";

type NowTitle = "After" | "Now";

interface Archived {
  readonly before: number;
  readonly now: number;
}

/**
 * A task's chats as they stood before on the left, and as bots with their
 * threads and workers on the right. It draws the pairs it is given. Only a face
 * with an icon of a sheet reads something: `BotMascot` loads that sheet.
 */
export function BeforeNowView(props: {
  readonly pairs: readonly BeforeNowPair[];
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
  readonly nowRowEnd: ((chat: BeforeNowChat) => ReactNode) | null;
  /** `null` where no chat can be pulled. */
  readonly pull: NowPull | null;
}): ReactNode {
  const { showsNumbers } = props;
  const groups = props.pairs.flatMap((pair) => pair.now);
  const list: List = {
    ...listActions(groups, props.state, props.onStateChange),
    notKnownLine: props.notKnownLine,
    nowRowEnd: props.nowRowEnd,
    pull: props.pull,
    showsNumbers,
    isSearched: false,
    showOtherRow: scrollIntoSight,
  };
  return (
    <BeforeNowHalves
      spoken={changeOf(groups, props.state)}
      beforeCount={showsNumbers ? beforeCounts(props.pairs) : null}
      nowTitle="Now"
      nowCount={showsNumbers ? nowCounts(props.pairs) : null}
      nowSlot={props.nowSlot}
      pull={props.pull}
      wait={null}
    >
      {props.pairs.map((pair) => (
        <PairRows key={pair.id} pair={pair} nowTitle="Now" list={list} />
      ))}
      {showsNumbers ? <ArchivedPair archived={props.archived} /> : null}
    </BeforeNowHalves>
  );
}

/**
 * The same view while the task migrates, with the chats whose names are known.
 * Grey shapes stand there while there are none and more can come.
 */
export function BeforeNowWait(props: {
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
  const { pairs, state, showsNumbers } = props;
  const groups = pairs.flatMap((pair) => pair.now);
  const list: List = {
    ...listActions(groups, state, props.onStateChange),
    notKnownLine: null,
    nowRowEnd: null,
    pull: null,
    // The workers of a bot are told from its roles alone.
    showsNumbers: true,
    isSearched: false,
    showOtherRow: undefined,
  };
  return (
    <BeforeNowHalves
      spoken={props.spoken}
      beforeCount={showsNumbers ? beforeCounts(pairs) : null}
      nowTitle="After"
      nowCount={showsNumbers ? nowCounts(pairs) : null}
      nowSlot={props.nowSlot}
      pull={null}
      wait={{ pairs, state }}
    >
      {pairs.length === 0 && !showsNumbers ? (
        <GreyShapes />
      ) : (
        pairs.map((pair) => (
          <PairRows key={pair.id} pair={pair} nowTitle="After" list={list} />
        ))
      )}
      {showsNumbers ? <ArchivedPair archived={props.archived} /> : null}
    </BeforeNowHalves>
  );
}

function PairRows(props: {
  readonly pair: BeforeNowPair;
  readonly nowTitle: NowTitle;
  readonly list: List;
}): ReactNode {
  const { pair, nowTitle, list } = props;
  // In the wait a chat not known yet is as high as its old row, so the two are
  // level while nothing is known of the pair.
  const lowerRows = new Set(
    nowTitle === "After"
      ? pair.before.flatMap(({ chat, depth }) =>
          depth > 0 && chat.kind === "not-known" ? [chat] : [],
        )
      : [],
  );
  return (
    <div className={PAIR}>
      <div role="group" aria-label="Before" className={HALF}>
        {pair.before.map((row) => (
          <OldRow key={row.chat.id} row={row} list={list} />
        ))}
      </div>
      <div role="group" aria-label={nowTitle} className={HALF}>
        {pair.now.map((group) => (
          <GroupRows
            key={group.top.id}
            group={group}
            topRow={lowerRows.has(group.top) ? LOWER_ROW : TOP_ROW}
            list={list}
          />
        ))}
        <MovedLine pair={pair} nowTitle={nowTitle} />
      </div>
    </div>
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
  readonly nowRowEnd: (chat: BeforeNowChat) => ReactNode;
  readonly pull: NowPull;
  /** What stands under the last chat. */
  readonly children: ReactNode;
}): ReactNode {
  const { groups, state, pull } = props;
  const isPulling = pull.overHeading !== null;
  const list: List = {
    ...listActions(groups, state, props.onStateChange),
    notKnownLine: props.notKnownLine,
    nowRowEnd: props.nowRowEnd,
    pull,
    showsNumbers: props.count !== null,
    isSearched: props.isSearched,
    showOtherRow: scrollIntoSight,
  };
  return (
    <div
      className={cn(
        "@container flex min-h-0 flex-1 flex-col",
        isPulling && PULLING,
      )}
    >
      <p role="status" className="sr-only">
        {changeOf(groups, state)}
      </p>
      <div className="relative shrink-0 border-b border-border/60">
        <Heading title={null} count={props.count}>
          <HeadingEnd>{props.slot}</HeadingEnd>
        </Heading>
        {pull.overHeading}
      </div>
      <div
        className={cn(
          "min-h-0 flex-1 overflow-y-auto overscroll-contain",
          isPulling && ROWS_WHILE_PULLING,
        )}
      >
        <div className={HALF}>
          {groups.map((group) => (
            <GroupRows
              key={group.top.id}
              group={group}
              topRow={TOP_ROW}
              list={list}
            />
          ))}
        </div>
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
  readonly children: ReactNode;
}): ReactNode {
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
              <HeadingEnd>{props.nowSlot}</HeadingEnd>
            </Heading>
            {overHeading}
          </div>
        </div>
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

function GreyShapes(): ReactNode {
  return (
    <div aria-hidden>
      {SHAPES.map(({ id, before, after }) => (
        <div key={id} className={PAIR}>
          <div className={HALF}>
            {before.map(({ depth, name }) => (
              <div
                key={name}
                style={{ paddingLeft: rowStart(0.5, 1.25, depth) }}
                className={cn(GREY_ROW, depth === 0 ? TOP_ROW : LOWER_ROW)}
              >
                <MessageSquare className="size-3.5 shrink-0 text-muted-foreground" />
                <GreyBar rem={name} />
              </div>
            ))}
          </div>
          <div className={HALF}>
            {after.map(({ name, workers }) => (
              <Fragment key={name}>
                <div className={cn(GREY_ROW, TOP_ROW, "pl-2")}>
                  <GreySquare />
                  <GreyBar rem={name} />
                </div>
                {workers === null ? null : (
                  <div className={cn(GREY_ROW, LOWER_ROW, WORKERS_ROW)}>
                    <ChevronRight className="size-3 shrink-0" />
                    <WorkerMark className="size-3.5" />
                    <GreyBar rem={workers} />
                  </div>
                )}
              </Fragment>
            ))}
          </div>
        </div>
      ))}
    </div>
  );
}

interface ListActions extends BeforeNowState {
  readonly press: (chatId: string, from: BeforeNowSide) => void;
  readonly toggle: (topId: string) => void;
}

interface List extends ListActions {
  readonly notKnownLine: ((chat: BeforeNowChat) => ReactNode) | null;
  readonly nowRowEnd: ((chat: BeforeNowChat) => ReactNode) | null;
  readonly pull: NowPull | null;
  readonly showsNumbers: boolean;
  /** It holds what was searched for, and shows all of it. */
  readonly isSearched: boolean;
  /**
   * Brings the other row of the pressed chat into sight. Not in the wait: an
   * answer can draw that row anew, and it would scroll the list to it then.
   */
  readonly showOtherRow: ((row: HTMLButtonElement | null) => void) | undefined;
}

function listActions(
  groups: readonly NowGroup[],
  state: BeforeNowState,
  onStateChange: (state: BeforeNowState) => void,
): ListActions {
  const { lit, open } = state;
  return {
    lit,
    open,
    press: (chatId, from) => {
      if (lit?.chatId === chatId) {
        onStateChange({ lit: null, open });
        return;
      }
      onStateChange({
        lit: { chatId, from },
        open: openWithChat(open, groups, chatId),
      });
    },
    toggle: (topId) => {
      const next = new Set(open);
      if (!next.delete(topId)) next.add(topId);
      onStateChange({ lit, open: next });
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

function scrollIntoSight(row: HTMLButtonElement | null): void {
  row?.scrollIntoView({ block: "nearest" });
}

interface RowUnderNow {
  readonly grip: ReactNode;
  readonly notKnownLine: ReactNode;
  readonly end: ReactNode;
  readonly className: string;
}

/** What only a row under Now has. */
function rowUnderNow(chat: BeforeNowChat, list: List): RowUnderNow {
  const { pull } = list;
  const pulled = pull?.pulled ?? [];
  const isPulled = pulled.includes(chat.id);
  return {
    grip: pull?.grip(chat),
    notKnownLine: chat.kind === "not-known" ? list.notKnownLine?.(chat) : null,
    end: isPulled ? null : list.nowRowEnd?.(chat),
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
  const lit = list.lit?.chatId === chat.id;
  const now = side === "now" ? rowUnderNow(chat, list) : null;
  return (
    <div
      data-lit={lit || undefined}
      className={cn(
        "group/chat-row relative flex flex-wrap items-center rounded-md",
        POINTED_ROW,
        lit && LIT_ROW,
        now?.className,
      )}
    >
      <button
        ref={lit && list.lit.from !== side ? list.showOtherRow : undefined}
        type="button"
        data-old-row={side === "before" ? chat.id : undefined}
        aria-pressed={lit}
        aria-describedby={
          props.description === null ? undefined : descriptionId
        }
        onClick={() => {
          list.press(chat.id, side);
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
        {now?.grip}
        {props.children}
        <span className="flex min-w-0 flex-col">
          <TruncatedTextWithTooltip text={chat.name} className="truncate" />
          {now?.notKnownLine}
        </span>
        {props.description === null ? null : (
          <span id={descriptionId} hidden>
            {props.description}
          </span>
        )}
      </button>
      {now?.end}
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

function OldRow(props: {
  readonly row: BeforeNowRow;
  readonly list: List;
}): ReactNode {
  const { chat, depth } = props.row;
  const start = rowStart(0.5, 1.25, depth);
  return (
    <ChatRow
      chat={chat}
      side="before"
      list={props.list}
      description={null}
      className={cn("text-foreground/75", depth === 0 ? TOP_ROW : LOWER_ROW)}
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

function GroupRows(props: {
  readonly group: NowGroup;
  readonly topRow: typeof TOP_ROW | typeof LOWER_ROW;
  readonly list: List;
}): ReactNode {
  const { list } = props;
  const { top, threads, workers } = props.group;
  const open = list.isSearched || list.open.has(top.id);
  const hasWorkersRow = workers.length > 0 && !list.isSearched;
  const depths = threads.map(({ depth }) => depth);
  if (hasWorkersRow) depths.push(0);
  const steps = stepsBelow(depths);
  return (
    <>
      <ChatRow
        chat={top}
        side="now"
        list={list}
        description={roleNow(top, top)}
        className={cn(
          props.topRow,
          top.kind === "not-known" ? "text-muted-foreground" : "font-medium",
        )}
        paddingLeft="0.5rem"
      >
        <ChatMark chat={top} />
      </ChatRow>
      {threads.map(({ chat, depth }, index) => (
        <div key={chat.id} className="relative">
          <LinesBelow depth={depth} steps={steps[index]} />
          <ChatRow
            chat={chat}
            side="now"
            list={list}
            description={roleNow(chat, top)}
            className={LOWER_ROW}
            paddingLeft={threadStart(depth)}
          >
            <Elbow isFirst={index === 0} />
            <ChatMark chat={chat} />
          </ChatRow>
        </div>
      ))}
      {hasWorkersRow ? (
        <button
          type="button"
          aria-expanded={open}
          onClick={() => {
            list.toggle(top.id);
          }}
          className={cn(
            ROW,
            POINTED_ROW,
            LOWER_ROW,
            WORKERS_ROW,
            "w-full hover:text-foreground",
          )}
        >
          <Elbow isFirst={threads.length === 0} />
          <ChevronRight
            aria-hidden
            className={cn(
              "size-3 shrink-0 transition-transform motion-reduce:transition-none",
              open && "rotate-90",
            )}
          />
          <WorkerMark className="size-3.5" />
          <span className="truncate">
            {list.showsNumbers
              ? countsByKind(workers.map(({ chat }) => chat))
              : "Workers"}
          </span>
        </button>
      ) : null}
      {open
        ? workers.map(({ chat, depth }) => (
            <ChatRow
              key={chat.id}
              chat={chat}
              side="now"
              list={list}
              description={roleNow(chat, top)}
              className={cn(LOWER_ROW, "text-foreground/75")}
              paddingLeft={rowStart(3.75, 1.375, depth)}
            >
              <ChatMark chat={chat} />
            </ChatRow>
          ))
        : null}
    </>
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
}): ReactNode {
  const { depth, steps } = props;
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
        step === depth && "top-2",
        // From under the mark.
        step > depth && "top-6",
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
  return countOf(
    pairs.reduce((n, pair) => n + countChats(pair.before), 0),
    "chat",
  );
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

function HeadingEnd(props: { readonly children: ReactNode }): ReactNode {
  return (
    <div className="min-w-0 text-muted-foreground @2xl:ml-auto">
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
