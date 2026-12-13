import {
  use,
  useEffect,
  useRef,
  useState,
  type KeyboardEvent,
  type ReactNode,
} from "react";
import type { HostClient } from "@traycer-clients/shared/host-client/host-client";
import type {
  ChatSearchMessageHit,
  ChatSearchMessageMatch,
} from "@traycer/protocol/host/chat-search/schemas";
import { ChevronRightIcon, Lock } from "lucide-react";
import { WorkerMark } from "@/components/task-bots/worker-mark";
import { ThreadMark } from "@/components/task-bots/thread-mark";
import { chatRow } from "@/components/task-bots/chat-rows";
import { taskChatMarkKind } from "@/components/task-bots/task-chat-mark";
import { TaskChatMark } from "@/components/task-bots/task-chat-mark-icon";
import { useMaybeEpicStore } from "@/hooks/use-epic-store";
import { ChatSearchExpandedRows } from "@/components/chat-search/chat-search-expanded-rows";
import {
  ChatSearchCenteredSnippet,
  ChatSearchResultTime,
  SectionContinuation,
} from "@/components/chat-search/chat-search-results-view";
import { PanelSearchField } from "@/components/epic-canvas/sidebar/epic-sidebar-search-field";
import { ComputerNeededState } from "@/components/host/computer-needed-state";
import { BotMascot } from "@/components/task-bots/bot-mascot";
import { AgentSpinningDots } from "@/components/ui/agent-spinning-dots";
import { Button } from "@/components/ui/button";
import { TooltipWrapper } from "@/components/ui/tooltip-wrapper";
import type { ChatSearchBaseRequest } from "@/hooks/chats/use-chat-search-query";
import { useOpenTaskChatSearchHit } from "@/hooks/chats/use-open-task-chat-search-hit";
import { useIsMobileViewport } from "@/hooks/ui/use-mobile-viewport";
import { useVirtualKeyboardInset } from "@/hooks/ui/use-virtual-keyboard-inset";
import { openThread } from "@/lib/bots-in-tasks";
import { taskChatTileRef } from "@/lib/bots-in-tasks/open-task-pane";
import {
  CHAT_POWERS_ROW_LINE,
  type ChatPowers,
} from "@/lib/bots-in-tasks/chat-powers";
import { useChatRowPowers } from "@/lib/bots-in-tasks/use-chat-powers";
import {
  chatSearchRoleLabels,
  formatMatchCount,
} from "@/lib/chat-search/chat-search-results";
import type { ChatTitleKind } from "@/lib/bots-in-tasks/chat-title-kind";
import { isUnlabelledCloudChat } from "@/lib/bots-in-tasks/unlabelled-cloud-chat";
import { displayTitle } from "@/lib/display-title";
import type { HostRpcRegistry } from "@/lib/host";
import { formatChordForDisplay } from "@/lib/keybindings/chord";
import { isMobileApp } from "@/lib/mobile-app";
import { cn } from "@/lib/utils";
import { useChatSearchStore } from "@/stores/chat-search/chat-search-store";
import { useChatTranscriptJumpStore } from "@/stores/chats/chat-transcript-jump-store";
import { useBindingForAction } from "@/stores/settings/keybinding-store";
import type { TaskBotSummary } from "./task-bots-model";
import {
  titleOf,
  type TaskSearchResult,
  type TaskSearchSubject,
} from "./task-bots-search-model";
import { useTaskPanelDrawerClose } from "./task-panel-drawer-context";
import { openAgentChat, openBotTab } from "./task-panel-open";
import { PanelGroupHeading } from "./task-panel-parts";
import { ListNamedByPanelHeaderContext } from "./task-rail-context";
import {
  NotUpdatedLine,
  TeammateLine,
  useNotUpdatedWords,
} from "./task-panel-teammate-rows";
import {
  useOpenCloudTaskChat,
  useTeammateChatLine,
} from "./use-open-cloud-task-chat";
import { useTaskBotsSearch } from "./use-task-bots-search";
import { useThreadDisplayTitle } from "./use-thread-display-title";

/**
 * The Bots panel's search box: always there, Escape clears it. The query is
 * the panel's to keep, so leaving it empty leaves the panel as it was.
 */
