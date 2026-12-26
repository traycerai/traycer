import type { ReactNode } from "react";
import { ExternalLink } from "lucide-react";
import { TruncatedTextWithTooltip } from "@/components/settings/truncated-text-with-tooltip";
import { TooltipWrapper } from "@/components/ui/tooltip-wrapper";
import { useOpenLink } from "@/lib/links/open-link";
import { useCompactRelativeTime } from "@/lib/relative-time";
import { cn } from "@/lib/utils";
import {
  DELETED,
  decidedBy,
  decidedFrom,
  decisionSaid,
  decisionWords,
  runWords,
  viewOf,
  viewOfDecision,
  type PullRequestHappening,
  type SkillRun,
} from "@/lib/skill-store/skill-activity";
import type {
  Author,
  SkillDecision,
} from "@/lib/skill-store/skill-store-answers";
import {
  authorName,
  authorNameInLine,
  authorWhere,
} from "@/lib/skill-store/skill-store-words";
import { authorValue } from "./author-value";
import type { ViewedChange } from "./history-change-dialog";
import { skillOf, type HistoryEntry } from "./history-entries";
import { RestoreSkill } from "./restore-skill";
import {
  DECLINED_DIFF_HEADINGS,
  HISTORY_DIFF_HEADINGS,
} from "./skill-dialog-words";
import {
  RowControls,
  RowOpener,
  TableRow,
  type OpenRow,
  type TableColumns,
} from "./skill-table-parts";
import { SkillValueMark } from "./skill-value-mark";
import { SkillWaitingDot } from "./skill-waiting-dot";

interface HistoryRowProps {
  readonly columns: TableColumns;
  readonly environmentId: string;
  readonly entry: HistoryEntry;
  readonly rowIndex: number;
  readonly onView: (viewed: ViewedChange) => void;
}

/** One row of History, by what it tells. */
export function HistoryRow(props: HistoryRowProps): ReactNode {
  const { happened } = props.entry;
  if ("saved" in happened)
    return <ChangeRow {...props} changed={happened.saved} />;
  if ("decision" in happened)
    return <DecisionRow {...props} decision={happened.decision} />;
  if ("event" in happened)
    return <PullRequestRow {...props} event={happened.event} />;
  return (
    <HistoryLine
      {...props}
      happened={<Words text={DELETED} />}
      who={
        <Who
          author={happened.deleted.skill.deleted.by}
          lead={null}
          hover={null}
        />
      }
      onOpen={null}
    />
  );
}

/** One change to one skill, or several saves in a row. It opens what changed. */
function ChangeRow(
  props: HistoryRowProps & { readonly changed: SkillRun },
): ReactNode {
  const { skill, run } = props.changed;
  const [{ by, at }] = run;
  const view = viewOf(run);
  return (
    <HistoryLine
      {...props}
      happened={<Words text={runWords(run)} />}
      who={<Who author={by} lead={null} hover={null} />}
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
                deletion:
                  props.entry.stillDeleted?.skill.deleted.version ?? null,
              })
      }
    />
  );
}

/** A change an admin accepted or declined. It opens what they decided on. */
function DecisionRow(
  props: HistoryRowProps & { readonly decision: SkillDecision },
): ReactNode {
  const { decision } = props;
  const said = decisionSaid(decision);
  const view = viewOfDecision(decision);
  return (
    <HistoryLine
      {...props}
      happened={<DecisionWords decision={decision} />}
      who={<Who author={decidedBy(decision)} lead={null} hover={said} />}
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
                deletion:
                  props.entry.stillDeleted?.skill.deleted.version ?? null,
              })
      }
    />
  );
}

/** One pull request raised, changed by another agent, merged or closed. It opens on GitHub. */
function PullRequestRow(
  props: HistoryRowProps & { readonly event: PullRequestHappening },
): ReactNode {
  const { event } = props;
  const openLink = useOpenLink();
  return (
    <HistoryLine
      {...props}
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
      onOpen={(press) => void openLink(event.url, "github", press)}
    />
  );
}

/**
 * The cells of a row: the skill's name, what happened, who did it and when, and
 * Restore where it deleted a skill that is still deleted. Narrow, it stacks: the
 * name beside when, what happened, then who.
 */
function HistoryLine(
  props: HistoryRowProps & {
    readonly happened: ReactNode;
    readonly who: ReactNode;
    /** Null for a row with nothing to open. */
    readonly onOpen: OpenRow | null;
  },
): ReactNode {
  const { entry, onOpen } = props;
  const { stillDeleted } = entry;
  const { name } = skillOf(entry);
  // Beside Restore where there is one.
  const acrossRow = stillDeleted === null && "@max-xl/skills:col-span-full";
  const label = (
    <TruncatedTextWithTooltip text={name} className="block min-w-0 truncate" />
  );
  return (
    <TableRow
      columns={props.columns}
      rowIndex={props.rowIndex}
      onOpen={onOpen}
      ticked={false}
      className="min-h-10 grid-cols-[minmax(0,1fr)_auto] gap-y-0.5"
    >
      <span
        role="cell"
        className="flex min-w-0 items-center gap-1.5 font-medium"
      >
        {entry.happened.isNew ? <NewDot /> : null}
        {onOpen === null ? label : <RowOpener className="">{label}</RowOpener>}
      </span>
      <span
        role="cell"
        className={cn("min-w-0 @max-xl/skills:row-start-2", acrossRow)}
      >
        {props.happened}
      </span>
      <span
        role="cell"
        className={cn(
          "flex min-w-0 text-muted-foreground @max-xl/skills:row-start-3",
          acrossRow,
        )}
      >
        {props.who}
      </span>
      <span
        role="cell"
        className="whitespace-nowrap text-muted-foreground tabular-nums @max-xl/skills:col-start-2 @max-xl/skills:row-start-1 @max-xl/skills:text-end"
      >
        <Age at={entry.happened.at} />
      </span>
      <RowControls className="flex items-center justify-end gap-1.5 @max-xl/skills:col-start-2 @max-xl/skills:row-span-2 @max-xl/skills:row-start-2 @max-xl/skills:empty:hidden">
        {stillDeleted === null ? null : (
          <>
            <RestoreSkill
              environmentId={props.environmentId}
              row={stillDeleted}
            />
            {stillDeleted.restore === null && stillDeleted.waiting ? (
              <SkillWaitingDot words="A restore is waiting." />
            ) : null}
          </>
        )}
      </RowControls>
    </TableRow>
  );
}

/** Before the name on what the person has not seen before this visit. */
function NewDot(): ReactNode {
  return (
    <span className="flex shrink-0">
      <span aria-hidden className="size-1.5 rounded-full bg-info" />
      <span className="sr-only">New</span>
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
  const { mark } = authorValue(author);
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
        {mark === null ? null : <SkillValueMark mark={mark} />}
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
