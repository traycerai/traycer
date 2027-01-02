import { ShowWorkersContext } from "./panel-worker-context";
import { useChatRowMove } from "@/hooks/chats/use-chat-row-move";
import { BotStateMarks } from "./bot-state-marks";
import { useMaybeOpenEpicHandle } from "@/providers/use-open-epic-handle";
import {
  createContext,
  memo,
  use,
  useCallback,
  useDeferredValue,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  type KeyboardEvent,
  type ReactNode,
} from "react";
import { useAuthStore, signedInUserId } from "@/stores/auth/auth-store";
import type { SearchPeer } from "./task-message-pages";
import {
  CHAT_SEARCH_MAX_QUERY_CHARS,
  type ChatSearchMessageHit,
  type ChatSearchMessageMatch,
} from "@traycer/protocol/host/chat-search/schemas";
import { ChevronRightIcon, Lock } from "lucide-react";
import { WorkerMark } from "@/components/task-bots/worker-mark";
import { ThreadMark } from "@/components/task-bots/thread-mark";
import { chatRow } from "@/components/task-bots/chat-rows";
import { taskChatMarkKind } from "@/components/task-bots/task-chat-mark";
import { TaskChatMark } from "@/components/task-bots/task-chat-mark-icon";
import { useMaybeEpicStore } from "@/hooks/use-epic-store";
import { ChatSearchExpandedRows } from "@/components/chat-search/chat-search-expanded-rows";
import { ChatSearchWaitNote } from "@/components/chat-search/chat-search-wait-note";
import {
  ChatSearchCenteredSnippet,
  ChatSearchWriterLabel,
  ChatSearchResultTime,
  SectionContinuation,
} from "@/components/chat-search/chat-search-results-view";
import { PanelSearchField } from "@/components/epic-canvas/sidebar/epic-sidebar-search-field";

import { BotMascot } from "@/components/task-bots/bot-mascot";
import { AgentSpinningDots } from "@/components/ui/agent-spinning-dots";
import { Button } from "@/components/ui/button";
import { TooltipWrapper } from "@/components/ui/tooltip-wrapper";
import type { ChatSearchBaseRequest } from "@/hooks/chats/use-chat-search-query";
import { useOpenTaskChatSearchHit } from "@/hooks/chats/use-open-task-chat-search-hit";
import { useIsMobileViewport } from "@/hooks/ui/use-mobile-viewport";
import {
  surfaceLiftsForKeyboard,
  useVirtualKeyboardInsetWhen,
} from "@/hooks/ui/use-virtual-keyboard-inset";
import { openThread } from "@/lib/bots-in-tasks";
import { MobileTileOpenTargetContext } from "@/lib/canvas/tile-open/mobile-tile-open-target-context";
import { openTaskChatInPane } from "@/lib/bots-in-tasks/open-task-pane";
import {
  CHAT_POWERS_ROW_LINE,
  omitsTeamMigrationLine,
  type ChatPowers,
} from "@/lib/bots-in-tasks/chat-powers";
import { useChatRowPowers } from "@/lib/bots-in-tasks/use-chat-powers";
import {
  chatSearchGroupKey,
  chatSearchHitJumpTarget,
  chatSearchOpenTarget,
  chatSearchRoleLabels,
  formatMatchCount,
} from "@/lib/chat-search/chat-search-results";
import type { ChatTitleKind } from "@/lib/bots-in-tasks/chat-title-kind";
import { isUnlabelledCloudChat } from "@/lib/bots-in-tasks/unlabelled-cloud-chat";
import { displayTitle } from "@/lib/display-title";

import { formatChordForDisplay } from "@/lib/keybindings/chord";
import { cn } from "@/lib/utils";
import { useChatSearchStore } from "@/stores/chat-search/chat-search-store";
import { requestPlacedTranscriptJump } from "@/lib/chats/request-placed-transcript-jump";
import {
  CHAT_ARCHIVE_VISIBILITY,
  useChatArchiveVisibility,
} from "@/stores/epics/left-panel-store";
import { useShownChord } from "@/stores/settings/keybinding-store";
import type { TaskBotSummary, TaskChatRow } from "./task-bots-model";
import {
  titleOf,
  type TaskSearchResult,
  type TaskSearchSubject,
} from "./task-bots-search-model";
import { useTaskPanelDrawerClose } from "./task-panel-drawer-context";
import { openAgentChat, openBotTab } from "./task-panel-open";
import { PanelGroupHeading, PanelLoadingRows } from "./task-panel-parts";
import {
  BotListStatusContext,
  BotsAheadContext,
  TaskRailBotsContext,
  TaskBotsSearchDraftContext,
  ListNamedByPanelHeaderContext,
} from "./task-rail-context";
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
import {
  usePanelSetAside,
  usePanelCanOpen,
  usePanelRowPowers,
  type PanelChatIdentity,
} from "./use-panel-set-aside";
import {
  useTaskBotsSearch,
  type TaskBotsMessageSearch,
} from "./use-task-bots-search";
import { useThreadDisplayTitle } from "./use-thread-display-title";

