import {
  TRAYCER_TASK_TRIGGER_KIND,
  TRAYCER_TRIGGER_DEFAULT_TIMES,
  TRAYCER_WORK_TRIGGER_KIND,
} from "@traycer/protocol/environment/traycer-trigger";
import {
  shownLabel,
  type TriggerDraft,
} from "@/hooks/bot-triggers/bot-trigger-model";

/** What a trigger about the person's own tasks groups. */
const TASK_EVENTS: Partial<Record<string, string>> = {
  [TRAYCER_WORK_TRIGGER_KIND]: "changes",
  [TRAYCER_TASK_TRIGGER_KIND]: "new tasks",
};

/**
 * What a Traycer trigger is for. `names` is what the server calls its chosen
 * tasks, and may be left from before the trigger was for all of them.
 */
export function traycerPlace(
  trigger: TriggerDraft | undefined,
  names: string | null | undefined,
): string {
  if (trigger?.parameters.startedByMe === true) return "Tasks Tracy started";
  if (Array.isArray(trigger?.parameters.taskIds))
    return shownLabel(names ?? "", "Chosen tasks");
  return trigger !== undefined && trigger.kind in TASK_EVENTS
    ? "All tasks you own"
    : "All notifications";
}

/** How a Traycer trigger's events reach the bot, in one sentence. */
export function traycerTimings({ kind, parameters }: TriggerDraft): string {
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
  const events = TASK_EVENTS[kind] ?? "notifications";
  return `Groups ${events} that arrive within ${time("debounceMs")}, waits at most ${time("maxWaitMs")}, and sends at most one message every ${time("throttleMs")}`;
}
