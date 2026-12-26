/**
 * Where a graph's agents open, and the computer each one's chat is then read
 * from: the chat's own, or the one that serves its copy meanwhile.
 */
import { useMemo, useSyncExternalStore } from "react";
import { v4 as uuidv4 } from "uuid";
import { readHostDirectoryEntry } from "@traycer-clients/shared/host-client/host-connection-registry";
import {
  readHostRefusesEpicStore,
  subscribeHostRefusesEpicStore,
} from "@/hooks/chats/use-host-refuses-epic-store";
import {
  chatOpenPlace,
  cloudChatOpensLive,
  makeChatOpenTileRef,
  type ChatOpenPlace,
  type ChatOpenTileInput,
} from "@/lib/chats/chat-open-tile-ref";
import {
  readChatOwnerPoolState,
  subscribeChatOwnerPoolState,
  type ChatOwnerPoolState,
} from "@/lib/chats/chat-owner-pool-state";
import { publishedChatOwner } from "@/lib/chats/published-chat-owner";
import type { CommGraphAgentNode } from "@/lib/comm-graph/comm-graph-model";
import { UNKNOWN_HOST_PLACEHOLDER } from "@/lib/host/constants";
import type { HostDirectoryService } from "@/lib/host/host-directory-service";
import {
  makeOpenableNodeRef,
  type EpicArtifactRef,
  type PublishedChatTileRef,
} from "@/stores/epics/canvas/types";
import type { OpenEpicStoreHandle } from "@/stores/epics/open-epic/store";

/** What opening an agent reads outside the graph. */
export interface CommGraphRouteTask {
  readonly epicId: string;
  readonly sessionHostId: string;
  readonly directory: HostDirectoryService;
  readonly session: OpenEpicStoreHandle | null;
}

/** Who owns a chat, by its card or its record, and where its copy stands. */
function chatOwnerOf(
  agent: CommGraphAgentNode,
  hostId: string,
  task: CommGraphRouteTask,
): {
  readonly ownerUserId: string | null;
  readonly ownerPoolState: ChatOwnerPoolState;
} {
  const poolState = () => readChatOwnerPoolState(hostId, task.directory);
  if (agent.card !== undefined) {
    return {
      ownerUserId: agent.card.ownerUserId,
      ownerPoolState: poolState(),
    };
  }
  const records = task.session?.store.getState();
  if (records === undefined || !Object.hasOwn(records.chats.byId, agent.id)) {
    return { ownerUserId: null, ownerPoolState: "legacy" };
  }
  const { userId } = records.chats.byId[agent.id];
  const copyOwner = publishedChatOwner(records, task.sessionHostId, {
    chatId: agent.id,
    hostId,
    userId,
  });
  return {
    ownerUserId: userId,
    ownerPoolState: copyOwner === null ? "legacy" : poolState(),
  };
}

function chatOpenInput(
  agent: CommGraphAgentNode,
  hostId: string,
  task: CommGraphRouteTask,
): ChatOpenTileInput {
  return {
    taskId: task.epicId,
    chatId: agent.id,
    name: agent.name,
    ownerHostId: hostId,
    ownerIsUnreachable: !cloudChatOpensLive(readHostDirectoryEntry(hostId)),
    ownerRefusesStore: readHostRefusesEpicStore(hostId, task.epicId),
    sessionHostId: task.sessionHostId,
    ...chatOwnerOf(agent, hostId, task),
  };
}

/**
 * Where an agent's chat opens, as things stand now. `null` for a chat whose
 * record names no computer.
 */
export function chatPlaceOf(
  agent: CommGraphAgentNode,
  task: CommGraphRouteTask,
): ChatOpenPlace | null {
  return agent.hostId === null
    ? null
    : chatOpenPlace(chatOpenInput(agent, agent.hostId, task));
}

/** The computer an agent's chat is read from once its tab is open. */
function readingHostIdOf(
  agent: CommGraphAgentNode,
  task: CommGraphRouteTask,
): string | null {
  return chatPlaceOf(agent, task)?.readingHostId ?? null;
}

/**
 * The tab of an agent the app holds a record of finds the chat's owner in that
 * record, and shows the chat's copy itself. With only a card the tab is given
 * the owner, or it could not show the chat's copy in Traycer cloud while the
 * chat's computer is away.
 *
 * A LEGACY chat record that predates `Chat.hostId` has no host to bind to. It
 * opens against the same placeholder the tile itself uses rather than borrowing
 * the app's active host - guessing would silently point the tab at whichever
 * host happened to be selected.
 */
export function openableRefForAgent(
  agent: CommGraphAgentNode,
  task: CommGraphRouteTask,
): EpicArtifactRef | PublishedChatTileRef {
  const { card, hostId } = agent;
  if (card !== undefined && hostId !== null) {
    return makeChatOpenTileRef(chatOpenInput(agent, hostId, task));
  }
  return makeOpenableNodeRef({
    id: agent.id,
    instanceId: uuidv4(),
    type: agent.kind,
    name: agent.name,
    hostId: hostId ?? UNKNOWN_HOST_PLACEHOLDER,
  });
}

type ReadingHostOf = (agent: CommGraphAgentNode) => string | null;

interface ReadingHostWatch {
  readonly subscribe: (listener: () => void) => () => void;
  readonly current: () => ReadingHostOf;
}

/**
 * {@link readingHostIdOf} for the agents a reader asks of, each decided once
 * until one of those answers changes. A change gives a new function, so whoever
 * holds the old one asks again.
 */
function watchReadingHosts(
  hostIds: ReadonlyArray<string>,
  task: CommGraphRouteTask,
): ReadingHostWatch {
  let answers = new Map<CommGraphAgentNode, string | null>();
  const startOver = (): ReadingHostOf => {
    const answered = new Map<CommGraphAgentNode, string | null>();
    answers = answered;
    return (agent) => {
      const known = answered.get(agent);
      if (known !== undefined) return known;
      const answer = readingHostIdOf(agent, task);
      answered.set(agent, answer);
      return answer;
    };
  };
  let readingHostOf = startOver();
  return {
    current: () => readingHostOf,
    subscribe: (listener) => {
      const check = (): void => {
        const stands = Array.from(answers).every(
          ([agent, answer]) => readingHostIdOf(agent, task) === answer,
        );
        if (stands) return;
        readingHostOf = startOver();
        listener();
      };
      const stops = hostIds.map((hostId) =>
        subscribeHostRefusesEpicStore(hostId, task.epicId, check),
      );
      stops.push(subscribeChatOwnerPoolState(task.directory, check));
      if (task.session !== null) {
        stops.push(
          task.session.store.subscribe((state, previous) => {
            if (
              state.chats !== previous.chats ||
              state.chatRecordHeads !== previous.chatRecordHeads ||
              state.evictedChatIds !== previous.evictedChatIds
            ) {
              check();
            }
          }),
        );
      }
      // The answers may be older than the subscriptions.
      check();
      return () => {
        for (const stop of stops) stop();
      };
    },
  };
}

/**
 * The computer each agent's chat is read from, kept current while mounted.
 * `hostIds` holds the agents' own computers, and is new whenever the agents are.
 */
export function useReadingHosts(
  hostIds: ReadonlyArray<string>,
  task: CommGraphRouteTask,
): ReadingHostOf {
  const watch = useMemo(
    () => watchReadingHosts(hostIds, task),
    [hostIds, task],
  );
  return useSyncExternalStore(watch.subscribe, watch.current, watch.current);
}