/**
 * The Bots panel's search box: always there, Escape clears it. The query is
 * the panel's to keep, so leaving it empty leaves the panel as it was.
 */
export function TaskBotsSearchField(props: {
  readonly epicId: string;
  readonly value: string;
  readonly onValueChange: (value: string) => void;
}): ReactNode {
  const { value, onValueChange } = props;
  const inputRef = useRef<HTMLInputElement>(null);
  const draft = use(TaskBotsSearchDraftContext);
  const sessionOpen = useMaybeOpenEpicHandle() !== null;
  const { epicId } = props;
  useLayoutEffect(() => {
    const field = inputRef.current;
    if (!draft || !field) return;
    if (sessionOpen) {
      draft.resume(epicId, field);
      return;
    }
    return () => draft.leave(epicId, field);
  }, [draft, epicId, sessionOpen]);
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
 * The Bots panel searches the task's chats by title and message. When Show
 * workers is on, it also searches worker titles. Results use the same names
 * and open the same way as in the list. Only rows in and near view mount.
 */
export function TaskBotsSearchList(props: {
  readonly epicId: string;
  readonly sessionHostId: string;
  readonly query: string;
  readonly bots: ReadonlyArray<TaskBotSummary>;
}): ReactNode {
  const query = useDeferredValue(props.query);
  const committedQuery = useRef(props.query);
  const lastCommittedQuery = useRef(props.query);
  const queryGeneration = useRef(0);
  const nextActivationId = useRef(0);
  const currentActivationId = useRef<number | null>(null);
  const [pendingActivation, setPendingActivation] =
    useState<PendingSearchActivation | null>(null);
  useLayoutEffect(() => {
    committedQuery.current = props.query;
    if (lastCommittedQuery.current !== props.query) {
      lastCommittedQuery.current = props.query;
      queryGeneration.current += 1;
    }
    // Query, task or host changes invalidate any activation from the old view.
    currentActivationId.current = null;
  }, [props.epicId, props.query, props.sessionHostId]);
  // A sign-out and sign-in can happen between React commits.
  useLayoutEffect(
    () =>
      useAuthStore.subscribe((state, prior) => {
        if (signedInUserId(state) !== signedInUserId(prior))
          currentActivationId.current = null;
      }),
    [],
  );
  const queueActivation = useCallback(
    (press: QueuedPress) => {
      nextActivationId.current += 1;
      currentActivationId.current = nextActivationId.current;
      setPendingActivation({
        id: nextActivationId.current,
        epicId: props.epicId,
        sessionHostId: props.sessionHostId,
        query: committedQuery.current,
        queryGeneration: queryGeneration.current,
        ...press,
      });
    },
    [props.epicId, props.sessionHostId],
  );
  const clearPendingActivation = useCallback(() => {
    currentActivationId.current = null;
    setPendingActivation(null);
  }, []);
  return (
    <TaskBotsSearchResults
      epicId={props.epicId}
      sessionHostId={props.sessionHostId}
      query={query}
      rawQuery={props.query}
      bots={props.bots}
      committedQuery={committedQuery}
      queryGeneration={queryGeneration}
      currentActivationId={currentActivationId}
      pendingActivation={pendingActivation}
      queueActivation={queueActivation}
      clearPendingActivation={clearPendingActivation}
    />
  );
}

interface SearchAddress {
  readonly key: string;
  readonly hostId: string | null;
  readonly owner: string | null;
  readonly ownedByViewer: boolean;
}

function searchAddress({
  key,
  subject,
  message,
}: TaskSearchResult): SearchAddress {
  if (subject.kind === "teammate-bot" || subject.kind === "teammate-thread")
    return {
      key,
      hostId: subject.chat.ownerHostId,
      owner: subject.chat.identity.ownerUserId,
      ownedByViewer: false,
    };
  if (subject.kind === "other")
    return {
      key,
      hostId: message?.hostId ?? null,
      owner: message?.match.ownerUserId ?? null,
      ownedByViewer: false,
    };
  return {
    key,
    hostId: subject.chat.hostId,
    owner: subject.chat.userId,
    ownedByViewer: subject.chat.ownedByViewer,
  };
}

// The mounted result and a queued press observe the recorded host, even
// when it changes from absent to this session's computer.
function searchActivationKey({ key, hostId, owner }: SearchAddress) {
  return JSON.stringify([key, hostId, owner]);
}

// Focus follows the computer answering the search across archive changes.
function searchFocusKey(
  epicId: string,
  sessionHostId: string,
  { key, hostId, owner, ownedByViewer }: SearchAddress,
) {
  const host = hostId ?? (ownedByViewer ? sessionHostId : null);
  return JSON.stringify([epicId, key, host, owner]);
}

// An archived title can change from Other to a named bot or thread while a
// press is queued. Match the record on both sides of that change.
function activationRecord(
  subject: TaskSearchSubject,
  chats: readonly PanelChatIdentity[],
) {
  if (subject.kind === "other")
    return chats.find((chat) => chat.id === subject.chatId);
  if (subject.kind === "teammate-bot" || subject.kind === "teammate-thread")
    return undefined;
  return subject.chat;
}

function matchesActivation(
  candidate: TaskSearchResult,
  pending: PendingSearchActivation,
  workers: boolean,
  chats: readonly PanelChatIdentity[],
) {
  const { record } = pending;
  if (!record || (!workers && !pending.workers))
    return (
      searchActivationKey(searchAddress(candidate)) === pending.activationKey
    );
  if (candidate.key !== record.id) return false;
  const current = activationRecord(candidate.subject, chats);
  return current?.hostId === record.hostId && current.userId === record.userId;
}

interface PendingSearchActivation extends QueuedPress {
  readonly id: number;
  readonly epicId: string;
  readonly sessionHostId: string;
  readonly query: string;
  readonly queryGeneration: number;
}

interface QueuedPress {
  readonly record: PanelChatIdentity | undefined;
  readonly workers: boolean;
  readonly activationKey: string;
  readonly mode: "row" | "message";
  readonly hit: ChatSearchMessageHit | null;
  readonly messageRequestKey: string | null;
}

// Worker activity can move a result between sections without closing its pages.
type ExpandedMatches = ReadonlyMap<string, readonly string[]>;
const ExpandedContext = createContext<{
  pages: ExpandedMatches;
  workers: boolean;
  unmount: (key: string) => void;
  change: (key: string, cursors: readonly string[] | null) => void;
} | null>(null);

function useExpandedMatches(request: string) {
  const workers = use(ShowWorkersContext);
  const [state, setState] = useState<{
    request: string;
    workers: boolean;
    pages: ExpandedMatches;
  }>(() => ({ request, workers, pages: new Map() }));
  if (state.request !== request)
    setState({ request, workers, pages: new Map() });
  else if (state.workers !== workers) setState({ ...state, workers });

  // A continuously disabled list has the normal mounted lifetime. Check both
  // sides of the transition so toggling workers never closes the result.
  const unmount = useCallback((key: string) => {
    setState((previous) => {
      if (previous.workers || !previous.pages.has(key)) return previous;
      const pages = new Map(previous.pages);
      pages.delete(key);
      return { ...previous, pages };
    });
  }, []);
  const change = (key: string, cursors: readonly string[] | null) => {
    setState((previous) => {
      const pages = new Map(previous.pages);
      if (cursors === null) pages.delete(key);
      else pages.set(key, cursors);
      return { ...previous, pages };
    });
  };
  return { pages: state.pages, workers, unmount, change };
}

const TaskBotsSearchResults = memo(function TaskBotsSearchResults(props: {
  readonly epicId: string;
  readonly sessionHostId: string;
  readonly query: string;
  readonly bots: ReadonlyArray<TaskBotSummary>;
  readonly rawQuery: string;
  readonly committedQuery: { current: string };
  readonly queryGeneration: { current: number };
  readonly currentActivationId: { current: number | null };
  readonly pendingActivation: PendingSearchActivation | null;
  readonly queueActivation: (press: QueuedPress) => void;
  readonly clearPendingActivation: () => void;
}): ReactNode {
  const {
    epicId,
    sessionHostId,
    query,
    bots,
    committedQuery,
    queryGeneration,
    currentActivationId,
    queueActivation,
    clearPendingActivation,
  } = props;
  const showArchived =
    useChatArchiveVisibility(epicId) !== CHAT_ARCHIVE_VISIBILITY.Unarchived;
  const search = useTaskBotsSearch({
    epicId,
    sessionHostId,
    query,
    bots,
    showArchived,
    rawQuery: props.rawQuery,
  });
  const pendingActivation = search.awaitingWorkers
    ? null
    : props.pendingActivation;
  const { inBots, other } = search.results;
  const expansion = useExpandedMatches(normalizedMessageQuery(props.rawQuery));
  const { messages } = search;
  const openHit = useOpenTaskChatSearchHit(sessionHostId);
  const mobileTarget = use(MobileTileOpenTargetContext);
  const openCloud = useOpenCloudTaskChat(epicId, mobileTarget);
  const closeDrawer = useTaskPanelDrawerClose();
  const isSetAside = usePanelSetAside();
  const canOpen = usePanelCanOpen("record");
  const showWorkers = use(ShowWorkersContext);
  const open = ({
    peer,
    activationKey,
    subject,
    hit,
    mode,
    titleMatched,
  }: SearchActivation) => {
    if (hit && !peer?.current()) return;
    const queryIsCurrent =
      readyForActivation() && committedQuery.current === query;
    const requestIsCurrent =
      search.messageRequestQuery === normalizedMessageQuery(query);
    const resultsAreForCurrentRequest =
      search.messageRequestKey === "" ||
      search.messageResultsRequestKey === search.messageRequestKey;
    const fresh = resultsAreForCurrentRequest && requestIsCurrent;
    if (queryIsCurrent && (fresh || (mode === "row" && titleMatched))) {
      clearPendingActivation();
      openSubject(subject, fresh ? hit : null);
      return;
    }
    queueActivation({
      activationKey,
      record: activationRecord(subject, search.chats),
      workers: showWorkers,
      mode,
      hit,
      messageRequestKey:
        mode === "message" ? search.messageResultsRequestKey : null,
    });
  };
  const placeSubject = useCallback(
    (subject: TaskSearchSubject, hit: ChatSearchMessageHit | null) => {
      const target = hit === null ? null : chatSearchHitJumpTarget(hit);
      switch (subject.kind) {
        case "bot":
          return requestPlacedTranscriptJump(
            openBotTab(epicId, subject.chat, sessionHostId, mobileTarget),
            target,
          );
        case "thread":
          return requestPlacedTranscriptJump(
            openThread(epicId, subject.chat.id, mobileTarget),
            target,
          );
        case "agent":
          return requestPlacedTranscriptJump(
            openAgentChat(epicId, sessionHostId, subject.chat, mobileTarget),
            target,
          );
        case "teammate-bot":
        case "teammate-thread":
          return requestPlacedTranscriptJump(
            openCloud(
              subject.chat,
              titleOf(subject),
              subject.kind === "teammate-bot" ? "bots" : "side",
            ),
            target,
          );
        case "other": {
          const message = other.find((row) => row.subject === subject)?.message;
          const source = chatSearchOpenTarget(
            message?.match ?? { epicId, chatId: subject.chatId },
            hit,
          );
          if (hit && message && message.hostId !== sessionHostId) {
            return requestPlacedTranscriptJump(
              openTaskChatInPane(
                {
                  taskId: epicId,
                  chatId: source.chatId,
                  publicId: source.publicId,
                  name: subject.title,
                  ownerHostId: message.hostId,
                  ownerUserId: message.match.ownerUserId,
                  sessionHostId,
                },
                mobileTarget,
                subject.titleKind === "bot" ? "bots" : "threads",
              ),
              target,
            );
          }
          return openHit(source);
        }
      }
    },
    [epicId, mobileTarget, openCloud, openHit, other, sessionHostId],
  );
  const { awaitingWorkers, isCurrent } = search;
  const readyForActivation = useCallback(
    () => !awaitingWorkers && (isCurrent?.() ?? true),
    [awaitingWorkers, isCurrent],
  );
  const openSubject = useCallback(
    (subject: TaskSearchSubject, hit: ChatSearchMessageHit | null) => {
      if (showWorkers) {
        const record = activationRecord(subject, search.chats);
        if (record && !canOpen(record, undefined)) return;
      }
      placeSubject(subject, hit);
      closeDrawer?.();
    },
    [showWorkers, search.chats, canOpen, placeSubject, closeDrawer],
  );
  // A stale row's key can resolve only after its title and message request
  // identities both belong to the pending query.
  // The id also keeps React StrictMode's effect replay from opening it twice.
  const handledActivationId = useRef<number | null>(null);
  const currentSource = useCallback(
    (result: TaskSearchResult | undefined) =>
      result?.message &&
      search.answers.get(result.message.hostId)?.peer?.current(),
    [search.answers],
  );
  useEffect(() => {
    if (
      pendingActivation === null ||
      handledActivationId.current === pendingActivation.id ||
      pendingActivation.epicId !== epicId ||
      pendingActivation.sessionHostId !== sessionHostId ||
      pendingActivation.query !== query ||
      pendingActivation.query !== committedQuery.current ||
      pendingActivation.queryGeneration !== queryGeneration.current ||
      pendingActivation.id !== currentActivationId.current ||
      search.messageRequestQuery !==
        normalizedMessageQuery(pendingActivation.query)
    )
      return;
    if (!readyForActivation()) return;
    const result = [...inBots, ...other].find((candidate) =>
      matchesActivation(
        candidate,
        pendingActivation,
        showWorkers,
        search.chats,
      ),
    );
    const requestIsSettled =
      search.messageRequestKey === "" ||
      search.messageResultsRequestKey === search.messageRequestKey;
    const resolution = resolvePendingActivation({
      pendingActivation,
      result,
      requestIsSettled,
      messageSearchStillLoading: messageSearchWaiting(messages),
      messageResultsRequestKey: search.messageResultsRequestKey,
      isSetAside,
    });
    if (resolution.kind === "wait") return;
    handledActivationId.current = pendingActivation.id;
    if (resolution.kind === "open") {
      if (resolution.hit && !currentSource(result)) return;
      openSubject(resolution.subject, resolution.hit);
    }
  }, [
    readyForActivation,
    showWorkers,
    search.chats,
    epicId,
    inBots,
    isSetAside,
    messages,
    openSubject,
    other,
    pendingActivation,
    query,
    currentSource,
    search.messageRequestKey,
    search.messageRequestQuery,
    search.messageResultsRequestKey,
    sessionHostId,
    committedQuery,
    queryGeneration,
    currentActivationId,
  ]);

  const total = inBots.length + other.length;
  const noMatches = showWorkers
    ? "No bots, threads or workers match your search."
    : "No bots or threads match your search.";
  const waiting = messageSearchWaiting(messages);
  const { complete, pending } = useBotSearchListState(total, waiting, query, {
    showArchived,
    showWorkers,
  });
  const groups = [
    { label: "Results", results: inBots },
    { label: "Other bots and threads in this task", results: other },
  ].filter((group) => group.results.length > 0);
  const failing = false;
  const rows: PanelVirtualRow[] = [];
  const places = new Map<string, SearchRowPlace>();
  const focusable = new Set<string>();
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
          end={
            index === 0 ? (
              <AllTasksLink
                queryRef={committedQuery}
                clearPendingActivation={clearPendingActivation}
              />
            ) : null
          }
        />
      ),
    });
    group.results.forEach((result, position) => {
      const address = searchAddress(result);
      const key = searchFocusKey(epicId, sessionHostId, address);
      const activationKey = searchActivationKey(address);
      places.set(key, { label: group.label, heading: false });
      if (opensFromList(result.subject, isSetAside)) focusable.add(key);
      rows.push({
        key,
        nodeId: null,
        estimate:
          RESULT_ESTIMATE + (result.message === null ? 0 : MESSAGE_ESTIMATE),
        content: (
          <SearchResultRow
            key={activationKey}
            activationKey={activationKey}
            epicId={epicId}
            sessionHostId={sessionHostId}
            rowKey={key}
            result={result}
            titleMatched={result.titleMatched}
            position={position + 1}
            setSize={group.results.length}
            expansionBase={
              result.message === null
                ? null
                : (search.answers.get(result.message.hostId)?.page?.base ??
                  null)
            }
            peer={
              result.message
                ? (search.answers.get(result.message.hostId)?.peer ?? null)
                : null
            }
            openable={opensFromList(result.subject, isSetAside)}
            onOpen={open}
          />
        ),
      });
    });
  });
  if (messages.more !== null) {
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
            disabled={false}
            onShowMore={messages.more}
          />
        </div>
      ),
    });
  }
  // The list of chats may still be loading when a known computer has
  // already refused. Keep discovery and the search retry independent.
  if (pending) {
    rows.push({
      key: "search-discovery",
      nodeId: null,
      estimate: 128,
      content: <PanelLoadingRows />,
    });
  } else if (waiting) {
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
  if (messages.retry !== null) {
    focusable.add("search-error");
    rows.push({
      key: "search-error",
      nodeId: null,
      estimate: 40,
      content: (
        <div className="flex min-w-0 items-center gap-2 px-2 py-1.5 text-ui-xs text-muted-foreground">
          <p role="alert">
            {messages.answered
              ? "Some hosts could not be searched."
              : "Message search isn't available right now."}
          </p>
          <button
            type="button"
            className="shrink-0 text-foreground underline"
            onClick={messages.retry}
          >
            Retry
          </button>
        </div>
      ),
    });
  }
  if (showNoMatches(total, waiting, complete)) {
    focusable.add("search-empty");
    rows.push({
      key: "search-empty",
      nodeId: null,
      estimate: 72,
      content: (
        <div
          className="flex flex-col gap-1 px-2 py-3 text-ui-xs text-muted-foreground"
          data-testid="task-panel-bots-search-empty"
        >
          <p className="text-foreground">{noMatches}</p>
          {/* Nothing listed and nothing left to page to: the messages, as
              this panel reads them, matched nothing. */}
          {messages.complete ? <p>…and no messages match.</p> : null}
          <span className="self-start">
            <AllTasksLink
              queryRef={committedQuery}
              clearPendingActivation={clearPendingActivation}
            />
          </span>
        </div>
      ),
    });
  }
  if (messages.unsupported) {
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
      {search.readers}
      <p className="sr-only" role="status" aria-live="polite">
        {searchStatusLine(
          total,
          waiting,
          complete &&
            (total > 0 ||
              messages.complete ||
              normalizedMessageQuery(query).length < 2),
          noMatches,
        )}
      </p>
      <ExpandedContext value={expansion}>
        <TaskPanelVirtualList
          rows={rows}
          testId="task-panel-bots-search-results"
          // A reveal lands on a list row: the panel clears the query for it.
          revealActive={false}
          canFocusRow={(key) => focusable.has(key)}
          arrange={(mounted) => inGroups(mounted, places)}
          regionRef={null}
          ordering={null}
        />
      </ExpandedContext>
      <KeyboardSpacer />
    </>
  );
});

