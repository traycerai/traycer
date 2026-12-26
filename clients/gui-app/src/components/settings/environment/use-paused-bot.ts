import { useState } from "react";
import type { ConnectorUsageBot } from "@traycer/protocol/environment/connector-usage";
import { useTriggerChanges } from "@/hooks/bot-triggers/use-trigger-changes";

export interface PausedBot {
  /** Whether nothing reaches the bot: it is paused and no press resumed it. */
  readonly paused: boolean;
  readonly resuming: boolean;
  /** Whether the last press left the bot paused. */
  readonly failed: boolean;
  /**
   * How many triggers the last press left paused beside one that runs. The
   * server names the running ones alone then.
   */
  readonly left: number;
  /** Resumes all its triggers, and answers whether one of them runs now. */
  readonly resume: () => Promise<boolean>;
}

/** A Resume that at least one of the bot's triggers took. */
interface Resumed {
  /** The bot as it was read before the press. The next read tells for itself. */
  readonly bot: ConnectorUsageBot;
  readonly refused: readonly string[];
}

/** A bot whose triggers for PagerDuty are paused, and the way to go on. */
export function usePausedBot(bot: ConnectorUsageBot): PausedBot {
  const { applyTriggerChange, pending, failed } = useTriggerChanges({
    taskId: bot.taskId,
    botOwnerKey: bot.botOwnerKey,
    botChatId: bot.botChatId,
  });
  const [resumed, setResumed] = useState<Resumed | null>(null);
  const bindingIds = (bot.triggers ?? []).map(({ bindingId }) => bindingId);
  const running = bot.paused === true ? [] : bindingIds;
  const paused = bot.paused === true && resumed?.bot !== bot;
  return {
    paused,
    resuming: bindingIds.some((id) => pending.has(id)),
    failed: bindingIds.some((id) => failed.has(id)),
    left:
      paused || resumed === null
        ? 0
        : resumed.refused.filter((id) => !running.includes(id)).length,
    resume: async () => {
      const answer = await applyTriggerChange({ op: "resume", bindingIds });
      if (answer === null || answer.refused.length === bindingIds.length)
        return false;
      setResumed({ bot, refused: answer.refused });
      return true;
    },
  };
}
