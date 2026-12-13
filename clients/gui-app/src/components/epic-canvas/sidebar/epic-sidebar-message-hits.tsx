/**
 * "In messages" under the Agents panel's tree: the message hits the task's own
 * host has indexed for the query already narrowing that tree.
 *
 * One box, two readers. The panel's search filters the tree by TITLE, locally
 * and instantly, and this section answers the second question underneath -
 * which of this task's agents said the word. The index's own chat-title
 * section is dropped: the tree above is a superset of it, so showing it here
 * would be the same answer twice. The cost is this case -
 * a chat whose title matches and whose messages do not appears only in the
 * tree.
 *
 * The request and the host gate are `epic-sidebar-message-hits-state.ts`; this
 * file is the section that draws the answer. It is a SIBLING of the tree's
 * `role="tree"`, never rows inside it, and it is mounted from
 * `epic-sidebar.tsx` and placed by the tree so it lands inside the same scroll
 * container as the rows.
 */
import { ComputerNeededState } from "@/components/host/computer-needed-state";
import { useCallback, type ReactNode } from "react";
import { AgentSpinningDots } from "@/components/ui/agent-spinning-dots";
import { Button } from "@/components/ui/button";
import { ChatSearchExpandedRows } from "@/components/chat-search/chat-search-expanded-rows";
import { ChatSearchMessageHitList } from "@/components/chat-search/chat-search-message-hit-list";
import type {
  ChatSearchExpansionTarget,
  ChatSearchOpenTarget,
} from "@/components/chat-search/chat-search-results-view";
import type { EpicSidebarMessageHitsState } from "@/components/epic-canvas/sidebar/epic-sidebar-message-hits-state";
import type { ChatSearchMessageHitsStatus } from "@/hooks/chats/use-chat-search-message-hits";
import { useOpenTaskChatSearchHit } from "@/hooks/chats/use-open-task-chat-search-hit";
import { useChatTreeSurface } from "@/components/epic-canvas/sidebar/chat-tree-surface";
import { formatChordForDisplay } from "@/lib/keybindings/chord";
import { useChatSearchStore } from "@/stores/chat-search/chat-search-store";
import { useBindingForAction } from "@/stores/settings/keybinding-store";

/**
 * Every hit here belongs to the task already on screen, so the compact row
 * hides the task label and there is nothing to look a title up for.
 */
const NO_TASK_TITLES: ReadonlyMap<string, string> = new Map();

export function EpicSidebarMessageHits(props: {
  readonly state: EpicSidebarMessageHitsState;
}) {
  const { client, hostId, query, status } = props.state;
  const openWith = useChatSearchStore((state) => state.openWith);
  const chord = useBindingForAction("app.chat-search.open");

  const openHit = useOpenTaskChatSearchHit(hostId);
  const surface = useChatTreeSurface();
  // As a row's tap: the surface gets out of the way, the chat already in
  // front included.
  const openTarget = useCallback(
    (target: ChatSearchOpenTarget) => {
      openHit(target);
      surface?.onRowActivated();
    },
    [openHit, surface],
  );
  // The request the rows were ranked under, so an expanded group asks the same
  // question with `scope: chat` rather than one rebuilt from the raw query.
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
  // Cross-task search and the who/when filters are the dialog's remaining job:
  // this column has no room for them, so it hands the query over instead.
  const openDialog = useCallback(() => {
    openWith(
      { query: query.trim(), scope: "all-accessible-tasks" },
      Date.now(),
    );
  }, [openWith, query]);

  if (status.kind === "absent") return null;
  return (
    <section aria-label="In messages" className="flex flex-col">
      <div className="flex flex-wrap items-center justify-between gap-x-2 border-t border-border px-3 pt-3 pb-1">
        <h3 className="min-w-0 text-ui-xs text-muted-foreground">
          <span className="font-medium tracking-wide uppercase">
            In messages
          </span>
          {status.kind === "ready" && status.messages.length > 0 ? (
            <span>{` · ${agentCountLabel(status.messages.length)}`}</span>
          ) : null}
        </h3>
        <Button variant="link" size="inline-xs" onClick={openDialog}>
          All tasks
          {chord === null ? null : (
            <span className="text-muted-foreground">
              {formatChordForDisplay(chord)}
            </span>
          )}
        </Button>
      </div>
      <MessageHitsBody
        status={status}
        hostId={hostId}
        onOpen={openTarget}
        renderExpansion={renderExpansion}
      />
    </section>
  );
}

function MessageHitsBody(props: {
  readonly status: ChatSearchMessageHitsStatus;
  /** Keys the list: a host change is a different index, not a new page. */
  readonly hostId: string | null;
  readonly onOpen: (target: ChatSearchOpenTarget) => void;
  readonly renderExpansion: (target: ChatSearchExpansionTarget) => ReactNode;
}): ReactNode {
  const { hostId, onOpen, renderExpansion, status } = props;
  if (status.kind === "computer-needed") {
    return (
      <ComputerNeededState testId="epic-sidebar-message-hits-computer-needed" />
    );
  }
  if (status.kind === "loading") {
    return (
      <div className="flex px-3 py-1.5">
        <AgentSpinningDots
          className={undefined}
          tone="muted"
          testId={undefined}
          variant={undefined}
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
  // The rows are the dialog's own, in the variant built for this column: the
  // task label goes and the snippet takes one line. There is no nav provider
  // here - the tree owns its own roving focus and the rows are ordinary
  // buttons, reachable by Tab.
  //
  // Keyed by the host on top of the list's own per-request remount, which does
  // not include one: a host switch under an unchanged query is a different
  // index answering, so expanded groups must not carry the previous host's
  // chat ids into it.
  return (
    <ChatSearchMessageHitList
      key={hostId}
      status={status}
      onOpen={onOpen}
      renderExpansion={renderExpansion}
      taskTitles={NO_TASK_TITLES}
      variant="compact"
    />
  );
}

/** A hit is one WORKER row, however many of its messages matched. */
function agentCountLabel(count: number): string {
  return count === 1 ? "1 worker" : `${count} workers`;
}