type PanelSetAsidePredicate = (chat: PanelChatIdentity) => boolean;

type PendingActivationResolution =
  | { readonly kind: "wait" }
  | { readonly kind: "drop" }
  | {
      readonly kind: "open";
      readonly subject: TaskSearchSubject;
      readonly hit: ChatSearchMessageHit | null;
    };

function resolvePendingActivation(input: {
  readonly pendingActivation: PendingSearchActivation;
  readonly result: TaskSearchResult | undefined;
  readonly requestIsSettled: boolean;
  readonly messageSearchStillLoading: boolean;
  readonly messageResultsRequestKey: string | null;
  readonly isSetAside: PanelSetAsidePredicate;
}): PendingActivationResolution {
  const {
    pendingActivation,
    result,
    requestIsSettled,
    messageSearchStillLoading,
    messageResultsRequestKey,
    isSetAside,
  } = input;
  if (result === undefined) {
    return waitOrDrop(!requestIsSettled || messageSearchStillLoading);
  }
  if (!opensFromList(result.subject, isSetAside)) return { kind: "drop" };
  return pendingActivation.mode === "message"
    ? resolveMessageActivation({
        pending: pendingActivation,
        result,
        requestIsSettled,
        messageSearchStillLoading,
        messageResultsRequestKey,
      })
    : resolveRowActivation(result, requestIsSettled);
}

