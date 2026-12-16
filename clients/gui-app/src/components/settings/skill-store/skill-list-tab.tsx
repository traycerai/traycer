import { useMemo, type ReactNode } from "react";
import type { UseQueryResult } from "@tanstack/react-query";
import { Lock, Search } from "lucide-react";
import { useConfigurationIsPersonal } from "@/components/settings/environment/configuration-source";
import { skillsReadFailed } from "@/components/settings/environment/mcp-skills-copy";
import { useConfigurationName } from "@/components/settings/environment/team-pick-label";
import { TeamReadFailed } from "@/components/settings/environment/team-read-failed";
import { UnreadCountBadge } from "@/components/notifications/unread-count-badge";
import { MutedAgentSpinner } from "@/components/ui/agent-spinning-dots";
import { Button } from "@/components/ui/button";
import {
  InputGroup,
  InputGroupAddon,
  InputGroupInput,
} from "@/components/ui/input-group";
import { TooltipWrapper } from "@/components/ui/tooltip-wrapper";
import { useCompactRelativeTime } from "@/lib/relative-time";
import {
  skillName,
  type ListedSkill,
  type SkillList,
  type SkillWithCopy,
  type WaitingChange,
} from "@/lib/skill-store/skill-store-answers";
import {
  FROZEN_LOCK_TOOLTIP,
  WAITING_FOR_AN_ADMIN,
  authorName,
} from "@/lib/skill-store/skill-store-words";
import { cn } from "@/lib/utils";
import type { OpenOverList } from "./skill-open-selection";
import { InfoTip } from "./info-tip";
import {
  LEVEL_FILTERS,
  levelCounts,
  levelFilterLabel,
  rowsShown,
  skillRows,
  waitingLines,
  type LevelFilter,
  type ShownRow,
  type SkillRow,
  type WaitingLine,
} from "./skill-list-model";
import { SkillPlaceChip } from "./skill-place-chip";
import { SkillWaitingDot } from "./skill-waiting-dot";

/**
 * The Skills tab shows the store's skills that apply in this environment.
 * A transport failure keeps the last list visible and offers Retry beside it.
 */
export function SkillListTab(props: {
  readonly list: UseQueryResult<SkillList | null>;
  readonly filter: LevelFilter;
  readonly search: string;
  readonly onFilter: (filter: LevelFilter) => void;
  readonly onSearch: (search: string) => void;
  readonly onOpenSkill: (skill: ListedSkill, version: string) => void;
  readonly onOpen: (selection: OpenOverList) => void;
}): ReactNode {
  const { list } = props;
  const name = useConfigurationName();
  const readFailure =
    list.data === null || list.isError ? (
      <TeamReadFailed
        message={skillsReadFailed(name)}
        onRetry={() => void list.refetch()}
      />
    ) : null;
  if (list.data !== undefined && list.data !== null)
    return (
      <SkillList
        skills={list.data.skills}
        readFailure={readFailure}
        filter={props.filter}
        search={props.search}
        onFilter={props.onFilter}
        onSearch={props.onSearch}
        onOpenSkill={props.onOpenSkill}
        onOpen={props.onOpen}
      />
    );
  if (readFailure !== null) return readFailure;
  return (
    <p role="status" className="flex items-center">
      <MutedAgentSpinner />
    </p>
  );
}

