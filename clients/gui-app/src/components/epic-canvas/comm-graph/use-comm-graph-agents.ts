/**
 * Canvas node set for the comm-graph tile: the bots and the threads of the
 * epic's chat list, and the workers its messages name, from the record the app
 * holds of one or else from the card its messages bring. Agents are the ONLY
 * node class: the log records who talked to whom, so anything else on the
 * canvas would be a node with no edges to justify it.
 *
 * Every value here comes from EPIC DATA, or from the host a chat's record
 * names. The model is the one value of the second kind: the chat's own host
 * answers it (`epic.getChatRunSettingsBatch`), for the viewer's own chats
 * with a place in the picture, and only while the caller draws models. Nothing
 * here reads the app's active host: that is reactive global state, and reading
 * it would make the node's host - and therefore the subscription set, its
 * events and its cursor - change whenever the user switches hosts anywhere else
 * in the app. Legacy chats that predate `Chat.hostId` stay unattributed, render
 * as "host unknown", and have no model read.
 */
import { useMemo } from "react";
import type { ChatProjection } from "@/stores/epics/open-epic/types";
import {
  useEpicBotAndThreadRecords,
  useHeldChatRecords,
  useMaybeOpenEpicId,
} from "@/lib/epic-selectors";
import {
  commGraphCardAgents,
  commGraphForeignEnds,
  commGraphLocalCards,
  commGraphLocalIds,
} from "@/lib/comm-graph/comm-graph-cards";
import type { CommGraphEvent } from "@/lib/comm-graph/comm-graph-events";
import type {
  CommGraphAgentNode,
  CommGraphForeignEndOf,
} from "@/lib/comm-graph/comm-graph-model";
import { commGraphNamedAgentIds } from "@/lib/comm-graph/comm-graph-picture";
import type { CommGraphHeldFeed } from "@/lib/comm-graph/held-feed";
import {
  useChatRunSettingsBatchByHost,
  type ChatRunSettingsByHost,
  type HostChatReads,
} from "@/hooks/chats/use-chat-run-settings-query";
import { useStableItems } from "@/hooks/ui/use-stable-items";
import { useStableValue } from "@/hooks/ui/use-stable-value";
import { threadBotId } from "@/stores/epics/open-epic/projection-helpers";

/** What the epic's chat list says for the graph. */
export interface CommGraphListedAgents {
  /** The records of the bots and the threads. */
  readonly chats: ReadonlyArray<ChatProjection>;
  /**
   * Distinct hosts they live on, any of which can relay the epic's messages.
   * Sorted so the array identity only changes when the SET changes, keeping
   * the subscription effect from churning on unrelated projection updates
   * (titles, `updatedAt`, ...). Agents with an unresolved host contribute
   * nothing here - there is no host to subscribe to.
   */
  readonly hostIds: ReadonlyArray<string>;
}

/** Every agent there is to draw or to name. */
export interface CommGraphKnownAgents {
  /**
   * The bots, the threads, and whoever else a held message names. The panels
   * list the held messages older than the picture's too, so some of them have
   * no place in it.
   */
  readonly nodes: ReadonlyArray<CommGraphAgentNode>;
  /**
   * The ones of `nodes` that can have a place: whoever has a record, or a card
   * on a message of the picture. With a card on older messages alone an agent
   * has none, or a position would show others once those are held.
   */
  readonly placeableNodes: ReadonlyArray<CommGraphAgentNode>;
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

function nodeOfRecord(
  chat: ChatProjection,
  runSettings: ChatRunSettingsByHost,
): CommGraphAgentNode {
  return {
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
  };
}

/** By creation: their order must not say which messages name them. */
function byCreation(
  left: CommGraphAgentNode,
  right: CommGraphAgentNode,
): number {
  return left.createdAt - right.createdAt || byText(left.id, right.id);
}

export function useCommGraphAgents(): CommGraphListedAgents {
  const chats = useEpicBotAndThreadRecords();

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
            chats.flatMap((chat) =>
              chat.hostId === null ? [] : [chat.hostId],
            ),
          ),
        ).sort(),
      ),
    [chats],
  );

  const hostIds = useMemo<ReadonlyArray<string>>(() => {
    const parsed: unknown = JSON.parse(hostKey);
    return Array.isArray(parsed)
      ? parsed.filter((entry): entry is string => typeof entry === "string")
      : [];
  }, [hostKey]);

  return { chats, hostIds };
}