export function TaskBotsSearchField(props: {
  readonly value: string;
  readonly onValueChange: (value: string) => void;
  /** Moves each time a search is asked of the panel: the box takes the focus. */
  readonly focusRequest: number;
}): ReactNode {
  const { value, onValueChange, focusRequest } = props;
  const inputRef = useRef<HTMLInputElement>(null);
  useEffect(() => {
    if (focusRequest > 0) inputRef.current?.focus();
  }, [focusRequest]);
  const phone = useIsMobileViewport();
  const inDrawer = useTaskPanelDrawerClose() !== null;
  // Under the column's panel header the box starts the list: nothing above
  // it to tuck under, and a box pulled up would sit over the first row. The
  // gap under it is outside its fill, so the first row's focus ring shows.
  const headingless = use(ListNamedByPanelHeaderContext);
  const onKeyDown = (event: KeyboardEvent<HTMLInputElement>) => {
    // An empty box leaves Escape to whatever holds the panel. The phone's
    // drawer hears Escape before the box does, and leaves a box with text
    // alone itself (`MobileTaskPanelDrawer`).
    if (event.key !== "Escape" || value.length === 0) return;
    event.preventDefault();
    event.stopPropagation();
    onValueChange("");
  };
  return (
    // Held at the top of the panel's scroller, over the rows scrolled under
    // it, in the surface it sits on.
    <div
      data-testid="task-panel-bots-search-bar"
      className={cn(
        "sticky top-0 z-10 pt-1.5 pb-1",
        headingless ? "mb-1" : "-mt-1.5",
        inDrawer ? "bg-popover" : "bg-background",
      )}
    >
      <PanelSearchField
        value={value}
        onValueChange={onValueChange}
        onClear={() => {
          onValueChange("");
          // The caret goes back for typing on; a phone keeps its keyboard down.
          if (!phone) inputRef.current?.focus();
        }}
        onClose={null}
        onKeyDown={onKeyDown}
        ref={inputRef}
        combobox={null}
        placeholder="Search bots and messages…"
        label="Search this task's bots and messages"
        clearLabel="Clear search"
        closeLabel="Close search"
        testIdPrefix="task-panel-bots-search"
        className="h-7"
      />
    </div>
  );
}

/**
 * What the Bots panel shows while its box holds a query: the task's chats
 * whose title matches, and those whose messages do, each named the way the
 * panel names it and opened the way the panel opens it.
 */
