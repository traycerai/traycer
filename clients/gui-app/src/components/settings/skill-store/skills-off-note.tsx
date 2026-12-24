import type { ReactNode } from "react";
import { MutedAgentSpinner } from "@/components/ui/agent-spinning-dots";
import { Button } from "@/components/ui/button";
import { useSkillsSwitch } from "@/hooks/skill-store/use-skill-settings-mutations";
import { useSkillListQuery } from "@/hooks/skill-store/use-skill-store-reads";
import { focusOpenTab } from "./focus-open-tab";

/** Says that skills are off here, with the way back for an admin; nothing while they are on, or not read yet. */
export function SkillsOffNote(props: {
  readonly environmentId: string;
}): ReactNode {
  const { environmentId } = props;
  const list = useSkillListQuery(environmentId).data ?? null;
  const turn = useSkillsSwitch(environmentId);
  if (list === null || list.skillsOn) return null;
  return (
    <div
      role="status"
      className="flex flex-wrap items-center gap-x-3 gap-y-2 text-ui-sm text-muted-foreground"
    >
      <span>Skills are off. Agents get only Traycer's skills.</span>
      {list.reviewer ? (
        <Button
          type="button"
          variant="outline"
          size="xs"
          disabled={turn.isPending}
          onClick={(event) => {
            turn.mutate(true);
            // This line goes once skills are on.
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
