import type { ReactNode } from "react";
import type {
  ConnectorBindingDetails,
  ConnectorBotKey,
} from "@traycer/protocol/environment/connector-bot-settings";
import { ComputerOff } from "@/components/settings/environment/pagerduty-bot";
import { useBotConnectorBindings } from "@/hooks/bot-triggers/use-bot-connector-bindings";

/**
 * Where a PagerDuty trigger's answers go, and why none come while the bot's
 * computer is off.
 */
export function PagerDutyTriggerLines(props: {
  readonly binding: ConnectorBindingDetails;
}): ReactNode {
  const { taskId, botOwnerKey, botChatId, answers } = props.binding;
  const bot: ConnectorBotKey = { taskId, botOwnerKey, botChatId };
  const computer = useBotConnectorBindings(bot).data?.computer;
  const offSince = computer?.offSince ?? null;
  return (
    <>
      {/* An older server doesn't say where the answers go. */}
      {answers === undefined ? null : (
        <span className="text-ui-xs wrap-anywhere text-muted-foreground">
          Answers: {answers ?? "in its chat"}
        </span>
      )}
      {computer === undefined || offSince === null ? null : (
        <ComputerOff name={computer.name} since={Date.parse(offSince)} />
      )}
    </>
  );
}
