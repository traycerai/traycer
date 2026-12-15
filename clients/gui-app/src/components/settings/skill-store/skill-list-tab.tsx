import {
  useEffect,
  useEffectEvent,
  useMemo,
  useState,
  useSyncExternalStore,
  type ReactNode,
} from "react";
import {
  useQueryClient,
  type QueryKey,
  type UseQueryResult,
} from "@tanstack/react-query";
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
import {
  useConfirmedSkillList,
  type SkillListAnswer,
} from "@/hooks/skill-store/use-skill-store-reads";
import { useSkillWriteOnItsWay } from "@/hooks/skill-store/use-skill-store-writes";
import { useIsMobileViewport } from "@/hooks/ui/use-mobile-viewport";
import { useQueryEntrySubscribe } from "@/lib/query/use-query-entry-subscribe";
import { useCompactRelativeTime } from "@/lib/relative-time";
import {
  skillName,
  type ListedSkill,
  type SkillWithCopy,
  type WaitingChange,
} from "@/lib/skill-store/skill-store-answers";
import {
  FROZEN_LOCK_TOOLTIP,
  WAITING_FOR_AN_ADMIN,
  authorName,
  sayChangedWhileLooking,
} from "@/lib/skill-store/skill-store-words";
import { cn } from "@/lib/utils";
import { useRunnerHostOrNull } from "@/providers/use-runner-host";
import {
  skillReviewStillAsked,
  type SkillReviewIntent,
} from "@/stores/tabs/settings-open-intent-store";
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
import { ReviewHistoryEntry } from "./review-history-entry";
import { SkillChangeReviewDialog } from "./skill-change-review-dialog";
import { SkillDialog } from "./skill-dialog";
import { SkillPlaceChip } from "./skill-place-chip";
import { SkillWaitingDot } from "./skill-waiting-dot";

/**
 * What is open over the list. Only which: the entry is looked up in the list
 * each time it is read. `gone`: it left the list without the person acting
 * on it, which the page says once.
 */
type OpenOverList =
  | { readonly kind: "skill"; readonly skillId: string }
  | {
      readonly kind: "review";
      readonly skillId: string;
      readonly version: string;
      readonly standIn: ConfirmedStandIn | null;
    }
  | { readonly kind: "gone" };

/**
 * The entry a review from the bell was confirmed on, shown while the page
 * still has the read it had then: the confirmed list reaches the page a
 * moment after the confirmation answers.
 */
interface ConfirmedStandIn {
  readonly skill: ListedSkill;
  readonly over: readonly ListedSkill[];
  readonly updateCount: number;
}

type ShownOverList =
  | { readonly kind: "skill"; readonly skill: SkillWithCopy }
  | {
      readonly kind: "review";
      readonly skill: ListedSkill;
      readonly change: WaitingChange;
    };

function shownOverList(
  open: OpenOverList | null,
  skills: readonly ListedSkill[],
  updateCount: number,
): ShownOverList | null {
  if (open === null || open.kind === "gone") return null;
  const listed = skills.find((entry) => entry.skillId === open.skillId);
  if (open.kind === "skill")
    return listed?.inUse ? { kind: "skill", skill: listed } : null;
  const hasVersion = (entry: WaitingChange): boolean =>
    entry.version === open.version;
  const change = listed?.waiting.find(hasVersion);
  if (listed !== undefined && change !== undefined)
    return { kind: "review", skill: listed, change };
  const standIn = open.standIn;
  if (standIn?.over !== skills || standIn.updateCount !== updateCount)
    return null;
  const confirmedChange = standIn.skill.waiting.find(hasVersion);
  return confirmedChange === undefined
    ? null
    : { kind: "review", skill: standIn.skill, change: confirmedChange };
}

/**
 * The Skills tab: the store's skills that apply in this environment, from the
 * page's list. A read that fails keeps the last list on screen, with what is
 * open over it; the failure is said only when there is nothing to show, or
 * when the store refused the person the environment.
 */
