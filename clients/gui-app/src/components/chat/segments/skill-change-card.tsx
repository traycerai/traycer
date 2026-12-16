import type { ReactNode } from "react";
import { Sparkles } from "lucide-react";
import type { ToolCallSkillChange } from "@traycer/protocol/persistence/epic/content-blocks";
import {
  openSkill,
  openSkillReview,
} from "@/components/settings/environment/open-environment-page";
import { Button } from "@/components/ui/button";
import { TooltipWrapper } from "@/components/ui/tooltip-wrapper";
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
import { cn } from "@/lib/utils";
import {
  ArtifactCardHeaderRow,
  ArtifactOperationBadge,
} from "./artifact-card-segment";

const SKILL_CARD_CLASSES =
  "border-teal-400/45 border-l-2 shadow-sm shadow-teal-950/5 dark:border-teal-300/45";
const SKILL_SURFACE_CLASSES = "bg-teal-400/[0.07] dark:bg-teal-300/[0.08]";
const SKILL_ICON_CLASSES =
  "border-teal-400/25 bg-teal-400/10 text-teal-700 dark:border-teal-300/25 dark:bg-teal-300/10 dark:text-teal-300";
const SKILL_HOVER_CLASSES = "group-hover/artifact-card:bg-teal-400/[0.11]";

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
  const open =
    configurationId === null || state.gone
      ? null
      : () => openSkill(configurationId, skill);
  const review =
    configurationId === null || !state.waiting || !state.reviewer
      ? null
      : () =>
          openSkillReview(configurationId, {
            ...skill,
            version: change.version,
          });
  const summary = <SkillCardSummary change={change} state={state} />;
  return (
    <div
      data-chat-find-unit={props.findUnitId ?? undefined}
      className={cn(
        "group/artifact-card rounded-md border text-ui-sm transition-colors",
        SKILL_CARD_CLASSES,
        SKILL_SURFACE_CLASSES,
      )}
    >
      <ArtifactCardHeaderRow
        sticky={false}
        surfaceClassName={SKILL_SURFACE_CLASSES}
        stickySurfaceClassName={SKILL_SURFACE_CLASSES}
        hoverClassName={open === null ? null : SKILL_HOVER_CLASSES}
        dragRef={() => undefined}
        dragListeners={undefined}
        draggable={false}
        isDragging={false}
      >
        {open === null ? (
          <span className="flex min-w-0 flex-1 items-center gap-2.5 text-left">
            {summary}
          </span>
        ) : (
          <button
            type="button"
            onClick={open}
            aria-label={`Open ${state.name}`}
            className="flex min-w-0 flex-1 cursor-pointer items-center gap-2.5 text-left focus-visible:ring-1 focus-visible:ring-ring focus-visible:outline-none"
          >
            {summary}
          </button>
        )}
        {review === null ? null : (
          <Button
            type="button"
            variant="outline"
            size="xs"
            className="shrink-0"
            onClick={review}
          >
            Review
          </Button>
        )}
        <ArtifactOperationBadge operation={change.operation} />
      </ArtifactCardHeaderRow>
    </div>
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

/** The card's icon, name and kind line. */
function SkillCardSummary(props: {
  readonly change: ToolCallSkillChange;
  readonly state: SkillCardState;
}): ReactNode {
  const { state } = props;
  return (
    <>
      <span
        className={cn(
          "flex size-7 shrink-0 items-center justify-center rounded-md border",
          SKILL_ICON_CLASSES,
        )}
        aria-hidden
      >
        <Sparkles className="size-3.5" />
      </span>
      <span className="flex min-w-0 flex-1 flex-col gap-0.5">
        <TooltipWrapper
          label={state.gone ? "This skill was deleted." : undefined}
          side="top"
          sideOffset={undefined}
          align={undefined}
        >
          <span
            className={cn(
              "min-w-0 flex-1 truncate text-ui-base font-semibold text-foreground/95",
              state.gone && "text-muted-foreground line-through",
            )}
          >
            {state.name}
          </span>
        </TooltipWrapper>
        <span className="truncate text-ui-xs text-muted-foreground">
          <SkillKindLine change={props.change} state={state} />
        </span>
      </span>
    </>
  );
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
