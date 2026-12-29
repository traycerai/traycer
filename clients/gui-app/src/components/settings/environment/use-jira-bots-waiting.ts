import { useState } from "react";
import { jiraAppOnItsWay } from "@/components/task-bots/bot-channels/jira-app-view";
import {
  useJiraAppBotsWatch,
  type JiraAppBot,
} from "@/hooks/bot-connectors/use-jira-app-bots-query";
import { useIsMutatingOf } from "@/hooks/use-mutation-state-of";
import { botConnectorMutationKeys } from "@/lib/query-keys";
import {
  takesJiraWait,
  withBotsInJira,
  withJiraWait,
  type ConnectorListing,
  type JiraWait,
} from "./connector-list-model";

function jiraWaitOf(bots: readonly JiraAppBot[]): JiraWait | null {
  const waiting = bots.flatMap((bot) => {
    const line = jiraAppOnItsWay(bot.jiraApp);
    return bot.canEdit && line !== null ? [{ bot, line }] : [];
  });
  // First what the person can answer.
  const first =
    waiting.find(({ bot }) => bot.jiraApp.state === "confirm") ?? waiting.at(0);
  if (first === undefined) return null;
  return { line: first.line, bot: waiting.length === 1 ? first.bot : null };
}

/**
 * The listings with Atlassian as a row while a bot is on its way into Jira, so
 * that someone who closed Jira's window sees that a step is left.
 */
export function useJiraBotsWaiting(
  listings: readonly ConnectorListing[],
  page: {
    readonly environmentId: string | null;
    readonly canEdit: boolean;
    /** Jira's window looks at its bot by itself. */
    readonly windowOpen: boolean;
  },
): {
  readonly listings: readonly ConnectorListing[];
  /** The bots are being read for the first time. */
  readonly awaited: boolean;
  /** What a press in Jira's window did can still show up in `listings`. */
  readonly settling: boolean;
} {
  const writing = useIsMutatingOf({
    mutationKey: botConnectorMutationKeys.writeJiraAppPrefix,
  });
  const { data, isFetching, isLoading } = useJiraAppBotsWatch(
    page.canEdit && listings.some(takesJiraWait) ? page.environmentId : null,
    !page.windowOpen,
  );
  return {
    listings: data === undefined ? listings : withJiraBots(listings, data),
    awaited: isLoading,
    settling: writing > 0 || isFetching,
  };
}

function withJiraBots(
  listings: readonly ConnectorListing[],
  bots: readonly JiraAppBot[],
): readonly ConnectorListing[] {
  // The services count the bots in Jira, and can miss one that just got there.
  const siteUrls = bots.flatMap(({ jiraApp }) =>
    jiraApp.state === "connected" ? [jiraApp.siteUrl] : [],
  );
  if (siteUrls.length > 0)
    return listings.map((listing) => withBotsInJira(listing, siteUrls));
  const wait = jiraWaitOf(bots);
  return wait === null
    ? listings
    : listings.map((listing) => withJiraWait(listing, wait));
}

/**
 * Runs `follow` with Atlassian's key when a bot starts to wait because of Jira's
 * window: the tile the person pressed is then a row, in the list's other part.
 */
export function useFollowedJiraRow(
  listings: readonly ConnectorListing[],
  jiraWindow: { readonly open: boolean; readonly settling: boolean },
  follow: (key: string) => void,
): void {
  const row = listings.find(({ jiraWait }) => jiraWait !== null)?.key ?? null;
  const [seen, setSeen] = useState({ row, fromWindow: jiraWindow.open });
  const fromWindow =
    jiraWindow.open || (seen.fromWindow && jiraWindow.settling);
  if (seen.row === row && seen.fromWindow === fromWindow) return;
  setSeen({ row, fromWindow });
  if (row !== null && seen.row === null && (fromWindow || seen.fromWindow))
    follow(row);
}