export function SkillListTab(props: {
  readonly environmentId: string;
  readonly list: UseQueryResult<SkillListAnswer>;
  readonly listKey: QueryKey;
  /** The review the bell asked this visit to open, until it is answered. */
  readonly review: SkillReviewIntent | null;
  readonly onReviewAnswered: (reviewId: number) => void;
  readonly filter: LevelFilter;
  readonly search: string;
  readonly onFilter: (filter: LevelFilter) => void;
  readonly onSearch: (search: string) => void;
  readonly onOpenBuiltIn: (name: string) => void;
}): ReactNode {
  const { list } = props;
  const name = useConfigurationName();
  const queryClient = useQueryClient();
  const subscribe = useQueryEntrySubscribe(props.listKey);
  // Equal answers can share a data reference and timestamp. Read the
  // update count and the displayed data from the same cache state.
  const state = useSyncExternalStore(subscribe, () =>
    queryClient.getQueryState<SkillListAnswer>(props.listKey),
  );
  if (state?.data !== undefined && state.data !== null)
    return (
      <SkillList
        environmentId={props.environmentId}
        skills={state.data.skills}
        updateCount={state.dataUpdateCount}
        review={props.review}
        onReviewAnswered={props.onReviewAnswered}
        filter={props.filter}
        search={props.search}
        onFilter={props.onFilter}
        onSearch={props.onSearch}
        onOpenBuiltIn={props.onOpenBuiltIn}
      />
    );
  if (state?.data === null || state?.status === "error")
    return (
      <TeamReadFailed
        message={skillsReadFailed(name)}
        onRetry={() => void list.refetch()}
      />
    );
  return (
    <p role="status" className="flex items-center">
      <MutedAgentSpinner />
    </p>
  );
}

function SkillList(props: {
  readonly environmentId: string;
  readonly skills: readonly ListedSkill[];
  readonly updateCount: number;
  readonly review: SkillReviewIntent | null;
  readonly onReviewAnswered: (reviewId: number) => void;
  readonly filter: LevelFilter;
  readonly search: string;
  readonly onFilter: (filter: LevelFilter) => void;
  readonly onSearch: (search: string) => void;
  readonly onOpenBuiltIn: (name: string) => void;
}): ReactNode {
  const personal = useConfigurationIsPersonal();
  // What is open resets with this tab. The query and the level live on the
  // page, so a trip through Deleted keeps them.
  const [open, setOpen] = useState<OpenOverList | null>(null);
  useAskedReview(
    props.environmentId,
    props.review,
    (skill, version) =>
      setOpen({
        kind: "review",
        skillId: skill.skillId,
        version,
        standIn: { skill, over: props.skills, updateCount: props.updateCount },
      }),
    props.onReviewAnswered,
  );
  const rows = useMemo(
    () => skillRows(props.skills, personal),
    [props.skills, personal],
  );
  const shown = useMemo(
    () => rowsShown(rows, props.filter, props.search),
    [rows, props.filter, props.search],
  );
  const shownOver = shownOverList(open, props.skills, props.updateCount);
  const openSkillId =
    open === null || open.kind === "gone" ? null : open.skillId;
  const ownWriteOnItsWay = useSkillWriteOnItsWay(openSkillId);
  // An open skill or change that left the list was settled, removed or
  // changed. While the person's own write on it is on its way, that write is
  // why, and it goes quietly; otherwise it changed elsewhere, and is said.
  if (openSkillId !== null && shownOver === null)
    setOpen(ownWriteOnItsWay ? null : { kind: "gone" });
  useEffect(() => {
    if (open?.kind === "gone") sayChangedWhileLooking();
  }, [open]);
  const close = (): void => setOpen(null);
  // A phone whose Back steps through history, rather than asking the app.
  const phone = useIsMobileViewport();
  const systemBack = useRunnerHostOrNull()?.systemBack ?? null;
  const backStepsHistory = phone && systemBack === null;
  return (
    <div className="flex flex-col gap-4">
      <NeedsApproval
        skills={props.skills}
        personal={personal}
        onOpenSkill={(skillId) => {
          const skill = props.skills.find((entry) => entry.skillId === skillId);
          if (skill?.builtIn !== null && skill?.builtIn !== undefined) {
            props.onOpenBuiltIn(skill.builtIn.name);
          } else {
            setOpen({ kind: "skill", skillId });
          }
        }}
        onOpenReview={(skillId, version) =>
          setOpen({ kind: "review", skillId, version, standIn: null })
        }
      />
      <div className="flex flex-wrap items-center gap-2">
        <InputGroup className="h-8 w-full sm:max-w-60">
          <InputGroupAddon align="inline-start">
            <Search className="size-3.5" aria-hidden />
          </InputGroupAddon>
          <InputGroupInput
            type="search"
            value={props.search}
            onChange={(event) => props.onSearch(event.target.value)}
            placeholder="Search skills"
            aria-label="Search skills"
            autoComplete="off"
            spellCheck={false}
          />
        </InputGroup>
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
          onOpen={(skillId) => setOpen({ kind: "skill", skillId })}
        />
      </div>
      {shownOver?.kind === "skill" ? (
        <SkillDialog
          environmentId={props.environmentId}
          skill={shownOver.skill}
          onClose={close}
          onReview={(change) =>
            setOpen({
              kind: "review",
              skillId: shownOver.skill.skillId,
              version: change.version,
              standIn: null,
            })
          }
        />
      ) : null}
      {shownOver?.kind === "review" ? (
        <SkillChangeReviewDialog
          environmentId={props.environmentId}
          skill={shownOver.skill}
          change={shownOver.change}
          onClose={close}
        />
      ) : null}
      {shownOver?.kind === "review" && backStepsHistory ? (
        <ReviewHistoryEntry onBack={close} />
      ) : null}
    </div>
  );
}

