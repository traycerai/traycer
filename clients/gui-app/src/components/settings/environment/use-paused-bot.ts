import { useState } from "react";
import type { ConnectorUsageBot } from "@traycer/protocol/environment/connector-usage";
import { useTriggerChanges } from "@/hooks/bot-triggers/use-trigger-changes";

interface PausedBot {
  /** Whether nothing reaches the bot: it is paused and no press resumed it. */
  readonly paused: boolean;
  readonly resuming: boolean;
  /** Whether the last press left a trigger paused. */
  readonly failed: boolean;
  /** Resumes all its triggers, and answers whether it did. */
  readonly resume: () => Promise<boolean>;
}

/** A bot whose triggers for PagerDuty are paused, and the way to go on. */
export function usePausedBot(bot: ConnectorUsageBot): PausedBot {
  const { applyTriggerChange, pending, failed } = useTriggerChanges({
    taskId: bot.taskId,
    botOwnerKey: bot.botOwnerKey,
    botChatId: bot.botChatId,
  });
  // The bot as it was read before the press. The next read tells for itself.
  const [resumed, setResumed] = useState<ConnectorUsageBot | null>(null);
  const bindingIds = (bot.triggers ?? []).map(({ bindingId }) => bindingId);
  return {
    paused: bot.paused === true && resumed !== bot,
    resuming: bindingIds.some((id) => pending.has(id)),
    failed: bindingIds.some((id) => failed.has(id)),
    resume: async () => {
      const answer = await applyTriggerChange({ op: "resume", bindingIds });
      if (answer?.saved !== true) return false;
      setResumed(bot);
      return true;
    },
  };
}