function resolveMessageActivation(input: {
  readonly pending: PendingSearchActivation;
  readonly result: TaskSearchResult;
  readonly requestIsSettled: boolean;
  readonly messageSearchStillLoading: boolean;
  readonly messageResultsRequestKey: string | null;
}): PendingActivationResolution {
  const {
    pending,
    result,
    requestIsSettled,
    messageSearchStillLoading,
    messageResultsRequestKey,
  } = input;
  if (!requestIsSettled) {
    return waitOrDrop(messageSearchStillLoading || !requestIsSettled);
  }
  if (
    pending.hit === null ||
    pending.messageRequestKey === null ||
    pending.messageRequestKey !== messageResultsRequestKey
  ) {
    return { kind: "drop" };
  }
  return { kind: "open", subject: result.subject, hit: pending.hit };
}

function resolveRowActivation(
  result: TaskSearchResult,
  requestIsSettled: boolean,
): PendingActivationResolution {
  if (result.titleMatched) {
    return {
      kind: "open",
      subject: result.subject,
      hit: requestIsSettled ? (result.message?.match.best ?? null) : null,
    };
  }
  return requestIsSettled
    ? {
        kind: "open",
        subject: result.subject,
        hit: result.message?.match.best ?? null,
      }
    : { kind: "wait" };
}

