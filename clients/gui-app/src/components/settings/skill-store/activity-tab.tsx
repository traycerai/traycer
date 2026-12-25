import { useEffect, useState, type ReactElement, type ReactNode } from "react";
import type { UseQueryResult } from "@tanstack/react-query";
import { ExternalLink } from "lucide-react";
import { TruncatedTextWithTooltip } from "@/components/settings/truncated-text-with-tooltip";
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
  decidedBy,
  decidedFrom,
  decisionSaid,
  decisionWords,
  endsRemoved,
  noChangesIn,
  runWords,
  viewOf,
  viewOfDecision,
  whatHappened,
  type ActivityPeriod,
  type PullRequestHappening,
  type SkillRun,
} from "@/lib/skill-store/skill-activity";
import type {
  Author,
  SkillActivity,
  SkillDecision,
} from "@/lib/skill-store/skill-store-answers";
import {
  authorName,
  authorNameInLine,
  authorWhere,
} from "@/lib/skill-store/skill-store-words";
import type { SkillsPickEnvironment } from "@/lib/skill-store/skills-pick";
import { cn } from "@/lib/utils";
import {
  ActivityChangeDialog,
  type ViewedChange,
} from "./activity-change-dialog";
import { AuthorPicture } from "./author-picture";
import { InfoTip } from "./info-tip";
import { RowsNearScreen } from "./rows-near-screen";
import {
  DECLINED_DIFF_HEADINGS,
  HISTORY_DIFF_HEADINGS,
} from "./skill-dialog-words";
import type { ListRow } from "./skill-list-model";
import { SkillListRead } from "./skill-list-read";
import type { OpenOverList } from "./skill-open-selection";
import { TableBox, TableHeads, type TableColumns } from "./skill-table-parts";

/** A person who never looked has seen nothing: every change of someone else's is new. */
const NEVER_SEEN = Number.NEGATIVE_INFINITY;

/**
 * The Activity tab: a row for each thing that happened over the chosen period,
 * newest first: a change to a skill of the environment, whoever made it, one an
 * admin accepted or declined, and a pull request raised, changed, merged or
 * closed. A dot marks a row that is new to the person.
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
  // A Skills listing read before a removal can still hold the skill's row: a
  // skill the period left removed opens nothing.
  const removed = new Set(
    look.shown?.answer.skills.filter(endsRemoved).map((skill) => skill.skillId),
  );
  const listed = listedOpens(props.rows ?? []);
  const opensFor = (skillId: string): OpenOverList | null =>
    removed.has(skillId) ? null : (listed.get(skillId) ?? null);
  const happened =
    look.shown === null
      ? []
      : whatHappened(look.shown.answer, look.shown.newAfter);
  const rows = happened.map((each, index) => {
    const row = {
      rowIndex: FIRST_ROW_INDEX + index,
      isNew: each.isNew,
      onOpen: props.onOpen,
    };
    if ("saved" in each)
      return (
        <ChangeRow
          key={`${each.saved.skill.skillId}:${String(each.at)}`}
          {...row}
          changed={each.saved}
          opens={opensFor(each.saved.skill.skillId)}
          onView={setViewing}
        />
      );
    if ("decision" in each)
      return (
        <DecisionRow
          // A declined update can wait again and be decided on once more.
          key={`${each.decision.request}:${String(each.at)}`}
          {...row}
          decision={each.decision}
          opens={opensFor(each.decision.skillId)}
          onView={setViewing}
        />
      );
    return (
      <PullRequestRow
        key={`${each.event.url}:${each.event.kind}:${String(each.at)}`}
        {...row}
        event={each.event}
        opens={
          each.event.skillId === null ? null : opensFor(each.event.skillId)
        }
      />
    );
  });
  return (
    <div className="flex flex-col gap-3">
      <ActivityToolbar
        period={period}
        onPeriodChange={setPeriod}
        anyNew={happened.some(({ isNew }) => isNew)}
        markingAllRead={look.markingAllRead}
        onMarkAllRead={look.markAllRead}
      />
      <SkillListRead
        environmentName={name}
        failed={read.data === null || read.isError}
        onRetry={() => void read.refetch()}
      >
        {look.shown === null ? null : (
          <ActivityTable period={period} rows={rows} />
        )}
      </SkillListRead>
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

// What happened, when and View have room for the words they mostly hold, and a
// row is one line: longer words give up their lead or are cut, and the names
// share the rest. The skill's has more of it than who did it.
const COLUMNS: TableColumns = {
  grid: "@xl/skills:grid-cols-[minmax(0,1.2fr)_minmax(8.25rem,1.1fr)_minmax(0,1fr)_minmax(2.25rem,0.15fr)_minmax(4rem,0.2fr)]",
  count: 5,
};

/** The heads are the table's first row. */
const FIRST_ROW_INDEX = 2;

