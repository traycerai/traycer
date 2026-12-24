/**
 * The body of the global chat search dialog: query input, scope and filters,
 * and the result list. Mounted only while the dialog is open.
 *
 * App-wide surface: it searches the effective host through `useHostClient()`,
 * and opens results on that host. Results are host-local, so there is no
 * cross-host merge here.
 */
import { ComputerNeededState } from "@/components/host/computer-needed-state";
import { useComputerNeededFor } from "@/hooks/host/use-computer-needed";
import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from "react";
import { useNavigate } from "@tanstack/react-router";
import { SearchIcon, XIcon } from "lucide-react";
import { CHAT_SEARCH_MAX_QUERY_CHARS } from "@traycer/protocol/host/chat-search/schemas";
import { AgentSpinningDots } from "@/components/ui/agent-spinning-dots";
import { Button } from "@/components/ui/button";
import { ButtonGroup } from "@/components/ui/button-group";
import { TooltipWrapper } from "@/components/ui/tooltip-wrapper";
import { ChatSearchFilters } from "@/components/chat-search/chat-search-filters";
import { ChatSearchExpandedRows } from "@/components/chat-search/chat-search-expanded-rows";
import {
  ChatSearchNavProvider,
  useChatSearchKeyboardNav,
} from "@/components/chat-search/chat-search-keyboard-nav";
import { ChatSearchWaitNote } from "@/components/chat-search/chat-search-wait-note";
import {
  ChatSearchResultsView,
  type ChatSearchExpansionTarget,
  type ChatSearchOpenTarget,
} from "@/components/chat-search/chat-search-results-view";
import { useEffectiveHostId } from "@/hooks/host/use-effective-host-id";
import { useChatSearchHost } from "@/hooks/chats/use-chat-search-host";
import {
  useChatSearchResults,
  type ChatSearchBaseRequest,
  type ChatSearchStatus,
} from "@/hooks/chats/use-chat-search-query";
import { useChatSearchTaskTitles } from "@/hooks/chats/use-chat-search-task-titles";
import { useDebouncedValue } from "@/hooks/ui/use-debounced-value";
import { useEscapeClearsSearch } from "@/hooks/ui/use-escape-clears-search";
import {
  CHAT_SEARCH_BODY_MIN_QUERY_CHARS,
  CHAT_SEARCH_DEBOUNCE_MS,
  chatSearchDateRange,
} from "@/lib/chat-search/chat-search-results";
import { openChatSearchResult } from "@/lib/chat-search/open-chat-search-result";
import { useHostClient } from "@/lib/host";
import { useActiveEpicId } from "@/stores/epics/canvas/canvas-selectors";
import { useChatSearchStore } from "@/stores/chat-search/chat-search-store";

