import { useEffect, useRef, type ReactNode } from "react";
import { Lock } from "lucide-react";
import type { TaskKind } from "@traycer/protocol/host/epic/task-kind";
import { DiffersOnLink } from "@/components/settings/environment/environment-host-controls";
import {
  diffingHostIdsForKeySuffix,
  type EnvironmentOverrideHost,
} from "@/components/settings/environment/environment-host-controls-model";
import { TooltipWrapper } from "@/components/ui/tooltip-wrapper";
import {
  skillName,
  skillSourceOf,
  type ListedSkill,
  type SkillPlace,
} from "@/lib/skill-store/skill-store-answers";
import {
  A_CHANGE_IS_WAITING,
  frozenLockTooltip,
  skillModeLabel,
  sourceUpdateName,
} from "@/lib/skill-store/skill-store-words";
import type { BotPlace } from "@/lib/skill-store/skill-store-words";
import type { SkillsPickEnvironment } from "@/lib/skill-store/skills-pick";
import { cn } from "@/lib/utils";
import { useJustAddedSkillStore } from "@/stores/settings/just-added-skill-store";
import type { HostOverrideSummaryHostRead } from "@traycer-clients/shared/environment/host-overrides";
import { LastChanged } from "./changed-by";
import { placeKey, whoKeys, type ListRow } from "./skill-list-model";
import type { ValueColumn } from "./skill-list-view";
import {
  fromValue,
  placeValue,
  sourceValue,
  type PlaceValue,
} from "./skill-table-model";
import { TableRowButton, type TableColumns } from "./skill-table-parts";
import { SkillValueMark } from "./skill-value-mark";
import { SkillWaitingDot } from "./skill-waiting-dot";

/** What the environment's computers set differently, for the "Differs on …" beside a skill. */
export interface SkillRowOverrides {
  readonly hosts: readonly EnvironmentOverrideHost[];
  readonly summary: readonly HostOverrideSummaryHostRead[] | undefined;
}

/**
 * One skill. Its row opens it; "Differs on …" is a link of its own under the
 * row, so every row's columns line up. Under 36rem the name keeps the row's
 * width beside when it changed, and who gets it, or where a bot has it from,
 * stands with its source on a line under them.
 */
export function SkillTableRow(props: {
  readonly columns: TableColumns;
  readonly environment: SkillsPickEnvironment;
  /** Whose table the row is in; null in the whole list. */
  readonly bot: BotPlace | null;
  readonly row: ListRow;
  /** Which of the table's rows it is; its heads are the first. */
  readonly rowIndex: number;
  /** The heading it stands under, which its cell does not repeat; null without headings. */
  readonly under: { readonly column: ValueColumn; readonly key: string } | null;
  /** It was just added, first of those that were, so it comes into view. */
  readonly added: boolean;
  readonly overrides: SkillRowOverrides;
  readonly onOpen: () => void;
}): ReactNode {
  const { row, bot, under, added } = props;
  const element = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (added) element.current?.scrollIntoView({ block: "nearest" });
  }, [added]);
  const tinted = useJustAddedSkillStore(
    (state) => row.skill !== null && state.skillIds.has(row.skill.skillId),
  );
  return (
    <div
      ref={element}
      role="row"
      aria-rowindex={props.rowIndex}
      className="scroll-my-12 border-t border-border/60"
    >
      <div role="cell" aria-colspan={props.columns.count}>
        <TableRowButton
          columns={props.columns}
          onOpen={props.onOpen}
          className={cn(
            "grid-cols-[minmax(0,1fr)_auto]",
            tinted && "skill-row-added",
          )}
        >
          <NameCell row={row} />
          <span className="col-span-2 row-start-2 flex min-w-0 items-center justify-between gap-4 @xl/skills:contents">
            {bot === null ? (
              <WhoCell
                environment={props.environment}
                places={row.places}
                // The heading says it all only where it is the row's one place.
                said={
                  under?.column === "who" &&
                  whoKeys(row).every((key) => key === under.key)
                }
              />
            ) : (
              <FromCell
                bot={bot}
                from={fromValue(props.environment, bot, row)}
                said={under?.column === "from"}
              />
            )}
            <SourceCell
              environment={props.environment}
              row={row}
              blank={under?.column === "source"}
            />
          </span>
          <span className="col-start-2 row-start-1 flex min-w-0 self-start pt-0.5 @xl/skills:col-start-4 @xl/skills:self-center @xl/skills:pt-0">
            {row.lastChange === null ? (
              <span className="text-ui-xs text-muted-foreground">Traycer</span>
            ) : (
              <LastChanged {...row.lastChange} />
            )}
          </span>
        </TableRowButton>
        <DiffersOn row={row} overrides={props.overrides} />
      </div>
    </div>
  );
}