/** The table, or a line that nothing changed in the period. */
function ActivityTable(props: {
  readonly period: ActivityPeriod;
  readonly rows: readonly ReactElement[];
}): ReactNode {
  if (props.rows.length === 0)
    return (
      <p className="text-ui-sm text-muted-foreground">
        {noChangesIn(props.period)}
      </p>
    );
  return (
    <TableBox label="Activity" rowCount={props.rows.length + 1}>
      <div className="@max-xl/skills:sr-only">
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
      <RowsNearScreen rows={props.rows} always={-1} />
    </TableBox>
  );
}

/** One change to one skill, or several saves in a row; View shows what changed. */
function ChangeRow(props: {
  readonly rowIndex: number;
  readonly changed: SkillRun;
  readonly isNew: boolean;
  readonly opens: OpenOverList | null;
  readonly onOpen: (selection: OpenOverList) => void;
  readonly onView: (viewed: ViewedChange) => void;
}): ReactNode {
  const { skill, run } = props.changed;
  const [{ by, at }] = run;
  const view = viewOf(run);
  return (
    <ActivityRow
      rowIndex={props.rowIndex}
      isNew={props.isNew}
      name={skill.name}
      opens={props.opens}
      onOpen={props.onOpen}
      happened={<Words text={runWords(run)} />}
      who={<Who author={by} lead={null} hover={null} />}
      at={at}
    >
      {view === null ? null : (
        <ViewButton
          onPress={() =>
            props.onView({
              skill,
              said: `${runWords(run)} · ${authorName(by)}`,
              at,
              view,
              headings: HISTORY_DIFF_HEADINGS,
            })
          }
        />
      )}
    </ActivityRow>
  );
}

/** A change an admin accepted or declined; View shows what they decided on. */
function DecisionRow(props: {
  readonly rowIndex: number;
  readonly decision: SkillDecision;
  readonly isNew: boolean;
  readonly opens: OpenOverList | null;
  readonly onOpen: (selection: OpenOverList) => void;
  readonly onView: (viewed: ViewedChange) => void;
}): ReactNode {
  const { decision } = props;
  const said = decisionSaid(decision);
  const view = viewOfDecision(decision);
  return (
    <ActivityRow
      rowIndex={props.rowIndex}
      isNew={props.isNew}
      name={decision.name}
      opens={props.opens}
      onOpen={props.onOpen}
      happened={<DecisionWords decision={decision} />}
      who={<Who author={decidedBy(decision)} lead={null} hover={said} />}
      at={decision.at}
    >
      {view === null ? null : (
        <ViewButton
          onPress={() =>
            props.onView({
              skill: decision,
              said,
              at: decision.at,
              view,
              headings:
                decision.outcome === "accepted"
                  ? HISTORY_DIFF_HEADINGS
                  : DECLINED_DIFF_HEADINGS,
            })
          }
        />
      )}
    </ActivityRow>
  );
}

function ViewButton(props: { readonly onPress: () => void }): ReactNode {
  return (
    <Button type="button" variant="ghost" size="sm" onClick={props.onPress}>
      View
    </Button>
  );
}

