/**
 * History's second list: the agents that match the query already in History's
 * box, by title or by a message, drawn under the task list.
 *
 * History's own list answers "which TASK", from the cloud task list; this
 * section answers "which AGENT", from the active host's local chat index.
 * The two are different questions from different places, so they stay two
 * lists sharing one query box rather than one merged, invented ranking.
 *
 * Two consequences of that split are visible here. History's filters - repo,
 * workspace, chat host, ownership - do not exist in the index and cannot be
 * applied to a hit without a task-id filter on `epic.listTasks` that does not
 * exist, so the section shows anyway and SAYS it is unfiltered rather than
 * implying the narrowing carried. And the index is one host's, so the header
 * names that host: hits from another machine are not missing, they were never
 * searched.
 *
 * An agent's own title is searched here and nowhere above: the task list
 * matches a task's title and repos.
 */
import { ComputerNeededState } from "@/components/host/computer-needed-state";
import { useCallback, useId, type KeyboardEvent, type ReactNode } from "react";
import { useNavigate } from "@tanstack/react-router";
import { AgentSpinningDots } from "@/components/ui/agent-spinning-dots";
import { Button } from "@/components/ui/button";
import { ChatSearchExpandedRows } from "@/components/chat-search/chat-search-expanded-rows";
import { ChatSearchNavProvider } from "@/components/chat-search/chat-search-keyboard-nav";
import { ChatSearchWaitNote } from "@/components/chat-search/chat-search-wait-note";
import {
  ChatSearchResultsView,
  type ChatSearchExpansionTarget,
  type ChatSearchOpenTarget,
} from "@/components/chat-search/chat-search-results-view";
import {
  useChatSearchMessageHits,
  type ChatSearchMessageHitsStatus,
  type ChatSearchSurfaceScope,
} from "@/hooks/chats/use-chat-search-message-hits";
import { useChatSearchTasks } from "@/hooks/chats/use-chat-search-tasks";
import { useEffectiveHostId } from "@/hooks/host/use-effective-host-id";
import { useHostDirectoryEntry } from "@/hooks/host/use-host-directory-entry";
import {
  CHAT_SEARCH_BODY_MIN_QUERY_CHARS,
  type ChatSearchMergedResults,
  type ChatSearchTask,
} from "@/lib/chat-search/chat-search-results";
import { openChatSearchResult } from "@/lib/chat-search/open-chat-search-result";
import { formatChordForDisplay } from "@/lib/keybindings/chord";
import { useOptionalHostClient, type HostRpcRegistry } from "@/lib/host";
import type { HostClient } from "@traycer-clients/shared/host-client/host-client";
import { useChatSearchStore } from "@/stores/chat-search/chat-search-store";
import { useEpicDeleteInFlightReader } from "@/hooks/epic/use-epic-batch-delete-mutation";
import { useShownChord } from "@/stores/settings/keybinding-store";
import {
  useSystemOverlayActive,
  useSystemTabModalActions,
} from "@/stores/tabs/use-system-tab-modal";

/**
 * Fixed, and module-scoped so the hook's request identity does not churn on
 * every render. History is the account's task list, so its message half is the
 * account's chats; the narrower scopes belong to surfaces that sit inside one
 * task.
 */
const ALL_TASKS_SCOPE: ChatSearchSurfaceScope = {
  kind: "all-accessible-tasks",
};

export interface HistoryMessageHitsInputs {
  /** History's raw query; the trim, cap and debounce are the hook's. */
  readonly query: string;
  /**
   * A History filter that narrows WHICH TASKS the list shows is active - repo,
   * workspace, chat host or ownership. Not the query, which is what this
   * section is searching for, and not the sort, which never applies to hits.
   */
  readonly filtersActive: boolean;
  /**
   * The task list has rendered its first result or its empty state. Until it
   * has, this section draws nothing at all, so the list above never appears to
   * be waiting on a host it does not read from.
   */
  readonly taskListSettled: boolean;
  /** History's arrow-key traversal, bound to each hit control. */
  readonly onRowKeyDown: (event: KeyboardEvent<HTMLElement>) => void;
}