/**
 * Opens the review the bell asked this visit for once a list read that
 * starts here, after the press, confirms this person still reviews that
 * waiting version (`useConfirmedSkillList`). A read already on its way is
 * dropped, not used. A current list without that version says the change
 * went; a read that fails or is itself dropped opens nothing. A newer press,
 * leaving Skills, or a pick or another account since the press drops the
 * answer too.
 */
function useAskedReview(
  environmentId: string,
  review: SkillReviewIntent | null,
  openReview: (skill: ListedSkill, version: string) => void,
  onAnswered: (reviewId: number) => void,
): void {
  const confirm = useConfirmedSkillList(environmentId);
  const confirmPress = useEffectEvent(confirm);
  const stillAsked = useEffectEvent(
    (asked: SkillReviewIntent) =>
      review?.id === asked.id && skillReviewStillAsked(asked),
  );
  const answer = useEffectEvent(
    (asked: SkillReviewIntent, list: SkillListAnswer | undefined) => {
      // A newer press or leaving Skills has replaced this one before the
      // effect that asked for it was cleaned up: its answer says nothing.
      if (review?.id !== asked.id) return;
      onAnswered(asked.id);
      if (!skillReviewStillAsked(asked) || list === undefined || list === null)
        return;
      const { skillId, version } = asked.review;
      const skill = list.skills.find((entry) => entry.skillId === skillId);
      if (
        skill?.reviewer === true &&
        skill.waiting.some((change) => change.version === version)
      )
        openReview(skill, version);
      else sayChangedWhileLooking();
    },
  );
  useEffect(() => {
    if (review === null) return undefined;
    let current = true;
    void confirmPress(review.id, () => current && stillAsked(review)).then(
      (list) => {
        if (current) answer(review, list);
      },
    );
    return () => {
      current = false;
    };
  }, [review]);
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
  readonly onOpenSkill: (skillId: string) => void;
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
          onOpenSkill={() => props.onOpenSkill(line.skill.skillId)}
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
