import { useEffect, useState, type ReactNode } from "react";
import type { UseQueryResult } from "@tanstack/react-query";
import { ExternalLink } from "lucide-react";
import { skillsReadFailed } from "@/components/settings/environment/mcp-skills-copy";
import { TeamReadFailed } from "@/components/settings/environment/team-read-failed";
import { MutedAgentSpinner } from "@/components/ui/agent-spinning-dots";
import { Button } from "@/components/ui/button";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { TooltipWrapper } from "@/components/ui/tooltip-wrapper";
import { useSkillSeenMutation } from "@/hooks/skill-store/use-skill-seen-mutation";
import {
  useSkillActivityQuery,
  type SkillActivityAnswer,
} from "@/hooks/skill-store/use-skill-store-reads";
import { useOpenLink } from "@/lib/links/open-link";
import { useCompactRelativeTime } from "@/lib/relative-time";
import {
  ACTIVITY_PERIODS,
  OPENING_PERIOD,
  SINCE_SEEN,
  changeWords,
  endsRemoved,
  isNewChange,
  noChangesIn,
  viewOf,
  type ActivityPeriod,
} from "@/lib/skill-store/skill-activity";
import type {
  ActivitySkill,
  Author,
  PullRequestEvent,
  SkillActivity,
} from "@/lib/skill-store/skill-store-answers";
import { authorName, authorWhere } from "@/lib/skill-store/skill-store-words";
import type { SkillsPickEnvironment } from "@/lib/skill-store/skills-pick";
import { cn } from "@/lib/utils";
import {
  ActivityChangeDialog,
  type SkillChange,
  type ViewedChange,
} from "./activity-change-dialog";
import { AuthorPicture } from "./author-picture";
import { InfoTip } from "./info-tip";
import type { ListRow } from "./skill-list-model";
import type { OpenOverList } from "./skill-open-selection";
import { TableBox, TableHeads, type TableColumns } from "./skill-table-parts";

/** A person who never looked has seen nothing: every change of someone else's is new. */
const NEVER_SEEN = Number.NEGATIVE_INFINITY;

/**
 * The Activity tab: a row for each thing that happened over the chosen period,
 * newest first: a change to a skill of the environment, whoever made it, and a
 * pull request raised, merged or closed. A dot marks a row that is new to the
 * person.
 */
export function ActivityTab(props: {
  readonly environment: SkillsPickEnvironment;
  /** The list's rows, for what a skill's name opens; undefined until read. */
  readonly rows: readonly ListRow[] | undefined;
  readonly onOpen: (selection: OpenOverList) => void;
}): ReactNode {
  const { environmentId, name } = props.environment;
  const [period, setPeriod] = useState<ActivityPeriod>(OPENING_PERIOD);
  const read = useSkillActivityQuery(environmentId, {
    kind: "hours",
    hours: period.hours,
  });
  const look = useActivityLook(environmentId, read);
  const [viewing, setViewing] = useState<ViewedChange | null>(null);
  const skills = (look.shown?.answer.skills ?? []).filter(appliesHere);
  // A Skills listing read before a removal can still hold the skill's row: a
  // skill the period left removed opens nothing.
  const removed = new Set(
    skills.filter(endsRemoved).map((skill) => skill.skillId),
  );
  const listed = listedOpens(props.rows ?? []);
  const opensFor = (skillId: string): OpenOverList | null =>
    removed.has(skillId) ? null : (listed.get(skillId) ?? null);
  const newAfter = look.shown?.newAfter ?? NEVER_SEEN;
  const changeRows = skills.flatMap((skill) =>
    skill.changes.map((change) => {
      const isNew = isNewChange(change, newAfter);
      return {
        at: change.at,
        isNew,
        row: (
          <ChangeRow
            key={`${skill.skillId}:${String(change.at)}`}
            changed={{ skill, change }}
            isNew={isNew}
            opens={opensFor(skill.skillId)}
            onOpen={props.onOpen}
            onView={setViewing}
          />
        ),
      };
    }),
  );
  const pullRequestRows = (look.shown?.answer.pullRequests ?? []).map(
    (event) => {
      const isNew = event.at > newAfter;
      return {
        at: event.at,
        isNew,
        row: (
          <PullRequestRow
            key={`${event.url}:${event.kind}`}
            event={event}
            isNew={isNew}
            opens={event.skillId === null ? null : opensFor(event.skillId)}
            onOpen={props.onOpen}
          />
        ),
      };
    },
  );
  const rows = [...changeRows, ...pullRequestRows].sort((a, b) => b.at - a.at);
  return (
    <div className="flex flex-col gap-3">
      <ActivityToolbar
        period={period}
        onPeriodChange={setPeriod}
        anyNew={rows.some(({ isNew }) => isNew)}
        markingAllRead={look.markingAllRead}
        onMarkAllRead={look.markAllRead}
      />
      <ActivityBody
        environmentName={name}
        period={period}
        failed={read.data === null || (look.shown === null && read.isError)}
        reading={look.shown === null}
        onRetry={() => void read.refetch()}
      >
        {rows.map(({ row }) => row)}
      </ActivityBody>
      {viewing === null ? null : (
        <ActivityChangeDialog
          environmentId={environmentId}
          viewed={viewing}
          opens={opensFor(viewing.skill.skillId)}
          onOpen={props.onOpen}
          onClose={() => setViewing(null)}
        />
      )}
    </div>
  );
}