export function TaskBotsSearchResults(props: {
  readonly epicId: string;
  readonly sessionHostId: string;
  readonly query: string;
  readonly bots: ReadonlyArray<TaskBotSummary>;
  readonly showArchived: boolean;
  /** The workers that match, as the tree lists them, after the results. */
  readonly workers: ReactNode;
  readonly workerCount: number;
}): ReactNode {
  const { epicId, sessionHostId, query } = props;
  const search = useTaskBotsSearch(props);
  // A worker that matches by its title is the tree's row (`workers`); one
  // that matches by its messages is listed here, with the message.
  const inBots = search.results.inBots.filter(
    (result) => result.subject.kind !== "agent" || result.message !== null,
  );
  const { other } = search.results;
  const { messages } = search;
  const openHit = useOpenTaskChatSearchHit(sessionHostId);
  const openCloud = useOpenCloudTaskChat(epicId);
  const closeDrawer = useTaskPanelDrawerClose();
  const open = (subject: TaskSearchSubject, messageId: string | null) => {
    openSubject(subject, messageId);
    // On a phone the result shows under the drawer, the bot already in front
    // included, so the drawer goes whatever the canvas does.
    if (closeDrawer !== null) closeDrawer();
  };
  const openSubject = (
    subject: TaskSearchSubject,
    messageId: string | null,
  ) => {
    switch (subject.kind) {
      case "bot":
        openBotTab(epicId, subject.chat, sessionHostId);
        break;
      case "thread":
        openThread(epicId, subject.chat.id);
        break;
      case "agent":
        openAgentChat(epicId, sessionHostId, subject.chat);
        break;
      case "teammate-bot":
        openCloud(subject.chat, titleOf(subject), "bots");
        return;
      case "teammate-thread":
        openCloud(subject.chat, titleOf(subject), "side");
        return;
      case "other":
        openHit({ epicId, chatId: subject.chatId, messageId });
        return;
    }
    if (messageId === null) return;
    // Parked under the host the chat's tile reads its jumps under: its owner's
    // for a live tile, the session host's for a published copy.
    const tileHostId = taskChatTileRef({
      taskId: epicId,
      chatId: subject.chat.id,
      name: subject.chat.title,
      ownerHostId: subject.chat.hostId,
      ownerUserId: subject.chat.userId,
      sessionHostId,
    }).hostId;
    useChatTranscriptJumpStore
      .getState()
      .requestJump(tileHostId, subject.chat.id, {
        kind: "message",
        messageId,
      });
  };
  const resultsCount = inBots.length + props.workerCount;
  const total = resultsCount + other.length;
  const resultRow = (result: TaskSearchResult): ReactNode => (
    <SearchResultRow
      key={result.key}
      epicId={epicId}
      sessionHostId={sessionHostId}
      result={result}
      expansionBase={
        result.message === null
          ? null
          : search.expansionBases[result.message.source]
      }
      client={search.client}
      onOpen={open}
    />
  );
  const waiting = messages.kind === "loading";
  return (
    <div className="flex flex-col" data-testid="task-panel-bots-search-results">
      <p className="sr-only" role="status" aria-live="polite">
        {searchStatusLine(total, waiting)}
      </p>
      {/* The matching workers' tree stays mounted while nothing matches:
          it is what counts them. */}
      <section aria-label="Results" className="flex flex-col">
        {resultsCount > 0 ? (
          <PanelGroupHeading
            label="Results"
            count={resultsCount}
            add={null}
            end={<AllTasksLink query={query} />}
          />
        ) : null}
        <ul className="flex flex-col gap-px">{inBots.map(resultRow)}</ul>
        {props.workers}
      </section>
      {other.length > 0 ? (
        <section
          aria-label="Other chats in this task"
          className="flex flex-col"
        >
          <PanelGroupHeading
            label="Other chats in this task"
            count={other.length}
            add={null}
            end={resultsCount > 0 ? null : <AllTasksLink query={query} />}
          />
          <ul className="flex flex-col gap-px">{other.map(resultRow)}</ul>
        </section>
      ) : null}
      {messages.kind === "ready" ? (
        <SectionContinuation
          error={messages.loadMoreError}
          label="Show more matches"
          disabled={messages.loadingMore}
          onShowMore={messages.showMore}
        />
      ) : null}
      {waiting ? (
        <div
          className="flex px-2 py-1.5"
          data-testid="task-panel-bots-search-loading"
        >
          <AgentSpinningDots
            className={undefined}
            tone="muted"
            testId={undefined}
            variant={undefined}
          />
        </div>
      ) : null}
      {messages.kind === "computer-needed" ? (
        <ComputerNeededState testId="task-panel-bots-search-computer-needed" />
      ) : null}
      {messages.kind === "error" ? (
        <p role="alert" className="px-2 py-1.5 text-ui-xs text-destructive">
          {messages.message}
        </p>
      ) : null}
      {total === 0 && !waiting ? (
        <div
          className="flex flex-col gap-1 px-2 py-3 text-ui-xs text-muted-foreground"
          data-testid="task-panel-bots-search-empty"
        >
          <p className="text-foreground">{NO_MATCHES}</p>
          {/* Nothing listed and nothing left to page to: the messages, as
              this panel reads them, matched nothing. */}
          {messages.kind === "ready" &&
          messages.showMore === null &&
          messages.loadMoreError === null ? (
            <p>…and no messages match.</p>
          ) : null}
          <span className="self-start">
            <AllTasksLink query={query} />
          </span>
        </div>
      ) : null}
      {search.messagesUnsupported ? (
        <p
          className="px-2 py-1.5 text-ui-xs text-muted-foreground"
          data-testid="task-panel-bots-search-unsupported"
        >
          Message search isn&apos;t available on this host. Update Traycer Host
          to search messages.
        </p>
      ) : null}
      <KeyboardSpacer />
    </div>
  );
}

const NO_MATCHES = "No bots or chats match your search.";

function searchStatusLine(total: number, waiting: boolean): string {
  if (total > 0) return `${total} ${total === 1 ? "result" : "results"}.`;
  return waiting ? "" : NO_MATCHES;
}

/**
 * In the phone's drawer in a browser, room under the results for the
 * on-screen keyboard, which covers the page rather than shrinking it, so the
 * last result can scroll up above it. The installed app and a browser that
 * shrinks the page leave nothing covered.
 */
function KeyboardSpacer(): ReactNode {
  const inDrawer = useTaskPanelDrawerClose() !== null;
  const inset = useVirtualKeyboardInset();
  if (!inDrawer || isMobileApp() || inset === 0) return null;
  return <div aria-hidden style={{ height: inset }} className="shrink-0" />;
}

