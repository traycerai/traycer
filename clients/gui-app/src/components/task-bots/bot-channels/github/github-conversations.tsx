import { useState, type ReactNode } from "react";
import type { UseInfiniteQueryResult } from "@tanstack/react-query";
import { ChevronRight, Search } from "lucide-react";
import type { ConnectorBotKey } from "@traycer/protocol/environment/connector-bot-settings";
import { GITHUB_BOT_COPY as COPY } from "@traycer/protocol/environment/connector-github-bot";
import type {
  ConnectorPlaceRow,
  PlaceLevel,
} from "@traycer/protocol/environment/connector-places";
import { AgentSpinningDots } from "@/components/ui/agent-spinning-dots";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { botConnectorRefusal } from "@/hooks/bot-connectors/bot-connector-settings-read";
import {
  useBotAllPlacesQuery,
  type BotPlacesPages,
} from "@/hooks/bot-connectors/use-bot-places";
import { ALL_SCOPE } from "@/hooks/bot-triggers/bot-trigger-model";
import { useBotEditorSheet } from "@/hooks/ui/use-bot-editor-sheet";
import { useRefetchOnWindowFocus } from "@/hooks/use-refetch-on-window-focus";
import { cn } from "@/lib/utils";
import { focusOnMount } from "../listening/focus-on-mount";
import { ListeningLevelSelect } from "../listening/listening-level-select";
import {
  rowKey,
  fullRowName,
  threadPlace,
  withoutRepeats,
} from "../listening/listening-names";
import { usePlaceLevelLines } from "../listening/place-level-lines";
import { ListeningRow } from "../listening/listening-row";
import { PlacesStatus } from "../listening/places-status";
import type {
  GithubChosenReach,
  GithubMenuAccount,
} from "./github-repositories-menu";

interface ConversationsProps {
  readonly bot: ConnectorBotKey;
  /** The levels show, and cannot be changed. */
  readonly locked: boolean;
}

/** Place rows carry GitHub's global repository id but no installation key. */
function chosenRepositories(
  reach: GithubChosenReach,
  accounts: readonly GithubMenuAccount[],
): (row: ConnectorPlaceRow) => boolean {
  if (reach.kind === "everywhere") return () => true;
  const logins = new Map(
    accounts.map(({ installKey, account }) => [installKey, account]),
  );
  const ids = new Set<string>();
  const owners = new Set<string>();
  for (const { installKey, scopeKey } of reach.repositories) {
    if (scopeKey !== ALL_SCOPE) {
      ids.add(scopeKey);
      continue;
    }
    const login = logins.get(installKey);
    if (login === undefined) continue;
    if (accounts.length === 1) return () => true;
    owners.add(login.toLowerCase());
  }
  return ({ place, name }) => {
    if (ids.has(place)) return true;
    if (owners.size === 0) return false;
    // A stored level can outlast the repository's full name.
    const owner = /^([^/]+)\/[^/]+$/.exec(name)?.[1];
    return owner === undefined || owners.has(owner.toLowerCase());
  };
}

/**
 * The first conversations the bot follows on GitHub, and the count that opens
 * them all. Nothing on a server without the list.
 */
export function GithubConversations(
  props: ConversationsProps & {
    readonly reach: GithubChosenReach;
    readonly accounts: readonly GithubMenuAccount[];
    /** The person came back from all of them. */
    readonly returned: boolean;
    readonly onAll: () => void;
  },
): ReactNode {
  const { bot, locked } = props;
  const phone = useBotEditorSheet();
  const {
    lines,
    page: first,
    failure,
    others,
  } = usePlaceLevelLines(
    bot,
    "github",
    locked,
    chosenRepositories(props.reach, props.accounts),
  );
  if (!first) return failure;
  const count = first.counts.threads;
  if (count === 0 && lines.size === 0) return null;
  return (
    <div className="flex min-w-0 flex-col border-t px-3.5">
      {lines.size > 0 ? (
        <ul className="divide-y divide-border/60">{others}</ul>
      ) : null}
      {count === 0 ? null : (
        <>
          <Rows
            bot={bot}
            locked={locked || first.canEdit === false}
            rows={first.threads.slice(0, phone ? 1 : 2)}
            levels={first.levels.thread}
            dense={false}
          />
          <div className="flex min-w-0 flex-col border-t border-border/60">
            <Button
              ref={props.returned ? focusOnMount : undefined}
              type="button"
              variant="muted"
              size="xs"
              className="-mx-[calc(0.5rem+1px)] my-1 justify-between pointer-coarse:min-h-11"
              onClick={props.onAll}
            >
              {COPY.conversations(count)}
              <ChevronRight aria-hidden />
            </Button>
          </div>
        </>
      )}
    </div>
  );
}

