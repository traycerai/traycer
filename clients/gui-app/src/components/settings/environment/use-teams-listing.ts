import { useEffect, useEffectEvent, useRef } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { EnvironmentCloudError } from "@traycer-clients/shared/environment/environment-cloud";
import type { ConnectorUsageBot } from "@traycer/protocol/environment/connector-usage";
import type {
  TeamsConnection,
  TeamsConnectionAction,
} from "@traycer/protocol/environment/connector-teams-app";
import { invalidateBotConnectorSettings } from "@/hooks/environment/use-direct-connector-action";
import {
  useTeamsConnectionChange,
  useTeamsConnectionQuery,
} from "@/hooks/environment/use-teams-connection";
import { useWriteSlot } from "@/hooks/use-write-slot";
import { beginTeamsAdding } from "@/stores/task-bots/teams-adding-store";
import { useLiveFlag } from "./configuration-source";
import type { ConfigurationWriteIssue } from "./configuration-write-issue";
import { teamsRequestText } from "./teams-request";
import { useTeamsConnect, type TeamsConnect } from "./use-teams-connect";
import { useUsageBotLinks } from "./use-usage-bot-links";

const CHANGE_FAILED: Readonly<Record<TeamsConnectionAction["action"], string>> =
  {
    cancel: "Couldn't cancel the request. Try again.",
    ask_full: "Couldn't ask for full access. Try again.",
  };

/** Teams in the Connectors list, where its bots have apps of their own. */
export interface TeamsListing {
  readonly connection: TeamsConnection;
  readonly connect: TeamsConnect;
  /** A change of the connection is on its way. */
  readonly changing: boolean;
  readonly change: (action: TeamsConnectionAction["action"]) => void;
  /** Asks only for sending bots in, and goes on with this one. */
  readonly askForLess: (
    bot: ConnectorUsageBot,
    opener: HTMLElement | null,
  ) => void;
}

export interface TeamsListingRead {
  /** Null where Teams is the shared app's. */
  readonly connection: TeamsConnection | "unread" | null;
  /** Null until the connection is read, and where there is none to read. */
  readonly listing: TeamsListing | null;
  readonly failed: boolean;
  readonly retry: () => void;
}

/** What the services and the bots there depend on. */
function connectionStage(
  connection: TeamsConnection | undefined,
): string | undefined {
  if (connection?.state !== "connected") return connection?.state;
  const { access, signIn, fullAsked } = connection;
  return `connected:${access}:${signIn === null}:${fullAsked === null}`;
}

/**
 * An administrator can approve, or a missing sign-in be made, while the page is
 * open. The services and the bots there, read before that, don't know it.
 */
function useRereadOnChange(
  environmentId: string | null,
  connection: TeamsConnection | undefined,
  refetchServices: () => Promise<void>,
): void {
  const queries = useQueryClient();
  const stage = connectionStage(connection);
  const seen = useRef({ environmentId, stage });
  const reread = useEffectEvent(() => {
    void refetchServices();
    void invalidateBotConnectorSettings(queries);
  });
  useEffect(() => {
    if (stage === undefined) return;
    const before = seen.current;
    seen.current = { environmentId, stage };
    if (
      before.environmentId === environmentId &&
      before.stage !== undefined &&
      before.stage !== stage
    )
      reread();
  }, [environmentId, stage]);
}

export function useListedTeamsConnection(environmentId: string | null) {
  const query = useTeamsConnectionQuery(environmentId);
  // Keep the shared row from the services list when this viewer cannot read
  // the environment. A bot shared with them can still have its own app.
  const connection: TeamsConnection | undefined =
    query.error instanceof EnvironmentCloudError &&
    query.error.kind === "not_readable"
      ? { state: "unavailable" }
      : query.data;
  return { query, connection };
}

export function useTeamsListing(args: {
  readonly environmentId: string | null;
  readonly canEdit: boolean;
  readonly refetchServices: () => Promise<void>;
  readonly onIssue: (issue: ConfigurationWriteIssue) => void;
}): TeamsListingRead {
  const { environmentId, canEdit, onIssue } = args;
  const { query, connection } = useListedTeamsConnection(environmentId);
  useRereadOnChange(environmentId, connection, args.refetchServices);
  const change = useTeamsConnectionChange(useLiveFlag(canEdit));
  const slot = useWriteSlot<TeamsConnectionAction["action"]>();
  const { edit } = useUsageBotLinks();
  const connect = useTeamsConnect({
    environmentId,
    canEdit,
    botAddress: null,
    requestText: (request) =>
      teamsRequestText(request, {
        bot: null,
        approved: false,
        cannotAdd: null,
      }),
  });
  const next = useRef<{
    readonly bot: ConnectorUsageBot;
    readonly opener: HTMLElement | null;
  } | null>(null);
  const openNext = useEffectEvent(() => {
    if (next.current === null) return;
    const { bot, opener } = next.current;
    next.current = null;
    edit(bot, "channels", opener, null);
  });
  // A trip that can't start says why on this page, so the bot opens over it
  // only once the trip has reached the browser.
  const askingForLess =
    connect.view?.teamsApproval === "submit" &&
    connect.view.state.kind === "waiting";
  useEffect(() => {
    if (askingForLess) openNext();
  }, [askingForLess]);
  const retry = () => void query.refetch();
  if (environmentId === null || connection?.state === "unavailable")
    return { connection: null, listing: null, failed: false, retry };
  if (connection === undefined)
    return {
      connection: "unread",
      listing: null,
      failed: query.isError,
      retry,
    };
  return {
    connection,
    failed: false,
    retry,
    listing: {
      connection,
      connect,
      changing: slot.holder !== null,
      change: (action) => {
        const release = slot.take(action);
        if (release === null) return;
        onIssue(null);
        change.mutate(
          { environmentId, change: { action } },
          {
            onError: () =>
              onIssue({ kind: "refused", line: CHANGE_FAILED[action] }),
            onSettled: release,
          },
        );
      },
      askForLess: (bot, opener) => {
        beginTeamsAdding(environmentId, bot);
        next.current = { bot, opener };
        connect.start("submit");
      },
    },
  };
}