/**
 * The agents of `listed` and the ones only `held` names. A record wins where
 * there is a card too: a card is as old as the page that brought it.
 */
export function useCommGraphKnownAgents(
  listed: CommGraphListedAgents,
  held: Pick<CommGraphHeldFeed, "chatOf" | "endOf" | "events">,
  picture: {
    /** The messages whose agents have a place. */
    readonly placedEvents: ReadonlyArray<CommGraphEvent>;
    /**
     * Whether the caller draws models (the office). Off, no host is asked and
     * each model stays unknown.
     */
    readonly readsModels: boolean;
  },
): CommGraphKnownAgents {
  const { chats } = listed;
  const { chatOf, endOf, events } = held;
  const { placedEvents, readsModels } = picture;
  const epicId = useMaybeOpenEpicId();

  const listedIds = useStableValue(
    useMemo(() => new Set(chats.map((chat) => chat.id)), [chats]),
    sameIds,
  );
  // Of every held message, at most 3,000, and not of the picture's alone: the
  // panels list the older ones too, and would show raw ids for their workers.
  const unlistedIds = useStableValue(
    useMemo(
      () =>
        new Set(
          Array.from(commGraphLocalIds(events, endOf)).filter(
            (id) => !listedIds.has(id),
          ),
        ),
      [endOf, events, listedIds],
    ),
    sameIds,
  );
  const workers = useHeldChatRecords(unlistedIds);
  const recordedIds = useStableValue(
    useMemo(
      () => new Set([...listedIds, ...workers.map((chat) => chat.id)]),
      [listedIds, workers],
    ),
    sameIds,
  );
  const localIds = useStableValue(
    useMemo(
      () =>
        new Set([
          ...recordedIds,
          ...commGraphLocalCards(placedEvents, endOf, recordedIds).keys(),
        ]),
      [endOf, placedEvents, recordedIds],
    ),
    sameIds,
  );
  const foreignEndOf = useMemo(
    () => commGraphForeignEnds(endOf, localIds),
    [endOf, localIds],
  );

  // Kept by identity while the request set holds - the viewer's chats per
  // host, their order and listed harnesses - so a title or `updatedAt`
  // change asks no host.
  const viewerChats = useStableValue(
    useMemo(() => {
      if (!readsModels) return [];
      const named = commGraphNamedAgentIds(placedEvents, foreignEndOf);
      return viewerChatsByHost([
        ...chats,
        ...workers.filter((chat) => named.has(chat.id)),
      ]);
    }, [chats, foreignEndOf, placedEvents, readsModels, workers]),
    sameHostChatReads,
  );
  const runSettings = useChatRunSettingsBatchByHost({
    epicId: epicId ?? "",
    hosts: viewerChats,
    enabled: readsModels && epicId !== null,
  });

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
  const cardAgents = useMemo(
    () =>
      commGraphCardAgents(
        commGraphLocalCards(events, endOf, recordedIds),
        chatOf,
        botIdByThreadId,
      ),
    [botIdByThreadId, chatOf, endOf, events, recordedIds],
  );
  // Kept per chat, so a message (`updatedAt`) or a chunk answer that moves
  // nothing re-renders nothing downstream.
  const nodes = useStableItems(
    useMemo(
      () => [
        ...chats.map((chat) => nodeOfRecord(chat, runSettings)),
        ...[
          ...workers.map((chat) => nodeOfRecord(chat, runSettings)),
          ...cardAgents,
        ].sort(byCreation),
      ],
      [cardAgents, chats, runSettings, workers],
    ),
    sameNode,
  );
  const namedOnlyIds = useStableValue(
    useMemo(
      () =>
        new Set([
          ...workers.map((chat) => chat.id),
          ...cardAgents.map((agent) => agent.id),
        ]),
      [cardAgents, workers],
    ),
    sameIds,
  );
  const placeableNodes = useMemo(
    () => nodes.filter((node) => localIds.has(node.id)),
    [localIds, nodes],
  );
  return { nodes, placeableNodes, namedOnlyIds, foreignEndOf };
}
