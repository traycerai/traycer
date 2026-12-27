import type { ReactNode } from "react";
import { MutedAgentSpinner } from "@/components/ui/agent-spinning-dots";
import { Button } from "@/components/ui/button";
import { useSkillsSwitch } from "@/hooks/skill-store/use-skill-settings-mutations";
import { useSkillListQuery } from "@/hooks/skill-store/use-skill-store-reads";
import { focusOpenTab } from "./focus-open-tab";
import { PausedMark } from "./paused-mark";

/** Says that agents change no skill here, with the way back for an admin; nothing while they may, or while that is not read yet. */
export function SkillsOffNote(props: {
  readonly environmentId: string;
}): ReactNode {
  const { environmentId } = props;
  const list = useSkillListQuery(environmentId).data ?? null;
  const turn = useSkillsSwitch(environmentId);
  if (list === null || list.agentsChangeSkills) return null;
  return (
    <div
      role="status"
      className="flex flex-wrap items-center gap-x-3 gap-y-2 text-ui-sm text-muted-foreground"
    >
      <span className="inline-flex items-center gap-2">
        <PausedMark hangs={false} />
        Agents can use skills, but not add or edit them.
      </span>
      {list.reviewer ? (
        <Button
          type="button"
          variant="outline"
          size="xs"
          disabled={turn.isPending}
          onClick={(event) => {
            turn.mutate(true);
            // This line goes once they may.
            focusOpenTab(event.currentTarget);
          }}
        >
          {turn.isPending ? <MutedAgentSpinner /> : null}
          Turn on
        </Button>
      ) : null}
    </div>
  );
}