function SkillList(props: {
  readonly skills: readonly ListedSkill[];
  readonly readFailure: ReactNode;
  readonly filter: LevelFilter;
  readonly search: string;
  readonly onFilter: (filter: LevelFilter) => void;
  readonly onSearch: (search: string) => void;
  readonly onOpenSkill: (skill: ListedSkill, version: string) => void;
  readonly onOpen: (selection: OpenOverList) => void;
}): ReactNode {
  const personal = useConfigurationIsPersonal();
  const rows = useMemo(
    () => skillRows(props.skills, personal),
    [props.skills, personal],
  );
  const shown = useMemo(
    () => rowsShown(rows, props.filter, props.search),
    [rows, props.filter, props.search],
  );
  return (
    <div className="flex flex-col gap-4">
      {props.readFailure}
      <NeedsApproval
        skills={props.skills}
        personal={personal}
        onOpenSkill={props.onOpenSkill}
        onOpenReview={(skillId, version) =>
          props.onOpen({ kind: "review", skillId, version })
        }
      />
      <div className="flex flex-wrap items-center gap-2">
        <SkillSearch value={props.search} onChange={props.onSearch} />
        <LevelPills
          filter={props.filter}
          counts={levelCounts(rows)}
          personal={personal}
          onChange={props.onFilter}
        />
      </div>
      <div
        aria-label="Skills"
        className="@container/skills flex flex-col overflow-hidden rounded-lg border border-border/60"
      >
        <SkillRows
          rows={rows}
          shown={shown}
          skills={props.skills}
          onOpen={(skillId) => props.onOpen({ kind: "skill", skillId })}
        />
      </div>
    </div>
  );
}

export function SkillSearch(props: {
  readonly value: string;
  readonly onChange: (value: string) => void;
}): ReactNode {
  return (
    <InputGroup className="h-8 w-full sm:max-w-60">
      <InputGroupAddon align="inline-start">
        <Search className="size-3.5" aria-hidden />
      </InputGroupAddon>
      <InputGroupInput
        type="search"
        value={props.value}
        onChange={(event) => props.onChange(event.target.value)}
        placeholder="Search skills"
        aria-label="Search skills"
        autoComplete="off"
        spellCheck={false}
      />
    </InputGroup>
  );
}

function LevelPills(props: {
  readonly filter: LevelFilter;
  readonly counts: Readonly<Record<LevelFilter, number>>;
  readonly personal: boolean;
  readonly onChange: (filter: LevelFilter) => void;
}): ReactNode {
  return (
    <div className="flex flex-wrap items-center gap-2">
      {LEVEL_FILTERS.map((filter) => (
        <Button
          key={filter}
          type="button"
          variant="muted-outline"
          size="pill"
          aria-pressed={props.filter === filter}
          onClick={() => props.onChange(filter)}
        >
          <span className="text-foreground">
            {levelFilterLabel(filter, props.personal)}
          </span>
          <span className="tabular-nums">{props.counts[filter]}</span>
        </Button>
      ))}
    </div>
  );
}

/**
 * The strip of changes waiting on the environment's skills, shown only while
 * one waits. Its reviewer reviews a change; anyone else may view it.
 */
export function NeedsApproval(props: {
  readonly skills: readonly ListedSkill[];
  readonly personal: boolean;
  readonly onOpenSkill: (skill: ListedSkill, version: string) => void;
  readonly onOpenReview: (skillId: string, version: string) => void;
}): ReactNode {
  const lines = waitingLines(props.skills);
  if (lines.length === 0) return null;
  const decides = whoDecides(lines, props.personal);
  return (
    <section
      aria-label="Needs approval"
      className="flex min-w-0 flex-col rounded-lg border border-border/60 bg-foreground/3 pb-1"
    >
      <div className="flex items-center gap-2 px-3 pt-2 pb-1 text-ui-sm font-medium">
        Needs approval
        <UnreadCountBadge
          count={lines.length}
          size="sm"
          testId="skills-needs-approval-count"
          corner={null}
          noun="waiting"
        />
        {decides === null ? null : (
          <InfoTip label={decides} mark="info" side="top" />
        )}
      </div>
      {lines.map((line) => (
        <WaitingLineRow
          key={`${line.skill.skillId}:${line.change.version}`}
          skill={line.skill}
          change={line.change}
          onOpenSkill={() => props.onOpenSkill(line.skill, line.change.version)}
          onOpenReview={() =>
            props.onOpenReview(line.skill.skillId, line.change.version)
          }
        />
      ))}
    </section>
  );
}

/** The strip's mark, in a team's environment only: in a person's own each line already says who decides. */
function whoDecides(
  lines: readonly WaitingLine[],
  personal: boolean,
): string | null {
  if (personal) return null;
  return lines.some((line) => line.skill.reviewer)
    ? "Any admin can decide."
    : "An admin decides.";
}

