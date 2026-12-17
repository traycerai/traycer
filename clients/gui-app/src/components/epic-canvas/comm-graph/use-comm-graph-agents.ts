/**
 * Canvas node set for the comm-graph tile: the epic's agents, projected from
 * the epic's chat records. Agents are the ONLY node
 * class: the log records who talked to whom, so anything else on the canvas
 * would be a node with no edges to justify it.
 *
 * Every value here comes from EPIC DATA, or from the host a chat's record
 * names. The model is the one value of the second kind: the chat's own host
 * answers it (`epic.getChatRunSettingsBatch`), for the viewer's own chats only.
 * Nothing here reads the app's active host: that is reactive global state, and
 * reading it would make the node's host - and therefore the subscription set,
 * its events and its cursor - change whenever the user switches hosts anywhere
 * else in the app. Legacy chats that predate `Chat.hostId` stay unattributed,
 * render as "host unknown", and have no model read.
 */
import { useMemo } from "react";
import type { ChatProjection } from "@/stores/epics/open-epic/types";
import { useEpicChatRecords, useMaybeOpenEpicId } from "@/lib/epic-selectors";
import type { CommGraphAgentNode } from "@/lib/comm-graph/comm-graph-model";
import {
  useChatRunSettingsBatchByHost,
  type ChatRunSettingsByHost,
  type HostChatIds,
} from "@/hooks/chats/use-chat-run-settings-query";
import { useStableValue } from "@/hooks/ui/use-stable-value";

export interface CommGraphAgents {
  readonly nodes: ReadonlyArray<CommGraphAgentNode>;
  /**
   * Distinct hosts the agents live on - one `epic.communicationGraph.subscribe`
   * each. Sorted so the array identity only changes when the SET changes,
   * keeping the subscription effect from churning on unrelated projection
   * updates (titles, `updatedAt`, ...). Agents with an unresolved host
   * contribute nothing here - there is no host to subscribe to.
   */
  readonly hostIds: ReadonlyArray<string>;
  readonly agentIds: ReadonlySet<string>;
}

/**
 * The viewer's own chats, grouped by the host that holds each, hosts and ids
 * sorted: the request set for the model read.
 */
function viewerChatsByHost(
  chats: ReadonlyArray<ChatProjection>,
): ReadonlyArray<HostChatIds> {
  const byHost = new Map<string, string[]>();
  for (const chat of chats) {
    if (!chat.ownedByViewer || chat.hostId === null) continue;
    const ids = byHost.get(chat.hostId) ?? [];
    ids.push(chat.id);
    byHost.set(chat.hostId, ids);
  }
  return Array.from(byHost, ([hostId, chatIds]) => ({
    hostId,
    chatIds: chatIds.toSorted((left, right) => left.localeCompare(right)),
  })).toSorted((left, right) => left.hostId.localeCompare(right.hostId));
}

function sameHostChatIds(
  left: ReadonlyArray<HostChatIds>,
  right: ReadonlyArray<HostChatIds>,
): boolean {
  return (
    left.length === right.length &&
    left.every(
      (host, index) =>
        host.hostId === right[index].hostId &&
        host.chatIds.length === right[index].chatIds.length &&
        host.chatIds.every((id, at) => id === right[index].chatIds[at]),
    )
  );
}

/**
 * The model the chat's own host answered for the viewer. Before an answer,
 * the document entry's model, which only an older host's document arm
 * carries; otherwise unknown.
 */
function chatModel(
  chat: ChatProjection,
  runSettings: ChatRunSettingsByHost,
): string | null {
  const answered =
    chat.hostId === null ? undefined : runSettings.get(chat.hostId);
  if (answered?.has(chat.id) === true) {
    return answered.get(chat.id)?.model ?? null;
  }
  return chat.settings?.model ?? null;
}

export function useCommGraphAgents(): CommGraphAgents {
  const chats = useEpicChatRecords();
  const epicId = useMaybeOpenEpicId();

  // Kept by identity while the SET of the viewer's chats per host holds, so a
  // title or `updatedAt` change re-derives nothing below and asks no host.
  const viewerChats = useStableValue(
    useMemo(() => viewerChatsByHost(chats), [chats]),
    sameHostChatIds,
  );
  const runSettings = useChatRunSettingsBatchByHost({
    epicId: epicId ?? "",
    hosts: viewerChats,
    enabled: epicId !== null,
  });

  const nodes = useMemo<ReadonlyArray<CommGraphAgentNode>>(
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

  const agentIds = useMemo(
    () => new Set(nodes.map((node) => node.id)),
    [nodes],
  );

  return { nodes, hostIds, agentIds };
}