/** The answer on screen, and the moment after which a change is new to the person. */
interface ShownActivity {
  readonly answer: SkillActivity;
  readonly newAfter: number;
}

/**
 * What the person is looking at: null until an answer read after the tab
 * opened has decided what is new for this visit. One kept from an earlier
 * visit predates the seen moment that visit moved, and would mark again what
 * was already shown. Whatever answer is on screen has been looked at, so the
 * seen moment follows it, and leaving the tab leaves nothing more to mark.
 * Mark all read clears the dots once the store holds the move, so a press
 * that fails leaves them.
 */
function useActivityLook(
  environmentId: string,
  read: UseQueryResult<SkillActivityAnswer>,
): {
  readonly shown: ShownActivity | null;
  readonly markingAllRead: boolean;
  readonly markAllRead: () => void;
} {
  const [newAfter, setNewAfter] = useState<number | undefined>(undefined);
  if (
    newAfter === undefined &&
    read.isFetchedAfterMount &&
    read.isSuccess &&
    read.data !== null
  )
    setNewAfter(read.data.seenUpTo ?? NEVER_SEEN);
  const shown =
    newAfter === undefined || read.data === undefined || read.data === null
      ? null
      : { answer: read.data, newAfter };
  const { mutate: markSeen } = useSkillSeenMutation("activity");
  // The press has its own move, so only it shows as pending.
  const markAll = useSkillSeenMutation("activity");
  const readAt = shown?.answer.readAt ?? null;
  useEffect(() => {
    if (readAt !== null) markSeen({ environmentId, upTo: readAt });
  }, [environmentId, markSeen, readAt]);
  return {
    shown,
    markingAllRead: markAll.isPending,
    markAllRead: () => {
      if (shown === null) return;
      const upTo = shown.answer.readAt;
      markAll.mutate(
        { environmentId, upTo },
        { onSuccess: () => setNewAfter(upTo) },
      );
    },
  };
}

/** What each skill's name opens: its row on the Skills tab. */
function listedOpens(
  rows: readonly ListRow[],
): ReadonlyMap<string, OpenOverList> {
  return new Map(
    rows.flatMap((row) =>
      row.skill === null ? [] : [[row.skill.skillId, row.opens] as const],
    ),
  );
}

/** A skill reaches an agent of the environment, or did before it was removed. */
function appliesHere(skill: ActivitySkill): boolean {
  return skill.places.length > 0;
}