function WaitingLineRow(props: {
  readonly skill: ListedSkill;
  readonly change: WaitingChange;
  readonly onOpenSkill: () => void;
  readonly onOpenReview: () => void;
}): ReactNode {
  const age = useCompactRelativeTime(props.change.at);
  const name = skillName(props.skill);
  return (
    <div className="flex min-w-0 flex-wrap items-center gap-x-3 gap-y-1 px-3 py-1.5">
      <span className="flex min-w-0 max-w-full flex-1 flex-wrap items-baseline gap-x-1.5 gap-y-0.5">
        {/* A new skill that only waits has no skill to open, only its change. */}
        {props.skill.inUse === null && props.skill.builtIn === null ? (
          <span className="max-w-full min-w-0 truncate font-medium">
            {name}
          </span>
        ) : (
          <Button
            type="button"
            variant="plain-link"
            size="inline"
            className="max-w-full min-w-0"
            onClick={props.onOpenSkill}
          >
            <span className="truncate">{name}</span>
          </Button>
        )}
        {/* Not truncated: a long name takes the line and this drops under it,
            instead of shrinking to nothing beside a name that will not shrink. */}
        <span className="max-w-full text-muted-foreground wrap-anywhere">
          {authorName(props.change.by)} · {age}
        </span>
      </span>
      {props.skill.reviewer ? (
        <Button
          type="button"
          size="sm"
          className="shrink-0"
          onClick={props.onOpenReview}
        >
          Review
        </Button>
      ) : (
        <span className="flex max-w-full min-w-0 flex-wrap items-center gap-x-2 gap-y-1">
          {/* Bounded by the pane. The words wrap, and View stays a whole
              control instead of running past a 146px edge. */}
          <span className="min-w-0 text-ui-xs text-muted-foreground wrap-anywhere">
            {WAITING_FOR_AN_ADMIN}
          </span>
          <Button
            type="button"
            variant="ghost"
            size="sm"
            className="shrink-0"
            onClick={props.onOpenReview}
          >
            View
          </Button>
        </span>
      )}
    </div>
  );
}

/** The rows the filter and the search leave, under their bot's or task's name where grouped, or why there are none. */
function SkillRows(props: {
  readonly rows: readonly SkillRow[];
  readonly shown: readonly ShownRow[];
  readonly skills: readonly ListedSkill[];
  readonly onOpen: (skillId: string) => void;
}): ReactNode {
  const { shown } = props;
  if (props.rows.length === 0)
    return (
      <p className="px-3 py-4 text-ui-sm text-muted-foreground">
        No skills yet.
      </p>
    );
  if (shown.length === 0)
    return (
      <p className="px-3 py-4 text-ui-sm text-muted-foreground">
        No skills match.
      </p>
    );
  return shown.map(({ row, group }, index) => {
    const usedInsteadId = row.skill.inUse.usedInstead;
    return (
      <SkillListEntry
        key={`${group?.key ?? ""}:${row.skill.skillId}`}
        row={row}
        heading={
          group !== null &&
          (index === 0 || shown[index - 1].group?.key !== group.key)
            ? group.name
            : null
        }
        usedInstead={
          usedInsteadId === null
            ? null
            : (props.skills.find((skill) => skill.skillId === usedInsteadId) ??
              null)
        }
        onOpen={() => props.onOpen(row.skill.skillId)}
      />
    );
  });
}

