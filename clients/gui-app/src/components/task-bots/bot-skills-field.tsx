import { useId, type ReactNode } from "react";
import { useMutation } from "@tanstack/react-query";
import { toast } from "sonner";
import { openSkillsPage } from "@/components/settings/skill-store/open-skills-page";
import { AgentSpinningDots } from "@/components/ui/agent-spinning-dots";
import { Button } from "@/components/ui/button";
import { useIsMobileViewport } from "@/hooks/ui/use-mobile-viewport";
import { useBotSkillCount } from "@/hooks/skill-store/use-bot-skill-count";
import { useSkillStoreViewer } from "@/hooks/skill-store/use-skill-store-reads";
import { skillStoreMutationKeys } from "@/lib/query-keys";
import { readSkillPlaces } from "@/lib/skill-store/skill-store-call";
import type { SkillsPick } from "@/lib/skill-store/skills-pick";

/**
 * A bot's line in its settings for the skills it uses: Browse opens
 * Settings ▸ Skills with the bot picked. The bot's row is the picker's own,
 * read from the server's search among its task's bots, so the page names the
 * bot and its environment exactly as the picker does.
 */
export function BotSkillsField(props: {
  readonly taskId: string;
  readonly chatId: string;
}): ReactNode {
  const labelId = useId();
  const { auth, userId } = useSkillStoreViewer();
  const count = useBotSkillCount(props.chatId);
  const mobile = useIsMobileViewport();
  const browse = useMutation<SkillsPick>({
    mutationKey: skillStoreMutationKeys.browseBot(props.taskId, props.chatId),
    mutationFn: async () => {
      if (auth === null || userId === null) throw new Error();
      let cursor: string | null = null;
      do {
        const page = await readSkillPlaces(
          auth,
          userId,
          {
            query: "",
            kind: "bots",
            environmentId: null,
            taskId: props.taskId,
          },
          cursor,
        );
        const row = page.rows.find(
          (pick) => pick.kind === "bot" && pick.chatId === props.chatId,
        );
        if (row !== undefined) return row;
        cursor = page.nextCursor;
      } while (cursor !== null);
      throw new Error();
    },
  });
  return (
    <section
      aria-labelledby={labelId}
      className="flex items-center justify-between gap-3"
    >
      <span id={labelId} className="text-ui-sm font-medium text-foreground">
        Skills
        {mobile || count === null || count === 0 ? null : (
          <>
            {" "}
            <span className="font-normal text-muted-foreground tabular-nums">
              {count}
            </span>
          </>
        )}
      </span>
      <Button
        type="button"
        variant="outline"
        size="sm"
        aria-describedby={labelId}
        disabled={browse.isPending}
        // Per press, so a read that answers after this dialog has closed
        // opens nothing.
        onClick={() =>
          browse.mutate(undefined, {
            onSuccess: openSkillsPage,
            onError: () => {
              toast.error("Couldn't open this bot's skills.");
            },
          })
        }
      >
        Browse
        {browse.isPending ? (
          <AgentSpinningDots
            className={undefined}
            testId={undefined}
            variant={undefined}
            tone="muted"
          />
        ) : null}
      </Button>
    </section>
  );
}