function ActivityToolbar(props: {
  readonly period: ActivityPeriod;
  readonly onPeriodChange: (period: ActivityPeriod) => void;
  readonly anyNew: boolean;
  readonly markingAllRead: boolean;
  readonly onMarkAllRead: () => void;
}): ReactNode {
  return (
    <div className="flex min-w-0 flex-wrap items-center gap-2">
      <Select
        value={String(props.period.hours)}
        onValueChange={(value) => {
          const chosen = ACTIVITY_PERIODS.find(
            (entry) => String(entry.hours) === value,
          );
          if (chosen !== undefined) props.onPeriodChange(chosen);
        }}
      >
        <SelectTrigger aria-label="Period" size="sm">
          <SelectValue />
        </SelectTrigger>
        <SelectContent>
          {ACTIVITY_PERIODS.map((entry) => (
            <SelectItem key={entry.hours} value={String(entry.hours)}>
              {entry.label}
            </SelectItem>
          ))}
        </SelectContent>
      </Select>
      <InfoTip
        label="A dot marks what is new since you last looked."
        mark="info"
        side="top"
      />
      <Button
        type="button"
        variant="ghost"
        size="sm"
        className="ms-auto"
        disabled={!props.anyNew || props.markingAllRead}
        onClick={props.onMarkAllRead}
      >
        {props.markingAllRead ? <MutedAgentSpinner /> : null}
        Mark all read
      </Button>
    </div>
  );
}

const COLUMNS: TableColumns = {
  grid: "@xl/skills:grid-cols-[minmax(0,1.15fr)_minmax(0,1fr)_minmax(0,1.2fr)_minmax(3.5rem,0.3fr)_minmax(4.5rem,0.4fr)]",
  count: 5,
};

/** The table, or why there is none: a failed read, one still on its way, or nothing changed in the period. */
function ActivityBody(props: {
  readonly environmentName: string;
  readonly period: ActivityPeriod;
  readonly failed: boolean;
  readonly reading: boolean;
  readonly onRetry: () => void;
  readonly children: readonly ReactNode[];
}): ReactNode {
  if (props.failed)
    return (
      <TeamReadFailed
        message={skillsReadFailed(props.environmentName)}
        onRetry={props.onRetry}
      />
    );
  if (props.reading)
    return (
      <p role="status" className="flex items-center">
        <MutedAgentSpinner />
      </p>
    );
  if (props.children.length === 0)
    return (
      <p className="text-ui-sm text-muted-foreground">
        {noChangesIn(props.period)}
      </p>
    );
  return (
    <TableBox label="Activity" rowCount={1 + props.children.length}>
      <div className="@max-xl/skills:hidden">
        <TableHeads columns={COLUMNS}>
          <span role="columnheader" className="ps-3">
            Skill
          </span>
          <span role="columnheader">What happened</span>
          <span role="columnheader">Who</span>
          <span role="columnheader">When</span>
          <span role="columnheader">
            <span className="sr-only">Actions</span>
          </span>
        </TableHeads>
      </div>
      {props.children}
    </TableBox>
  );
}

/** One change to one skill; View shows what it changed. */
function ChangeRow(props: {
  readonly changed: SkillChange;
  readonly isNew: boolean;
  readonly opens: OpenOverList | null;
  readonly onOpen: (selection: OpenOverList) => void;
  readonly onView: (viewed: ViewedChange) => void;
}): ReactNode {
  const { skill, change } = props.changed;
  const view = viewOf(change);
  return (
    <ActivityRow
      isNew={props.isNew}
      name={skill.name}
      opens={props.opens}
      onOpen={props.onOpen}
      happened={changeWords(change)}
      author={change.by}
      who={authorName(change.by)}
      at={change.at}
    >
      {view === null ? null : (
        <Button
          type="button"
          variant="ghost"
          size="sm"
          onClick={() => props.onView({ skill, change, view })}
        >
          View
        </Button>
      )}
    </ActivityRow>
  );
}

/** One pull request raised, merged or closed; View opens it on GitHub. */
function PullRequestRow(props: {
  readonly event: PullRequestEvent;
  readonly isNew: boolean;
  readonly opens: OpenOverList | null;
  readonly onOpen: (selection: OpenOverList) => void;
}): ReactNode {
  const { event } = props;
  const openLink = useOpenLink();
  return (
    <ActivityRow
      isNew={props.isNew}
      name={event.name}
      opens={props.opens}
      onOpen={props.onOpen}
      happened={`Pull request #${String(event.number)} ${event.kind}`}
      author={event.by}
      who={`Proposed by ${authorName(event.by)}`}
      at={event.at}
    >
      <Button
        type="button"
        variant="ghost"
        size="sm"
        aria-label={`Open pull request #${String(event.number)}`}
        onClick={(press) => void openLink(event.url, "github", press)}
      >
        View
        <ExternalLink data-icon="inline-end" aria-hidden />
      </Button>
    </ActivityRow>
  );
}

