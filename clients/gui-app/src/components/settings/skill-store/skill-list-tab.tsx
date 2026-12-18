import type { ReactNode } from "react";
import type { UseQueryResult } from "@tanstack/react-query";
import { Bot, ChevronRight, Lock, Search } from "lucide-react";
import { skillsReadFailed } from "@/components/settings/environment/mcp-skills-copy";
import { TeamReadFailed } from "@/components/settings/environment/team-read-failed";
import { UnreadCountBadge } from "@/components/notifications/unread-count-badge";
import { BotMascot } from "@/components/task-bots/bot-mascot";
import { ResolvedTaskChatMarkIcon } from "@/components/task-bots/task-chat-mark-icon";
import type { ResolvedTaskChatMark } from "@/components/task-bots/use-task-chat-mark";
import { MutedAgentSpinner } from "@/components/ui/agent-spinning-dots";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import {
  InputGroup,
  InputGroupAddon,
  InputGroupInput,
} from "@/components/ui/input-group";
import { TooltipWrapper } from "@/components/ui/tooltip-wrapper";
import { useNewSkillsSettingChanging } from "@/hooks/skill-store/use-new-skills-setting-mutation";
import { useCompactRelativeTime } from "@/lib/relative-time";
import {
  isListedSkillCustomized,
  isNewSkill,
  skillName,
  type Author,
  type ListedSkill,
  type SkillList,
  type WaitingChange,
} from "@/lib/skill-store/skill-store-answers";
import {
  FROZEN_LOCK_TOOLTIP,
  WAITING_FOR_AN_ADMIN,
  authorIsAgent,
  authorName,
  authorWhere,
  isSourceUpdate,
  reachesWholeEnvironment,
  requestWords,
  sourceUpdatePublisher,
} from "@/lib/skill-store/skill-store-words";
import { skillsPickName, type SkillsPick } from "@/lib/skill-store/skills-pick";
import { cn } from "@/lib/utils";
import { useJustAddedSkillStore } from "@/stores/settings/just-added-skill-store";
import type { OpenOverList } from "./skill-open-selection";
import { InfoTip } from "./info-tip";
import {
  FROM_TRAYCER,
  listedRows,
  rowMatches,
  type ListRow,
  type PickList,
  type SubGroup,
  type WaitingLine,
} from "./skill-list-model";
import {
  customizedMark,
  fromSourceMark,
} from "./skill-dialog-words";
import { SkillPlaceChip } from "./skill-place-chip";
import { SkillWaitingDot } from "./skill-waiting-dot";
import type { PickListing, ShippedRead } from "./use-pick-listing";

/**
 * The Skills tab: Needs approval, the search and the pick's three groups. A
 * read that fails keeps the last list on screen, with what is open over it;
 * the failure is said only when there is nothing to show.
 */