/** Hands the query to the search dialog, which searches every task. */
function AllTasksLink(props: { readonly query: string }): ReactNode {
  const openWith = useChatSearchStore((state) => state.openWith);
  const chord = useBindingForAction("app.chat-search.open");
  // A phone has no keyboard to press the shortcut on.
  const phone = useIsMobileViewport();
  return (
    <Button
      variant="link"
      size="inline-xs"
      className="pointer-coarse:min-h-11"
      onClick={() => {
        openWith(
          { query: props.query.trim(), scope: "all-accessible-tasks" },
          Date.now(),
        );
      }}
    >
      All tasks
      {chord === null || phone ? null : (
        <span className="text-muted-foreground">
          {formatChordForDisplay(chord)}
        </span>
      )}
    </Button>
  );
}

interface RowProps {
  readonly epicId: string;
  readonly sessionHostId: string;
  readonly result: TaskSearchResult;
  readonly expansionBase: ChatSearchBaseRequest | null;
  readonly client: HostClient<HostRpcRegistry> | null;
  readonly onOpen: (
    subject: TaskSearchSubject,
    messageId: string | null,
  ) => void;
}

function SearchResultRow(props: RowProps): ReactNode {
  const { subject } = props.result;
  switch (subject.kind) {
    case "bot":
    case "agent":
      return (
        <OwnResultRow {...props} subject={subject} title={titleOf(subject)} />
      );
    case "thread":
      return <ThreadResultRow {...props} subject={subject} />;
    case "teammate-bot":
    case "teammate-thread":
      return <TeammateResultRow {...props} subject={subject} />;
    case "other":
      return <OtherResultRow {...props} subject={subject} />;
  }
}

/**
 * A chat of the task the panel lists under no bot: the mark its tab wears, or
 * the lock when it is read-only or set aside, as the panel's own rows show;
 * no mark for a chat the task does not place.
 */
function OtherResultRow(
  props: RowProps & {
    readonly subject: Extract<TaskSearchSubject, { readonly kind: "other" }>;
  },
): ReactNode {
  const { subject } = props;
  const hostId = useMaybeEpicStore(
    (state) => chatRow(state.chats.byId, subject.chatId)?.hostId ?? null,
    null,
  );
  const chat = { chatId: subject.chatId, ownerUserId: null, hostId };
  const placed = useMaybeEpicStore(
    (state) => taskChatMarkKind(state, chat) !== null,
    false,
  );
  const powers = useChatRowPowers(subject.chatId, hostId);
  const mark =
    powers === "full" ? (
      <TaskChatMark chat={chat} className="size-3.5" fallback={null} />
    ) : (
      <Lock className="size-3.5" aria-hidden />
    );
  return (
    <ResultRowView
      {...props}
      lead={placed ? mark : null}
      title={titleOf(subject)}
      kindLabel={KIND_LABEL[subject.titleKind]}
      line={null}
      lineNamesKind={false}
      openable
      notice={null}
      lineWraps={false}
    />
  );
}

function ThreadResultRow(
  props: RowProps & {
    readonly subject: Extract<TaskSearchSubject, { readonly kind: "thread" }>;
  },
): ReactNode {
  const title = useThreadDisplayTitle({
    epicId: props.epicId,
    thread: props.subject.chat,
    bot: props.subject.bot,
    sessionHostId: props.sessionHostId,
  });
  return <OwnResultRow {...props} title={title} />;
}

/**
 * One of the person's own bots, threads or agents: read-only or set aside as
 * the panel's own row says, and not opened while set aside.
 */
function OwnResultRow(
  props: RowProps & {
    readonly subject: Extract<
      TaskSearchSubject,
      { readonly kind: "bot" | "thread" | "agent" }
    >;
    readonly title: string;
  },
): ReactNode {
  const { subject } = props;
  const powers = useChatRowPowers(subject.chat.id, subject.chat.hostId);
  const kindLine = ownKindLine(subject);
  return (
    <ResultRowView
      {...props}
      lead={ownLead(subject, powers)}
      title={props.title}
      kindLabel={ownKindLabel(subject)}
      line={powers === "full" ? kindLine : CHAT_POWERS_ROW_LINE[powers]}
      lineNamesKind={powers === "full"}
      openable={powers !== "set-aside"}
      notice={null}
      lineWraps={false}
    />
  );
}

