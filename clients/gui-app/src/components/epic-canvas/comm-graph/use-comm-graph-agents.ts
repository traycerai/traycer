/**
 * Canvas node set for the comm-graph tile: the epic's agents, projected from
 * the epic's chat records and, for whom the app holds no record of, from the
 * cards its messages bring. Agents are the ONLY node
 * class: the log records who talked to whom, so anything else on the canvas
 * would be a node with no edges to justify it.
 *
 * Every value here comes from EPIC DATA, or from the host a chat's record
 * names. The model is the one value of the second kind: the chat's own host
 * answers it (`epic.getChatRunSettingsBatch`), for the viewer's own chats
 * only, and only while the caller draws models. Nothing here reads the app's
 * active host: that is reactive global state, and reading it would make the
 * node's host - and therefore the subscription set, its events and its cursor
 * - change whenever the user switches hosts anywhere else in the app. Legacy
 * chats that predate `Chat.hostId` stay unattributed, render as "host
 * unknown", and have no model read.
 */
import { useMemo } from "react";
import type { ChatProjection } from "@/stores/epics/open-epic/types";
import { useEpicChatRecords, useMaybeOpenEpicId } from "@/lib/epic-selectors";
import {
  commGraphCardAgents,
  commGraphForeignEnds,
  type CommGraphListedChats,
} from "@/lib/comm-graph/comm-graph-cards";
import type {
  CommGraphAgentNode,
  CommGraphForeignEndOf,
} from "@/lib/comm-graph/comm-graph-model";
import type { CommGraphHeldFeed } from "@/lib/comm-graph/held-feed";
import {
  useChatRunSettingsBatchByHost,
  type ChatRunSettingsByHost,
  type HostChatReads,
} from "@/hooks/chats/use-chat-run-settings-query";
import { useStableItems } from "@/hooks/ui/use-stable-items";
import { useStableValue } from "@/hooks/ui/use-stable-value";
import { threadBotId } from "@/stores/epics/open-epic/projection-helpers";

/** The agents the app holds a record of. */
export interface CommGraphAgents extends CommGraphListedChats {
  readonly nodes: ReadonlyArray<CommGraphAgentNode>;
  /**
   * Distinct hosts the agents live on - one `epic.communicationGraph.subscribe`
   * each. Sorted so the array identity only changes when the SET changes,
   * keeping the subscription effect from churning on unrelated projection
   * updates (titles, `updatedAt`, ...). Agents with an unresolved host
   * contribute nothing here - there is no host to subscribe to.
   */
  readonly hostIds: ReadonlyArray<string>;
  /**
   * The agents that are workers. A chat whose record does not say what it is,
   * which older ones do not, is not among them.
   */
  readonly workerIds: ReadonlySet<string>;
}

/** Every agent there is to draw. */
export interface CommGraphKnownAgents {
  readonly nodes: ReadonlyArray<CommGraphAgentNode>;
  /**
   * The ones drawn only while a message drawn names them: the workers, and
   * whoever the app holds no record of.
   */
  readonly namedOnlyIds: ReadonlySet<string>;
  readonly foreignEndOf: CommGraphForeignEndOf;
}

function byText(left: string, right: string): number {
  if (left < right) return -1;
  return left > right ? 1 : 0;
}

/**
 * The viewer's own chats grouped by the host that holds each: hosts by id,
 * chats by creation time then id, so a new chat joins its host's last chunk.
 */
function viewerChatsByHost(
  chats: ReadonlyArray<ChatProjection>,
): ReadonlyArray<HostChatReads> {
  const byHost = new Map<string, ChatProjection[]>();
  for (const chat of chats) {
    if (!chat.ownedByViewer || chat.hostId === null) continue;
    const held = byHost.get(chat.hostId) ?? [];
    held.push(chat);
    byHost.set(chat.hostId, held);
  }
  return Array.from(byHost, ([hostId, held]) => ({
    hostId,
    chats: held
      .toSorted(
        (left, right) =>
          left.createdAt - right.createdAt || byText(left.id, right.id),
      )
      .map((chat) => ({
        chatId: chat.id,
        listedHarnessId:
          chat.runSettingsSummary ?? chat.listedHarnessId ?? null,
      })),
  })).toSorted((left, right) => byText(left.hostId, right.hostId));
}

function sameHostChatReads(
  left: ReadonlyArray<HostChatReads>,
  right: ReadonlyArray<HostChatReads>,
): boolean {
  return (
    left.length === right.length &&
    left.every((host, index) => {
      const other = right[index];
      return (
        host.hostId === other.hostId &&
        host.chats.length === other.chats.length &&
        host.chats.every(
          (chat, at) =>
            chat.chatId === other.chats[at].chatId &&
            chat.listedHarnessId === other.chats[at].listedHarnessId,
        )
      );
    })
  );
}

/** A model from the chat's host must agree with any harness the listing names. */
function chatModel(
  chat: ChatProjection,
  runSettings: ChatRunSettingsByHost,
): string | null {
  const answered =
    chat.hostId === null ? undefined : runSettings.get(chat.hostId);
  const tuple = answered?.get(chat.id) ?? null;
  if (tuple === null) return null;
  const listedHarnessId = chat.runSettingsSummary ?? chat.listedHarnessId;
  if (listedHarnessId !== undefined && tuple.harnessId !== listedHarnessId) {
    return null;
  }
  return tuple.model;
}

