import { useCallback } from "react";
import { useMutation, type UseMutationResult } from "@tanstack/react-query";
import { toast } from "sonner";
import { openBotSkills } from "@/components/settings/skill-store/open-skills-page";
import { useSkillStoreViewer } from "@/hooks/skill-store/use-skill-store-reads";
import { skillStoreMutationKeys } from "@/lib/query-keys";
import { readSkillPlaces } from "@/lib/skill-store/skill-store-call";
import type { BotPick } from "@/lib/skill-store/skills-pick";

interface TaskBot {
  readonly taskId: string;
  readonly chatId: string;
  /** The computer it runs on, null where its task names none. */
  readonly hostId: string | null;
}

export type OpenBotSkills = (bot: TaskBot) => void;

/**
 * Opens Settings ▸ Skills on a bot's own skills. The server's search among its
 * task's bots says first which environment the bot is in, and names it and its
 * task. The answers are tied to the press: another press takes its place, and
 * nothing opens once the component that holds this has gone.
 */
export function useOpenBotSkills(): {
  readonly open: OpenBotSkills;
  /** Finding the bot that was pressed last. */
  readonly lookup: UseMutationResult<BotPick, Error, TaskBot>;
} {
  const { auth, userId } = useSkillStoreViewer();
  const lookup = useMutation<BotPick, Error, TaskBot>({
    mutationKey: skillStoreMutationKeys.openBotSkills(),
    mutationFn: async ({ taskId, chatId }) => {
      if (auth === null || userId === null) throw new Error();
      let cursor: string | null = null;
      do {
        const page = await readSkillPlaces(
          auth,
          userId,
          { query: "", kind: "bots", environmentId: null, taskId },
          cursor,
        );
        const row = page.rows.find(
          (pick): pick is BotPick =>
            pick.kind === "bot" && pick.chatId === chatId,
        );
        if (row !== undefined) return row;
        cursor = page.nextCursor;
      } while (cursor !== null);
      throw new Error();
    },
  });
  const { mutate } = lookup;
  // The same function every time: a new one would redraw every row of the bots list.
  const open = useCallback<OpenBotSkills>(
    (bot) =>
      mutate(bot, {
        onSuccess: (pick) => openBotSkills(pick, bot.hostId),
        onError: () => {
          toast.error("Couldn't open this bot's skills.");
        },
      }),
    [mutate],
  );
  return { open, lookup };
}
