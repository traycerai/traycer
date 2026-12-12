import { useMemo } from "react";
import { useEpicSessionHostId } from "@/hooks/epic/use-epic-session-host-id";
import { useEpicStore } from "@/hooks/use-epic-store";
import { useChatsCreatedHere } from "@/lib/bots-in-tasks/created-here";
import { useOlderTraycerHostIds } from "@/lib/bots-in-tasks/older-computer";
import { chatPowersIn } from "@/lib/bots-in-tasks/use-chat-powers";
import type { ChatPowers } from "@/lib/bots-in-tasks/chat-powers";
import type { TaskAgentRow } from "./task-bots-model";

export interface PanelAgentCandidate {
  readonly key: string;
  readonly agent: TaskAgentRow;
  readonly depth: number;
}

/** Resolve each row's actual chrome once, and retain its deepest peer. */
export function usePanelAgentPowers(
  candidates: readonly PanelAgentCandidate[],
): {
  readonly powers: ReadonlyMap<string, ChatPowers>;
  readonly extentKeys: ReadonlySet<string>;
} {
  const laneHostId = useEpicSessionHostId();
  const chats = useEpicStore((state) => state.chats);
  const chatMigration = useEpicStore((state) => state.chatMigration);
  const chatIds = useMemo(
    () => candidates.map(({ agent }) => agent.chat.id),
    [candidates],
  );
  const createdHere = useChatsCreatedHere(chatIds);
  const hostIds = useMemo(() => {
    const hosts = new Set<string>();
    if (laneHostId !== null) hosts.add(laneHostId);
    for (const { agent } of candidates)
      if (agent.chat.hostId !== null) hosts.add(agent.chat.hostId);
    return [...hosts];
  }, [candidates, laneHostId]);
  const olderHosts = useOlderTraycerHostIds(hostIds);
  return useMemo(() => {
    const powers = new Map<string, ChatPowers>();
    const deepest = new Map<string, PanelAgentCandidate>();
    for (const candidate of candidates) {
      const { agent, key } = candidate;
      const hostId = agent.chat.hostId;
      const power = chatPowersIn(
        { chats, chatMigration },
        { chatId: agent.chat.id, hostId },
        laneHostId,
        {
          createdHere: createdHere.has(agent.chat.id),
          hostRunsOlder: hostId !== null && olderHosts.has(hostId),
          laneHostRunsOlder: laneHostId !== null && olderHosts.has(laneHostId),
        },
      );
      powers.set(key, power);
      const shape =
        power === "set-aside"
          ? power
          : `${power === "full" ? "full" : "locked"}:${agent.state.kind}`;
      const previous = deepest.get(shape);
      if (previous === undefined || candidate.depth > previous.depth)
        deepest.set(shape, candidate);
    }
    return {
      powers,
      extentKeys: new Set([...deepest.values()].map(({ key }) => key)),
    };
  }, [candidates, chats, chatMigration, createdHere, laneHostId, olderHosts]);
}
