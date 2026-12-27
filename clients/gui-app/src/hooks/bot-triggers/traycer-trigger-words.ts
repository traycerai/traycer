import { TRAYCER_TRIGGER_DEFAULT_TIMES } from "@traycer/protocol/environment/traycer-trigger";
import {
  shownLabel,
  type TriggerDraft,
} from "@/hooks/bot-triggers/bot-trigger-model";

type Parameters = TriggerDraft["parameters"];

/**
 * What a Traycer trigger is for. `names` is what the server calls its chosen
 * tasks, and may be left from before the trigger was for all of them.
 */
export function traycerPlace(
  { startedByMe, taskIds }: Parameters,
  names: string | null | undefined,
): string {
  if (startedByMe === true) return "Tasks Tracy started";
  return Array.isArray(taskIds)
    ? shownLabel(names ?? "", "Chosen tasks")
    : "All notifications";
}

/** How a Traycer trigger's notifications reach the bot, in one sentence. */
export function traycerTimings(parameters: Parameters): string {
  const time = (key: keyof typeof TRAYCER_TRIGGER_DEFAULT_TIMES): string => {
    const stored = parameters[key];
    const seconds =
      (typeof stored === "number"
        ? stored
        : TRAYCER_TRIGGER_DEFAULT_TIMES[key]) / 1_000;
    return seconds >= 60 && seconds % 60 === 0
      ? `${seconds / 60} min`
      : `${seconds} s`;
  };
  return `Groups notifications that arrive within ${time("debounceMs")}, waits at most ${time("maxWaitMs")}, and sends at most one message every ${time("throttleMs")}`;
}
