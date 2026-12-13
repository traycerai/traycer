import { useMemo } from "react";
import { useEpicStore } from "@/hooks/use-epic-store";
import type { TaskBotSummary } from "./task-bots-model";
import { taskSkillEntries, type TaskSkillEntry } from "./task-artifacts-model";
import { openBotWithDraft } from "./task-panel-open";

const ADD_SKILL_PROMPT = "Add a skill to this task: ";
/** What the add control does: it starts a request to a bot, not an editor. */
export const ADD_SKILL_LABEL = "Ask a bot to add a skill";

/** The skills the list draws, for its rows and its header's count. */
export function useTaskSkills(): ReadonlyArray<TaskSkillEntry> {
  const artifacts = useEpicStore((state) => state.artifacts);
  return useMemo(() => taskSkillEntries(artifacts), [artifacts]);
}

/**
 * Opens the bot in front, else the task's first bot, with a request to add a
 * skill drafted in its box; `null` while the task has no bot to ask.
 */
export function useAskToAddSkill(props: {
  readonly epicId: string;
  readonly sessionHostId: string;
  readonly bots: ReadonlyArray<TaskBotSummary>;
  readonly frontBotId: string | null;
}): (() => void) | null {
  const askBot =
    props.bots.find((bot) => bot.chat.id === props.frontBotId) ??
    props.bots.at(0) ??
    null;
  if (askBot === null) return null;
  return () => {
    openBotWithDraft(
      props.epicId,
      askBot.chat,
      props.sessionHostId,
      ADD_SKILL_PROMPT,
    );
  };
}
