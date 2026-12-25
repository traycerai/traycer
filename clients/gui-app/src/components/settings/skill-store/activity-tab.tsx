import { useEffect, useState, type MouseEvent, type ReactNode } from "react";
import type { UseQueryResult } from "@tanstack/react-query";
import { ExternalLink } from "lucide-react";
import { TruncatedTextWithTooltip } from "@/components/settings/truncated-text-with-tooltip";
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
  type Happened,
  type PullRequestHappening,
  type SkillRun,
} from "@/lib/skill-store/skill-activity";
import type {
  ActivitySkill,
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
import {
  ActivityChangeDialog,
  type ViewedChange,
} from "./activity-change-dialog";
import { AuthorPicture } from "./author-picture";
import { RowsNearScreen } from "./rows-near-screen";
import {
  DECLINED_DIFF_HEADINGS,
  HISTORY_DIFF_HEADINGS,
} from "./skill-dialog-words";
import type { ListRow } from "./skill-list-model";
import { SkillListRead } from "./skill-list-read";
import type { OpenOverList } from "./skill-open-selection";
import {
  TableBox,
  TableGroupHeading,
  TableHeads,
  TableRowButton,
  TableRowPlain,
  TableSpan,
  type TableColumns,
} from "./skill-table-parts";

/** A person who never looked has seen nothing: every change of someone else's is new. */
const NEVER_SEEN = Number.NEGATIVE_INFINITY;

/**
 * The Activity tab: a row for each thing that happened over the chosen period,
 * newest first: a change to a skill of the environment, whoever made it, one an
 * admin accepted or declined, and a pull request raised, changed, merged or
 * closed. Headings part what is new since the person last looked from the rest.
 */
export function ActivityTab(props: {
  readonly environment: SkillsPickEnvironment;
  /** The list's rows, for what Open skill opens; undefined until read. */
  readonly rows: readonly ListRow[] | undefined;
  readonly onOpen: (selection: OpenOverList) => void;
}): ReactNode {
  const { environmentId, name } = props.environment;
  const [period, setPeriod] = useState<ActivityPeriod>(OPENING_PERIOD);
  const read = useSkillActivityQuery(environmentId, {
    kind: "hours",
    hours: period.hours,
  });
  const shown = useShownActivity(environmentId, read);
  const [viewing, setViewing] = useState<ViewedChange | null>(null);
  return (
    <div className="flex flex-col gap-3">
      <PeriodSelect period={period} onPeriodChange={setPeriod} />
      <SkillListRead
        environmentName={name}
        failed={read.data === null || read.isError}
        onRetry={() => void read.refetch()}
      >
        {shown === null ? null : (
          <ActivityTable period={period} shown={shown} onView={setViewing} />
        )}
      </SkillListRead>
      {viewing === null ? null : (
        <ActivityChangeDialog
          environmentId={environmentId}
          viewed={viewing}
          opens={listedOpens(
            props.rows ?? [],
            shown?.answer.skills ?? [],
            viewing.skill.skillId,
          )}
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
 * visit predates the seen moment that visit moved, and would call new again
 * what was already shown. Whatever answer is on screen has been looked at, so
 * the seen moment follows it.
 */
function useShownActivity(
  environmentId: string,
  read: UseQueryResult<SkillActivityAnswer>,
): ShownActivity | null {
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
  const readAt = shown?.answer.readAt ?? null;
  useEffect(() => {
    if (readAt !== null) markSeen({ environmentId, upTo: readAt });
  }, [environmentId, markSeen, readAt]);
  return shown;
}

/**
 * What Open skill opens: the skill's row on the Skills tab. A Skills listing
 * read before a removal can still hold the skill, so one the period left
 * removed opens nothing.
 */
function listedOpens(
  rows: readonly ListRow[],
  changed: readonly ActivitySkill[],
  skillId: string,
): OpenOverList | null {
  if (changed.some((skill) => skill.skillId === skillId && endsRemoved(skill)))
    return null;
  return rows.find(({ skill }) => skill?.skillId === skillId)?.opens ?? null;
}

function PeriodSelect(props: {
  readonly period: ActivityPeriod;
  readonly onPeriodChange: (period: ActivityPeriod) => void;
}): ReactNode {
  return (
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
  );
}

// What happened and when have room for the words they mostly hold, and a row is
// one line: longer words give up their lead or are cut, and the names share the
// rest. The skill's has more of it than who did it.
const COLUMNS: TableColumns = {
  grid: "@xl/skills:grid-cols-[minmax(0,1.35fr)_minmax(8.25rem,1.1fr)_minmax(0,1fr)_minmax(2.25rem,0.15fr)]",
  count: 4,
};

/** The heads are the table's first row. */
const FIRST_ROW_INDEX = 2;

/** Narrow, only a screen reader has the heads, so what is first draws no line under the box's own. */
function lineAbove(rowIndex: number): string {
  return rowIndex === FIRST_ROW_INDEX ? "@max-xl/skills:border-t-0" : "";
}

/**
 * The table, or a line that nothing changed in the period. The person's own
 * changes since they last looked stand with the new ones, but alone they are
 * nothing new, and then there are no headings.
 */
function ActivityTable(props: {
  readonly period: ActivityPeriod;
  readonly shown: ShownActivity;
  readonly onView: (viewed: ViewedChange) => void;
}): ReactNode {
  const { answer, newAfter } = props.shown;
  const happened = whatHappened(answer, newAfter);
  if (happened.length === 0)
    return (
      <p className="text-ui-sm text-muted-foreground">
        {noChangesIn(props.period)}
      </p>
    );
  const sinceLook = happened.filter(({ at }) => at > newAfter);
  const earlier = happened.filter(({ at }) => at <= newAfter);
  const anyNew = happened.some(({ isNew }) => isNew);
  const headings = anyNew
    ? [sinceLook, earlier].filter(({ length }) => length > 0).length
    : 0;
  return (
    <TableBox label="Activity" rowCount={1 + headings + happened.length}>
      <div className="@max-xl/skills:sr-only">
        <TableHeads columns={COLUMNS}>
          <span role="columnheader">Skill</span>
          <span role="columnheader">What happened</span>
          <span role="columnheader">Who</span>
          <span role="columnheader">When</span>
        </TableHeads>
      </div>
      <ActivityGroup
        heading={anyNew ? "New since you last looked" : null}
        happened={sinceLook}
        rowIndex={FIRST_ROW_INDEX}
        onView={props.onView}
      />
      <ActivityGroup
        heading={anyNew ? "Earlier" : null}
        happened={earlier}
        rowIndex={FIRST_ROW_INDEX + (anyNew ? 1 : 0) + sinceLook.length}
        onView={props.onView}
      />
    </TableBox>
  );
}

/**
 * What happened on one side of the seen moment, under its heading. The rows are
 * parted without a heading too: one that comes while the person reads leaves
 * them the same elements, with the keyboard and the reader's place on them.
 */
function ActivityGroup(props: {
  readonly heading: string | null;
  readonly happened: readonly Happened[];
  /** Which of the table's rows it starts with. */
  readonly rowIndex: number;
  readonly onView: (viewed: ViewedChange) => void;
}): ReactNode {
  const { heading, happened, rowIndex } = props;
  if (happened.length === 0) return null;
  const firstIndex = heading === null ? rowIndex : rowIndex + 1;
  return (
    <div role="rowgroup">
      {heading === null ? null : (
        <TableGroupHeading
          columns={COLUMNS}
          rowIndex={rowIndex}
          className={lineAbove(rowIndex)}
          fold={null}
          mark={null}
          label={heading}
          aside={null}
        />
      )}
      <RowsNearScreen
        always={-1}
        rows={happened.map((each, position) => (
          <HappenedRow
            key={keyOf(each)}
            happened={each}
            rowIndex={firstIndex + position}
            onView={props.onView}
          />
        ))}
      />
    </div>
  );
}

function keyOf(happened: Happened): string {
  const at = String(happened.at);
  if ("saved" in happened) return `${happened.saved.skill.skillId}:${at}`;
  // A declined update can wait again and be decided on once more.
  if ("decision" in happened) return `${happened.decision.request}:${at}`;
  return `${happened.event.url}:${happened.event.kind}:${at}`;
}

function HappenedRow(props: {
  readonly happened: Happened;
  readonly rowIndex: number;
  readonly onView: (viewed: ViewedChange) => void;
}): ReactNode {
  const { happened, rowIndex, onView } = props;
  if ("saved" in happened)
    return (
      <ChangeRow changed={happened.saved} rowIndex={rowIndex} onView={onView} />
    );
  if ("decision" in happened)
    return (
      <DecisionRow
        decision={happened.decision}
        rowIndex={rowIndex}
        onView={onView}
      />
    );
  return <PullRequestRow event={happened.event} rowIndex={rowIndex} />;
}

/** One change to one skill, or several saves in a row. It opens what changed. */
function ChangeRow(props: {
  readonly changed: SkillRun;
  readonly rowIndex: number;
  readonly onView: (viewed: ViewedChange) => void;
}): ReactNode {
  const { skill, run } = props.changed;
  const [{ by, at }] = run;
  const view = viewOf(run);
  return (
    <ActivityRow
      rowIndex={props.rowIndex}
      name={skill.name}
      happened={<Words text={runWords(run)} />}
      who={<Who author={by} lead={null} hover={null} />}
      at={at}
      onOpen={
        view === null
          ? null
          : () =>
              props.onView({
                skill,
                said: `${runWords(run)} · ${authorName(by)}`,
                at,
                view,
                headings: HISTORY_DIFF_HEADINGS,
              })
      }
    />
  );
}

/** A change an admin accepted or declined. It opens what they decided on. */
function DecisionRow(props: {
  readonly decision: SkillDecision;
  readonly rowIndex: number;
  readonly onView: (viewed: ViewedChange) => void;
}): ReactNode {
  const { decision } = props;
  const said = decisionSaid(decision);
  const view = viewOfDecision(decision);
  return (
    <ActivityRow
      rowIndex={props.rowIndex}
      name={decision.name}
      happened={<DecisionWords decision={decision} />}
      who={<Who author={decidedBy(decision)} lead={null} hover={said} />}
      at={decision.at}
      onOpen={
        view === null
          ? null
          : () =>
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
  );
}

/** One pull request raised, changed by another agent, merged or closed. It opens on GitHub. */
function PullRequestRow(props: {
  readonly event: PullRequestHappening;
  readonly rowIndex: number;
}): ReactNode {
  const { event } = props;
  const openLink = useOpenLink();
  return (
    <ActivityRow
      rowIndex={props.rowIndex}
      name={event.name}
      happened={
        <GivingWay
          lead="Pull request"
          text={`#${String(event.number)} ${event.kind}`}
          mark={
            <ExternalLink
              role="img"
              aria-label="Opens on GitHub"
              className="size-3 shrink-0 text-muted-foreground"
            />
          }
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
      onOpen={(press) => void openLink(event.url, "github", press)}
    />
  );
}

/**
 * One row of the table: the skill's name, what happened, who did it and when.
 * Narrow, it stacks: the name beside when, what happened, then who.
 */
function ActivityRow(props: {
  readonly rowIndex: number;
  readonly name: string;
  readonly happened: ReactNode;
  readonly who: ReactNode;
  readonly at: number;
  /** Null for a row with nothing to open. */
  readonly onOpen: ((press: MouseEvent<HTMLButtonElement>) => void) | null;
}): ReactNode {
  const { onOpen } = props;
  const line = {
    columns: COLUMNS,
    className: "min-h-10 grid-cols-[minmax(0,1fr)_auto] gap-y-0.5",
  };
  const cells = (
    <>
      <TruncatedTextWithTooltip
        text={props.name}
        className="min-w-0 truncate font-medium"
      />
      <span className="min-w-0 @max-xl/skills:col-span-full @max-xl/skills:row-start-2">
        {props.happened}
      </span>
      <span className="flex min-w-0 text-muted-foreground @max-xl/skills:col-span-full @max-xl/skills:row-start-3">
        {props.who}
      </span>
      <span className="whitespace-nowrap text-muted-foreground tabular-nums @max-xl/skills:col-start-2 @max-xl/skills:row-start-1">
        <Age at={props.at} />
      </span>
    </>
  );
  return (
    <TableSpan
      columns={COLUMNS}
      rowIndex={props.rowIndex}
      className={lineAbove(props.rowIndex)}
    >
      {onOpen === null ? (
        <TableRowPlain {...line}>{cells}</TableRowPlain>
      ) : (
        <TableRowButton {...line} onOpen={onOpen}>
          {cells}
        </TableRowButton>
      )}
    </TableSpan>
  );
}

/**
 * The Activity label's dot, while another tab is open: something the tab would
 * show as new since they last looked.
 */
export function ActivityTabDot(props: {
  readonly environmentId: string;
  readonly activityOpen: boolean;
}): ReactNode {
  const sinceSeen = useSkillActivityQuery(props.environmentId, SINCE_SEEN);
  if (props.activityOpen || !sinceSeen.data) return null;
  if (!whatHappened(sinceSeen.data, NEVER_SEEN).some(({ isNew }) => isNew))
    return null;
  return (
    <span className="flex shrink-0">
      <span aria-hidden className="size-1.5 rounded-full bg-info" />
      <span className="sr-only">New changes since you last looked</span>
    </span>
  );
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
  /** A picture that stays with the words; null for none. */
  readonly mark: ReactNode;
}): ReactNode {
  return (
    <span className="flex h-lh min-w-0 flex-wrap content-end gap-x-1 overflow-hidden">
      {props.lead === null ? null : <span>{props.lead} </span>}
      <span className="flex max-w-full min-w-0 items-center gap-1">
        <span className="truncate">{props.text}</span>
        {props.mark}
      </span>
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
          <GivingWay lead={lead?.words ?? null} text={name} mark={null} />
        )}
      </span>
    </TooltipWrapper>
  );
}

/** Apart from its row, so that each minute draws only the ages again. */
function Age(props: { readonly at: number }): ReactNode {
  return useCompactRelativeTime(props.at);
}