function ownLead(
  subject: Extract<
    TaskSearchSubject,
    { readonly kind: "bot" | "thread" | "agent" }
  >,
  powers: ChatPowers,
): ReactNode {
  if (subject.kind === "bot") {
    return (
      <BotMascot
        chatId={subject.chat.id}
        appearance={subject.chat.appearance ?? null}
        size="sm"
      />
    );
  }
  if (powers !== "full") return <Lock className="size-3.5" aria-hidden />;
  // The marks the tabs wear: the thread mark, and an agent's worker mark.
  return subject.kind === "thread" ? (
    <ThreadMark className="size-3.5" />
  ) : (
    <WorkerMark className="size-3.5" />
  );
}

/** What a result is called as a thing, for its accessible name. */
const KIND_LABEL: Readonly<Record<ChatTitleKind, string>> = {
  bot: "Bot",
  thread: "Thread",
  agent: "Worker",
  chat: "Chat",
};

/** A thread's or an agent's kind and bot, as its second line shows them. */
function ownKindLine(
  subject: Extract<
    TaskSearchSubject,
    { readonly kind: "bot" | "thread" | "agent" }
  >,
): string | null {
  switch (subject.kind) {
    case "bot":
      return null;
    case "thread":
      return `Thread · ${displayTitle(subject.bot.title, "bot")}`;
    case "agent":
      return `Worker · ${displayTitle(subject.bot.title, "bot")}`;
  }
}

function ownKindLabel(
  subject: Extract<
    TaskSearchSubject,
    { readonly kind: "bot" | "thread" | "agent" }
  >,
): string {
  switch (subject.kind) {
    case "bot":
      return "Bot";
    case "thread":
      return `Thread of ${displayTitle(subject.bot.title, "bot")}`;
    case "agent":
      return `Worker of ${displayTitle(subject.bot.title, "bot")}`;
  }
}

/**
 * A teammate's bot or thread, read-only and marked as theirs; a bot their
 * computer has not labelled yet carries the list's "Not updated yet" mark and
 * notice, in full in the phone's drawer.
 */
function TeammateResultRow(
  props: RowProps & {
    readonly subject: Extract<
      TaskSearchSubject,
      { readonly kind: "teammate-bot" | "teammate-thread" }
    >;
  },
): ReactNode {
  const { subject } = props;
  const line = useTeammateChatLine(props.epicId, subject.chat);
  const inDrawer = useTaskPanelDrawerClose() !== null;
  const words = useNotUpdatedWords(
    props.epicId,
    subject.chat,
    isUnlabelledCloudChat(subject.chat),
  );
  return (
    <ResultRowView
      {...props}
      lead={
        subject.kind === "teammate-bot" ? (
          <BotMascot
            chatId={subject.chat.identity.chatId}
            appearance={null}
            size="sm"
          />
        ) : (
          <Lock className="size-3.5" aria-hidden />
        )
      }
      title={titleOf(subject)}
      kindLabel={
        subject.kind === "teammate-bot" ? "Teammate's bot" : "Teammate's thread"
      }
      line={
        words === null ? (
          <TeammateLine line={line} />
        ) : (
          <NotUpdatedLine words={words} inDrawer={inDrawer} />
        )
      }
      lineNamesKind={false}
      openable
      notice={words === null || inDrawer ? null : words.notice}
      lineWraps={words !== null && inDrawer}
    />
  );
}

/** `children`, with `notice` on its hover and keyboard focus when there is one. */
function ResultButtonNotice(props: {
  readonly notice: string | null;
  readonly children: ReactNode;
}): ReactNode {
  if (props.notice === null) return props.children;
  return (
    <TooltipWrapper
      label={props.notice}
      side="right"
      sideOffset={undefined}
      align="start"
    >
      {props.children}
    </TooltipWrapper>
  );
}