export function SkillListTab(props: {
  readonly pick: SkillsPick;
  readonly list: UseQueryResult<SkillList | null>;
  readonly listing: PickListing;
  /** The list or Deleted could not be read; said beside the last list, or alone with none. */
  readonly failed: boolean;
  readonly onRetry: () => void;
  readonly search: string;
  readonly onSearch: (search: string) => void;
  readonly onPick: (pick: SkillsPick) => void;
  readonly onChangeNewSkills: () => void;
  readonly onOpen: (selection: OpenOverList) => void;
  readonly onOpenSkill: (skill: ListedSkill, version: string) => void;
}): ReactNode {
  const { list, listing } = props;
  const changingNewSkills = useNewSkillsSettingChanging(
    props.pick.environment.environmentId,
  );
  const readFailure = (
    <TeamReadFailed
      message={skillsReadFailed(props.pick.environment.name)}
      onRetry={props.onRetry}
    />
  );
  if (
    list.data !== undefined &&
    list.data !== null &&
    listing.list !== undefined
  )
    return (
      <div className="flex flex-col gap-4">
        {/* A failed re-read of the list or Deleted keeps the last list, with
            Retry beside it: built-in actions stay off until both read again. */}
        {props.failed ? readFailure : null}
        <NeedsApproval
          lines={listing.list.waiting}
          environmentName={props.pick.environment.name}
          newSkillsFrozen={list.data.newSkillsFrozen}
          newSkillsDisabled={list.isError || changingNewSkills}
          reviewer={list.data.reviewer}
          onChangeNewSkills={props.onChangeNewSkills}
          onOpenSkill={props.onOpenSkill}
          onOpenReview={(skillId, version) =>
            props.onOpen({ kind: "review", skillId, version })
          }
        />
        <SkillSearch value={props.search} onChange={props.onSearch} />
        <div
          aria-label="Skills"
          className="@container/skills flex flex-col overflow-hidden rounded-lg border border-border/60"
        >
          {props.search.trim() === "" ? (
            <PickGroups
              pick={props.pick}
              list={listing.list.groups}
              shipped={listing.shipped}
              onPick={props.onPick}
              onOpen={props.onOpen}
            />
          ) : (
            <>
              <SearchedRows
                list={listing.list.groups}
                search={props.search}
                onOpen={props.onOpen}
              />
              {/* Built-ins not yet read are not searched; say so, with its Retry. */}
              <ShippedState
                shipped={listing.shipped}
                environmentName={props.pick.environment.name}
              />
            </>
          )}
        </div>
      </div>
    );
  if (props.failed) return readFailure;
  return (
    <p role="status" className="flex items-center">
      <MutedAgentSpinner />
    </p>
  );
}