/**
 * The cheap gates, kept in a component of their own so the section's queries -
 * the search itself and the task-title index - are never mounted for a History
 * that cannot show hits. Below the body-search minimum there is nothing to ask
 * for, and with no host runtime above this panel there is nobody to ask.
 */
export function HistoryMessageHits(props: HistoryMessageHitsInputs): ReactNode {
  const hostId = useEffectiveHostId();
  const client = useOptionalHostClient();
  if (
    client === null ||
    props.query.trim().length < CHAT_SEARCH_BODY_MIN_QUERY_CHARS
  )
    return null;
  return (
    <HistoryMessageHitsSection {...props} client={client} hostId={hostId} />
  );
}

function HistoryMessageHitsSection(
  props: HistoryMessageHitsInputs & {
    readonly client: HostClient<HostRpcRegistry>;
    readonly hostId: string | null;
  },
): ReactNode {
  const {
    client,
    filtersActive,
    hostId,
    onRowKeyDown,
    query,
    taskListSettled,
  } = props;
  const status = useChatSearchMessageHits({
    client,
    hostId,
    query,
    scope: ALL_TASKS_SCOPE,
  });
  const headingId = useId();
  const tasks = useChatSearchTasks();
  const hostEntry = useHostDirectoryEntry(hostId);
  const navigate = useNavigate();
  const openWith = useChatSearchStore((state) => state.openWith);
  // History is a modal on the routes that have no History TAB. Opening the
  // dialog from inside it has to dismiss it, or the dialog opens behind the
  // overlay it was summoned from; in the tab form there is nothing to dismiss.
  const historyOverlayActive = useSystemOverlayActive("history");
  const { close } = useSystemTabModalActions();
  const chord = useShownChord("app.chat-search.open");
  const isEpicDeleteInFlight = useEpicDeleteInFlightReader();

  const openTarget = useCallback(
    (target: ChatSearchOpenTarget) => {
      if (hostId === null) return;
      // A hit in a task being deleted from this very page: opening its chat
      // opens the task, which every History row refuses meanwhile.
      if (isEpicDeleteInFlight(target.epicId)) return;
      openChatSearchResult(
        navigate,
        { ...target, hostId },
        { effectiveHostId: hostId, now: Date.now() },
      );
      if (historyOverlayActive) close();
    },
    [close, historyOverlayActive, hostId, isEpicDeleteInFlight, navigate],
  );
  const expansionBase = status.kind === "ready" ? status.expansionBase : null;
  const renderExpansion = useCallback(
    (target: ChatSearchExpansionTarget) =>
      expansionBase === null ? null : (
        <ChatSearchExpandedRows
          client={client}
          base={expansionBase}
          {...target}
          lead="chat"
          onOpenMessage={({ messageId }) =>
            openTarget({
              epicId: target.epicId,
              chatId: target.chatId,
              messageId,
            })
          }
        />
      ),
    [client, expansionBase, openTarget],
  );
  const openDialog = useCallback(() => {
    openWith(
      { query: query.trim(), scope: "all-accessible-tasks" },
      Date.now(),
    );
    if (historyOverlayActive) close();
  }, [close, historyOverlayActive, openWith, query]);

  if (
    !taskListSettled &&
    (status.kind === "loading" || status.kind === "absent")
  )
    return null;
  const hostLabel = hostEntry?.label ?? "this computer";
  if (status.kind === "ready" && nothingFound(status)) {
    return (
      <p
        role="status"
        className="px-3 py-3 text-ui-sm text-muted-foreground"
        data-testid="history-message-hits-none"
      >
        No messages match on {hostLabel}. Messages on other computers
        aren&apos;t searched.
      </p>
    );
  }
  return (
    <section
      aria-labelledby={headingId}
      className="flex flex-col pt-4 transition-[opacity,translate] duration-160 ease-[cubic-bezier(0.23,1,0.32,1)] starting:translate-y-1 starting:opacity-0 motion-reduce:starting:translate-y-0"
    >
      <div className="flex min-h-8 flex-wrap items-center gap-x-2 px-1 pb-1">
        <h2
          id={headingId}
          className="min-w-0 text-ui-sm font-medium text-muted-foreground"
        >
          Messages on {hostLabel}
          {filtersActive ? " · filters don't apply to messages" : null}
        </h2>
        {status.kind === "loading" ? (
          <AgentSpinningDots
            className={undefined}
            tone="muted"
            testId="history-message-hits-loading"
            variant={undefined}
          />
        ) : null}
        {status.kind === "absent" ? null : (
          <div className="ml-auto">
            <Button variant="link" size="sm" onClick={openDialog}>
              Refine in messages search
              {chord === null ? null : (
                <span aria-hidden className="text-muted-foreground">
                  {formatChordForDisplay(chord)}
                </span>
              )}
            </Button>
          </div>
        )}
      </div>
      {status.kind === "ready" ? (
        <p role="status" className="sr-only">
          {chatCountLabel(status.results)}
        </p>
      ) : null}
      <HistoryMessageHitsBody
        status={status}
        query={query}
        onOpen={openTarget}
        onRowKeyDown={onRowKeyDown}
        renderExpansion={renderExpansion}
        tasks={tasks}
      />
    </section>
  );
}