function ResultRowView(
  props: RowProps & {
    readonly lead: ReactNode;
    readonly title: string;
    /** Read before the title: what the result is. */
    readonly kindLabel: string;
    readonly line: ReactNode;
    /** The line only repeats `kindLabel`, so it is not read again. */
    readonly lineNamesKind: boolean;
    readonly openable: boolean;
    /**
     * A notice the result's hover and keyboard focus show (`PanelRow`'s);
     * `null` for none. A line that says it in full wraps (`lineWraps`).
     */
    readonly notice: string | null;
    readonly lineWraps: boolean;
  },
): ReactNode {
  const { result, onOpen, openable } = props;
  const { subject } = result;
  const match = result.message === null ? null : result.message.match;
  return (
    <li
      className="flex min-w-0 flex-col"
      data-testid="task-panel-bots-search-result"
      data-result-kind={subject.kind}
    >
      <ResultButtonNotice notice={props.notice}>
        <button
          type="button"
          disabled={!openable}
          className="flex w-full min-w-0 items-start gap-2.5 rounded-lg px-2 py-1.5 text-start outline-none enabled:hover:bg-foreground/6 focus-visible:ring-3 focus-visible:ring-ring/50 pointer-coarse:min-h-11"
          onClick={() => {
            onOpen(subject, match === null ? null : match.best.messageId);
          }}
        >
          {props.lead === null ? null : (
            <span className="mt-0.5 flex shrink-0 text-muted-foreground">
              {props.lead}
            </span>
          )}
          <span className="flex min-w-0 flex-1 flex-col gap-0.5">
            <span className="min-w-0 truncate text-ui-sm text-foreground">
              <span className="sr-only">{`${props.kindLabel}: `}</span>
              {props.title}
            </span>
            {props.line === null ? null : (
              <span
                aria-hidden={props.lineNamesKind ? true : undefined}
                className={cn(
                  "min-w-0 text-ui-xs text-muted-foreground",
                  !props.lineWraps && "truncate",
                )}
              >
                {props.line}
              </span>
            )}
          </span>
        </button>
      </ResultButtonNotice>
      {match === null ? null : (
        <ResultMessages
          epicId={props.epicId}
          title={props.title}
          match={match}
          expansionBase={props.expansionBase}
          client={props.client}
          onOpenMessage={
            openable
              ? (messageId) => {
                  onOpen(subject, messageId);
                }
              : null
          }
        />
      )}
    </li>
  );
}

/**
 * A result's matching message under it, its best one, with the rest of its
 * matches behind a toggle the way the Agents panel's search showed them.
 */
function ResultMessages(props: {
  readonly epicId: string;
  readonly title: string;
  readonly match: ChatSearchMessageMatch;
  readonly expansionBase: ChatSearchBaseRequest | null;
  readonly client: HostClient<HostRpcRegistry> | null;
  /** `null` while the chat does not open. */
  readonly onOpenMessage: ((messageId: string) => void) | null;
}): ReactNode {
  const { match, expansionBase, onOpenMessage } = props;
  const [expanded, setExpanded] = useState(false);
  const expandable =
    match.matchCount > 1 && expansionBase !== null && onOpenMessage !== null;
  return (
    <div className="ms-7 me-1 mb-1 flex min-w-0 flex-col rounded-md bg-foreground/4 p-0.5">
      {expanded && expansionBase !== null && onOpenMessage !== null ? (
        <ChatSearchExpandedRows
          client={props.client}
          base={expansionBase}
          chatTitle={props.title}
          epicId={props.epicId}
          chatId={match.chatId}
          best={match.best}
          matchCount={match.matchCount}
          expanded
          variant="compact"
          onOpenMessage={onOpenMessage}
        />
      ) : (
        <BestMessageLine
          hit={match.best}
          onOpen={
            onOpenMessage === null
              ? null
              : () => {
                  onOpenMessage(match.best.messageId);
                }
          }
        />
      )}
      {expandable ? (
        <button
          type="button"
          aria-expanded={expanded}
          className="mx-1 mb-0.5 flex min-h-6 items-center gap-1 self-start rounded-sm px-1.5 text-ui-xs text-muted-foreground tabular-nums outline-none hover:bg-foreground/8 hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring pointer-coarse:min-h-11"
          onClick={() => {
            setExpanded((current) => !current);
          }}
        >
          {formatMatchCount(match.matchCount)}
          <ChevronRightIcon
            aria-hidden
            className={cn("size-3", expanded && "rotate-90")}
          />
        </button>
      ) : null}
    </div>
  );
}

function BestMessageLine(props: {
  readonly hit: ChatSearchMessageHit;
  readonly onOpen: (() => void) | null;
}): ReactNode {
  const { hit, onOpen } = props;
  const role = chatSearchRoleLabels(hit);
  return (
    <button
      type="button"
      disabled={onOpen === null}
      aria-label={`${role.full}: ${hit.snippet.text}`}
      data-testid="task-panel-bots-search-message"
      className="flex w-full min-w-0 items-baseline gap-2 rounded-sm px-2 py-1.5 text-start text-ui-xs outline-none enabled:hover:bg-foreground/6 focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring pointer-coarse:min-h-11 pointer-coarse:items-center"
      onClick={() => {
        onOpen?.();
      }}
    >
      <span className="shrink-0 text-muted-foreground">{role.short}</span>
      <ChatSearchCenteredSnippet hit={hit} />
      <ChatSearchResultTime at={hit.createdAt} />
    </button>
  );
}
