import type { ReactNode } from "react";
import type { ConnectorBindingDetails } from "@traycer/protocol/environment/connector-bot-settings";
import {
  ComputerOff,
  LastIncident,
  MessageTime,
  TryIncidentButton,
} from "@/components/settings/environment/pagerduty-bot";
import { TriggerReceiver } from "@/components/task-bots/bot-triggers/trigger-receiver";
import { useTriggerIncidents } from "@/hooks/bot-triggers/use-trigger-incidents";
import { usePagerDutyTest } from "@/hooks/environment/use-pagerduty-test";

interface PagerDutyTriggerProps {
  readonly binding: ConnectorBindingDetails;
  /** The bot's computer. */
  readonly hostId: string;
  /** Whether to ask when the last incident came. */
  readonly read: boolean;
}

/**
 * Where a PagerDuty trigger's answers go, which agent of the bot gets its
 * events, and whether incidents reach the bot: its computer is off, or else
 * when the last one came.
 */
export function PagerDutyTriggerLines(props: PagerDutyTriggerProps): ReactNode {
  const { taskId, botChatId, answers } = props.binding;
  const receiverChatId = props.binding.receiverChatId ?? botChatId;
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
      <Incoming {...props} />
    </>
  );
}

function Incoming(props: PagerDutyTriggerProps): ReactNode {
  const incidents = useTriggerIncidents(props);
  switch (incidents?.kind) {
    case "computer-off":
      return (
        <ComputerOff
          name={incidents.name}
          since={Date.parse(incidents.since)}
        />
      );
    case "last":
      return (
        <span className="flex text-muted-foreground">
          <LastIncident
            bot={incidents.bot}
            at={incidents.at}
            from={{
              environmentId: incidents.environmentId,
              provider: "pagerduty",
              installKey: props.binding.installKey,
            }}
            size="inline-xs"
          />
        </span>
      );
    case "none-yet":
      return <NoIncidents environmentId={incidents.environmentId} />;
    case undefined:
      return null;
  }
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

/** A past incident to work on, offered while the row says that none came yet. */
export function PagerDutyTriggerTry(
  props: PagerDutyTriggerProps & { readonly disabled: boolean },
): ReactNode {
  return useTriggerIncidents(props)?.kind === "none-yet" ? (
    <TryIncidentButton
      bot={props.binding}
      variant="outline"
      className="pointer-coarse:min-h-11"
      disabled={props.disabled}
    />
  ) : null;
}
