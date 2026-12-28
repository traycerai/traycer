import { useLayoutEffect, useMemo, type Dispatch, type ReactNode } from "react";
import { POOL_HOST_ID } from "@traycer-clients/shared/host-client/host-directory";
import type {
  ConversationFeedsAction,
  ConversationTeams,
  ReadTeam,
  TeamReadStatus,
} from "@/components/agent-conversation/conversation-feeds";
import type { ReadStep } from "@/components/agent-conversation/conversation-source";
import type { TeamsPool } from "@/components/agent-conversation/use-conversation-feeds";
import {
  usePairConversation,
  type ConversationTurn,
  type PairFeedOpener,
  type PairReaders,
  type PairRelay,
} from "@/components/agent-conversation/use-pair-conversation";
import type { EnvironmentGraphScope } from "@/hooks/environment/use-environment-arms";
import type { CommGraphHostStatus } from "@/lib/comm-graph/comm-graph-events";
import { environmentFeedReads } from "@/lib/comm-graph/comm-graph-feed-reads";
import type { EnvironmentFeed } from "@/lib/comm-graph/held-stretch-page";
import { watchEnvironmentGraph } from "@/lib/environment-arm/environment-graph-access";
import { createEnvironmentGraphTail } from "@/lib/environment-arm/environment-graph-tail";

interface ConversationTeamReadersProps {
  readonly epicId: string;
  readonly teams: ConversationTeams;
  readonly pool: TeamsPool | null;
  readonly visible: boolean;
  readonly dispatch: Dispatch<ConversationFeedsAction>;
  readonly onRead: (environmentId: string, read: ReadStep) => void;
}

/**
 * Reads each team environment's part of a conversation, by the rules the
 * person's own is read by (`usePairConversation`). It draws nothing.
 */
export function ConversationTeamReaders(
  props: ConversationTeamReadersProps,
): ReactNode {
  const { teams, ...reader } = props;
  return [...teams].map(([environmentId, team]) => (
    <TeamAccess
      key={environmentId}
      epicId={reader.epicId}
      environmentId={environmentId}
      dispatch={reader.dispatch}
    >
      {team.kind === "denied" ? null : (
        <TeamReader {...reader} environmentId={environmentId} team={team} />
      )}
    </TeamAccess>
  ));
}

/** Whoever is refused the feed, or let into it, the conversation hears of it. */
function TeamAccess(props: {
  readonly epicId: string;
  readonly environmentId: string;
  readonly dispatch: Dispatch<ConversationFeedsAction>;
  readonly children: ReactNode;
}): ReactNode {
  const { epicId, environmentId, dispatch, children } = props;
  // Before the reader's own effects: a read counts as made under the access that
  // is watched as it is asked.
  useLayoutEffect(() => {
    const send = (type: "denied" | "attached"): void => {
      dispatch({ type: "team", environmentId, action: { type } });
    };
    return watchEnvironmentGraph(
      { epicId, environmentId },
      {
        onRefused: () => send("denied"),
        onAttached: () => send("attached"),
      },
    );
  }, [dispatch, environmentId, epicId]);
  return children;
}

function TeamReader(
  props: Omit<ConversationTeamReadersProps, "teams"> & {
    readonly environmentId: string;
    readonly team: ReadTeam;
  },
): null {
  const { epicId, environmentId, team, pool, visible, dispatch, onRead } =
    props;
  const { kind, read, status } = team;
  const { readId } = read;
  const feed = useMemo(
    (): EnvironmentFeed => ({ epicId, environmentId }),
    [environmentId, epicId],
  );
  const send = useMemo(
    () => (type: "leave" | "replaced") => {
      dispatch({ type: "team", environmentId, action: { type, readId } });
    },
    [dispatch, environmentId, readId],
  );
  const turn = useMemo(
    (): ConversationTurn => ({
      hostId: POOL_HOST_ID,
      feed: environmentId,
      ended: NEVER_ENDED,
      isCurrent: () => true,
      report: (said) => {
        const action = {
          type: "status" as const,
          readId,
          status: teamReadStatus(said),
        };
        dispatch({ type: "team", environmentId, action });
      },
    }),
    [dispatch, environmentId, readId],
  );
  const client = pool?.client ?? null;
  const relay = useMemo(
    (): PairRelay => ({
      turn,
      reads: client === null ? null : environmentFeedReads(client, feed),
    }),
    [client, feed, turn],
  );
  const scope = pool?.scope ?? null;
  const opener = useMemo(
    () => teamFeedOpener(scope, feed, () => send("replaced")),
    [feed, scope, send],
  );
  const readers = useMemo(
    (): PairReaders => ({
      onStep: (step) => onRead(environmentId, { type: "read", readId, step }),
      onUnserved: () => send("leave"),
      // Told to all that watch the feed, this tab among them.
      onDenied: () => {},
    }),
    [environmentId, onRead, readId, send],
  );
  usePairConversation({
    epicId,
    from: kind,
    read,
    relay: pool === null || status === "failed" ? null : relay,
    askedOf: pool,
    opener,
    visible,
    readers,
  });
  return null;
}

/** The pool alone reads the feed, so its turn never passes to another host. */
const NEVER_ENDED = new AbortController().signal;

/** What becomes of the read when its stream or a page says `status`. */
function teamReadStatus(status: CommGraphHostStatus): TeamReadStatus {
  switch (status) {
    case "connecting":
    case "live":
      return "running";
    case "reconnecting":
      return "interrupted";
    case "failed":
    case "unreachable":
    case "unsupported":
      return "failed";
  }
}

function teamFeedOpener(
  scope: EnvironmentGraphScope | null,
  feed: EnvironmentFeed,
  onReplaced: () => void,
): PairFeedOpener {
  return ({ handlers, readSinceCursor }) => {
    if (scope === null) throw new Error("Nobody reads the team's feed");
    const tail = createEnvironmentGraphTail({
      poolHostId: scope.poolHostId,
      client: scope.client,
      feed,
      readSinceCursor,
      appliedThrough: readSinceCursor,
      onFrame: ({ caughtUp, cursor, events, headVersion }) => {
        handlers.onStatus("live");
        handlers.onSnapshot(events, headVersion, null);
        if (cursor !== null) handlers.onProgress(cursor);
        if (caughtUp) handlers.onCaughtUp(cursor, headVersion);
      },
      onReplaced,
      onInterrupted: () => handlers.onStatus("reconnecting"),
      onFailed: () => handlers.onStatus("unreachable"),
    });
    tail.open();
    return { close: tail.dispose };
  };
}