function NameCell(props: { readonly row: ListRow }): ReactNode {
  const { row } = props;
  const sourceUpdate = row.waiting
    .map(sourceUpdateName)
    .find((publisher): publisher is string => publisher !== null);
  return (
    <span className="col-start-1 row-start-1 flex min-w-0 flex-col">
      <span className="flex min-w-0 items-center gap-1.5 font-medium">
        {row.waiting.length === 0 ? null : (
          <SkillWaitingDot
            words={
              sourceUpdate === undefined
                ? A_CHANGE_IS_WAITING
                : `${sourceUpdate} has an update.`
            }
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
        {row.skill !== null && row.mode === "frozen" ? (
          <TooltipWrapper
            label={frozenLockTooltip(skillSourceOf(row.skill))}
            side="top"
            sideOffset={undefined}
            align="center"
          >
            <Lock
              role="img"
              aria-label={skillModeLabel("frozen")}
              className="size-3 shrink-0 text-muted-foreground"
            />
          </TooltipWrapper>
        ) : null}
        {row.notInUse === null ? null : (
          <NotInUse row={row} usedInstead={row.notInUse.usedInstead} />
        )}
      </span>
      <span className="truncate text-ui-xs text-muted-foreground">
        {row.descriptionLine}
      </span>
    </span>
  );
}

/** The cell has room for two names, cut where they are long; the rest are on hover. */
const PLACES_NAMED = 2;

/**
 * Who gets the skill: each place with its mark. All of them, with their kind,
 * are in the tooltip and the accessible text, since a cell in a button takes
 * no focus. The names stand in a grid, which cuts the longer one first where a
 * flex row would cut both.
 */
function WhoCell(props: {
  readonly environment: SkillsPickEnvironment;
  readonly places: readonly SkillPlace[];
  /** The heading over the row says it already. */
  readonly said: boolean;
}): ReactNode {
  const { environment, places } = props;
  const titles = places.map((place) => placeValue(environment, place).title);
  return (
    <span className="flex min-w-0 text-ui-xs text-muted-foreground @xl/skills:col-start-2 @xl/skills:row-start-1">
      {props.said ? (
        <span aria-hidden>{wholeTask(places)}</span>
      ) : (
        <TooltipWrapper
          label={
            <span className="whitespace-pre-line">{titles.join("\n")}</span>
          }
          side="top"
          sideOffset={undefined}
          align="start"
        >
          <span
            aria-hidden
            className="grid min-w-0 grid-flow-col items-center justify-start gap-2"
          >
            {places.slice(0, PLACES_NAMED).map((place) => (
              <PlaceName
                key={placeId(place)}
                place={placeValue(environment, place)}
              />
            ))}
            {places.length > PLACES_NAMED ? <span>…</span> : null}
          </span>
        </TooltipWrapper>
      )}
      <span className="sr-only">{titles.join(", ")}</span>
    </span>
  );
}

const WHOLE_TASK_LABEL: Readonly<Record<TaskKind, string>> = {
  task: "Whole task",
  factory: "Whole factory",
  assistant: "All of Tracy",
};

/** Under a task's heading an empty cell would look as if nobody gets the skill. */
function wholeTask(places: readonly SkillPlace[]): string | null {
  const [place] = places;
  if (place.kind !== "factory") return null;
  return WHOLE_TASK_LABEL[place.taskKind];
}

/** Told apart even where this person cannot open the places, which look the same. */
function placeId(place: SkillPlace): string {
  if (place.kind === "factory") return place.taskId;
  return place.kind === "bot"
    ? `${place.taskId ?? ""}:${place.chatId}`
    : place.kind;
}

function PlaceName({ place }: { readonly place: PlaceValue }): ReactNode {
  return (
    <span className="flex min-w-0 items-center gap-1">
      {place.mark === null ? null : <SkillValueMark mark={place.mark} />}
      <span className="min-w-0 truncate">{place.label}</span>
    </span>
  );
}

/** Where the bot has the skill from. The cell stays empty for its own ones, which a screen reader is told. */
function FromCell(props: {
  readonly bot: BotPlace;
  readonly from: PlaceValue;
  /** The heading over the row says it already. */
  readonly said: boolean;
}): ReactNode {
  const { from } = props;
  return (
    <span className="flex min-w-0 text-ui-xs text-muted-foreground @xl/skills:col-start-2 @xl/skills:row-start-1">
      {props.said || from.key === placeKey(props.bot) ? null : (
        <TooltipWrapper
          label={from.title}
          side="top"
          sideOffset={undefined}
          align="start"
        >
          <span aria-hidden className="flex min-w-0">
            <PlaceName place={from} />
          </span>
        </TooltipWrapper>
      )}
      <span className="sr-only">{from.title}</span>
    </span>
  );
}

function SourceCell(props: {
  readonly environment: SkillsPickEnvironment;
  readonly row: ListRow;
  readonly blank: boolean;
}): ReactNode {
  const { mark, label } = sourceValue(props.environment, props.row);
  return (
    <span className="flex min-w-0 items-center gap-1 text-ui-xs text-muted-foreground @xl/skills:col-start-3 @xl/skills:row-start-1">
      {props.blank ? null : (
        <>
          {mark === null ? null : <SkillValueMark mark={mark} />}
          <span className="min-w-0 truncate">{label}</span>
        </>
      )}
    </span>
  );
}

function DiffersOn(props: {
  readonly row: ListRow;
  readonly overrides: SkillRowOverrides;
}): ReactNode {
  const { row, overrides } = props;
  const diffingIds = diffingHostIdsForKeySuffix(
    overrides.summary,
    ["skill_provider_toggle"],
    row.skill === null ? `:builtin:${row.name}` : `:store:${row.skill.skillId}`,
  );
  if (diffingIds.length === 0) return null;
  return (
    <div className="flex px-3 pb-1.5">
      <DiffersOnLink
        hosts={overrides.hosts}
        diffingHostIds={diffingIds}
        tab="providers"
        providerId={null}
        segment="skills"
        focusKey={row.skill?.skillId ?? row.name}
        returnTo={{
          section: "skills",
          label: "Skills",
        }}
        hostFilterLabel={row.name}
        className={undefined}
      />
    </div>
  );
}

/**
 * The "not in use" mark: another skill of this name wins for every agent this
 * one reaches, or for the bot the list was opened for.
 */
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
      <span className="shrink-0 text-ui-xs font-normal text-muted-foreground">
        not in use
        <span className="sr-only"> {line}</span>
      </span>
    </TooltipWrapper>
  );
}
