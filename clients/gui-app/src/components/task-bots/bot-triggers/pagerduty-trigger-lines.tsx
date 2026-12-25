import { useState, type ReactNode } from "react";
import type { ConnectorUsageResponse } from "@traycer/protocol/environment/connector-bindings";
import type {
  ConnectorBindingDetails,
  ConnectorBotKey,
} from "@traycer/protocol/environment/connector-bot-settings";
import type { ConnectorUsageBot } from "@traycer/protocol/environment/connector-usage";
import {
  ComputerOff,
  LastIncident,
  MessageTime,
} from "@/components/settings/environment/pagerduty-bot";
import { TriggerReceiver } from "@/components/task-bots/bot-triggers/trigger-receiver";
import { useConnectorUsageQuery } from "@/hooks/bot-connectors/use-connector-usage-query";
import { useBotConnectorBindings } from "@/hooks/bot-triggers/use-bot-connector-bindings";
import { useHostOwnEnvironment } from "@/hooks/environment/use-host-own-environment";
import { usePagerDutyTest } from "@/hooks/environment/use-pagerduty-test";
import { useHostClientForHostId } from "@/hooks/host/use-host-client-for-host-id";

/**
 * Where a PagerDuty trigger's answers go, which agent of the bot gets its
 * events, and whether incidents reach the bot: its computer is off, or else
 * when the last one came.
 */
export function PagerDutyTriggerLines(props: {
  readonly binding: ConnectorBindingDetails;
  /** The bot's computer. */
  readonly hostId: string;
  /** Whether to ask when the last incident came. */
  readonly read: boolean;
}): ReactNode {
  const { binding, hostId } = props;
  const { taskId, botOwnerKey, botChatId, installKey, answers } = binding;
  const receiverChatId = binding.receiverChatId ?? botChatId;
  const bot: ConnectorBotKey = { taskId, botOwnerKey, botChatId };
  const list = useBotConnectorBindings(bot).data;
  // The last incident is known for a connection, not for each trigger on it.
  const alone =
    list?.bindings.filter(
      (row) => row.provider === "pagerduty" && row.installKey === installKey,
    ).length === 1;
  const read = props.read && alone;
  return (
    <>
      {/* An older server doesn't say where the answers go. */}
      {answers === undefined ? null : (
        <span className="text-ui-xs wrap-anywhere text-muted-foreground">
          Answers: {answers ?? "in its chat"}
        </span>
      )}
      {receiverChatId === botChatId ? null : (
        <TriggerReceiver taskId={taskId} chatId={receiverChatId} />
      )}
      {binding.paused ? null : (
        <Incoming
          computer={list?.computer}
          bot={bot}
          installKey={installKey}
          hostId={hostId}
          read={read}
        />
      )}
    </>
  );
}

function Incoming(props: {
  readonly computer: ConnectorUsageBot["computer"];
  readonly bot: ConnectorBotKey;
  readonly installKey: string;
  readonly hostId: string;
  readonly read: boolean;
}): ReactNode {
  const { computer, bot, installKey, hostId, read } = props;
  if (computer !== undefined && computer.offSince !== null)
    return (
      <ComputerOff name={computer.name} since={Date.parse(computer.offSince)} />
    );
  return read ? (
    <IncidentsSoFar bot={bot} installKey={installKey} hostId={hostId} />
  ) : null;
}

function IncidentsSoFar(props: {
  readonly bot: ConnectorBotKey;
  readonly installKey: string;
  readonly hostId: string;
}): ReactNode {
  const { bot, installKey, hostId } = props;
  const client = useHostClientForHostId(hostId);
  const { environmentId } = useHostOwnEnvironment(client, hostId, true);
  const usage = useConnectorUsageQuery(environmentId, false);
  const read =
    usage === undefined || usage === "loading"
      ? undefined
      : usingBot(usage, bot, installKey);
  // What was read stays where it is while it is read again.
  const [known, setKnown] = useState<ConnectorUsageBot | null>(null);
  if (read !== undefined && read !== known) setKnown(read);
  if (known === null || environmentId === null) return null;
  if (known.lastEvent)
    return (
      <span className="flex text-muted-foreground">
        <LastIncident
          bot={known}
          at={known.lastEvent.at}
          from={{ environmentId, provider: "pagerduty", installKey }}
          size="inline-xs"
        />
      </span>
    );
  // An older server says nothing of the last event, not that there was none.
  return known.lastEvent === null ? (
    <NoIncidents environmentId={environmentId} />
  ) : null;
}

/** Before the first incident, PagerDuty's own test says that one would arrive. */
function NoIncidents(props: { readonly environmentId: string }): ReactNode {
  const test = usePagerDutyTest(props.environmentId)?.test;
  return (
    <span className="text-ui-xs wrap-anywhere text-muted-foreground">
      No incidents yet
      {test?.kind === "arrived" ? (
        <>
          {" · PagerDuty test arrived "}
          <MessageTime at={test.at} />
        </>
      ) : null}
    </span>
  );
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