/** A row opens its skill wherever it is pressed; it holds no other control. */
function SkillListEntry(props: {
  readonly row: SkillRow;
  /** The bot's or task's name above its first row, under a filter that groups. */
  readonly heading: string | null;
  /** The skill used instead, when this one wins for no agent it reaches. */
  readonly usedInstead: ListedSkill | null;
  readonly onOpen: () => void;
}): ReactNode {
  const { skill } = props.row;
  const notInUse =
    skill.inUse.usedInstead === null
      ? null
      : usedInsteadLine(skill, props.usedInstead);
  return (
    <>
      {props.heading === null ? null : (
        <div className="border-t border-border/60 px-3 pt-2.5 pb-1 text-ui-xs font-semibold text-muted-foreground first:border-t-0">
          {props.heading}
        </div>
      )}
      {/* Wide, the name's column is as wide on every row, so the descriptions
          start together. Under 28rem the name keeps the row's width beside
          the age, and the description and the place each take a line of
          their own. A place column beside the name was wide enough to leave
          the name nothing in a 146px pane. */}
      <button
        type="button"
        onClick={props.onOpen}
        className="grid w-full grid-cols-[minmax(0,1fr)_auto] items-center gap-x-4 gap-y-0.5 border-t border-border/60 px-3 py-1.5 text-left text-ui-sm outline-none first:border-t-0 hover:bg-foreground/5 focus-visible:bg-foreground/5 focus-visible:ring-2 focus-visible:ring-ring/50 focus-visible:ring-inset @min-[28rem]/skills:h-10 @min-[28rem]/skills:grid-cols-[min(12rem,35%)_minmax(0,1fr)_minmax(4.5rem,30%)_auto] @min-[28rem]/skills:py-0"
      >
        <span className="col-start-1 row-start-1 flex min-w-0 items-center gap-1.5 font-medium">
          <span
            className={cn(
              "truncate",
              notInUse !== null && "text-muted-foreground",
            )}
          >
            {skill.inUse.name}
          </span>
          {skill.waiting.length > 0 ? <SkillWaitingDot /> : null}
          {skill.frozen ? (
            <TooltipWrapper
              label={FROZEN_LOCK_TOOLTIP}
              side="top"
              sideOffset={undefined}
              align="center"
            >
              <Lock
                role="img"
                aria-label="Frozen"
                className="size-3 shrink-0 text-muted-foreground"
              />
            </TooltipWrapper>
          ) : null}
        </span>
        <span className="col-span-2 col-start-1 row-start-2 min-w-0 truncate text-muted-foreground @min-[28rem]/skills:col-span-1 @min-[28rem]/skills:col-start-2 @min-[28rem]/skills:row-start-1">
          {props.row.descriptionLine}
        </span>
        <span className="col-span-2 col-start-1 row-start-3 flex min-w-0 items-center justify-end gap-2 overflow-hidden @min-[28rem]/skills:col-span-1 @min-[28rem]/skills:col-start-3 @min-[28rem]/skills:row-start-1">
          {notInUse === null ? null : (
            <TooltipWrapper
              label={notInUse}
              side="top"
              sideOffset={undefined}
              align="end"
            >
              <span className="shrink-0 text-ui-xs text-muted-foreground">
                Not in use
                <span className="sr-only"> {notInUse}</span>
              </span>
            </TooltipWrapper>
          )}
          <SkillPlaceChip
            places={skill.inUse.places}
            owner={skill.owner}
            control="row"
          />
        </span>
        <SkillAge changedAt={skill.inUse.changedAt} />
      </button>
    </>
  );
}

/** A leaf, so the minute clock repaints the age and not the row around it. */
function SkillAge(props: { readonly changedAt: number }): ReactNode {
  const age = useCompactRelativeTime(props.changedAt);
  return (
    <span className="col-start-2 row-start-1 text-right text-ui-xs text-muted-foreground tabular-nums @min-[28rem]/skills:col-start-4">
      {age}
    </span>
  );
}

/** What the "Not in use" mark says is used instead. */
function usedInsteadLine(
  skill: SkillWithCopy,
  usedInstead: ListedSkill | null,
): string {
  if (
    usedInstead === null ||
    usedInstead.owner.name === null ||
    (usedInstead.owner.kind === skill.owner.kind &&
      usedInstead.owner.name === skill.owner.name)
  )
    return "Another skill with this name is used instead.";
  return `${usedInstead.owner.name}'s ${skillName(usedInstead)} is used instead.`;
}
