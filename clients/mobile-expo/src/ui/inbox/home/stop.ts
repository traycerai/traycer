import { useCallback, useState } from "react";
import { parseManagedCommandRowKey } from "@/lib/home-focus/focus-background";
import type {
  FocusAgentRow,
  FocusBackgroundRow,
} from "@/lib/home-focus/focus-model";
import type { ComputerClient } from "../../../client";
import { mayRetry } from "../../../live/directory/rpc";
import { haptic, toast } from "../../parts";
import { failureText, Refusal, stopChat } from "../../task/writes";
import { call } from "../../tools/terminal/authority";
import { remoteOf } from "../../tools/terminal/computers";

/** The agents nothing else listed started. Stopping one stops its own. */
export function rootsOf(
  agents: readonly FocusAgentRow[],
): readonly FocusAgentRow[] {
  const listed = new Set(agents.map(({ agentId }) => agentId));
  return agents.filter(
    ({ parentId }) => parentId === null || !listed.has(parentId),
  );
}

async function stopShell(
  computer: ComputerClient,
  row: FocusBackgroundRow,
): Promise<void> {
  const target = parseManagedCommandRowKey(row.key);
  if (target === null) return;
  const { hostId, epicId, commandId } = target;
  const owner = await remoteOf(computer, hostId).catch(() => null);
  if (owner !== null) {
    try {
      await call(owner, "managedCommand.stop", { epicId, commandId });
      return;
    } catch (error) {
      if (!mayRetry(error, "managedCommand.stop")) throw error;
    }
  }
  const { chatHostId, chatId } = row;
  if (chatHostId === null || chatHostId === hostId)
    throw new Refusal("Its computer isn’t reachable.");
  // The chat's own computer holds the stop until the other one is back.
  const held = await call(
    await remoteOf(computer, chatHostId),
    "managedCommand.stopRemote",
    { epicId, commandId, chatId },
  );
  if (held.status === "not-found")
    throw new Refusal("Its computer isn’t reachable.");
}

export interface Stops {
  /** Agent ids and job keys whose stop is on its way. */
  readonly stopping: ReadonlySet<string>;
  readonly stopAgents: (
    taskId: string,
    agents: readonly FocusAgentRow[],
  ) => void;
  readonly stopJob: (row: FocusBackgroundRow) => void;
}

export function useStops(computer: ComputerClient): Stops {
  const [stopping, setStopping] = useState<ReadonlySet<string>>(new Set());
  const run = useCallback(
    async (id: string, failure: string, work: () => Promise<void>) => {
      setStopping((held) => new Set(held).add(id));
      try {
        await work();
      } catch (error) {
        haptic("error");
        toast({ message: failureText(error, failure), tone: "error" });
      } finally {
        setStopping((held) => {
          const next = new Set(held);
          next.delete(id);
          return next;
        });
      }
    },
    [],
  );
  const stopAgents = useCallback<Stops["stopAgents"]>(
    (taskId, agents) => {
      for (const { agentId, hostId } of agents)
        void run(agentId, "Couldn’t stop agent.", () =>
          stopChat(computer, { taskId, chatId: agentId, hostId }, true),
        );
    },
    [computer, run],
  );
  const stopJob = useCallback<Stops["stopJob"]>(
    (row) =>
      void run(row.key, "Couldn’t stop it. Try again.", () =>
        stopShell(computer, row),
      ),
    [computer, run],
  );
  return { stopping, stopAgents, stopJob };
}
