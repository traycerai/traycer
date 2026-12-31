import { useState } from "react";
import type { HostClient } from "@traycer-clients/shared/host-client/host-client";
import { AgentSpinningDots } from "@/components/ui/agent-spinning-dots";
import { useChatSearchNavProps } from "@/components/chat-search/chat-search-keyboard-nav";
import {
  ChatSearchMessageRow,
  type ChatSearchExpansionTarget,
  type ChatSearchRowLead,
} from "@/components/chat-search/chat-search-results-view";
import {
  useChatSearchMessageRows,
  type ChatSearchBaseRequest,
  type ChatSearchExpansionStatus,
  type ChatSearchReadScope,
} from "@/hooks/chats/use-chat-search-query";
import { collapseIdenticalSnippets } from "@/lib/chat-search/chat-search-results";
import type { HostRpcRegistry } from "@/lib/host";
import type { ChatSearchMessageHit } from "@traycer/protocol/host/chat-search/schemas";

function loadingMessages(status: ChatSearchExpansionStatus) {
  return (
    status.kind === "loading" ||
    (status.kind === "ready" && status.loadingMore) ||
    undefined
  );
}

interface ExpansionPages {
  readonly cursors: readonly string[];
  readonly showMore: (cursor: string) => void;
}

/** One chat's fetched pages, collapsed by visible snippet with best kept first. */
export function ChatSearchExpandedRows(
  props: ChatSearchExpansionTarget & {
    readonly client: HostClient<HostRpcRegistry> | null;
    readonly base: ChatSearchBaseRequest;
    readonly readScope?: ChatSearchReadScope;
    /** A task result can move between sections while its pages stay open. */
    readonly pages?: ExpansionPages;
    readonly onOpenMessage: (hit: ChatSearchMessageHit) => void;
    readonly lead: ChatSearchRowLead;
  },
) {
  const {
    base,
    best,
    chatId,
    chatTitle,
    client,
    epicId,
    expanded,
    lead,
    matchCount,
    onOpenMessage,
    variant,
  } = props;
  const navProps = useChatSearchNavProps();
  const childTabIndex = navProps.onKeyDown === undefined ? 0 : -1;
  const { showMore, status } = usePagedRows(
    {
      client,
      base,
      epicId,
      chatId,
      readScope: props.readScope,
    },
    props.pages,
  );
  const messages = status.kind === "ready" ? status.messages : [];
  const snippets = collapseIdenticalSnippets(
    best === null ? messages : [best, ...messages],
  );
  const bestRowCount = best === null ? 0 : 1;
  const first = snippets.slice(0, bestRowCount);
  const remaining = snippets.slice(bestRowCount);
  const loaded = snippets.reduce((total, snippet) => total + snippet.count, 0);
  return (
    <>
      {first.map(({ representative, count }) => (
        <ChatSearchMessageRow
          key={JSON.stringify([representative.messageId, representative.tier])}
          hit={representative}
          chatTitle={chatTitle}
          epicId={epicId}
          chatId={chatId}
          count={count}
          onOpenMessage={onOpenMessage}
          variant={variant}
          lead={lead}
          disabled={false}
        />
      ))}
      <div
        data-messages-pending={loadingMessages(status)}
        inert={!expanded}
        data-expanded={expanded}
        className="grid grid-rows-[0fr] transition-[grid-template-rows] duration-180 ease-[cubic-bezier(0.23,1,0.32,1)] data-[expanded=true]:grid-rows-[1fr] motion-reduce:transition-none data-[expanded=true]:starting:grid-rows-[0fr]"
      >
        <div
          data-expanded={expanded}
          className="min-h-0 overflow-hidden opacity-0 transition-opacity duration-120 ease-[cubic-bezier(0.23,1,0.32,1)] data-[expanded=true]:opacity-100 data-[expanded=true]:starting:opacity-0"
        >
          {status.kind === "loading" ? (
            <div className="flex px-2 py-1.5">
              <AgentSpinningDots
                className={undefined}
                tone="muted"
                testId={undefined}
                variant={undefined}
              />
            </div>
          ) : null}
          {status.kind === "error" ? (
            <p role="alert" className="px-2 py-1.5 text-ui-xs text-destructive">
              {status.message}
            </p>
          ) : null}
          <ul className="flex min-w-0 flex-col gap-px">
            {remaining.map(({ representative, count }) => (
              <li
                key={JSON.stringify([
                  representative.messageId,
                  representative.tier,
                ])}
                className="min-w-0"
              >
                <ChatSearchMessageRow
                  hit={representative}
                  chatTitle={chatTitle}
                  epicId={epicId}
                  chatId={chatId}
                  count={count}
                  onOpenMessage={onOpenMessage}
                  variant={variant}
                  lead={lead}
                  disabled={!expanded}
                />
              </li>
            ))}
          </ul>
          {status.kind === "ready" ? (
            <>
              <p className="px-2 py-1 text-micro text-muted-foreground tabular-nums">
                Showing {snippets.length}{" "}
                {snippets.length === 1 ? "snippet" : "snippets"} · {loaded}
                {loaded <= (status.matchCount ?? matchCount) ? (
                  <> of {status.matchCount ?? matchCount}</>
                ) : null}{" "}
                matches
              </p>
              {status.loadMoreError !== null ? (
                <div className="flex flex-wrap items-center gap-x-1">
                  <p role="alert" className="px-2 text-ui-xs text-destructive">
                    {status.loadMoreError.message}
                  </p>
                  <button
                    type="button"
                    {...navProps}
                    tabIndex={childTabIndex}
                    disabled={!expanded}
                    className={CONTINUATION_CLASS}
                    data-panel-action="retry-messages"
                    onClick={status.loadMoreError.retry}
                  >
                    Retry
                  </button>
                </div>
              ) : null}
              {status.loadMoreError === null && status.nextCursor !== null ? (
                <button
                  type="button"
                  {...navProps}
                  tabIndex={childTabIndex}
                  data-panel-action="more-messages"
                  disabled={!expanded || status.loadingMore}
                  className={CONTINUATION_CLASS}
                  onClick={() => {
                    if (status.nextCursor !== null) showMore(status.nextCursor);
                  }}
                >
                  Show more matches
                </button>
              ) : null}
            </>
          ) : null}
        </div>
      </div>
    </>
  );
}

