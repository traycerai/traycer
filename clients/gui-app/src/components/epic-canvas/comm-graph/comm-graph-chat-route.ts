/**
 * Where a graph's agents open, and the computer each one's chat is then read
 * from: the chat's own, or the one that serves its copy meanwhile.
 */
import { useMemo, useSyncExternalStore } from "react";
import { v4 as uuidv4 } from "uuid";
import { readHostDirectoryEntry } from "@traycer-clients/shared/host-client/host-connection-registry";
import { chatRow } from "@/components/task-bots/chat-rows";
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
import type {
  OpenEpicState,
  OpenEpicStoreHandle,
} from "@/stores/epics/open-epic/store";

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
  const row =
    records === undefined ? null : chatRow(records.chats.byId, agent.id);
  if (records === undefined || row === null) {
    return { ownerUserId: null, ownerPoolState: "legacy" };
  }
  const { userId } = row;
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

/** Whether the task's records say something else of an agent's chat now. */
function recordMoved(
  agent: CommGraphAgentNode,
  sessionHostId: string,
  states: { readonly now: OpenEpicState; readonly before: OpenEpicState },
): boolean {
  const { now, before } = states;
  const row = chatRow(now.chats.byId, agent.id);
  if (row !== chatRow(before.chats.byId, agent.id)) return true;
  if (
    row === null ||
    (now.chatRecordHeads === before.chatRecordHeads &&
      now.evictedChatIds === before.evictedChatIds)
  ) {
    return false;
  }
  const chat = { chatId: agent.id, hostId: agent.hostId, userId: row.userId };
  return (
    publishedChatOwner(now, sessionHostId, chat) !==
    publishedChatOwner(before, sessionHostId, chat)
  );
}

/**
 * {@link readingHostIdOf} for the agents a reader asks of, each decided once
 * until one of those answers changes. A change gives a new function, so whoever
 * holds the old one asks again. A change to one chat or computer decides only
 * its own agents again: a reader may have asked of very many.
 */
function watchReadingHosts(
  hostIds: ReadonlyArray<string>,
  task: CommGraphRouteTask,
): ReadingHostWatch {
  let answers = new Map<CommGraphAgentNode, string | null>();
  /** What the answers' own computers were when they were last looked at. */
  let poolStates = new Map<string, ChatOwnerPoolState>();
  const poolStateOf = (hostId: string): ChatOwnerPoolState =>
    readChatOwnerPoolState(hostId, task.directory);
  const startOver = (): ReadingHostOf => {
    const answered = new Map<CommGraphAgentNode, string | null>();
    const states = new Map<string, ChatOwnerPoolState>();
    answers = answered;
    poolStates = states;
    return (agent) => {
      const known = answered.get(agent);
      if (known !== undefined) return known;
      const answer = readingHostIdOf(agent, task);
      answered.set(agent, answer);
      const { hostId } = agent;
      if (hostId !== null && !states.has(hostId)) {
        states.set(hostId, poolStateOf(hostId));
      }
      return answer;
    };
  };
  let readingHostOf = startOver();
  return {
    current: () => readingHostOf,
    subscribe: (listener) => {
      const checkWhere = (
        mayHaveMoved: (agent: CommGraphAgentNode) => boolean,
      ): void => {
        for (const [agent, answer] of answers) {
          if (!mayHaveMoved(agent)) continue;
          if (readingHostIdOf(agent, task) === answer) continue;
          readingHostOf = startOver();
          listener();
          return;
        }
      };
      const checkPoolStates = (): void => {
        const moved = new Set<string>();
        for (const [hostId, before] of poolStates) {
          const now = poolStateOf(hostId);
          if (now === before) continue;
          poolStates.set(hostId, now);
          moved.add(hostId);
        }
        if (moved.size === 0) return;
        checkWhere(({ hostId }) => hostId !== null && moved.has(hostId));
      };
      const stops = hostIds.map((hostId) =>
        subscribeHostRefusesEpicStore(hostId, task.epicId, () => {
          checkWhere((agent) => agent.hostId === hostId);
        }),
      );
      stops.push(subscribeChatOwnerPoolState(task.directory, checkPoolStates));
      if (task.session !== null) {
        stops.push(
          task.session.store.subscribe((now, before) => {
            if (
              now.chats !== before.chats ||
              now.chatRecordHeads !== before.chatRecordHeads ||
              now.evictedChatIds !== before.evictedChatIds
            ) {
              checkWhere((agent) =>
                recordMoved(agent, task.sessionHostId, { now, before }),
              );
            }
          }),
        );
      }
      // The answers may be older than the subscriptions.
      checkPoolStates();
      checkWhere(() => true);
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
