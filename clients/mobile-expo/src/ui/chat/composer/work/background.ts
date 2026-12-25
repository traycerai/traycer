import type { BackgroundItem } from "@traycer/protocol/host/agent/gui/subscribe";
import type { ChatManagedCommand } from "@traycer/protocol/host/managed-command/unary-schemas";
import type { SFSymbol } from "expo-symbols";
import { fallbackProviderLabelFor } from "@/components/chat/fallback/fallback-identity";
import type { BackgroundTreeNode } from "@/lib/chat/background-item-tree";
import { formatWaitTime } from "@/lib/relative-time";
import type { ChatSession, ComputerClient } from "../../../../client";
import { call } from "../../../../live/directory/rpc";
import { haptic, toast } from "../../../parts";
import { remoteOf } from "../../../tools/terminal/computers";
import type { Background } from "./data";

type Kind = BackgroundItem["kind"];

export const KINDS: Readonly<
  Record<
    Kind,
    { readonly label: string; readonly stop: string; readonly symbol: SFSymbol }
  >
> = {
  subagent: { label: "Sub-agent", stop: "Stop Sub-agent", symbol: "person" },
  command: { label: "Command", stop: "Stop Command", symbol: "terminal" },
  monitor: { label: "Monitor", stop: "Stop Monitor", symbol: "eye" },
  wakeup: { label: "Wake", stop: "Cancel wake", symbol: "alarm" },
  workflow: {
    label: "Workflow",
    stop: "Stop Workflow",
    symbol: "point.3.connected.trianglepath.dotted",
  },
  mcp: { label: "MCP tool", stop: "Stop MCP tool", symbol: "puzzlepiece" },
  "fallback-wait": {
    label: "Waiting",
    stop: "Stop waiting",
    symbol: "hourglass",
  },
  cron: {
    label: "Scheduled job",
    stop: "Stop Scheduled job",
    symbol: "calendar.badge.clock",
  },
};

export interface TreeRow {
  readonly node: BackgroundTreeNode;
  readonly depth: number;
}

export function rowsOf(
  nodes: readonly BackgroundTreeNode[],
  depth: number,
): readonly TreeRow[] {
  return nodes.flatMap((node) => [
    { node, depth },
    ...rowsOf(node.children, depth + 1),
  ]);
}

export function titleOf(item: BackgroundItem): string {
  switch (item.kind) {
    case "wakeup":
      return `Waiting until ${item.scheduledFor === null ? "scheduled time" : formatWaitTime(item.scheduledFor, Date.now())} · ${item.title}`;
    case "workflow": {
      const { activeLabel, agentsFinished, agentsStarted, phase } = item;
      const words = [
        phase,
        activeLabel,
        agentsFinished === null || agentsStarted === null
          ? null
          : `${agentsFinished}/${agentsStarted} done`,
      ].filter((part) => part !== null);
      return words.length === 0
        ? item.title
        : `${item.title} — ${words.join(" · ")}`;
    }
    case "mcp":
      return `${item.serverName} · ${item.toolName}`;
    case "fallback-wait": {
      const provider = fallbackProviderLabelFor(item.providerId);
      const account =
        item.profileLabel === null
          ? provider
          : `${provider} · ${item.profileLabel}`;
      return `Waiting for ${account}'s limit · resumes ${formatWaitTime(item.scheduledFor, Date.now())}`;
    }
    case "cron":
      return item.humanSchedule;
    default:
      return item.title;
  }
}

/** Why this one command can't be stopped by itself, or null. */
export function stopRefusal(item: BackgroundItem): string | null {
  if (item.kind !== "command" || item.individualStopUnavailable === null)
    return null;
  const { minVersion, providerLabel } = item.individualStopUnavailable;
  return `Stopping this command needs ${
    minVersion === null
      ? `a newer ${providerLabel}`
      : `${providerLabel} ${minVersion} or newer`
  }. Use Stop all to stop the ${providerLabel} session.`;
}

/** The provider whose whole session has to stop to stop its commands. */
export function sessionToStop(items: readonly BackgroundItem[]): string | null {
  for (const item of items)
    if (item.kind === "command" && item.individualStopUnavailable !== null)
      return item.individualStopUnavailable.providerLabel;
  return null;
}

export function sessionStopText(
  provider: string,
  { commands, items }: Background,
  turnRuns: boolean,
): string {
  const count =
    items.filter(({ kind }) => kind !== "wakeup").length + commands.length;
  const jobs = items.filter(({ kind }) => kind === "cron").length;
  return [
    `This ${provider} version can't stop background commands individually.`,
    count === 1
      ? "Stopping the session ends its background item."
      : `Stopping the session ends all ${count} background items.`,
    jobs > 0
      ? `This includes ${jobs} scheduled ${jobs === 1 ? "job" : "jobs"}.`
      : null,
    turnRuns ? "The active turn will also be stopped." : null,
  ]
    .filter((sentence) => sentence !== null)
    .join(" ");
}

export const mayStop = (command: ChatManagedCommand) =>
  command.starting !== true && command.stopPending !== true;

/** Stops shells, each on the computer it runs on. */
export async function stopShells(
  computer: ComputerClient,
  hostId: string,
  epicId: string,
  commands: readonly ChatManagedCommand[],
): Promise<void> {
  const answers = await Promise.allSettled(
    commands.map(async (command) =>
      call(
        await remoteOf(computer, command.hostId ?? hostId),
        "managedCommand.stop",
        { epicId, commandId: command.id },
        null,
      ),
    ),
  );
  const failed = answers.filter(({ status }) => status === "rejected").length;
  if (failed === 0) return;
  haptic("error");
  toast({
    message:
      commands.length === 1
        ? "Couldn’t stop it. Try again."
        : `Couldn’t stop ${failed} of ${commands.length} shells. Try again.`,
    tone: "error",
  });
}

/** Hands the chat the output that Stop held back. */
export async function deliverHeld(
  computer: ComputerClient,
  { chatId, epicId }: ChatSession,
): Promise<void> {
  const { remote } = computer;
  if (remote === null) return;
  const say = (message: string) => {
    haptic("error");
    toast({ message, tone: "error" });
  };
  try {
    const { unattributed, unresolved } = await call(
      remote,
      "managedCommand.deliverHeld",
      { epicId, chatId, commandIds: null },
      null,
    );
    if (unattributed.length > 0)
      say(
        unattributed.every(({ retryable }) => !retryable)
          ? unattributed[0].message
          : "Nothing was delivered. Try again in a moment.",
      );
    else if (unresolved.length > 0)
      say(
        unresolved.every(({ retryable }) => !retryable)
          ? unresolved[0].message
          : unresolved.length === 1
            ? "One shell is still held. Try again in a moment."
            : `${unresolved.length} shells are still held. Try again in a moment.`,
      );
    else haptic("success");
  } catch {
    say("Couldn’t deliver it. Try again.");
  }
}