/** Every conversation the bot follows on GitHub, newest first. */
export function GithubAllConversations(props: ConversationsProps): ReactNode {
  const { bot, locked } = props;
  const [search, setSearch] = useState("");
  const read = useBotAllPlacesQuery(bot, "github", null, true);
  useRefetchOnWindowFocus(read.refetch);
  if (read.data === undefined)
    return botConnectorRefusal(read.error) === "not_found" ? null : (
      <Unread read={read} />
    );
  const { pages } = read.data;
  const text = search.trim().toLowerCase();
  const rows = withoutRepeats(pages.flatMap((page) => page.threads)).filter(
    (row) =>
      `${fullRowName(row, "github")}\n${threadPlace(row) ?? ""} ${row.thread ?? ""}`
        .toLowerCase()
        .includes(text),
  );
  return (
    <div className="flex min-w-0 flex-col border-t px-3.5">
      <div className="relative mt-2 min-w-0">
        <Search
          aria-hidden
          className="pointer-events-none absolute top-1/2 left-2.5 size-3.5 -translate-y-1/2 text-muted-foreground"
        />
        <Input
          type="text"
          size="sm"
          value={search}
          placeholder="Search"
          aria-label="Search conversations"
          autoComplete="off"
          spellCheck={false}
          className="pl-8"
          onChange={(event) => setSearch(event.target.value)}
        />
      </div>
      <Rows
        bot={bot}
        locked={locked || pages[0].canEdit === false}
        rows={rows}
        levels={pages[0].levels.thread}
        dense
      />
      {rows.length === 0 && !read.hasNextPage ? (
        <p role="status" className="py-2.5 text-ui-xs text-muted-foreground">
          No matches
        </p>
      ) : null}
      {read.hasNextPage ? (
        <div className="flex min-w-0 flex-col border-t border-border/60">
          <Button
            type="button"
            variant="muted"
            size="xs"
            className="-mx-[calc(0.5rem+1px)] my-1 justify-start pointer-coarse:min-h-11"
            disabled={read.isFetchingNextPage}
            onClick={() => void read.fetchNextPage()}
          >
            Show older
            {read.isFetchingNextPage ? (
              <AgentSpinningDots
                className={undefined}
                testId={undefined}
                variant={undefined}
              />
            ) : null}
          </Button>
        </div>
      ) : null}
      {read.isFetchNextPageError && !read.isFetchingNextPage ? (
        <p role="alert" className="pb-2 text-ui-xs text-destructive">
          Couldn’t load what it hears.
        </p>
      ) : null}
    </div>
  );
}

/** The list while it loads, or after it failed to. */
function Unread({
  read,
}: {
  readonly read: UseInfiniteQueryResult<BotPlacesPages>;
}): ReactNode {
  return (
    <div className="flex min-w-0 flex-col border-t px-3.5">
      <PlacesStatus
        failed={read.isError}
        fetching={read.isFetching}
        onRetry={() => void read.refetch()}
      />
    </div>
  );
}

function Rows(
  props: ConversationsProps & {
    readonly rows: readonly ConnectorPlaceRow[];
    readonly levels: readonly PlaceLevel[];
    readonly dense: boolean;
  },
): ReactNode {
  const { bot, locked, levels, dense } = props;
  return (
    <ul
      aria-label="Conversations"
      className={cn(
        "flex min-w-0 flex-col",
        dense ? "py-1" : "divide-y divide-border/60",
      )}
    >
      {props.rows.map((row) => (
        <ListeningRow
          key={rowKey(row)}
          bot={bot}
          provider="github"
          row={row}
          dense={dense}
        >
          <ListeningLevelSelect
            bot={bot}
            provider="github"
            installKey={null}
            mentionsOnly={false}
            row={row}
            offered={levels}
            locked={locked}
          />
        </ListeningRow>
      ))}
    </ul>
  );
}