function sameIds(
  left: ReadonlySet<string>,
  right: ReadonlySet<string>,
): boolean {
  return (
    left.size === right.size && Array.from(left).every((id) => right.has(id))
  );
}

function sameEntries(
  left: ReadonlyMap<string, string>,
  right: ReadonlyMap<string, string>,
): boolean {
  return (
    left.size === right.size &&
    Array.from(left).every(([key, value]) => right.get(key) === value)
  );
}

/** Every field but `kind`, which has the one value `"chat"`. */
function sameNode(
  left: CommGraphAgentNode,
  right: CommGraphAgentNode,
): boolean {
  return (
    left.id === right.id &&
    left.name === right.name &&
    left.hostId === right.hostId &&
    left.parentId === right.parentId &&
    left.harnessId === right.harnessId &&
    left.model === right.model &&
    left.archived === right.archived &&
    left.archivedAt === right.archivedAt &&
    left.createdAt === right.createdAt &&
    left.card?.kind === right.card?.kind &&
    left.card?.ownerUserId === right.card?.ownerUserId
  );
}

/**
 * `readsModels` is whether the caller draws models (the office). Off, no host
 * is asked and each model stays unknown.
 */
export function useCommGraphAgents(readsModels: boolean): CommGraphAgents {
  const chats = useEpicChatRecords();
  const epicId = useMaybeOpenEpicId();

  // Kept by identity while the request set holds - the viewer's chats per
  // host, their order and listed harnesses - so a title or `updatedAt`
  // change asks no host.
  const viewerChats = useStableValue(
    useMemo(() => viewerChatsByHost(chats), [chats]),
    sameHostChatReads,
  );
  const runSettings = useChatRunSettingsBatchByHost({
    epicId: epicId ?? "",
    hosts: viewerChats,
    enabled: readsModels && epicId !== null,
  });

  // Kept per chat, so a message (`updatedAt`) or a chunk answer that moves
  // nothing re-renders nothing downstream.
  const nodes = useStableItems(
    useMemo<ReadonlyArray<CommGraphAgentNode>>(
      () =>
        chats.map<CommGraphAgentNode>((chat) => ({
          id: chat.id,
          kind: "chat",
          name: chat.title,
          hostId: chat.hostId,
          parentId: chat.parentId,
          harnessId: chat.listedHarnessId ?? null,
          model: chatModel(chat, runSettings),
          archived: chat.archivedAt !== null,
          archivedAt: chat.archivedAt,
          createdAt: chat.createdAt,
        })),
      [chats, runSettings],
    ),
    sameNode,
  );

  // Derived through a string key so the array identity is stable across
  // projection churn: the subscription effect keys on `hostIds`, and a fresh
  // array on every title / `updatedAt` update would reopen every host socket.
  // JSON round-trip rather than a delimiter join: host ids are opaque, so no
  // separator is collision-safe by contract.
  const hostKey = useMemo(
    () =>
      JSON.stringify(
        Array.from(
          new Set(
            nodes.flatMap((node) =>
              node.hostId === null ? [] : [node.hostId],
            ),
          ),
        ).sort(),
      ),
    [nodes],
  );

  const hostIds = useMemo<ReadonlyArray<string>>(() => {
    const parsed: unknown = JSON.parse(hostKey);
    return Array.isArray(parsed)
      ? parsed.filter((entry): entry is string => typeof entry === "string")
      : [];
  }, [hostKey]);

  const agentIds = useStableValue(
    useMemo(() => new Set(nodes.map((node) => node.id)), [nodes]),
    sameIds,
  );

  const botIdByThreadId = useStableValue(
    useMemo(
      () =>
        new Map(
          chats.flatMap((chat): ReadonlyArray<[string, string]> => {
            const botId = threadBotId(chat.threadOf);
            return botId === null ? [] : [[chat.id, botId]];
          }),
        ),
      [chats],
    ),
    sameEntries,
  );

  const workerIds = useStableValue(
    useMemo(
      () =>
        new Set(
          chats
            .filter((chat) => chat.chatKind === "agent")
            .map((chat) => chat.id),
        ),
      [chats],
    ),
    sameIds,
  );

  return { nodes, hostIds, agentIds, botIdByThreadId, workerIds };
}

/**
 * `listed` and the agents that only the held messages know. The list wins where
 * both know one: a card is as old as the page that brought it.
 */
export function useCommGraphKnownAgents(
  listed: CommGraphAgents,
  held: Pick<CommGraphHeldFeed, "chatOf" | "endOf" | "events">,
): CommGraphKnownAgents {
  const { agentIds, botIdByThreadId, nodes: listedNodes, workerIds } = listed;
  const { chatOf, endOf, events } = held;
  const cardNodes = useStableItems(
    useMemo(
      () =>
        commGraphCardAgents(
          { chatOf, endOf, events },
          { agentIds, botIdByThreadId },
        ),
      [agentIds, botIdByThreadId, chatOf, endOf, events],
    ),
    sameNode,
  );
  const nodes = useMemo(
    () =>
      cardNodes.length === 0 ? listedNodes : [...listedNodes, ...cardNodes],
    [cardNodes, listedNodes],
  );
  const namedOnlyIds = useStableValue(
    useMemo(
      () => new Set([...workerIds, ...cardNodes.map((node) => node.id)]),
      [cardNodes, workerIds],
    ),
    sameIds,
  );
  const foreignEndOf = useMemo(
    () => commGraphForeignEnds(endOf, agentIds),
    [agentIds, endOf],
  );
  return { nodes, namedOnlyIds, foreignEndOf };
}