function waitOrDrop(shouldWait: boolean): PendingActivationResolution {
  return shouldWait ? { kind: "wait" } : { kind: "drop" };
}

function normalizedMessageQuery(query: string): string {
  return query.trim().slice(0, CHAT_SEARCH_MAX_QUERY_CHARS);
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
  isSetAside: PanelSetAsidePredicate,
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

/** A search asks the task itself, even when we can already show early bots. */
function useBotSearchListState(
  total: number,
  waiting: boolean,
  query: string,
  {
    showArchived,
    showWorkers,
  }: { showArchived: boolean; showWorkers: boolean },
) {
  const ahead = use(BotsAheadContext) !== null;
  const status = use(BotListStatusContext);
  // A remembered count belongs to this task and viewer, but cannot tell us
  // whether a missing teammate row matched. Keep only a confirmed empty result.
  const refreshing = typeof use(TaskRailBotsContext)?.lastCount === "number";
  const [empty, setEmpty] = useState<{
    query: string;
    showArchived: boolean;
    showWorkers: boolean;
  } | null>(null);
  const same =
    empty?.query === query &&
    empty.showArchived === showArchived &&
    empty.showWorkers === showWorkers;
  const complete =
    !ahead && (status === "complete" || (refreshing && same && total === 0));
  if (showNoMatches(total, waiting, complete)) {
    if (!same) setEmpty({ query, showArchived, showWorkers });
  } else if (empty !== null) setEmpty(null);
  const pending = total === 0 && !complete && status !== "failed";
  return { complete, pending };
}

function messageSearchWaiting(messages: TaskBotsMessageSearch): boolean {
  return messages.loading;
}

function showNoMatches(total: number, waiting: boolean, complete: boolean) {
  return complete && total === 0 && !waiting;
}

function searchStatusLine(
  total: number,
  waiting: boolean,
  complete: boolean,
  noMatches: string,
): string {
  if (!complete) return "";
  if (total > 0) return `${total} ${total === 1 ? "result" : "results"}.`;
  return waiting ? "" : noMatches;
}

/**
 * In the phone's drawer in a dev browser tab, room under the results for the
 * on-screen keyboard, which covers the page rather than shrinking it, so the
 * last result can scroll up above it. The installed app's and the website's
 * drawer ends above the keyboard, and a browser that shrinks the page leaves
 * nothing covered.
 */
function KeyboardSpacer(): ReactNode {
  const inDrawer = useTaskPanelDrawerClose() !== null;
  const inset = useVirtualKeyboardInsetWhen(
    inDrawer && surfaceLiftsForKeyboard(),
  );
  if (inset === 0) return null;
  return <div aria-hidden style={{ height: inset }} className="shrink-0" />;
}

/** Hands the query to the search dialog, which searches every task. */
function AllTasksLink(props: {
  readonly queryRef: { current: string };
  readonly clearPendingActivation: () => void;
}): ReactNode {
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
        props.clearPendingActivation();
        openWith(
          {
            query: props.queryRef.current.trim(),
            scope: "all-accessible-tasks",
          },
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

interface SearchActivation {
  readonly peer: SearchPeer | null;
  readonly activationKey: string;
  readonly subject: TaskSearchSubject;
  readonly hit: ChatSearchMessageHit | null;
  readonly mode: "row" | "message";
  readonly titleMatched: boolean;
}

interface RowProps {
  readonly epicId: string;
  readonly sessionHostId: string;
  /** The list row it is drawn in, kept mounted while its matches are open. */
  readonly rowKey: string;
  readonly activationKey: string;
  readonly result: TaskSearchResult;
  readonly titleMatched: boolean;
  /** Its place in its group's results, from 1, and their number. */
  readonly position: number;
  readonly setSize: number;
  readonly expansionBase: ChatSearchBaseRequest | null;
  readonly peer: SearchPeer | null;
  readonly openable: boolean;
  readonly onOpen: (activation: SearchActivation) => void;
}

function SearchResultRow(props: RowProps): ReactNode {
  const { subject } = props.result;
  switch (subject.kind) {
    case "bot":
    case "agent":
    case "thread":
      if (subject.kind === "thread" && subject.bot !== null)
        return <ThreadResultRow {...props} subject={subject} />;
      return (
        <OwnResultRow {...props} subject={subject} title={titleOf(subject)} />
      );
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
      kindLabel={
        subject.unstatedNested ? KIND_LABEL.chat : KIND_LABEL[subject.titleKind]
      }
      line={null}
      lineNamesKind={false}
      openable={props.openable}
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

function useMovingLine(epicId: string, chatId: string): ReactNode {
  const move = useChatRowMove(epicId, chatId);
  return (
    move && (
      <BotStateMarks
        state={move.state}
        activity={move.activity}
        pausedService={null}
        className={undefined}
      />
    )
  );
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
  const powers = usePanelRowPowers(subject.chat);
  const moving = useMovingLine(props.epicId, subject.chat.id);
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
        moving ??
        (powers === "full" || omitMigration
          ? ownKindLine(subject)
          : CHAT_POWERS_ROW_LINE[powers])
      }
      lineNamesKind={moving === null && powers === "full"}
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
  if (
    subject.kind === "bot" &&
    (powers === "full" || subject.chat.archivedAt === null)
  ) {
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

/** The search model infers an agent from nesting alone, even for chats a person started. */
function nestedKindLabel(chat: TaskChatRow): string {
  return chat.chatKind === null ? KIND_LABEL.chat : KIND_LABEL.agent;
}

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
      if (subject.bot === null) return null;
      return `Thread · ${displayTitle(subject.bot.title, "bot")}`;
    case "agent":
      return `${nestedKindLabel(subject.chat)} · ${displayTitle(subject.bot.title, "bot")}`;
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
      if (subject.bot === null) return "Thread";
      return `Thread of ${displayTitle(subject.bot.title, "bot")}`;
    case "agent":
      return `${nestedKindLabel(subject.chat)} of ${displayTitle(subject.bot.title, "bot")}`;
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
  const moving = useMovingLine(props.epicId, subject.chat.identity.chatId);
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
        moving ??
        (words === null ? (
          <TeammateLine {...teammate} />
        ) : (
          <NotUpdatedLine words={words} inDrawer={inDrawer} />
        ))
      }
      lineNamesKind={false}
      openable={props.openable}
      notice={
        moving !== null || words === null || inDrawer ? null : words.notice
      }
      lineWraps={moving === null && words !== null && inDrawer}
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
            onOpen({
              peer: props.peer,
              activationKey: props.activationKey,
              subject,
              hit: match === null ? null : match.best,
              mode: "row",
              titleMatched: props.titleMatched,
            });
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
          peer={props.peer}
          onOpenMessage={
            openable
              ? (hit) => {
                  onOpen({
                    peer: props.peer,
                    activationKey: props.activationKey,
                    subject,
                    hit,
                    mode: "message",
                    titleMatched: props.titleMatched,
                  });
                }
              : null
          }
        />
      )}
    </li>
  );
}

/** Show the best match and offer a toggle when more can be opened. */
function ResultMessages(props: {
  readonly epicId: string;
  readonly rowKey: string;
  readonly title: string;
  readonly match: ChatSearchMessageMatch;
  readonly expansionBase: ChatSearchBaseRequest | null;
  readonly peer: SearchPeer | null;
  /** `null` while the chat does not open. */
  readonly onOpenMessage: ((hit: ChatSearchMessageHit) => void) | null;
}): ReactNode {
  const { match, expansionBase, onOpenMessage } = props;
  const expansion = use(ExpandedContext);
  if (!expansion) throw new Error("Missing search expansion state");
  // A chat can move out of Other with no host on its row. Its matches
  // still belong to the computer that answered the search.
  const key = JSON.stringify([
    chatSearchGroupKey(match),
    props.peer?.hostId,
    props.peer?.key,
    expansionBase,
  ]);
  const cursors = expansion.pages.get(key);
  const expanded = cursors !== undefined;
  const { workers, unmount } = expansion;
  useLayoutEffect(() => {
    if (!workers && expanded) return () => unmount(key);
  }, [expanded, key, unmount, workers]);
  // Its open matches and the pages loaded into them outlast a scroll away.
  useVirtualRowPin(props.rowKey, expanded);
  const expandable =
    match.matchCount > 1 && expansionBase !== null && onOpenMessage !== null;
  return (
    <div className="ms-7 me-1 mb-1 flex min-w-0 flex-col rounded-md bg-foreground/4 p-0.5">
      {expanded &&
      expansionBase !== null &&
      onOpenMessage !== null &&
      props.peer !== null ? (
        <ChatSearchExpandedRows
          pages={{
            cursors,
            showMore: (cursor) => expansion.change(key, [...cursors, cursor]),
          }}
          client={props.peer.client}
          readScope={{
            key: JSON.stringify([props.peer.key, match.ownerUserId]),
            ownerUserId: match.ownerUserId,
            current: props.peer.current,
            signal: props.peer.signal,
          }}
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
          data-panel-action="toggle-matches"
          aria-expanded={expanded}
          className="mx-1 mb-0.5 flex min-h-6 items-center gap-1 self-start rounded-sm px-1.5 text-ui-xs text-muted-foreground tabular-nums outline-none hover:bg-foreground/8 hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring pointer-coarse:min-h-11"
          onClick={() => {
            expansion.change(key, expanded ? null : []);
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
      data-panel-action={`message:${JSON.stringify([hit.messageId, hit.tier])}`}
      data-testid="task-panel-bots-search-message"
      className="flex w-full min-w-0 items-baseline gap-2 rounded-sm px-2 py-1.5 text-start text-ui-xs outline-none enabled:hover:bg-foreground/6 focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring pointer-coarse:min-h-11 pointer-coarse:items-center"
      onClick={() => {
        onOpen?.();
      }}
    >
      <ChatSearchWriterLabel role={role} />
      <ChatSearchCenteredSnippet hit={hit} />
      <ChatSearchResultTime at={hit.createdAt} />
    </button>
  );
}
