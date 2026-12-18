import type { ReactNode } from "react";
import type { UseQueryResult } from "@tanstack/react-query";
import { Bot, ChevronRight, Lock, Search } from "lucide-react";
import { skillsReadFailed } from "@/components/settings/environment/mcp-skills-copy";
import { useConfigurationEnvironmentId } from "@/components/settings/environment/configuration-source";
import { DiffersOnLink } from "@/components/settings/environment/environment-host-controls";
import {
  diffingHostIdsForKeySuffix,
  useEnvironmentOverrideHosts,
  type EnvironmentOverrideHost,
} from "@/components/settings/environment/environment-host-controls-model";
import { useHostOverridesSummaryReadQuery } from "@/hooks/environment/use-host-overrides-summary-query";
import type { HostOverrideSummaryHostRead } from "@traycer-clients/shared/environment/host-overrides";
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
  isNewSkill,
  skillName,
  type Author,
  type ListedSkill,
  type SkillList,
  type WaitingChange,
} from "@/lib/skill-store/skill-store-answers";
import {
  WAITING_FOR_AN_ADMIN,
  authorIsAgent,
  authorName,
  authorWhere,
  frozenLockTooltip,
  reachesWholeEnvironment,
  requestWords,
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
  const environmentId = useConfigurationEnvironmentId();
  const isEnvPick = props.pick.kind === "environment" && environmentId !== null;
  const overrideHosts = useEnvironmentOverrideHosts();
  const overrideSummary = useHostOverridesSummaryReadQuery({
    environmentId,
    enabled: isEnvPick,
  });
  const rowOverrides = isEnvPick
    ? { hosts: overrideHosts, summary: overrideSummary.data }
    : null;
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
              rowOverrides={rowOverrides}
              onPick={props.onPick}
              onOpen={props.onOpen}
            />
          ) : (
            <>
              <SearchedRows
                list={listing.list.groups}
                search={props.search}
                rowOverrides={rowOverrides}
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

interface SkillRowOverrides {
  readonly hosts: readonly EnvironmentOverrideHost[];
  readonly summary: readonly HostOverrideSummaryHostRead[] | undefined;
}

/** The three groups, each heading with its line, in the words of the pick. */
function PickGroups(props: {
  readonly pick: SkillsPick;
  readonly list: PickList;
  readonly shipped: ShippedRead;
  readonly rowOverrides: SkillRowOverrides | null;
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
        <Rows
          rows={list.own}
          rowOverrides={props.rowOverrides}
          onOpen={props.onOpen}
        />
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
              rowOverrides={null}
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
              rowOverrides={
                group.key === FROM_TRAYCER ? props.rowOverrides : null
              }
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
  readonly rowOverrides: SkillRowOverrides | null;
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
      <Rows
        rows={group.rows}
        rowOverrides={props.rowOverrides}
        onOpen={props.onOpen}
      />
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
  readonly rowOverrides: SkillRowOverrides | null;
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
  return (
    <Rows rows={rows} rowOverrides={props.rowOverrides} onOpen={props.onOpen} />
  );
}

function Rows(props: {
  readonly rows: readonly ListRow[];
  readonly rowOverrides: SkillRowOverrides | null;
  readonly onOpen: (selection: OpenOverList) => void;
}): ReactNode {
  return props.rows.map((row) => (
    <SkillListEntry
      key={row.key}
      row={row}
      rowOverrides={props.rowOverrides}
      onOpen={() => props.onOpen(row.opens)}
    />
  ));
}

function skillOverrideSuffix(row: ListRow): string | null {
  if (row.skill !== null) return `:store:${row.skill.skillId}`;
  if (row.builtIn !== null) return `:builtin:${row.builtIn.id}`;
  return null;
}

function resolveSkillRowDiffingIds(
  row: ListRow,
  rowOverrides: SkillRowOverrides | null,
): readonly string[] {
  if (rowOverrides === null || !reachesWholeEnvironment(row.places)) return [];
  const suffix = skillOverrideSuffix(row);
  if (suffix === null) return [];
  return diffingHostIdsForKeySuffix(
    rowOverrides.summary,
    ["skill_provider_toggle"],
    suffix,
  );
}

function SkillRowChips(props: { readonly row: ListRow }): ReactNode {
  const { row } = props;
  return (
    <span className="col-span-2 col-start-1 row-start-3 flex min-w-0 items-center gap-1.5 overflow-hidden @min-[28rem]/skills:col-span-1 @min-[28rem]/skills:col-start-3 @min-[28rem]/skills:row-start-1 @min-[28rem]/skills:justify-end">
      {row.notInUse === null ? null : (
        <NotInUse row={row} usedInstead={row.notInUse.usedInstead} />
      )}
      {row.source === null ? null : (
        <>
          {row.source.kind === "built_in" ? (
            <TextChip
              text="Built-in"
              tooltip="Shipped with the app."
              truncate={false}
            />
          ) : (
            <TextChip
              text={`From ${row.source.label}`}
              tooltip={`Imported from ${row.source.label}.`}
              truncate
            />
          )}
          {row.customized ? (
            <TextChip
              text="Customized"
              tooltip={
                row.source.kind === "built_in"
                  ? "This environment has its own version. Traycer's updates wait for approval."
                  : `Updates from ${row.source.label} wait for approval.`
              }
              truncate={false}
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

/**
 * A row opens its skill. The optional Differs link sits beside the button.
 * Wide, the name's column is as wide on every row, so the descriptions start
 * together. Under 28rem the name keeps the row's width beside who changed it,
 * and the description and the chips each take a line of their own. There the
 * name's column is sized to the name first and who changed it takes the rest:
 * a grid fills a content-sized column before a `1fr` one, so the other way
 * round a long author squeezed the name to nothing. Who changed it keeps
 * 4.5rem, as on the wide row, for its mark and age.
 */
function SkillListEntry(props: {
  readonly row: ListRow;
  readonly rowOverrides: SkillRowOverrides | null;
  readonly onOpen: () => void;
}): ReactNode {
  const { row } = props;
  const justAdded = useJustAddedSkillStore(
    (state) => row.skill !== null && state.skillId === row.skill.skillId,
  );
  const diffingIds = resolveSkillRowDiffingIds(row, props.rowOverrides);
  const mainButton = (
    <button
      type="button"
      onClick={props.onOpen}
      className={cn(
        justAdded && "skill-row-added",
        diffingIds.length === 0
          ? "w-full border-t border-border/60"
          : "min-w-0 flex-1",
        "grid grid-cols-[minmax(0,max-content)_minmax(4.5rem,1fr)] items-center gap-x-4 gap-y-0.5 px-3 py-1.5 text-left text-ui-sm outline-none hover:bg-foreground/5 focus-visible:bg-foreground/5 focus-visible:ring-2 focus-visible:ring-ring/50 focus-visible:ring-inset @min-[28rem]/skills:h-10 @min-[28rem]/skills:grid-cols-[min(12rem,30%)_minmax(0,1fr)_auto_minmax(4.5rem,min(24%,12rem))] @min-[28rem]/skills:py-0",
      )}
    >
      <span className="col-start-1 row-start-1 flex min-w-0 items-center gap-1.5 font-medium">
        {row.waiting.length === 0 ? null : (
          <SkillWaitingDot
            fromTraycer={row.waiting.some((change) => change.by.traycer)}
          />
        )}
        <span
          className={cn(
            "truncate",
            row.notInUse !== null && "text-muted-foreground",
          )}
        >
          {row.name}
        </span>
        {row.mode === "frozen" ? (
          <TooltipWrapper
            label={frozenLockTooltip(row.owner.kind === "user")}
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
      <SkillRowChips row={row} />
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
  if (diffingIds.length === 0 || props.rowOverrides === null) {
    return mainButton;
  }
  return (
    <div className="flex items-center border-t border-border/60">
      {mainButton}
      <div className="shrink-0 pr-3">
        <DiffersOnLink
          hosts={props.rowOverrides.hosts}
          diffingHostIds={diffingIds}
          tab="providers"
          providerId={null}
          segment="skills"
          focusKey={row.skill?.skillId ?? row.builtIn?.id ?? row.name}
          returnTo={{
            section: "skills",
            label: "Skills",
            providerId: null,
          }}
          hostFilterLabel={row.name}
          className={undefined}
        />
      </div>
    </div>
  );
}

function TextChip(props: {
  readonly text: string;
  readonly tooltip: string;
  readonly truncate: boolean;
}): ReactNode {
  return (
    <TooltipWrapper
      label={props.tooltip}
      side="top"
      sideOffset={undefined}
      align="end"
    >
      {props.truncate ? (
        <Badge variant="muted" className="min-w-0 max-w-full shrink">
          <span className="truncate">{props.text}</span>
        </Badge>
      ) : (
        <Badge variant="muted" className="shrink-0">
          {props.text}
        </Badge>
      )}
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
 * one waits. Its reviewer reviews a change; anyone else may view it.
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
          count={lines.length}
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
      {lines.map((line) => (
        <WaitingLineRow
          key={`${line.skill.skillId}:${line.change.version}`}
          skill={line.skill}
          change={line.change}
          opens={line.opens}
          onOpenSkill={() => props.onOpenSkill(line.skill, line.change.version)}
          onOpenReview={() =>
            props.onOpenReview(line.skill.skillId, line.change.version)
          }
        />
      ))}
    </section>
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
