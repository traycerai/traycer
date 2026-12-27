import { useState } from "react";
import type { ConnectorUsageResponse } from "@traycer/protocol/environment/connector-bindings";
import type {
  ConnectorBindingDetails,
  ConnectorBotKey,
} from "@traycer/protocol/environment/connector-bot-settings";
import type { ConnectorUsageBot } from "@traycer/protocol/environment/connector-usage";
import { useConnectorUsageQuery } from "@/hooks/bot-connectors/use-connector-usage-query";
import { useBotConnectorBindings } from "@/hooks/bot-triggers/use-bot-connector-bindings";
import { useHostOwnEnvironment } from "@/hooks/environment/use-host-own-environment";
import { useHostClientForHostId } from "@/hooks/host/use-host-client-for-host-id";

/** Whether incidents reach a bot through one of its PagerDuty triggers. */
export type TriggerIncidents =
  | {
      readonly kind: "computer-off";
      readonly name: string;
      readonly since: string;
    }
  | {
      readonly kind: "last";
      readonly bot: ConnectorUsageBot;
      readonly at: string;
      readonly environmentId: string;
    }
  | { readonly kind: "none-yet"; readonly environmentId: string };

/** Null while there is nothing to say of them: it is paused, or not known. */
export function useTriggerIncidents(input: {
  readonly binding: ConnectorBindingDetails;
  /** The bot's computer. */
  readonly hostId: string;
  /** Whether to ask when the last incident came. */
  readonly read: boolean;
}): TriggerIncidents | null {
  const { binding, hostId } = input;
  const { taskId, botOwnerKey, botChatId, installKey, paused } = binding;
  const bot: ConnectorBotKey = { taskId, botOwnerKey, botChatId };
  const list = useBotConnectorBindings(bot).data;
  const off = paused ? null : computerOff(list?.computer);
  // The last incident is known for a connection, not for each trigger on it.
  const alone =
    list?.bindings.filter(
      (row) => row.provider === "pagerduty" && row.installKey === installKey,
    ).length === 1;
  const read = input.read && alone && !paused && off === null;
  const came = useIncidentsSoFar({ bot, installKey, hostId, read });
  return off ?? came;
}

function computerOff(
  computer: ConnectorUsageBot["computer"],
): TriggerIncidents | null {
  return computer === undefined || computer.offSince === null
    ? null
    : { kind: "computer-off", name: computer.name, since: computer.offSince };
}

function useIncidentsSoFar(input: {
  readonly bot: ConnectorBotKey;
  readonly installKey: string;
  readonly hostId: string;
  readonly read: boolean;
}): TriggerIncidents | null {
  const { bot, installKey, hostId, read } = input;
  const client = useHostClientForHostId(hostId);
  const { environmentId } = useHostOwnEnvironment(client, hostId, read);
  const usage = useConnectorUsageQuery(environmentId, false, "others");
  const answered =
    usage === undefined || usage === "loading" || usage === null
      ? undefined
      : usingBot(usage, bot, installKey);
  // What was read stays where it is while it is read again.
  const [known, setKnown] = useState<ConnectorUsageBot | null>(null);
  if (answered !== undefined && answered !== known) setKnown(answered);
  if (known === null || environmentId === null) return null;
  if (known.lastEvent)
    return {
      kind: "last",
      bot: known,
      at: known.lastEvent.at,
      environmentId,
    };
  // An older server says nothing of the last event, not that there was none.
  return known.lastEvent === null ? { kind: "none-yet", environmentId } : null;
}

function usingBot(
  { installs }: ConnectorUsageResponse,
  bot: ConnectorBotKey,
  installKey: string,
): ConnectorUsageBot | null {
  return (
    installs
      .find(
        (row) => row.provider === "pagerduty" && row.installKey === installKey,
      )
      ?.bots.find(
        (one) =>
          one.taskId === bot.taskId &&
          one.botOwnerKey === bot.botOwnerKey &&
          one.botChatId === bot.botChatId,
      ) ?? null
  );
}