/**
 * One row of the table: the dot when it is new, the skill's name, which opens
 * the skill while the Skills tab lists it, what happened, who did it and when,
 * and its View. Narrow, it stacks: the name beside View, what happened, then
 * who and when.
 */
function ActivityRow(props: {
  readonly isNew: boolean;
  readonly name: string;
  readonly opens: OpenOverList | null;
  readonly onOpen: (selection: OpenOverList) => void;
  readonly happened: string;
  readonly author: Author;
  readonly who: string;
  readonly at: number;
  readonly children: ReactNode;
}): ReactNode {
  const { opens } = props;
  const age = useCompactRelativeTime(props.at);
  const where = authorWhere(props.author);
  return (
    <div
      role="row"
      className={cn(
        // Narrow, the heads are hidden, so the first row draws no line under the box's own.
        "grid grid-cols-[minmax(0,1fr)_auto] items-center gap-x-4 gap-y-0.5 border-t border-border/60 px-3 py-1.5 text-ui-sm @max-xl/skills:nth-2:border-t-0",
        COLUMNS.grid,
      )}
    >
      <div role="cell" className="flex min-w-0 items-center gap-1.5">
        {/* Every row keeps the dot's slot, so names line up new or not. */}
        <span className="flex w-1.5 shrink-0">
          {props.isNew ? <NewDot words="New since you last looked" /> : null}
        </span>
        {opens === null ? (
          <span className="min-w-0 truncate font-medium">{props.name}</span>
        ) : (
          <Button
            type="button"
            variant="plain-link"
            size="inline"
            className="max-w-full min-w-0 shrink"
            onClick={() => props.onOpen(opens)}
          >
            <span className="truncate">{props.name}</span>
          </Button>
        )}
      </div>
      <div
        role="cell"
        className="min-w-0 wrap-anywhere @max-xl/skills:col-span-full @max-xl/skills:row-start-2 @max-xl/skills:ps-3"
      >
        {props.happened}
      </div>
      <div
        role="cell"
        className="flex min-w-0 text-muted-foreground @max-xl/skills:row-start-3 @max-xl/skills:ps-3"
      >
        <TooltipWrapper
          label={where === null ? props.who : `${props.who}. ${where}`}
          side="top"
          sideOffset={undefined}
          align="start"
        >
          <span className="flex min-w-0 items-center gap-1.5">
            <AuthorPicture author={props.author} />
            <span className="truncate">{props.who}</span>
          </span>
        </TooltipWrapper>
      </div>
      <div
        role="cell"
        className="whitespace-nowrap text-muted-foreground tabular-nums @max-xl/skills:row-start-3 @max-xl/skills:justify-self-end"
      >
        {age}
      </div>
      <div
        role="cell"
        className="flex justify-end @max-xl/skills:col-start-2 @max-xl/skills:row-start-1"
      >
        {props.children}
      </div>
    </div>
  );
}

function NewDot(props: { readonly words: string }): ReactNode {
  return (
    <span className="flex shrink-0">
      <span aria-hidden className="size-1.5 rounded-full bg-info" />
      <span className="sr-only">{props.words}</span>
    </span>
  );
}

/**
 * The Activity label's dot, while another tab is open: something the tab would
 * mark as new. A change someone else made to a skill of the environment, or a
 * pull request something happened to, after the person last looked.
 */
export function ActivityTabDot(props: {
  readonly environmentId: string;
  readonly activityOpen: boolean;
}): ReactNode {
  const sinceSeen = useSkillActivityQuery(props.environmentId, SINCE_SEEN);
  if (props.activityOpen || !sinceSeen.data) return null;
  const { skills, pullRequests } = sinceSeen.data;
  const anyNew =
    pullRequests.length > 0 ||
    skills.some(
      (skill) =>
        appliesHere(skill) && skill.changes.some((change) => !change.mine),
    );
  if (!anyNew) return null;
  return <NewDot words="New changes since you last looked" />;
}