function SkillSearch(props: {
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

/** The three groups, each heading with its line, in the words of the pick. */
function PickGroups(props: {
  readonly pick: SkillsPick;
  readonly list: PickList;
  readonly shipped: ShippedRead;
  readonly onPick: (pick: SkillsPick) => void;
  readonly onOpen: (selection: OpenOverList) => void;
}): ReactNode {
  const { pick, list } = props;
  const name = skillsPickName(pick);
  const whole = pick.kind === "environment";
  return (
    <>
      <GroupHeading
        text={whole ? `For all of ${name}` : `For ${name}`}
        help={
          pick.kind === "bot"
            ? `Skills only ${name} uses.`
            : `Skills every agent in ${name} uses.`
        }
      />
      {list.own.length === 0 ? (
        <p className="px-3 py-2.5 text-ui-xs text-muted-foreground">
          Nothing here yet.
        </p>
      ) : (
        <Rows rows={list.own} onOpen={props.onOpen} />
      )}
      {list.inside.length === 0 ? null : (
        <>
          <GroupHeading
            text={
              whole
                ? `For specific tasks and bots in ${name}`
                : `For specific bots in ${name}`
            }
            help={`Skills that only specific ${whole ? "tasks or bots" : "bots"} in ${name} use.`}
          />
          {list.inside.map((group) => (
            <SubGroupRows
              key={group.key}
              group={group}
              notice={null}
              onPick={props.onPick}
              onOpen={props.onOpen}
            />
          ))}
        </>
      )}
      {list.outside.length === 0 ? null : (
        <>
          <GroupHeading
            text={`From outside ${name}`}
            help={`Skills that reach ${name} from somewhere else.`}
          />
          {list.outside.map((group) => (
            <SubGroupRows
              key={group.key}
              group={group}
              notice={
                group.key === FROM_TRAYCER ? (
                  <ShippedState
                    shipped={props.shipped}
                    environmentName={pick.environment.name}
                  />
                ) : null
              }
              onPick={props.onPick}
              onOpen={props.onOpen}
            />
          ))}
        </>
      )}
    </>
  );
}

function GroupHeading(props: {
  readonly text: string;
  readonly help: string;
}): ReactNode {
  return (
    <div className="flex items-center gap-1.5 border-t border-border/60 bg-foreground/3 px-3 pt-3 pb-1.5 text-ui-xs font-semibold first:border-t-0">
      {props.text}
      <InfoTip label={props.help} mark="info" side="bottom" />
    </div>
  );
}

/**
 * A task's, a bot's or a source's rows under its name. A name that names a
 * task, a bot or an environment picks it, so the page shows that place's
 * view without leaving Settings.
 */
function SubGroupRows(props: {
  readonly group: SubGroup;
  /** Said under the rows: why Traycer's built-ins are not all listed. */
  readonly notice: ReactNode;
  readonly onPick: (pick: SkillsPick) => void;
  readonly onOpen: (selection: OpenOverList) => void;
}): ReactNode {
  const { group } = props;
  const { picks } = group;
  return (
    <>
      <div className="border-t border-border/60 px-3 pt-2.5 pb-1 pl-6 text-ui-xs font-semibold text-muted-foreground">
        {picks === null ? (
          group.heading
        ) : (
          <Button
            type="button"
            variant="plain-link"
            size="inline-xs"
            onClick={() => props.onPick(picks)}
          >
            {picks.kind === "bot" ? (
              <BotMascot
                chatId={picks.chatId}
                appearance={picks.appearance}
                size={14}
              />
            ) : null}
            {group.heading}
            <ChevronRight data-icon="inline-end" aria-hidden />
          </Button>
        )}
      </div>
      <Rows rows={group.rows} onOpen={props.onOpen} />
      {props.notice}
    </>
  );
}

/** Under Traycer's built-ins: why the app's own are not listed, while they are not. */
function ShippedState(props: {
  readonly shipped: ShippedRead;
  readonly environmentName: string;
}): ReactNode {
  const { shipped } = props;
  if (shipped.kind === "listed") return null;
  return (
    <div className="border-t border-border/60 px-3 py-2.5">
      {shipped.kind === "reading" ? <MutedAgentSpinner /> : null}
      {/* The rest of the page is read from the cloud and needs no computer;
          only Traycer's built-ins come from one. So this says when they
          show, and sends nobody off to start a computer for them. */}
      {shipped.kind === "needs-host" ? (
        <p role="status" className="text-ui-sm text-muted-foreground">
          Built-in skills show when a computer in {props.environmentName} is
          online.
        </p>
      ) : null}
      {shipped.kind === "failed" ? (
        <TeamReadFailed
          message={skillsReadFailed(props.environmentName)}
          onRetry={shipped.retry}
        />
      ) : null}
    </div>
  );
}

/** While the search has text: the rows it leaves, each once, without headings. */
function SearchedRows(props: {
  readonly list: PickList;
  readonly search: string;
  readonly onOpen: (selection: OpenOverList) => void;
}): ReactNode {
  const seen = new Set<string>();
  const rows = listedRows(props.list).filter((row) => {
    if (seen.has(row.key) || !rowMatches(row, props.search)) return false;
    seen.add(row.key);
    return true;
  });
  if (rows.length === 0)
    return (
      <p className="px-3 py-4 text-ui-sm text-muted-foreground">
        No skills match.
      </p>
    );
  return <Rows rows={rows} onOpen={props.onOpen} />;
}

function Rows(props: {
  readonly rows: readonly ListRow[];
  readonly onOpen: (selection: OpenOverList) => void;
}): ReactNode {
  return props.rows.map((row) => (
    <SkillListEntry
      key={row.key}
      row={row}
      onOpen={() => props.onOpen(row.opens)}
    />
  ));
}

/**
 * A row opens its skill wherever it is pressed; it holds no other control.
 * Wide, the name's column is as wide on every row, so the descriptions start
 * together. Under 28rem the name keeps the row's width beside who changed it,
 * and the description and the chips each take a line of their own. There the
 * name's column is sized to the name first and who changed it takes the rest:
 * a grid fills a content-sized column before a `1fr` one, so the other way
 * round a long author squeezed the name to nothing. Who changed it keeps
 * 4.5rem, as on the wide row, for its mark and age.
 */
function SkillRowMarks(props: { readonly row: ListRow }): ReactNode {
  const { row } = props;
  const builtInCustomized = customizedMark("Traycer", true);
  const sourceMark =
    row.source === null
      ? null
      : fromSourceMark(
          row.source.label,
          row.source.refKind,
          row.source.ref,
          row.source.commitSha,
        );
  const sourceCustomized =
    row.source === null
      ? null
      : customizedMark(row.source.label, row.source.refKind === "branch");
  return (
    <span className="col-span-2 col-start-1 row-start-3 flex min-w-0 items-center gap-1.5 overflow-hidden @min-[28rem]/skills:col-span-1 @min-[28rem]/skills:col-start-3 @min-[28rem]/skills:row-start-1 @min-[28rem]/skills:justify-end">
      {row.notInUse === null ? null : (
        <NotInUse row={row} usedInstead={row.notInUse.usedInstead} />
      )}
      {row.builtIn === null ? null : (
        <>
          <TextChip text="Built-in" tooltip="Shipped with the app." />
          {row.builtIn.customized ? (
            <TextChip
              text={builtInCustomized.label}
              tooltip={builtInCustomized.tooltip}
            />
          ) : null}
        </>
      )}
      {sourceMark === null ? null : (
        <>
          <TextChip text={sourceMark.label} tooltip={sourceMark.tooltip} />
          {row.source?.customized === true && sourceCustomized !== null ? (
            <TextChip
              text={sourceCustomized.label}
              tooltip={sourceCustomized.tooltip}
            />
          ) : null}
        </>
      )}
      {/* A built-in says only where it reaches less or more than all of its environment. */}
      {row.builtIn !== null && reachesWholeEnvironment(row.places) ? null : (
        <SkillPlaceChip places={row.places} owner={row.owner} />
      )}
    </span>
  );
}

function SkillListEntry(props: {
  readonly row: ListRow;
  readonly onOpen: () => void;
}): ReactNode {
  const { row } = props;
  const justAdded = useJustAddedSkillStore(
    (state) => row.skill !== null && state.skillIds.has(row.skill.skillId),
  );
  const sourceUpdate = row.waiting
    .map(sourceUpdatePublisher)
    .find((publisher): publisher is string => publisher !== null);
  return (
    <button
      type="button"
      onClick={props.onOpen}
      className={cn(
        justAdded && "skill-row-added",
        "grid w-full grid-cols-[minmax(0,max-content)_minmax(4.5rem,1fr)] items-center gap-x-4 gap-y-0.5 border-t border-border/60 px-3 py-1.5 text-left text-ui-sm outline-none hover:bg-foreground/5 focus-visible:bg-foreground/5 focus-visible:ring-2 focus-visible:ring-ring/50 focus-visible:ring-inset @min-[28rem]/skills:h-10 @min-[28rem]/skills:grid-cols-[min(12rem,30%)_minmax(0,1fr)_auto_minmax(4.5rem,min(24%,12rem))] @min-[28rem]/skills:py-0",
      )}
    >
      <span className="col-start-1 row-start-1 flex min-w-0 items-center gap-1.5 font-medium">
        {row.waiting.length === 0 ? null : (
          <SkillWaitingDot sourcePublisher={sourceUpdate ?? null} />
        )}
        <span
          className={cn(
            "truncate",
            row.notInUse !== null && "text-muted-foreground",
          )}
        >
          {row.name}
        </span>
        {row.frozen ? (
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
        {row.descriptionLine}
      </span>
      <SkillRowMarks row={row} />
      <span className="col-start-2 row-start-1 flex min-w-0 justify-end @min-[28rem]/skills:col-start-4">
        {row.lastChange === null ? (
          <TooltipWrapper
            label="Shipped with the app."
            side="top"
            sideOffset={undefined}
            align="end"
          >
            <span className="text-ui-xs text-muted-foreground">Traycer</span>
          </TooltipWrapper>
        ) : (
          <ChangedBy
            event="Last changed"
            by={row.lastChange.by}
            at={row.lastChange.at}
          />
        )}
      </span>
    </button>
  );
}

function TextChip(props: {
  readonly text: string;
  readonly tooltip: string;
}): ReactNode {
  return (
    <TooltipWrapper
      label={props.tooltip}
      side="top"
      sideOffset={undefined}
      align="end"
    >
      <Badge variant="muted" className="shrink-0">
        {props.text}
      </Badge>
    </TooltipWrapper>
  );
}

/** The "not in use" mark: another skill of this name wins for every agent this one reaches. */
function NotInUse(props: {
  readonly row: ListRow;
  readonly usedInstead: ListedSkill | null;
}): ReactNode {
  const { usedInstead, row } = props;
  const line =
    usedInstead === null ||
    usedInstead.owner.name === null ||
    (usedInstead.owner.kind === row.owner.kind &&
      usedInstead.owner.name === row.owner.name)
      ? "Another skill with this name is used instead."
      : `${usedInstead.owner.name}'s ${skillName(usedInstead)} is used instead.`;
  return (
    <TooltipWrapper label={line} side="top" sideOffset={undefined} align="end">
      <span className="shrink-0 text-ui-xs text-muted-foreground">
        not in use
        <span className="sr-only"> {line}</span>
      </span>
    </TooltipWrapper>
  );
}

/**
 * Who did something to a skill and how long ago: on a row, who made the text
 * in use, which a first reader would otherwise take for whoever created the
 * skill, so the tooltip says which `event` it was, and where an agent works.
 * A leaf, so the minute clock repaints only this.
 */
export function ChangedBy(props: {
  readonly event: "Last changed" | "Removed";
  readonly by: Author | null;
  readonly at: number;
}): ReactNode {
  const age = useCompactRelativeTime(props.at);
  const when = age === "now" ? "just now" : `${age} ago`;
  if (props.by === null)
    return (
      <span className="text-ui-xs text-muted-foreground tabular-nums">
        {age}
      </span>
    );
  const where = authorWhere(props.by);
  const said = `${props.event} by ${authorName(props.by)}, ${when}.${where === null ? "" : ` ${where}`}`;
  // The sentence is also the byline's accessible text: a row is one button,
  // so a keyboard never lands on the tooltip's trigger inside it.
  return (
    <TooltipWrapper label={said} side="top" sideOffset={undefined} align="end">
      <span className="flex min-w-0 items-center text-ui-xs whitespace-nowrap text-muted-foreground">
        <span aria-hidden className="flex min-w-0 items-center">
          <AuthorName
            author={props.by}
            words={authorName(props.by)}
            chatMark={props.event === "Last changed"}
          />
          <span className="shrink-0 tabular-nums">&nbsp;·&nbsp;{age}</span>
        </span>
        <span className="sr-only">{said}</span>
      </span>
    </TooltipWrapper>
  );
}

/**
 * Words led by an author's name, with the bot mark before them when an agent,
 * a bot or its worker, made it; a long one is cut at its end. `chatMark`: a
 * skill's last change draws instead the mark the app gives that agent's chat
 * where it names a task's chats (`authorChatMark`), keeping the bot mark for
 * an agent that has none.
 */
function AuthorName(props: {
  readonly author: Author;
  readonly words: string;
  readonly chatMark: boolean;
}): ReactNode {
  const agentMark = authorIsAgent(props.author) ? (
    <Bot className="size-3 shrink-0" aria-hidden />
  ) : null;
  return (
    <span className="flex min-w-0 items-center gap-0.5">
      {props.chatMark ? (
        <ResolvedTaskChatMarkIcon
          mark={authorChatMark(props.author)}
          className="size-3"
          fallback={agentMark}
          mascotSize={12}
        />
      ) : (
        agentMark
      )}
      <span className="min-w-0 truncate">{props.words}</span>
    </span>
  );
}

/**
 * The mark the app gives the chat of the agent that made it: its bot's sprite
 * in the bot's saved look, a thread's mark, or a worker's mark. Null for a
 * person and Traycer, an agent whose computer did not say what it is, and a
 * bot this person cannot open, whose look they are not told, or whose chat a
 * server from before it was sent leaves out.
 */
function authorChatMark(author: Author): ResolvedTaskChatMark | null {
  const { agent, bot } = author;
  if (agent?.kind === "worker") return { kind: "agent" };
  if (agent?.kind === "agent") return null;
  if (agent !== null && agent.botChatId !== null) return { kind: "thread" };
  if (bot === null || bot.chatId === null || bot.name === null) return null;
  return { kind: "bot", chatId: bot.chatId, appearance: bot.appearance };
}

/**
 * The strip of changes waiting on the skills the pick lists, shown only while
 * one waits. Multiple changes waiting on the same skill collapse into one row
 * (`2 changes`) so the reviewer sees both together in the review dialog.
 */
function NeedsApproval(props: {
  readonly lines: readonly WaitingLine[];
  readonly environmentName: string;
  readonly newSkillsFrozen: boolean;
  readonly newSkillsDisabled: boolean;
  readonly reviewer: boolean;
  readonly onChangeNewSkills: () => void;
  readonly onOpenSkill: (skill: ListedSkill, version: string) => void;
  readonly onOpenReview: (skillId: string, version: string) => void;
}): ReactNode {
  const { lines } = props;
  if (lines.length === 0) return null;
  const groups = groupWaitingLinesBySkill(lines);
  const explainsNewSkills =
    props.newSkillsFrozen && lines.some((line) => isNewSkill(line.skill));
  return (
    <section
      aria-label="Needs approval"
      className="@container/approval flex min-w-0 flex-col rounded-lg border border-border/60 bg-foreground/3 pb-1"
    >
      <div className="flex items-center gap-2 px-3 pt-2 pb-1 text-ui-sm font-medium">
        Needs approval
        <UnreadCountBadge
          count={groups.length}
          size="sm"
          testId="skills-needs-approval-count"
          corner={null}
          noun="waiting"
        />
        <InfoTip
          label={props.reviewer ? "Any admin can decide." : "An admin decides."}
          mark="info"
          side="top"
        />
      </div>
      {explainsNewSkills ? (
        <NeedsApprovalNewSkillsLine
          environmentName={props.environmentName}
          reviewer={props.reviewer}
          disabled={props.newSkillsDisabled}
          onChange={props.onChangeNewSkills}
        />
      ) : null}
      {groups.map((group) =>
        group.length === 1 ? (
          <WaitingLineRow
            key={`${group[0].skill.skillId}:${group[0].change.version}`}
            skill={group[0].skill}
            change={group[0].change}
            opens={group[0].opens}
            onOpenSkill={() =>
              props.onOpenSkill(group[0].skill, group[0].change.version)
            }
            onOpenReview={() =>
              props.onOpenReview(
                group[0].skill.skillId,
                group[0].change.version,
              )
            }
          />
        ) : (
          <CompetingWaitingRow
            key={group[0].skill.skillId}
            lines={group}
            onOpenSkill={() =>
              props.onOpenSkill(group[0].skill, group[0].change.version)
            }
            onOpenReview={() =>
              props.onOpenReview(
                group[0].skill.skillId,
                group[0].change.version,
              )
            }
          />
        ),
      )}
    </section>
  );
}

function groupWaitingLinesBySkill(
  lines: readonly WaitingLine[],
): readonly (readonly [WaitingLine, ...WaitingLine[]])[] {
  const bySkill = new Map<string, [WaitingLine, ...WaitingLine[]]>();
  for (const line of lines) {
    const existing = bySkill.get(line.skill.skillId);
    if (existing !== undefined) existing.push(line);
    else bySkill.set(line.skill.skillId, [line]);
  }
  return [...bySkill.values()];
}

function CompetingWaitingRow(props: {
  readonly lines: readonly [WaitingLine, ...WaitingLine[]];
  readonly onOpenSkill: () => void;
  readonly onOpenReview: () => void;
}): ReactNode {
  const first = props.lines[0];
  const latestAt = Math.max(...props.lines.map((line) => line.change.at));
  const age = useCompactRelativeTime(latestAt);
  const name = skillName(first.skill);
  const authors = props.lines.map((line) => authorName(line.change.by)).join(", ");
  const customized = isListedSkillCustomized(first.skill);
  return (
    <div className="flex min-w-0 flex-wrap items-center gap-x-3 gap-y-1 px-3 py-1.5">
      <span className="flex min-w-0 max-w-full grow basis-full flex-wrap items-baseline gap-x-1.5 gap-y-0.5 @min-[28rem]/approval:basis-0">
        <Button
          type="button"
          variant="plain-link"
          size="inline"
          className="max-w-full min-w-0"
          onClick={
            first.opens === "skill" ? props.onOpenSkill : props.onOpenReview
          }
        >
          <span className="truncate">{name}</span>
        </Button>
        {customized ? (
          <Badge variant="muted" size="xs" className="shrink-0">
            Customized
          </Badge>
        ) : null}
        <span className="flex max-w-full min-w-0 items-center overflow-hidden whitespace-nowrap text-muted-foreground">
          <span className="shrink-0 font-medium text-foreground">
            {props.lines.length} changes
          </span>
          <span className="shrink-0">&nbsp;·&nbsp;</span>
          <span className="min-w-4 truncate">{authors}</span>
          <span className="shrink-0 tabular-nums">&nbsp;·&nbsp;{age}</span>
        </span>
      </span>
      {first.skill.reviewer ? (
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

function NeedsApprovalNewSkillsLine(props: {
  readonly environmentName: string;
  readonly reviewer: boolean;
  readonly disabled: boolean;
  readonly onChange: () => void;
}): ReactNode {
  return (
    <p className="px-3 pb-1.5 text-ui-xs text-muted-foreground wrap-anywhere">
      New skills in {props.environmentName} start Frozen, so new ones wait here.
      {props.reviewer ? (
        <>
          {" "}
          <span className="text-foreground">
            <Button
              type="button"
              variant="plain-link"
              size="inline-xs"
              className="underline underline-offset-2"
              disabled={props.disabled}
              onClick={props.onChange}
            >
              Change
            </Button>
          </span>
        </>
      ) : null}
    </p>
  );
}

function WaitingLineRow(props: {
  readonly skill: ListedSkill;
  readonly change: WaitingChange;
  readonly opens: WaitingLine["opens"];
  readonly onOpenSkill: () => void;
  readonly onOpenReview: () => void;
}): ReactNode {
  const age = useCompactRelativeTime(props.change.at);
  const name = skillName(props.skill);
  const words = requestWords(props.skill, props.change);
  const showCustomized =
    isSourceUpdate(props.change) && isListedSkillCustomized(props.skill);
  return (
    <div className="flex min-w-0 flex-wrap items-center gap-x-3 gap-y-1 px-3 py-1.5">
      {/* Below the list rows' breakpoint, Review or View goes under this, so
          the line has the row's whole width. */}
      <span className="flex min-w-0 max-w-full grow basis-full flex-wrap items-baseline gap-x-1.5 gap-y-0.5 @min-[28rem]/approval:basis-0">
        <Button
          type="button"
          variant="plain-link"
          size="inline"
          className="max-w-full min-w-0"
          onClick={
            props.opens === "skill" ? props.onOpenSkill : props.onOpenReview
          }
        >
          <span className="truncate">{name}</span>
        </Button>
        {showCustomized ? (
          <Badge variant="muted" size="xs" className="shrink-0">
            Customized
          </Badge>
        ) : null}
        {/* A long skill name takes the line and this drops under it. Who
            asked and the place are one string cut at its end, so the place
            gives way before the name, and what the change does and when
            always show. */}
        <span className="flex max-w-full min-w-0 items-center overflow-hidden whitespace-nowrap text-muted-foreground">
          <span className="shrink-0">{words.action}&nbsp;·&nbsp;</span>
          {/* Never cut to nothing: the bot mark or an ellipsis stays between
              the two separators. */}
          <span className="flex min-w-4 overflow-hidden">
            <AuthorName
              author={props.change.by}
              words={words.from}
              chatMark={false}
            />
          </span>
          <span className="shrink-0 tabular-nums">&nbsp;·&nbsp;{age}</span>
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
