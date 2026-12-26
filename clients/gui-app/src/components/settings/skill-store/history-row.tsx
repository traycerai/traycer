import type { ReactNode } from "react";
import { ExternalLink } from "lucide-react";
import { TruncatedTextWithTooltip } from "@/components/settings/truncated-text-with-tooltip";
import { TooltipWrapper } from "@/components/ui/tooltip-wrapper";
import { useOpenLink } from "@/lib/links/open-link";
import { useCompactRelativeTime } from "@/lib/relative-time";
import {
  DELETED,
  decidedBy,
  decidedFrom,
  decisionSaid,
  decisionWords,
  runWords,
  viewOf,
  viewOfDecision,
  type ChangeView,
  type PullRequestHappening,
  type SkillRun,
} from "@/lib/skill-store/skill-activity";
import type {
  Author,
  DeletedSkill,
  SkillDecision,
} from "@/lib/skill-store/skill-store-answers";
import {
  authorName,
  authorNameInLine,
  authorWhere,
} from "@/lib/skill-store/skill-store-words";
import type { SkillsPickEnvironment } from "@/lib/skill-store/skills-pick";
import { authorValue } from "./author-value";
import type { ViewedChange } from "./history-change-dialog";
import { skillOf, type HistoryEntry } from "./history-entries";
import {
  DECLINED_DIFF_HEADINGS,
  HISTORY_DIFF_HEADINGS,
} from "./skill-dialog-words";
import { environmentOwner } from "./skill-list-model";
import {
  RowOpener,
  TableRow,
  type OpenRow,
  type TableColumns,
} from "./skill-table-parts";
import { SkillValueMark } from "./skill-value-mark";

interface HistoryRowProps {
  readonly columns: TableColumns;
  readonly environment: SkillsPickEnvironment;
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
  const { skill } = happened.deleted;
  const { by, at } = skill.deleted;
  return (
    <HistoryLine
      {...props}
      happened={<Words text={DELETED} />}
      who={<Who author={by} lead={null} hover={null} />}
      onOpen={() =>
        props.onView({
          skill: { ...skill, owner: environmentOwner(props.environment) },
          said: `${DELETED} · ${authorName(by)}`,
          at,
          view: whatItDeleted(skill),
          headings: HISTORY_DIFF_HEADINGS,
          deletion: skill.deleted.version,
        })
      }
    />
  );
}

/** The skill as it was: what Restore brings back, else the deletion, which keeps the files. */
function whatItDeleted({ restore, deleted }: DeletedSkill): ChangeView {
  return { before: restore ?? deleted.version, after: null };
}

/** One change to one skill, or several saves in a row. It opens what changed. */
function ChangeRow(
  props: HistoryRowProps & { readonly changed: SkillRun },
): ReactNode {
  const { skill, run } = props.changed;
  const [{ by, at }] = run;
  const { stillDeleted } = props.entry;
  const view =
    viewOf(run) ??
    (stillDeleted === null ? null : whatItDeleted(stillDeleted.skill));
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
                deletion: stillDeleted?.skill.deleted.version ?? null,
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
 * The cells of a row: the skill's name, what happened, who did it and when.
 * Narrow, it stacks: the name beside when, what happened, then who.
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
  const { name } = skillOf(entry);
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
      <span role="cell" className="flex min-w-0 font-medium">
        {onOpen === null ? label : <RowOpener className="">{label}</RowOpener>}
      </span>
      <span
        role="cell"
        className="min-w-0 @max-xl/skills:col-span-full @max-xl/skills:row-start-2"
      >
        {props.happened}
      </span>
      <span
        role="cell"
        className="flex min-w-0 text-muted-foreground @max-xl/skills:col-span-full @max-xl/skills:row-start-3"
      >
        {props.who}
      </span>
      <span
        role="cell"
        className="whitespace-nowrap text-muted-foreground tabular-nums @max-xl/skills:col-start-2 @max-xl/skills:row-start-1 @max-xl/skills:text-end"
      >
        <Age at={entry.happened.at} />
      </span>
    </TableRow>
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