export function ChatSearchPanel(props: { readonly onClose: () => void }) {
  const { onClose } = props;
  const hostId = useEffectiveHostId();
  const client = useHostClient();
  const { hostReachable, methodUnsupported } = useChatSearchHost(
    hostId,
    client,
  );
  // On Traycer cloud with no computer serving, a search has nowhere to run:
  // the results area holds the way to a computer instead of a wait.
  const computerNeeded = useComputerNeededFor(hostId, "chat.search");
  const activeEpicId = useActiveEpicId();
  const taskTitles = useChatSearchTaskTitles();
  const scope = useChatSearchStore((state) => state.scope);
  const roleFilter = useChatSearchStore((state) => state.roleFilter);
  const datePreset = useChatSearchStore((state) => state.datePreset);
  const dateAnchorMs = useChatSearchStore((state) => state.dateAnchorMs);
  const setScope = useChatSearchStore((state) => state.setScope);
  const setRoleFilter = useChatSearchStore((state) => state.setRoleFilter);
  const setDatePreset = useChatSearchStore((state) => state.setDatePreset);
  const consumeInitialQuery = useChatSearchStore(
    (state) => state.consumeInitialQuery,
  );

  // A query handed over by another surface (`openWith`), taken once: the panel
  // copies it into its own input state and clears it from the store, so a
  // later ⌘⇧F opens empty. Seeded at mount, which is the ordinary case - the
  // hand-off is what opened the dialog - and subscribed after it, so one that
  // arrives while the dialog is ALREADY open lands in the input rather than
  // sitting parked for the next unrelated search.
  const [query, setQuery] = useState(
    () => useChatSearchStore.getState().initialQuery ?? "",
  );
  useEffect(() => {
    consumeInitialQuery();
    return useChatSearchStore.subscribe((state, previous) => {
      const parked = state.initialQuery;
      if (parked === null || parked === previous.initialQuery) return;
      setQuery(parked);
      consumeInitialQuery();
    });
  }, [consumeInitialQuery]);
  // Capped at the protocol's limit as well as on the input: a pasted block
  // past it would otherwise make every request an invalid-argument error.
  const debouncedQuery = useDebouncedValue(
    query.trim().slice(0, CHAT_SEARCH_MAX_QUERY_CHARS),
    CHAT_SEARCH_DEBOUNCE_MS,
  );
  const messagesSearched =
    debouncedQuery.length >= CHAT_SEARCH_BODY_MIN_QUERY_CHARS;
  // "This task" needs a task; outside one the toggle falls back to every task
  // without forgetting the choice.
  const currentTaskScoped = scope === "current-task" && activeEpicId !== null;

  const base = useMemo<ChatSearchBaseRequest | null>(() => {
    if (debouncedQuery.length === 0 || !hostReachable || methodUnsupported) {
      return null;
    }
    return {
      query: debouncedQuery,
      scope: currentTaskScoped
        ? { kind: "current-task", epicId: activeEpicId }
        : { kind: "all-accessible-tasks" },
      tiers: null,
      roleFilter,
      dateRange: chatSearchDateRange(datePreset, dateAnchorMs),
      harness: null,
      mode: "ranked",
    };
  }, [
    activeEpicId,
    currentTaskScoped,
    dateAnchorMs,
    datePreset,
    debouncedQuery,
    hostReachable,
    methodUnsupported,
    roleFilter,
  ]);
  const { requestKey, showMoreChats, showMoreMessages, status } =
    useChatSearchResults({ client, hostId, base });
  const { unsupported, awaitingHost, showComputerNeeded, showError } =
    searchAvailability({
      computerNeeded,
      methodUnsupported,
      statusKind: status.kind,
      queryTyped: debouncedQuery.length > 0,
      hostReachable,
    });

  const navigate = useNavigate();
  const openTarget = useCallback(
    (target: ChatSearchOpenTarget) => {
      if (hostId === null) return;
      openChatSearchResult(
        navigate,
        { ...target, hostId },
        { effectiveHostId: hostId, now: Date.now() },
      );
      onClose();
    },
    [hostId, navigate, onClose],
  );
  const renderExpansion = useCallback(
    (target: ChatSearchExpansionTarget) =>
      base === null ? null : (
        <ChatSearchExpandedRows
          client={client}
          base={base}
          {...target}
          onOpenMessage={({ messageId }) =>
            openTarget({
              epicId: target.epicId,
              chatId: target.chatId,
              messageId,
            })
          }
        />
      ),
    [base, client, openTarget],
  );

  const inputRef = useRef<HTMLInputElement | null>(null);
  const resultsRef = useRef<HTMLDivElement | null>(null);
  useEscapeClearsSearch({
    field: inputRef,
    filled: query !== "",
    onClear: () => setQuery(""),
  });
  const { onInputKeyDown, onResultKeyDown } = useChatSearchKeyboardNav(
    inputRef,
    resultsRef,
    status.kind === "ready" && debouncedQuery === query.trim(),
  );

  return (
    <div className="flex max-h-[min(70vh,40rem)] min-h-0 flex-col">
      <div className="flex items-center gap-2 border-b border-border px-3 py-2">
        <SearchIcon
          aria-hidden
          className="size-4 shrink-0 text-muted-foreground"
        />
        <input
          ref={inputRef}
          type="search"
          // No autoFocus: this is the content's first focusable element, which
          // is where the dialog puts focus on open.
          value={query}
          disabled={unsupported}
          maxLength={CHAT_SEARCH_MAX_QUERY_CHARS}
          onChange={(event) => setQuery(event.target.value)}
          onKeyDown={onInputKeyDown}
          placeholder="Search messages and titles…"
          aria-label="Search messages"
          className="h-8 min-w-0 flex-1 bg-transparent text-ui-sm outline-none placeholder:text-muted-foreground disabled:cursor-not-allowed disabled:opacity-50 [&::-webkit-search-cancel-button]:hidden"
        />
        {query === "" ? null : (
          <TooltipWrapper
            label="Clear search"
            side="top"
            sideOffset={undefined}
            align={undefined}
          >
            <Button
              type="button"
              variant="muted"
              size="icon-xs"
              aria-label="Clear search"
              onClick={() => {
                setQuery("");
                inputRef.current?.focus();
              }}
            >
              <XIcon />
            </Button>
          </TooltipWrapper>
        )}
        {status.kind === "loading" ? (
          <AgentSpinningDots
            className={undefined}
            tone="muted"
            testId={undefined}
            variant={undefined}
          />
        ) : null}
      </div>
      <div className="flex flex-wrap items-center gap-2 border-b border-border px-3 py-1.5">
        <SearchScopeToggle
          currentTask={currentTaskScoped}
          taskOpen={activeEpicId !== null}
          disabled={unsupported}
          onChange={setScope}
        />
        <ChatSearchFilters
          roleFilter={roleFilter}
          datePreset={datePreset}
          agentReplies
          disabled={unsupported}
          onRoleFilterChange={setRoleFilter}
          onDatePresetChange={(preset) => setDatePreset(preset, Date.now())}
        />
      </div>
      <p role="status" className="sr-only">
        {resultCountLabel(status, messagesSearched)}
      </p>
      <div
        ref={resultsRef}
        className="group/results min-h-0 flex-1 overflow-y-auto"
      >
        {unsupported ? (
          <p className="px-3 py-6 text-center text-ui-sm text-muted-foreground">
            Agent search isn&apos;t available on this host. Update Traycer Host
            to search your agents.
          </p>
        ) : null}
        {showComputerNeeded ? (
          <ComputerNeededState testId="chat-search-computer-needed" />
        ) : null}
        {awaitingHost ? (
          <p
            role="status"
            className="px-3 py-6 text-center text-ui-sm text-muted-foreground"
          >
            Waiting for the host to connect…
          </p>
        ) : null}
        {!unsupported && status.kind === "loading" ? (
          <p className="px-3 py-6 text-center">
            <ChatSearchWaitNote key={requestKey} failing={status.failing} />
          </p>
        ) : null}
        {showError && status.kind === "error" ? (
          <p
            role="alert"
            className="px-3 py-6 text-center text-ui-sm text-destructive"
          >
            {status.message}
          </p>
        ) : null}
        {!unsupported && status.kind === "ready" ? (
          <ChatSearchNavProvider value={onResultKeyDown}>
            {/* Keyed by the request: a new search starts with every group
                collapsed, so no expansion carries the previous request's
                cursors into this one. */}
            <ChatSearchResultsView
              key={requestKey}
              results={status.results}
              loadingMore={status.loadingMore}
              loadMoreError={status.loadMoreError}
              indexing={status.recheck !== null}
              messagesSearched={messagesSearched}
              onOpen={openTarget}
              onShowMoreChats={showMoreChats}
              onShowMoreMessages={showMoreMessages}
              renderExpansion={renderExpansion}
              taskTitles={taskTitles}
            />
          </ChatSearchNavProvider>
        ) : null}
      </div>
    </div>
  );
}

