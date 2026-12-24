import { useEffect } from "react";
import { useQueries } from "@tanstack/react-query";
import { create } from "zustand";
import type { SkillList } from "@/lib/skill-store/skill-store-answers";
import type { SkillsPick } from "@/lib/skill-store/skills-pick";
import {
  skillListQueryOptions,
  useSkillStoreViewer,
} from "./use-skill-store-reads";

/** A bot's rows as the Skills page counted them, over this list. */
interface BotSkillCount {
  readonly userId: string | null;
  readonly environmentId: string;
  readonly skills: SkillList;
  readonly count: number;
}

/** By chat, for as long as the window lives. */
const useBotSkillCounts = create<Readonly<Record<string, BotSkillCount>>>(
  () => ({}),
);

/**
 * Keeps the Skills page's count of the bot it lists, for the bot's settings.
 * Nothing is kept while what the page counts is `incomplete`.
 */
export function useKeepBotSkillCount(
  pick: SkillsPick,
  skills: SkillList | null | undefined,
  count: number | undefined,
  incomplete: boolean,
): void {
  const { userId } = useSkillStoreViewer();
  useEffect(() => {
    if (pick.kind !== "bot" || !skills || count === undefined || incomplete)
      return;
    const { environmentId } = pick.environment;
    useBotSkillCounts.setState({
      [pick.chatId]: { userId, environmentId, skills, count },
    });
  }, [count, incomplete, pick, skills, userId]);
}

/**
 * How many skills the Skills page last listed for the bot; null when it has
 * not listed them, or the environment's list has changed since. Counting them
 * takes the bot's environment, that environment's lists and a computer's
 * built-ins, so this asks for none of it and only looks at what was read.
 */
export function useBotSkillCount(chatId: string): number | null {
  const { auth, userId } = useSkillStoreViewer();
  const kept = useBotSkillCounts((counts) =>
    Object.hasOwn(counts, chatId) ? counts[chatId] : null,
  );
  const counted = kept?.userId === userId ? kept : null;
  const lists = useQueries({
    queries: (counted === null ? [] : [counted]).map(({ environmentId }) => ({
      ...skillListQueryOptions(auth, userId, environmentId),
      enabled: false,
    })),
  });
  // An unchanged list keeps its reference through every re-read.
  return counted !== null && lists.some((list) => list.data === counted.skills)
    ? counted.count
    : null;
}
