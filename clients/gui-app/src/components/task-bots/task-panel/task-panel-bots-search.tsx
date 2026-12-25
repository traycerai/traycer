import {
  use,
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
import {
  sameChatIdentity,
  taskChatIdentity,
} from "@/components/task-bots/chat-authority";
import { taskChatMarkKind } from "@/components/task-bots/task-chat-mark";
import { TaskChatMark } from "@/components/task-bots/task-chat-mark-icon";
import { useMaybeEpicStore } from "@/hooks/use-epic-store";
import { ChatSearchExpandedRows } from "@/components/chat-search/chat-search-expanded-rows";
import { ChatSearchWaitNote } from "@/components/chat-search/chat-search-wait-note";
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
import type {
  ChatSearchBaseRequest,
  ChatSearchPageError,
} from "@/hooks/chats/use-chat-search-query";
import type { ChatTitleSearch } from "@/hooks/chats/use-chat-title-search";
import { useCloudChatViewerId } from "@/hooks/chats/use-cloud-chat-queries";
import { useOpenTaskChatSearchHit } from "@/hooks/chats/use-open-task-chat-search-hit";
import { useIsMobileViewport } from "@/hooks/ui/use-mobile-viewport";
import { useVirtualKeyboardInsetWhen } from "@/hooks/ui/use-virtual-keyboard-inset";
import { openThread } from "@/lib/bots-in-tasks";
import { MobileTileOpenTargetContext } from "@/lib/canvas/tile-open/mobile-tile-open-target-context";
import { taskChatTileRef } from "@/lib/bots-in-tasks/open-task-pane";
import {
  CHAT_POWERS_ROW_LINE,
  omitsTeamMigrationLine,
  type ChatPowers,
} from "@/lib/bots-in-tasks/chat-powers";
import { useChatRowPowers } from "@/lib/bots-in-tasks/use-chat-powers";
import {
  chatSearchHitJumpTarget,
  chatSearchRoleLabels,
  formatMatchCount,
} from "@/lib/chat-search/chat-search-results";
import type { ChatTitleKind } from "@/lib/bots-in-tasks/chat-title-kind";
import { isUnlabelledCloudChat } from "@/lib/bots-in-tasks/unlabelled-cloud-chat";
import { displayTitle } from "@/lib/display-title";
import type { HostRpcRegistry } from "@/lib/host";
import { formatChordForDisplay } from "@/lib/keybindings/chord";
import { cloudChatViewerIdSnapshot } from "@/lib/chats/cloud-chat-list-cache";
import { isMobileApp } from "@/lib/mobile-app";
import {
  getEpicSessionHandleHostId,
  getOpenEpicRegistry,
} from "@/lib/registries/epic-session-registry";
import { cn } from "@/lib/utils";
import { useChatSearchStore } from "@/stores/chat-search/chat-search-store";
import { useChatTranscriptJumpStore } from "@/stores/chats/chat-transcript-jump-store";
import {
  CHAT_ARCHIVE_VISIBILITY,
  useChatArchiveVisibility,
} from "@/stores/epics/left-panel-store";
import { isProvisionalRecordRow } from "@/stores/epics/open-epic/record-stand-ins";
import { useShownChord } from "@/stores/settings/keybinding-store";
import type { TaskBotSummary, TaskChatRow } from "./task-bots-model";
import {
  heldChatIs,
  titleOf,
  type TaskSearchChatIdentity,
  type TaskSearchResult,
  type TaskSearchSubject,
} from "./task-bots-search-model";
import { useTaskPanelDrawerClose } from "./task-panel-drawer-context";
import { openAgentChat, openBotTab, openTaskChatAs } from "./task-panel-open";
import { PanelGroupHeading } from "./task-panel-parts";
import { ListNamedByPanelHeaderContext } from "./task-rail-context";
import { NotUpdatedLine, TeammateLine } from "./task-panel-teammate-rows";
import { useNotUpdatedWords } from "./use-not-updated-words";
import {
  useOpenCloudTaskChat,
  useTeammateChatLine,
} from "./use-open-cloud-task-chat";
import {
  TaskPanelVirtualList,
  type PanelMountedRow,
  type PanelVirtualRow,
} from "./task-panel-virtual-list";
import { useVirtualRowPin } from "./task-panel-virtual-row-pins";
import { usePanelSetAside } from "./use-panel-set-aside";
import {
  useTaskBotsSearch,
  type TaskBotsMessageSearch,
  type TaskBotsSearch,
} from "./use-task-bots-search";
import { useThreadDisplayTitle } from "./use-thread-display-title";

/**
 * The Bots panel's search box: always there, Escape clears it. The query is
 * the panel's to keep, so leaving it empty leaves the panel as it was.
 */
export function TaskBotsSearchField(props: {
  readonly value: string;
  readonly onValueChange: (value: string) => void;
}): ReactNode {
  const { value, onValueChange } = props;
  const inputRef = useRef<HTMLInputElement>(null);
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
        "sticky top-0 z-10 mb-1 pt-1.5 pb-1",
        !headingless && "-mt-1.5",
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
 * panel names it and opened the way the panel opens it. Like the list, it
 * mounts only the rows in and near view.
 */
export function TaskBotsSearchList(props: {
  readonly epicId: string;
  readonly sessionHostId: string;
  readonly query: string;
  readonly bots: ReadonlyArray<TaskBotSummary>;
}): ReactNode {
  const { epicId, sessionHostId, query } = props;
  const showArchived =
    useChatArchiveVisibility(epicId) !== CHAT_ARCHIVE_VISIBILITY.Unarchived;
  const search = useTaskBotsSearch({ ...props, showArchived });
  const { inBots, other } = search.results;
  const { messages, titles } = search;
  const openHit = useOpenTaskChatSearchHit(sessionHostId);
  const mobileTarget = use(MobileTileOpenTargetContext);
  const openCloud = useOpenCloudTaskChat(epicId, mobileTarget);
  const closeDrawer = useTaskPanelDrawerClose();
  const isSetAside = usePanelSetAside();
  const viewerUserId = useCloudChatViewerId();
  const open = (
    subject: TaskSearchSubject,
    hit: ChatSearchMessageHit | null,
    identity: TaskSearchChatIdentity | null,
  ) => {
    const drawn = {
      epicId,
      sessionHostId,
      viewerUserId,
      served: titles.kind !== "unserved",
    };
    if (!heldAsDrawn(drawn, subject, identity)) return;
    openSubject(subject, hit, identity);
    // On a phone the result shows under the drawer, the bot already in front
    // included, so the drawer goes whatever the canvas does.
    if (closeDrawer !== null) closeDrawer();
  };
  const openSubject = (
    subject: TaskSearchSubject,
    hit: ChatSearchMessageHit | null,
    identity: TaskSearchChatIdentity | null,
  ) => {
    switch (subject.kind) {
      case "bot":
        openBotTab(epicId, subject.chat, sessionHostId, mobileTarget);
        break;
      case "thread":
        openThread(epicId, subject.chat.id, mobileTarget);
        break;
      case "agent":
        openAgentChat(epicId, sessionHostId, subject.chat, mobileTarget);
        break;
      case "teammate-bot":
        openCloud(subject.chat, titleOf(subject), "bots");
        return;
      case "teammate-thread":
        openCloud(subject.chat, titleOf(subject), "side");
        return;
      case "other":
        if (hit === null && identity !== null) {
          // A name the host found: the chat itself, on its own computer, read
          // by id first while the task does not hold it.
          openTaskChatAs(
            epicId,
            {
              id: identity.chatId,
              hostId: identity.hostId,
              userId: identity.ownerUserId,
            },
            mobileTarget,
          );
          return;
        }
        openHit({
          epicId,
          chatId: subject.chatId,
          messageId: hit === null ? null : hit.messageId,
        });
        // The route parks a plain `message` jump for the hit, on the session
        // host and synchronously; a bot's reply replaces it with its own, so
        // an archived bot or thread lands on the send as an open one does.
        if (hit !== null && hit.tier === "reply") {
          useChatTranscriptJumpStore
            .getState()
            .requestJump(
              sessionHostId,
              subject.chatId,
              chatSearchHitJumpTarget(hit),
            );
        }
        return;
    }
    if (hit === null) return;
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
      .requestJump(tileHostId, subject.chat.id, chatSearchHitJumpTarget(hit));
  };
  const total = inBots.length + other.length;
  const groups = [
    { label: "Results", results: inBots },
    { label: "Other bots and threads in this task", results: other },
  ].filter((group) => group.results.length > 0);
  const waiting =
    messages.kind === "loading" ||
    (messages.kind === "ready" && messages.loadingMore) ||
    titles.kind === "loading" ||
    search.titlesPending;
  const failing = messages.kind === "loading" && messages.failing;
  const showsEmpty = emptyVerdictShows(total, waiting, search);
  const rows: PanelVirtualRow[] = [];
  const places = new Map<string, SearchRowPlace>();
  const focusable = new Set<string>();
  if (titles.kind === "failed") {
    focusable.add("search-title-error");
    rows.push({
      key: "search-title-error",
      nodeId: null,
      estimate: 28,
      content: (
        <SectionContinuation
          error={{ message: TITLE_SEARCH_FAILED, retry: once(titles.retry) }}
          label=""
          disabled={false}
          onShowMore={null}
        />
      ),
    });
  }
  groups.forEach((group, index) => {
    const headingKey = `search-heading:${group.label}`;
    places.set(headingKey, { label: group.label, heading: true });
    if (index === 0) focusable.add(headingKey);
    rows.push({
      key: headingKey,
      nodeId: null,
      estimate: 28,
      content: (
        <PanelGroupHeading
          label={group.label}
          count={group.results.length}
          add={null}
          end={index === 0 ? <AllTasksLink query={query} /> : null}
        />
      ),
    });
    group.results.forEach((result, position) => {
      const key = `search-result:${result.key}`;
      places.set(key, { label: group.label, heading: false });
      if (opensFromList(result.subject, isSetAside)) focusable.add(key);
      rows.push({
        key,
        nodeId: null,
        estimate:
          RESULT_ESTIMATE + (result.message === null ? 0 : MESSAGE_ESTIMATE),
        content: (
          <SearchResultRow
            epicId={epicId}
            sessionHostId={sessionHostId}
            rowKey={key}
            result={result}
            position={position + 1}
            setSize={group.results.length}
            expansionBase={
              result.message === null
                ? null
                : search.expansionBases[result.message.source]
            }
            client={search.client}
            onOpen={(subject, hit) => {
              open(subject, hit, result.identity);
            }}
          />
        ),
      });
    });
  });
  const more = searchContinuation(titles, messages);
  if (more !== null) {
    focusable.add("search-more");
    rows.push({
      key: "search-more",
      nodeId: null,
      estimate: 28,
      content: (
        <div className="flex flex-col">
          <SectionContinuation
            error={null}
            label="Show more matches"
            disabled={more.loading}
            onShowMore={more.showMore}
          />
          <SectionContinuation
            error={more.titleError}
            label=""
            disabled={false}
            onShowMore={null}
          />
          <SectionContinuation
            error={more.messageError}
            label=""
            disabled={false}
            onShowMore={null}
          />
        </div>
      ),
    });
  }
  if (waiting) {
    rows.push({
      key: "search-loading",
      nodeId: null,
      estimate: 32,
      content: (
        <div
          className="flex items-center gap-2 px-2 py-1.5"
          data-testid="task-panel-bots-search-loading"
        >
          <AgentSpinningDots
            className={undefined}
            tone="muted"
            testId={undefined}
            variant={undefined}
          />
          <ChatSearchWaitNote key={query} failing={failing} brief={null} />
        </div>
      ),
    });
  }
  if (messages.kind === "computer-needed") {
    focusable.add("search-computer-needed");
    rows.push({
      key: "search-computer-needed",
      nodeId: null,
      estimate: 40,
      content: (
        <ComputerNeededState testId="task-panel-bots-search-computer-needed" />
      ),
    });
  }
  if (messages.kind === "error") {
    rows.push({
      key: "search-error",
      nodeId: null,
      estimate: 28,
      content: (
        <p role="alert" className="px-2 py-1.5 text-ui-xs text-destructive">
          {messages.message}
        </p>
      ),
    });
  }
  if (titles.kind === "unsearchable") {
    rows.push({
      key: "search-title-too-long",
      nodeId: null,
      estimate: 28,
      content: (
        <p
          className="px-2 py-1.5 text-ui-xs text-muted-foreground"
          data-testid="task-panel-bots-search-too-long"
        >
          {TITLE_SEARCH_TOO_LONG}
        </p>
      ),
    });
  }
  if (showsEmpty) {
    focusable.add("search-empty");
    rows.push({
      key: "search-empty",
      nodeId: null,
      estimate: 72,
      content: (
        <SearchEmptyState
          query={query}
          unshown={search.titlesUnshown}
          messagesNone={
            messages.kind === "ready" &&
            messages.showMore === null &&
            messages.loadMoreError === null
          }
        />
      ),
    });
  }
  if (search.messagesUnsupported) {
    rows.push({
      key: "search-unsupported",
      nodeId: null,
      estimate: 40,
      content: (
        <p
          className="px-2 py-1.5 text-ui-xs text-muted-foreground"
          data-testid="task-panel-bots-search-unsupported"
        >
          Message search isn&apos;t available on this host. Update Traycer Host
          to search messages.
        </p>
      ),
    });
  }
  return (
    <>
      <p className="sr-only" role="status" aria-live="polite">
        {searchStatusLine(total, showsEmpty, search.titlesUnshown)}
      </p>
      <TaskPanelVirtualList
        rows={rows}
        testId="task-panel-bots-search-results"
        // A reveal lands on a list row: the panel clears the query for it.
        revealActive={false}
        canFocusRow={(key) => focusable.has(key)}
        arrange={(mounted) => inGroups(mounted, places)}
        regionRef={null}
      />
      <KeyboardSpacer />
    </>
  );
}

/**
 * A result's height on a phone, where results are scrolled most: its
 * finger-sized button and the 1px above it. Estimating below what a row
 * measures grows the list's end under someone who scrolled to it.
 */
const RESULT_ESTIMATE = 45;
/** What a result's matching message adds under it on a phone. */
const MESSAGE_ESTIMATE = 52;

/** Where a result row sits: under its group's heading, or the heading itself. */
interface SearchRowPlace {
  readonly label: string;
  readonly heading: boolean;
}

/**
 * The mounted rows, each group's inside its labelled region with its results
 * in one list; each result says its place in the whole group. A result's
 * item sits in the list's own row element, a plain `div` that the
 * accessibility tree passes through, so the items stay the list's.
 */
function inGroups(
  rows: ReadonlyArray<PanelMountedRow>,
  places: ReadonlyMap<string, SearchRowPlace>,
): ReactNode[] {
  const drawn: ReactNode[] = [];
  let index = 0;
  while (index < rows.length) {
    const place = places.get(rows[index].key);
    if (place === undefined) {
      drawn.push(rows[index].node);
      index += 1;
      continue;
    }
    const headings: ReactNode[] = [];
    const results: ReactNode[] = [];
    while (
      index < rows.length &&
      places.get(rows[index].key)?.label === place.label
    ) {
      const row = rows[index];
      (places.get(row.key)?.heading === true ? headings : results).push(
        row.node,
      );
      index += 1;
    }
    drawn.push(
      <section key={`group:${place.label}`} aria-label={place.label}>
        {headings}
        {results.length === 0 ? null : <ul>{results}</ul>}
      </section>,
    );
  }
  return drawn;
}

/** Whether a result opens, and so holds a button the keyboard reaches. */
function opensFromList(
  subject: TaskSearchSubject,
  isSetAside: (chat: TaskChatRow) => boolean,
): boolean {
  switch (subject.kind) {
    case "bot":
    case "thread":
    case "agent":
      return !isSetAside(subject.chat);
    case "teammate-bot":
    case "teammate-thread":
    case "other":
      return true;
  }
}

const NO_MATCHES = "No bots or threads match your search.";
const SOME_UNSHOWN = "Some matches couldn’t be shown.";
const TITLE_SEARCH_FAILED = "Couldn’t search bot and thread names.";
const TITLE_SEARCH_TOO_LONG =
  "Shorten your search to find bot and thread names.";

function searchStatusLine(
  total: number,
  showsEmpty: boolean,
  unshown: boolean,
): string {
  if (total > 0) return `${total} ${total === 1 ? "result" : "results"}.`;
  if (!showsEmpty) return "";
  return unshown ? SOME_UNSHOWN : NO_MATCHES;
}

/**
 * The search's answer when it lists nothing: that nothing matches, or, where
 * a host's title named a chat of the person's own the task has not come to
 * hold (`unshown`), that some matches could not be shown.
 */
function SearchEmptyState(props: {
  readonly query: string;
  readonly unshown: boolean;
  /** The messages, as this panel reads them, matched nothing. */
  readonly messagesNone: boolean;
}): ReactNode {
  return (
    <div
      className="flex flex-col gap-1 px-2 py-3 text-ui-xs text-muted-foreground"
      data-testid="task-panel-bots-search-empty"
    >
      <p className="text-foreground">
        {props.unshown ? SOME_UNSHOWN : NO_MATCHES}
      </p>
      {props.messagesNone && !props.unshown ? (
        <p>…and no messages match.</p>
      ) : null}
      <span className="self-start">
        <AllTasksLink query={props.query} />
      </span>
    </div>
  );
}

/**
 * Whether nothing matches. Where the panel matches titles itself, once the
 * messages have answered and no page of them is on its way. Where the host
 * matches them, only once both halves have answered all of their pages
 * without failing: a pending, failed or unfinished half, or text too long to
 * search, says nothing about the rest. Nor does it while the chats its titles
 * name may yet draw (`titlesPending`), which `waiting` counts.
 */
function emptyVerdictShows(
  total: number,
  waiting: boolean,
  search: TaskBotsSearch,
): boolean {
  const { titles, messages } = search;
  if (total > 0 || waiting) return false;
  if (messages.kind === "ready" && messages.loadingMore) return false;
  if (titles.kind === "unserved") return true;
  const titlesDone =
    titles.kind === "idle" ||
    (titles.kind === "ready" && titles.more.kind === "none");
  const messagesDone =
    messages.kind === "absent" ||
    (messages.kind === "ready" &&
      messages.showMore === null &&
      messages.loadMoreError === null);
  return titlesDone && messagesDone;
}

/**
 * Whether a result still names the chat the task holds under its id, as it
 * was drawn on `sessionHostId`, the session's host then: the task may since
 * hold another owner's chat, or one on another computer, under that id, or
 * have moved to another host, whose hostless chats are on it. The result
 * opens none of those.
 *
 * A result a host's title row named (`identity`) is that chat exactly, read
 * on the live session; until the task holds it, it opens by that identity.
 * Any other result of a held chat is the chat as it was drawn, and a
 * teammate's, or one found by message alone, opens by its own.
 */
function heldAsDrawn(
  drawn: DrawnSession,
  subject: TaskSearchSubject,
  identity: TaskSearchChatIdentity | null,
): boolean {
  if (identity !== null) return heldIsIdentity(drawn, subject, identity);
  const drawnChat = drawnHeldChat(subject);
  if (drawnChat !== null) return heldIsDrawnChat(drawn, drawnChat);
  // A hit in a chat the panel places nowhere opens that chat by its id: not
  // one a replaced session shows under it, where a host answered the search.
  return (
    subject.kind !== "other" ||
    !drawn.served ||
    !shownByReplacedSession(drawn.epicId, subject.chatId)
  );
}

/** Whether the task's chat under `chatId` is a row a replaced session shows. */
function shownByReplacedSession(epicId: string, chatId: string): boolean {
  const handle = getOpenEpicRegistry().peek(epicId);
  return (
    handle !== null && isProvisionalRecordRow(handle.store.getState(), chatId)
  );
}

/** The session a result was drawn in: the task, its host then, and viewer. */
interface DrawnSession {
  readonly epicId: string;
  readonly sessionHostId: string;
  readonly viewerUserId: string;
  /** A host answered the search's titles. */
  readonly served: boolean;
}

/**
 * Whether the task still holds the chat `identity` names, read on the live
 * session and for the viewer who drew the result: another viewer since opens
 * nothing, and nor does a row a replaced session showed under the id, which
 * this session has not answered for.
 */
function heldIsIdentity(
  drawn: DrawnSession,
  subject: TaskSearchSubject,
  identity: TaskSearchChatIdentity,
): boolean {
  const viewerUserId = cloudChatViewerIdSnapshot();
  if (viewerUserId !== drawn.viewerUserId) return false;
  const handle = getOpenEpicRegistry().peek(drawn.epicId);
  if (handle === null) return false;
  const state = handle.store.getState();
  if (isProvisionalRecordRow(state, identity.chatId)) return false;
  const held = chatRow(state.chats.byId, identity.chatId);
  // A chat the task does not hold opens by its identity, read by id first.
  if (held === null) return subject.kind === "other";
  return heldChatIs(held, identity, {
    sessionHostId: getEpicSessionHandleHostId(handle),
    viewerUserId,
  });
}

/**
 * Whether the task still holds `chat` as it was drawn. Where a host answered
 * the search, a row a replaced session still shows under the id is not it.
 */
function heldIsDrawnChat(drawn: DrawnSession, chat: TaskChatRow): boolean {
  const handle = getOpenEpicRegistry().peek(drawn.epicId);
  if (handle === null) return false;
  const state = handle.store.getState();
  if (drawn.served && isProvisionalRecordRow(state, chat.id)) return false;
  const held = chatRow(state.chats.byId, chat.id);
  if (held === null) return false;
  const live = taskChatIdentity(held, getEpicSessionHandleHostId(handle));
  const then = taskChatIdentity(chat, drawn.sessionHostId);
  return live.hostId === then.hostId && live.userId === then.userId;
}

/** The held chat a result was drawn from, `null` for one drawn otherwise. */
function drawnHeldChat(subject: TaskSearchSubject): TaskChatRow | null {
  switch (subject.kind) {
    case "bot":
    case "thread":
    case "agent":
      return subject.chat;
    case "teammate-bot":
    case "teammate-thread":
    case "other":
      return null;
  }
}

/** `run`, once: a second press before the row redraws does nothing. */
function once(run: () => void): () => void {
  let ran = false;
  return () => {
    if (ran) return;
    ran = true;
    run();
  };
}

/** `error` with a Retry that asks its page once per draw. */
function retryOnce(
  error: ChatSearchPageError | null,
): ChatSearchPageError | null {
  return error === null ? null : { ...error, retry: once(error.retry) };
}

/** The one row that pages both halves, and each half's own failure. */
interface SearchContinuation {
  /**
   * Asks the next page of each half that has one and has not failed; a
   * no-op while one is on its way, as the row is disabled then.
   */
  readonly showMore: (() => void) | null;
  readonly loading: boolean;
  readonly titleError: ChatSearchPageError | null;
  readonly messageError: ChatSearchPageError | null;
}

/** Where one half of the search stands on its next page. */
interface HalfContinuation {
  readonly advance: (() => void) | null;
  readonly loading: boolean;
  readonly error: ChatSearchPageError | null;
}

const NO_NEXT_PAGE: HalfContinuation = {
  advance: null,
  loading: false,
  error: null,
};

/**
 * How the search pages on: one "Show more matches" that moves each healthy
 * half on by a page, and a Retry for each half whose last page failed, which
 * asks that page again and moves the other half on by nothing. `null` once
 * neither half has anything left to page.
 */
function searchContinuation(
  titles: ChatTitleSearch,
  messages: TaskBotsMessageSearch,
): SearchContinuation | null {
  const title = titleContinuation(titles);
  const message = messageContinuation(messages);
  const advances: Array<() => void> = [];
  if (title.advance !== null) advances.push(title.advance);
  if (message.advance !== null) advances.push(message.advance);
  const loading = title.loading || message.loading;
  const failed = title.error !== null || message.error !== null;
  if (advances.length === 0 && !loading && !failed) return null;
  return {
    showMore:
      advances.length === 0 && !loading
        ? null
        : once(() => {
            for (const advance of advances) advance();
          }),
    loading,
    titleError: retryOnce(title.error),
    messageError: retryOnce(message.error),
  };
}

function titleContinuation(titles: ChatTitleSearch): HalfContinuation {
  if (titles.kind !== "ready") return NO_NEXT_PAGE;
  const { more } = titles;
  switch (more.kind) {
    case "none":
      return NO_NEXT_PAGE;
    case "available":
      return { advance: more.load, loading: false, error: null };
    case "loading":
      return { advance: null, loading: true, error: null };
    case "failed":
      return {
        advance: null,
        loading: false,
        error: { message: TITLE_SEARCH_FAILED, retry: more.retry },
      };
  }
}

function messageContinuation(
  messages: TaskBotsMessageSearch,
): HalfContinuation {
  if (messages.kind !== "ready") return NO_NEXT_PAGE;
  const error = messages.loadMoreError;
  return {
    advance: error === null ? messages.showMore : null,
    loading: messages.loadingMore,
    error,
  };
}

/**
 * In the phone's drawer in a browser, room under the results for the
 * on-screen keyboard, which covers the page rather than shrinking it, so the
 * last result can scroll up above it. The installed app and a browser that
 * shrinks the page leave nothing covered.
 */
function KeyboardSpacer(): ReactNode {
  const inDrawer = useTaskPanelDrawerClose() !== null;
  const inset = useVirtualKeyboardInsetWhen(inDrawer && !isMobileApp());
  if (inset === 0) return null;
  return <div aria-hidden style={{ height: inset }} className="shrink-0" />;
}

/** Hands the query to the search dialog, which searches every task. */
function AllTasksLink(props: { readonly query: string }): ReactNode {
  const openWith = useChatSearchStore((state) => state.openWith);
  const chord = useShownChord("app.chat-search.open");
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
  /** The list row it is drawn in, kept mounted while its matches are open. */
  readonly rowKey: string;
  readonly result: TaskSearchResult;
  /** Its place in its group's results, from 1, and their number. */
  readonly position: number;
  readonly setSize: number;
  readonly expansionBase: ChatSearchBaseRequest | null;
  readonly client: HostClient<HostRpcRegistry> | null;
  readonly onOpen: (
    subject: TaskSearchSubject,
    hit: ChatSearchMessageHit | null,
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
  const { subject, sessionHostId } = props;
  const { identity } = props.result;
  const viewerUserId = useCloudChatViewerId();
  // The chat the task holds under the row's id, while it is the row's: one
  // of another owner, or on another computer, lends the row neither its mark
  // nor its powers. A host's title row names its chat exactly.
  const held = useMaybeEpicStore((state) => {
    const row = chatRow(state.chats.byId, subject.chatId);
    if (row === null || isProvisionalRecordRow(state, subject.chatId)) {
      return null;
    }
    const isRow =
      identity === null
        ? sameChatIdentity(taskChatIdentity(row, sessionHostId), {
            id: subject.chatId,
            hostId: subject.hostId,
            userId: subject.ownerUserId,
          })
        : heldChatIs(row, identity, { sessionHostId, viewerUserId });
    return isRow ? row : null;
  }, null);
  const hostId = held === null ? subject.hostId : held.hostId;
  const chat = {
    chatId: subject.chatId,
    ownerUserId: subject.ownerUserId,
    hostId,
  };
  const placed = useMaybeEpicStore(
    (state) => held !== null && taskChatMarkKind(state, chat) !== null,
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
  const title = useThreadDisplayTitle(props.subject.chat);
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
  const omitMigration = omitsTeamMigrationLine(
    powers,
    subject.kind === "bot" && subject.ordinaryTeamChat === true,
  );
  return (
    <ResultRowView
      {...props}
      lead={ownLead(subject, powers, props.epicId)}
      title={props.title}
      kindLabel={ownKindLabel(subject)}
      line={
        powers === "full" || omitMigration
          ? kindLine
          : CHAT_POWERS_ROW_LINE[powers]
      }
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
  epicId: string,
): ReactNode {
  if (subject.kind === "bot") {
    return (
      <BotMascot
        chatId={subject.chat.id}
        appearance={subject.chat.appearance ?? null}
        taskId={epicId}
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
  const teammate = useTeammateChatLine(props.epicId, subject.chat);
  const threadLead = teammate.locked ? (
    <Lock className="size-3.5" aria-hidden />
  ) : (
    <ThreadMark className="size-3.5" />
  );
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
            taskId={null}
            size="sm"
          />
        ) : (
          threadLead
        )
      }
      title={titleOf(subject)}
      kindLabel={
        subject.kind === "teammate-bot" ? "Teammate's bot" : "Teammate's thread"
      }
      line={
        words === null ? (
          <TeammateLine {...teammate} />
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
      // The list mounts the results in and near view; these say where in
      // the whole group this one is.
      aria-posinset={props.position}
      aria-setsize={props.setSize}
      // The 1px between results, in the row the list measures.
      className={cn("flex min-w-0 flex-col", props.position > 1 && "pt-px")}
      data-testid="task-panel-bots-search-result"
      data-result-kind={subject.kind}
    >
      <ResultButtonNotice notice={props.notice}>
        <button
          type="button"
          disabled={!openable}
          className="flex w-full min-w-0 items-start gap-2.5 rounded-lg px-2 py-1.5 text-start outline-none enabled:hover:bg-foreground/6 focus-visible:ring-3 focus-visible:ring-ring/50 pointer-coarse:min-h-11"
          onClick={() => {
            onOpen(subject, match === null ? null : match.best);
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
          rowKey={props.rowKey}
          title={props.title}
          match={match}
          expansionBase={props.expansionBase}
          client={props.client}
          onOpenMessage={
            openable
              ? (hit) => {
                  onOpen(subject, hit);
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
  readonly rowKey: string;
  readonly title: string;
  readonly match: ChatSearchMessageMatch;
  readonly expansionBase: ChatSearchBaseRequest | null;
  readonly client: HostClient<HostRpcRegistry> | null;
  /** `null` while the chat does not open. */
  readonly onOpenMessage: ((hit: ChatSearchMessageHit) => void) | null;
}): ReactNode {
  const { match, expansionBase, onOpenMessage } = props;
  const [expanded, setExpanded] = useState(false);
  // Its open matches and the pages loaded into them outlast a scroll away.
  useVirtualRowPin(props.rowKey, expanded);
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
          lead="role"
          onOpenMessage={onOpenMessage}
        />
      ) : (
        <BestMessageLine
          hit={match.best}
          onOpen={
            onOpenMessage === null
              ? null
              : () => {
                  onOpenMessage(match.best);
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
