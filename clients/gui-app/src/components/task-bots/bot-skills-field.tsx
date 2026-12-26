import { useId, type ReactNode } from "react";
import { AgentSpinningDots } from "@/components/ui/agent-spinning-dots";
import { Button } from "@/components/ui/button";
import { useOpenBotSkills } from "@/hooks/skill-store/use-open-bot-skills";

/** A bot's line in its settings for the skills it uses: Browse opens Settings ▸ Skills on them. */
export function BotSkillsField(props: {
  readonly taskId: string;
  readonly chatId: string;
  /** The computer the bot runs on, null where its task names none. */
  readonly hostId: string | null;
}): ReactNode {
  const { taskId, chatId, hostId } = props;
  const labelId = useId();
  const skills = useOpenBotSkills();
  return (
    <section
      aria-labelledby={labelId}
      className="flex items-center justify-between gap-3"
    >
      <span id={labelId} className="text-ui-sm font-medium text-foreground">
        Skills
      </span>
      <Button
        type="button"
        variant="outline"
        size="sm"
        aria-describedby={labelId}
        disabled={skills.lookup.isPending}
        onClick={() => skills.open({ taskId, chatId, hostId })}
      >
        Browse
        {skills.lookup.isPending ? (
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
