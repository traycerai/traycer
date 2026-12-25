import type { ReactNode } from "react";
import { Sparkles } from "lucide-react";
import { Button } from "@/components/ui/button";
import { skillOperationVerb } from "@/lib/chat/artifact-operation-verb";
import { ObjectCardFrame } from "./artifact-card-segment";
import type {
  AgentSkillChange,
  SkillChangeOutcome,
  SkillChangeStanding,
  SkillHome,
} from "./skill-change-standing";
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
  readonly change: AgentSkillChange;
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
  readonly change: AgentSkillChange;
  readonly home: SkillHome | null;
  readonly findUnitId: string | null;
}): ReactNode {
  const { change, home } = props;
  const [standing] = useSkillChangeStandings([change], home);
  const noEffect = withoutEffect(standing.outcome);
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
      kindLine={kindLine(standing, noEffect)}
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
      // A waiting one's Review sits where the badge would be.
      badge={
        noEffect === null
          ? {
              operation: change.operation,
              label: skillOperationVerb(change.operation),
            }
          : null
      }
    />
  );
}

/**
 * What the card says of a change that did not do what its stamp says, `null`
 * of one that did or may have.
 */
function withoutEffect(outcome: SkillChangeOutcome): string | null {
  switch (outcome) {
    case "waiting":
      return "Waiting for approval";
    case "declined":
      return "Declined";
    case "declining":
      return "Declined a change";
    case "reviewed":
      return "Reviewed a change";
    case "applied":
    case "proposed":
      return null;
  }
}

function kindLine(
  { change, outcome }: SkillChangeStanding,
  noEffect: string | null,
): string {
  if (noEffect !== null) return `${SKILL_KIND} · ${noEffect}`;
  // Only a delete that took effect has removed the skill.
  return outcome === "applied" && change.operation === "delete"
    ? `${SKILL_KIND} · Removed`
    : SKILL_KIND;
}