/** Every page is in, none holds a match, and the host has read every message. */
function nothingFound(
  status: Extract<ChatSearchMessageHitsStatus, { readonly kind: "ready" }>,
): boolean {
  const { count, more } = listedAgents(status.results);
  return (
    count === 0 &&
    !more &&
    !status.loadingMore &&
    status.loadMoreError === null &&
    status.recheck === null
  );
}

function HistoryMessageHitsBody(props: {
  readonly status: ChatSearchMessageHitsStatus;
  readonly query: string;
  readonly onOpen: (target: ChatSearchOpenTarget) => void;
  readonly onRowKeyDown: (event: KeyboardEvent<HTMLElement>) => void;
  readonly renderExpansion: (target: ChatSearchExpansionTarget) => ReactNode;
  readonly tasks: ReadonlyMap<string, ChatSearchTask>;
}): ReactNode {
  const { onOpen, onRowKeyDown, query, renderExpansion, status, tasks } = props;
  if (status.kind === "computer-needed") {
    return (
      <ComputerNeededState testId="history-message-hits-computer-needed" />
    );
  }
  if (status.kind === "loading") {
    return (
      <div className="px-3 py-1.5">
        <ChatSearchWaitNote
          key={query.trim()}
          failing={status.failing}
          brief="Searching messages…"
        />
      </div>
    );
  }
  if (status.kind === "error") {
    return (
      <p role="alert" className="px-3 py-1.5 text-ui-xs text-destructive">
        {status.message}
      </p>
    );
  }
  if (status.kind === "absent") {
    return (
      <p className="px-3 py-1.5 text-ui-sm text-muted-foreground">
        Message search isn&apos;t available right now.
      </p>
    );
  }
  // Every hit control joins History's own arrow traversal rather than running
  // a second one beside it: the hits are the tail of one list that starts at
  // the first task row. See `use-history-list-keyboard-nav.ts`.
  return (
    <ChatSearchNavProvider value={onRowKeyDown}>
      {/* Keyed by the request and its host: which agents are expanded, and the
          pages each expansion has collected, belong to the rows they were
          opened on. */}
      <ChatSearchResultsView
        key={status.requestKey}
        results={status.results}
        loadingMore={status.loadingMore}
        loadMoreError={status.loadMoreError}
        indexing={status.recheck !== null}
        messagesSearched
        onOpen={onOpen}
        onShowMoreChats={status.showMoreChats}
        onShowMoreMessages={status.showMoreMessages}
        renderExpansion={renderExpansion}
        tasks={tasks}
      />
    </ChatSearchNavProvider>
  );
}

/** The agents listed so far, each in one section, and whether more follow. */
function listedAgents(results: ChatSearchMergedResults): {
  readonly count: number;
  readonly more: boolean;
} {
  return {
    count: results.chatMatches.length + results.messageMatches.length,
    more: results.chatNextCursor !== null || results.messageNextCursor !== null,
  };
}

function chatCountLabel(results: ChatSearchMergedResults): string {
  const { count, more } = listedAgents(results);
  if (more) return `${count}+ agents`;
  return count === 1 ? "1 agent" : `${count} agents`;
}
