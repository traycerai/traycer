import type { ReactNode } from "react";
import { Sparkles } from "lucide-react";
import type { ToolCallSkillChange } from "@traycer/protocol/persistence/epic/content-blocks";
import {
  openSkill,
  openSkillReview,
} from "@/components/settings/environment/open-environment-page";
import { Button } from "@/components/ui/button";
import { environmentReadData } from "@/hooks/environment/environment-read-data";
import { useEnvironmentListQuery } from "@/hooks/environment/use-environment-list-query";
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
  /** When the host wrote the card (epoch ms). */
  readonly at: number;
  readonly findUnitId: string | null;
}): ReactNode {
  const { change } = props;
  const list = useSkillListQuery(change.environmentId);
  useRereadSkillStoreOnFocus(change.environmentId);
  const configurationId = useConfigurationOf(change.environmentId);
  // A list read before the change was made does not hold it yet: while the
  // read this mount began is out, the stamp stands in for it.
  const skills =
    list.isFetching && list.dataUpdatedAt < props.at
      ? null
      : (list.data?.skills ?? null);
  const state = skillCardState(change, skills);
  const skill = {
    environmentId: change.environmentId,
    skillId: change.skillId,
  };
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
        configurationId === null || !state.openable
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
  /** The environment no longer lists the skill. */
  readonly gone: boolean;
  /** There is a skill to open: a copy in use, or one Traycer ships. */
  readonly openable: boolean;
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
  if (skills === null) {
    const gone = change.operation === "delete" && !change.waiting;
    return {
      name: change.name,
      gone,
      openable: !gone,
      waiting: change.waiting,
      decided: false,
      reviewer: false,
    };
  }
  const listed = skills.find((skill) => skill.skillId === change.skillId);
  if (listed === undefined)
    return {
      name: change.name,
      gone: true,
      openable: false,
      waiting: false,
      decided: change.waiting,
      reviewer: false,
    };
  const waiting =
    change.waiting &&
    listed.waiting.some((entry) => entry.version === change.version);
  return {
    name: skillName(listed),
    gone: false,
    // A new skill that only waits has nothing to open yet; Review shows it.
    openable: listed.inUse !== null || listed.builtIn !== null,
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
 * The kind line of a change whose wait has ended: "Declined" when the
 * settling that ended it settled on something else, plain otherwise (taken as
 * it was, made live by an unfreeze, replaced by a later change from the same
 * environment, or taken into a merge).
 */
function DecidedKindLine(props: {
  readonly change: ToolCallSkillChange;
}): ReactNode {
  const history = useSkillHistoryQuery(
    props.change.environmentId,
    props.change.skillId,
  );
  const entry = history.data?.versions.find(
    (version) => version.version === props.change.version,
  );
  return entry?.decided === "declined"
    ? `${SKILL_KIND} · Declined`
    : SKILL_KIND;
}

/**
 * The Settings configuration whose Skills page holds `environmentId`'s
 * skills: Personal's or a team's. Null while the person's environments are
 * read, and for an environment that is not one of theirs.
 */
function useConfigurationOf(environmentId: string): ConfigurationId | null {
  const environments = environmentReadData(useEnvironmentListQuery(true));
  const environment = environments?.environments.find(
    (entry) => entry.environmentId === environmentId,
  );
  if (environment === undefined) return null;
  return environment.ownerKind === "user"
    ? PERSONAL_CONFIGURATION_ID
    : environmentId;
}
