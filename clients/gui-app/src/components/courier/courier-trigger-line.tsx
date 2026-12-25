import { use, type ReactNode } from "react";
import { TriggerProposalContext } from "@/components/chat/segments/trigger-proposal-context";
import {
  connectorLineText,
  type DrawnConnectorLine,
} from "@/components/courier/courier-connector-lines";
import { CourierQuietLine } from "@/components/courier/courier-quiet-line";
import { useReplyQuoteBot } from "@/components/courier/detailed-bot-context";
import { openBotTriggers } from "@/components/task-bots/bot-settings-dialog-store";

/**
 * What a bot listens to now, or who gets a service's events: a quiet line that
 * opens the bot's triggers, on its own trigger where it names one.
 */
export function CourierTriggerLine(props: {
  readonly line: Extract<DrawnConnectorLine, { kind: "watching" | "receiver" }>;
  readonly findUnitId: string;
}): ReactNode {
  const { line, findUnitId } = props;
  const bot = use(TriggerProposalContext)?.bot ?? null;
  const botName = useReplyQuoteBot()?.botName ?? null;
  return (
    <CourierQuietLine
      provider={line.provider}
      text={connectorLineText(line, botName)}
      findUnitId={findUnitId}
      onOpen={
        bot === null
          ? null
          : (opener) =>
              openBotTriggers(
                bot.taskId,
                bot.botChatId,
                opener,
                line.kind === "watching"
                  ? { kind: "trigger", bindingId: line.bindingId }
                  : null,
              )
      }
      expanded={null}
    />
  );
}
