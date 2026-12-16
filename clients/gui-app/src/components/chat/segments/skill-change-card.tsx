import type { ReactNode } from "react";
import { Sparkles } from "lucide-react";
import type { ToolCallSkillChange } from "@traycer/protocol/persistence/epic/content-blocks";
import {
  openSkill,
  openSkillReview,
} from "@/components/settings/environment/open-environment-page";
import { Button } from "@/components/ui/button";
import { usePersonalEnvironment } from "@/hooks/environment/use-addressed-environment";
import {
  useRereadSkillStoreOnFocus,
  useSkillHistoryQuery,
  useSkillListQuery,
} from "@/hooks/skill-store/use-skill-store-reads";
import {
  PERSONAL_CONFIGURATION_ID,
  type ConfigurationId,
} from "@/lib/settings-environment-pages";
import {
  skillName,
  type ListedSkill,
} from "@/lib/skill-store/skill-store-answers";
import { ObjectCardFrame } from "./artifact-card-segment";

const SKILL_KIND = "Skill";

/**
 * The card for a skill an agent's skill tool changed, in the artifact card's
 * frame: the skill's name, the kind line and the Created, Updated or Deleted
 * badge. The name opens the skill on its environment's Skills page. While an
 * admin has the change to decide, the kind line says so, and an admin gets
 * Review, which opens the same review as the Skills page's.
 *
 * What the change did is the stamp's; where it stands now is the store's,
 * read as the person viewing: a name changed or a skill removed since, and a
 * decision on a waiting change. A person the store refuses, or a read still
 * on its way, sees the stamp alone.
 */
export function SkillChangeCard(props: {
  readonly change: ToolCallSkillChange;
  readonly findUnitId: string | null;
}): ReactNode {
  const { change } = props;
  const list = useSkillListQuery(change.environmentId);
  useRereadSkillStoreOnFocus(change.environmentId);
  const configurationId = useConfigurationOf(change.environmentId);
  const state = skillCardState(change, list.data?.skills ?? null);
  const skill = { environmentId: change.environmentId, skillId: change.skillId };
  return (
    <ObjectCardFrame
      tone="skill"
      findUnitId={props.findUnitId}
      icon={<Sparkles className="size-3.5" />}
      title={state.name}
      struck={state.gone}
      struckLabel="This skill was deleted."
      kindLine={<SkillKindLine change={change} state={state} />}
      onOpen={
        configurationId === null || state.gone
          ? null
          : () => openSkill(configurationId, skill)
      }
      action={
        configurationId === null || !state.waiting || !state.reviewer ? null : (
          <Button
            type="button"
            size="xs"
            className="shrink-0"
            onClick={() =>
              openSkillReview(configurationId, {
                ...skill,
                version: change.version,
              })
            }
          >
            Review
          </Button>
        )
      }
      drag={null}
      operation={change.operation}
    />
  );
}

/** Where a change stands for the person viewing it. */
interface SkillCardState {
  readonly name: string;
  readonly gone: boolean;
  /** Still waiting for an admin. */
  readonly waiting: boolean;
  /** It waited, and an admin has decided it. */
  readonly decided: boolean;
  /** The person may decide what waits on the skill. */
  readonly reviewer: boolean;
}

/**
 * The change's state from the environment's list as the store answered the
 * person, or from the stamp alone while there is no answer (`skills` null).
 */
function skillCardState(
  change: ToolCallSkillChange,
  skills: readonly ListedSkill[] | null,
): SkillCardState {
  if (skills === null)
    return {
      name: change.name,
      gone: change.operation === "delete" && !change.waiting,
      waiting: change.waiting,
      decided: false,
      reviewer: false,
    };
  const listed = skills.find((skill) => skill.skillId === change.skillId);
  if (listed === undefined)
    return {
      name: change.name,
      gone: true,
      waiting: false,
      decided: change.waiting,
      reviewer: false,
    };
  const waiting =
    change.waiting &&
    listed.waiting.some((entry) => entry.version === change.version);
  return {
    name: skillName(listed),
    gone: isRemoved(listed),
    waiting,
    decided: change.waiting && !waiting,
    reviewer: listed.reviewer,
  };
}

function SkillKindLine(props: {
  readonly change: ToolCallSkillChange;
  readonly state: SkillCardState;
}): ReactNode {
  if (props.state.waiting) return `${SKILL_KIND} · Waiting for approval`;
  if (props.state.decided) return <DecidedKindLine change={props.change} />;
  return SKILL_KIND;
}

/**
 * The kind line of a change an admin has decided: plain once accepted,
 * "Declined" otherwise. Only the decision that took a change names it, so a
 * change no decision took was declined, by a decision on it or on another
 * change to the same skill.
 */
function DecidedKindLine(props: {
  readonly change: ToolCallSkillChange;
}): ReactNode {
  const history = useSkillHistoryQuery(
    props.change.environmentId,
    props.change.skillId,
  );
  const versions = history.data?.versions;
  if (versions === undefined) return SKILL_KIND;
  const accepted = versions.some(
    (entry) =>
      entry.settled?.took === "request" &&
      entry.settled.version === props.change.version,
  );
  return accepted ? SKILL_KIND : `${SKILL_KIND} · Declined`;
}

/** A skill the environment no longer has: no copy in use, none following the app, nothing waiting. */
function isRemoved(skill: ListedSkill): boolean {
  return (
    skill.inUse === null && skill.builtIn === null && skill.waiting.length === 0
  );
}

/** The Settings configuration whose Skills page holds `environmentId`'s skills; null until Personal's id is read. */
function useConfigurationOf(environmentId: string): ConfigurationId | null {
  const personal = usePersonalEnvironment(true);
  if (!personal.resolved) return null;
  return personal.environmentId === environmentId
    ? PERSONAL_CONFIGURATION_ID
    : environmentId;
}