/** One pull request raised, changed by another agent, merged or closed; View opens it on GitHub. */
function PullRequestRow(props: {
  readonly rowIndex: number;
  readonly event: PullRequestHappening;
  readonly isNew: boolean;
  readonly opens: OpenOverList | null;
  readonly onOpen: (selection: OpenOverList) => void;
}): ReactNode {
  const { event } = props;
  const openLink = useOpenLink();
  return (
    <ActivityRow
      rowIndex={props.rowIndex}
      isNew={props.isNew}
      name={event.name}
      opens={props.opens}
      onOpen={props.onOpen}
      happened={
        <GivingWay
          lead="Pull request"
          text={`#${String(event.number)} ${event.kind}`}
        />
      }
      who={
        <Who
          author={event.by}
          // Whoever proposed it also raised it. Who merged or closed it is not
          // known, and the name alone would say that they did, or that who changed
          // it had raised it.
          lead={{ words: "Proposed by", stays: event.kind !== "raised" }}
          hover={null}
        />
      }
      at={event.at}
    >
      <Button
        type="button"
        variant="ghost"
        size="sm"
        aria-label={`View pull request #${String(event.number)}`}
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
  readonly rowIndex: number;
  readonly isNew: boolean;
  readonly name: string;
  readonly opens: OpenOverList | null;
  readonly onOpen: (selection: OpenOverList) => void;
  readonly happened: ReactNode;
  readonly who: ReactNode;
  readonly at: number;
  readonly children: ReactNode;
}): ReactNode {
  const { opens } = props;
  return (
    <div
      role="row"
      aria-rowindex={props.rowIndex}
      className={cn(
        "grid grid-cols-[minmax(0,1fr)_auto] items-center gap-x-4 gap-y-0.5 border-t border-border/60 px-3 py-1.5 text-ui-sm",
        // Narrow, only a screen reader has the heads, so the first row draws no line under the box's own.
        props.rowIndex === FIRST_ROW_INDEX && "@max-xl/skills:border-t-0",
        COLUMNS.grid,
      )}
    >
      <div role="cell" className="flex min-w-0 items-center gap-1.5">
        {/* Every row keeps the dot's slot, so names line up new or not. */}
        <span className="flex w-1.5 shrink-0">
          {props.isNew ? <NewDot words="New since you last looked" /> : null}
        </span>
        <TooltipWrapper
          label={props.name}
          side="top"
          sideOffset={undefined}
          align="start"
        >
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
        </TooltipWrapper>
      </div>
      <div
        role="cell"
        className="min-w-0 @max-xl/skills:col-span-full @max-xl/skills:row-start-2 @max-xl/skills:ps-3"
      >
        {props.happened}
      </div>
      <div
        role="cell"
        className="flex min-w-0 text-muted-foreground @max-xl/skills:row-start-3 @max-xl/skills:ps-3"
      >
        {props.who}
      </div>
      <div
        role="cell"
        className="whitespace-nowrap text-muted-foreground tabular-nums @max-xl/skills:row-start-3 @max-xl/skills:justify-self-end"
      >
        <Age at={props.at} />
      </div>
      <div
        role="cell"
        // As high as its View, so that a row without one is as high as the others.
        className="flex min-h-7 justify-end @max-xl/skills:col-start-2 @max-xl/skills:row-start-1"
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
 * mark as new since they last looked.
 */
export function ActivityTabDot(props: {
  readonly environmentId: string;
  readonly activityOpen: boolean;
}): ReactNode {
  const sinceSeen = useSkillActivityQuery(props.environmentId, SINCE_SEEN);
  if (props.activityOpen || !sinceSeen.data) return null;
  if (!whatHappened(sinceSeen.data, NEVER_SEEN).some(({ isNew }) => isNew))
    return null;
  return <NewDot words="New changes since you last looked" />;
}

/** What happened, whole on hover where it is cut. */
function Words(props: { readonly text: string }): ReactNode {
  return (
    <TruncatedTextWithTooltip
      text={props.text}
      className="block wrap-anywhere @xl/skills:truncate"
    />
  );
}

/**
 * What was decided, then whose change it was, whole on hover. The second is cut
 * first, and with no room for a few letters it wraps out of sight.
 */
function DecisionWords(props: { readonly decision: SkillDecision }): ReactNode {
  const { decision } = props;
  const words = decisionWords(decision);
  const from = decidedFrom(decision);
  if (from === null) return <Words text={words} />;
  return (
    <TooltipWrapper
      label={decisionSaid(decision)}
      side="top"
      sideOffset={undefined}
      align="start"
    >
      <span className="flex h-lh min-w-0 flex-wrap gap-x-1 overflow-hidden">
        <span className="shrink-0">{words} </span>
        <span className="min-w-0 grow basis-14 truncate text-muted-foreground">
          {from}
        </span>
      </span>
    </TooltipWrapper>
  );
}

/**
 * Words after a lead, on one line. When both do not fit beside each other, the
 * words wrap under the lead and only their line shows; words too long for that
 * line are cut.
 */
function GivingWay(props: {
  readonly lead: string | null;
  readonly text: string;
}): ReactNode {
  return (
    <span className="flex h-lh min-w-0 flex-wrap content-end gap-x-1 overflow-hidden">
      {props.lead === null ? null : <span>{props.lead} </span>}
      <span className="max-w-full truncate">{props.text}</span>
    </span>
  );
}

/**
 * Who did it on one line. On hover it says `hover`, or for null the whole name
 * and where they did it.
 */
function Who(props: {
  readonly author: Author;
  /**
   * Words before the name, null for none. Where there is no room for both, the
   * name is cut when they stay, and else they give way to it.
   */
  readonly lead: { readonly words: string; readonly stays: boolean } | null;
  readonly hover: string | null;
}): ReactNode {
  const { author, lead } = props;
  const name = lead === null ? authorName(author) : authorNameInLine(author);
  const where = authorWhere(author);
  const whole = lead === null ? name : `${lead.words} ${name}`;
  return (
    <TooltipWrapper
      label={props.hover ?? (where === null ? whole : `${whole}. ${where}`)}
      side="top"
      sideOffset={undefined}
      align="start"
    >
      <span className="flex min-w-0 items-center gap-1.5">
        <AuthorPicture author={author} />
        {lead?.stays === true ? (
          <span className="min-w-0 truncate">{whole}</span>
        ) : (
          <GivingWay lead={lead?.words ?? null} text={name} />
        )}
      </span>
    </TooltipWrapper>
  );
}

/** Apart from its row, so that each minute draws only the ages again. */
function Age(props: { readonly at: number }): ReactNode {
  return useCompactRelativeTime(props.at);
}