/**
 * Which of the results area's lines a search shows. A search that needs a
 * computer the app cannot reach shows the way to one, and none of the lines
 * about the host: its refusal is not an old host, a wait or an error.
 */
function searchAvailability(input: {
  readonly computerNeeded: boolean;
  readonly methodUnsupported: boolean;
  readonly statusKind: string;
  readonly queryTyped: boolean;
  readonly hostReachable: boolean;
}): {
  readonly unsupported: boolean;
  readonly awaitingHost: boolean;
  readonly showComputerNeeded: boolean;
  readonly showError: boolean;
} {
  if (input.computerNeeded) {
    return {
      unsupported: false,
      awaitingHost: false,
      showComputerNeeded: input.queryTyped,
      showError: false,
    };
  }
  const unsupported =
    input.methodUnsupported || input.statusKind === "unsupported";
  return {
    unsupported,
    awaitingHost: !unsupported && input.queryTyped && !input.hostReachable,
    showComputerNeeded: false,
    showError: !unsupported,
  };
}

function resultCountLabel(
  status: ChatSearchStatus,
  messagesSearched: boolean,
): string {
  if (status.kind === "loading") return "Searching agents…";
  if (status.kind !== "ready") return "";
  const { chatMatches, chatNextCursor, messageMatches, messageNextCursor } =
    status.results;
  const chats = `${chatMatches.length}${chatNextCursor === null ? "" : "+"}`;
  const chatNoun = chats === "1" ? "agent" : "agents";
  if (!messagesSearched) return `${chats} ${chatNoun} by title`;
  const messages = `${messageMatches.length}${messageNextCursor === null ? "" : "+"}`;
  const messageNoun = messages === "1" ? "agent" : "agents";
  return `${chats} ${chatNoun} by title · ${messages} ${messageNoun} with message matches`;
}

function SearchScopeToggle(props: {
  readonly currentTask: boolean;
  readonly taskOpen: boolean;
  readonly disabled: boolean;
  readonly onChange: (scope: "current-task" | "all-accessible-tasks") => void;
}): ReactNode {
  const { currentTask, disabled, onChange } = props;
  return (
    <ButtonGroup frame="shared" aria-label="Search scope">
      <Button
        variant={currentTask ? "secondary" : "muted"}
        size="xs"
        aria-pressed={currentTask}
        disabled={disabled || !props.taskOpen}
        onClick={() => onChange("current-task")}
      >
        This task
      </Button>
      <Button
        variant={currentTask ? "muted" : "secondary"}
        size="xs"
        aria-pressed={!currentTask}
        disabled={disabled}
        onClick={() => onChange("all-accessible-tasks")}
      >
        All tasks
      </Button>
    </ButtonGroup>
  );
}