/** The chat's rows, whose paging goes on by itself past an unfinished page. */
function usePagedRows(
  request: Omit<Parameters<typeof useChatSearchMessageRows>[0], "cursors">,
  pages: ExpansionPages | undefined,
) {
  // A cursor belongs to the request it came back for, and a row can stay open
  // while the query around it changes.
  const { base, chatId, epicId } = request;
  const key = JSON.stringify([base, epicId, chatId, request.readScope?.key]);
  const [paging, setPaging] = useState<{
    readonly key: string;
    readonly cursors: ReadonlyArray<string>;
  }>({ key, cursors: [] });
  const cursors = pages?.cursors ?? (paging.key === key ? paging.cursors : []);
  const status = useChatSearchMessageRows({ ...request, cursors });
  if (pages) return { status, showMore: pages.showMore };
  // React's "adjust state during render" idiom, as `useChatSearchResults`.
  const follow = status.kind === "ready" ? status.follow : null;
  if (follow !== null) setPaging({ key, cursors: [...cursors, follow] });
  return {
    status,
    showMore: (cursor: string) =>
      setPaging((previous) =>
        previous.key === key && previous.cursors.includes(cursor)
          ? previous
          : {
              key,
              cursors:
                previous.key === key ? [...previous.cursors, cursor] : [cursor],
            },
      ),
  };
}

const CONTINUATION_CLASS =
  "relative m-0.5 min-h-6 rounded-sm px-2 py-1 text-ui-xs text-muted-foreground outline-none transition-colors duration-120 hover:bg-foreground/6 active:press-scrim focus-visible:bg-foreground/8 focus-visible:ring-2 focus-visible:ring-ring disabled:pointer-events-none disabled:opacity-50";
