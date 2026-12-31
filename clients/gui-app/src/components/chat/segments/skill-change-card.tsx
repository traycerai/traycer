import type { ReactNode } from "react";
import { Sparkles } from "lucide-react";
import type { ToolCallSkillChange } from "@traycer/protocol/persistence/epic/content-blocks";
import { Button } from "@/components/ui/button";
import { skillOperationVerb } from "@/lib/chat/artifact-operation-verb";
import { ObjectCardFrame } from "./artifact-card-segment";
import type { SkillChangeStanding, SkillHome } from "./skill-change-standing";
import {
  skillOpener,
  useSkillChangeStandings,
  useSkillHome,
} from "./use-skill-change-standings";

const SKILL_KIND = "Skill";

/**
 * The card for a skill an agent's skill tool changed, in the artifact card's
 * frame: the skill's name, the kind line and the Created, Updated or Removed
 * badge. The name opens the change on its environment's Skills page. While an
 * admin has the change to decide, the kind line says so, and an admin gets
 * Review, which opens the same review as the Skills page's. Where the change
 * stands is `useSkillChangeStandings`' to say.
 */
export function SkillChangeCard(props: {
  readonly change: ToolCallSkillChange;
  readonly findUnitId: string | null;
}): ReactNode {
  const home = useSkillHome([props.change]);
  return (
    <SkillChangeCardAt
      key={home?.environment.environmentId}
      change={props.change}
      home={home}
      findUnitId={props.findUnitId}
    />
  );
}

function SkillChangeCardAt(props: {
  readonly change: ToolCallSkillChange;
  readonly home: SkillHome | null;
  readonly findUnitId: string | null;
}): ReactNode {
  const { change, home } = props;
  // The card says what the stamp says, also of a settling.
  const [standing] = useSkillChangeStandings(
    [{ ...change, settles: false, by: null }],
    home,
  );
  const open = skillOpener(home, {
    skillId: change.skillId,
    opens: standing.opens,
  });
  return (
    <ObjectCardFrame
      tone="skill"
      findUnitId={props.findUnitId}
      icon={<Sparkles className="size-3.5" />}
      title={standing.name}
      struck={false}
      kindLine={kindLine(standing)}
      onOpen={open}
      action={
        open === null || !standing.reviewable ? null : (
          <Button
            type="button"
            variant="outline"
            size="xs"
            className="shrink-0"
            onClick={open}
          >
            Review
          </Button>
        )
      }
      drag={null}
      // A change that is waiting or was declined has not taken effect, so it
      // shows no badge; a waiting one's Review sits where the badge would be.
      badge={
        standing.outcome === "waiting" || standing.outcome === "declined"
          ? null
          : {
              operation: change.operation,
              label: skillOperationVerb(change.operation),
            }
      }
    />
  );
}

function kindLine({ change, outcome }: SkillChangeStanding): string {
  if (outcome === "waiting") return `${SKILL_KIND} · Waiting for approval`;
  if (outcome === "declined") return `${SKILL_KIND} · Declined`;
  // Only a delete that took effect has removed the skill.
  return outcome === "applied" && change.operation === "delete"
    ? `${SKILL_KIND} · Removed`
    : SKILL_KIND;
}
