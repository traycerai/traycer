import { useEffect, useRef, type ReactNode } from "react";
import { DiffersOnLink } from "@/components/settings/environment/environment-host-controls";
import {
  diffingHostIdsForKeySuffix,
  type EnvironmentOverrideHost,
} from "@/components/settings/environment/environment-host-controls-model";
import { TooltipWrapper } from "@/components/ui/tooltip-wrapper";
import {
  skillName,
  type ListedSkill,
  type SkillWithCopy,
  type WaitingChange,
} from "@/lib/skill-store/skill-store-answers";
import {
  needsApproval,
  skillModeLabel,
  sourceUpdateName,
} from "@/lib/skill-store/skill-store-words";
import type { BotPlace } from "@/lib/skill-store/skill-store-words";
import type { SkillsPickEnvironment } from "@/lib/skill-store/skills-pick";
import { cn } from "@/lib/utils";
import { useJustAddedSkillStore } from "@/stores/settings/just-added-skill-store";
import type { HostOverrideSummaryHostRead } from "@traycer-clients/shared/environment/host-overrides";
import { PlaceName, PlacesCell } from "./places-cell";
import { UPDATES_WITH_THE_APP } from "./skill-dialog-words";
import { placeKey, whoKeys, type ListRow } from "./skill-list-model";
import type { ValueColumn } from "./skill-list-view";
import { SkillSettingPicker } from "./skill-setting-picker";
import {
  SkillSwitchAndBin,
  TraycerSkillSwitchAndBin,
} from "./skill-switch-and-bin";
import { fromValue, sourceValue, type PlaceValue } from "./skill-table-model";
import {
  RowControls,
  RowControlsPart,
  RowOpener,
  RowTick,
  TableRow,
  type TableColumns,
} from "./skill-table-parts";
import { SkillValueMark, SkillValueName } from "./skill-value-mark";
import { SkillWaitingDot } from "./skill-waiting-dot";

/** What the environment's computers set differently, for the "Differs on …" beside a skill. */
export interface SkillRowOverrides {
  readonly hosts: readonly EnvironmentOverrideHost[];
  readonly summary: readonly HostOverrideSummaryHostRead[] | undefined;
}

/**
 * One skill: a press on its row opens it, and its box, mode, switch and bin
 * stand in cells of their own. Under 36rem the name keeps the row's width
 * beside the switch and the bin, and the rest stands on a line under it.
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
  /** Null for one the person can do nothing with but read. */
  readonly tick: { readonly on: boolean; readonly toggle: () => void } | null;
  readonly onOpen: () => void;
  readonly onReview: (skill: SkillWithCopy, change: WaitingChange) => void;
}): ReactNode {
  const { environment, row, bot, under, added, tick } = props;
  const { skill } = row;
  const element = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (added) element.current?.scrollIntoView({ block: "nearest" });
  }, [added]);
  const tinted = useJustAddedSkillStore(
    (state) => skill !== null && state.skillIds.has(skill.skillId),
  );
  return (
    <TableRow
      ref={element}
      columns={props.columns}
      rowIndex={props.rowIndex}
      onOpen={props.onOpen}
      ticked={tick !== null && tick.on}
      className={cn(
        "scroll-my-12 grid-cols-[1rem_minmax(0,1fr)] @3xs/skills:grid-cols-[1rem_minmax(0,1fr)_auto]",
        tinted && "skill-row-added",
      )}
    >
      <RowControls className="flex self-start pt-1 @xl/skills:self-center @xl/skills:pt-0">
        {tick === null ? null : (
          <RowTick
            label={`Select ${row.name}`}
            ticked={tick.on}
            disabled={false}
            onTick={tick.toggle}
          />
        )}
      </RowControls>
      <NameCell row={row} />
      <span className="col-span-2 row-start-2 @3xs/skills:col-start-2 flex min-w-0 flex-wrap items-center gap-x-3 gap-y-1 @xl/skills:contents">
        {bot === null ? (
          <PlacesCell
            environment={environment}
            places={row.places}
            className="@xl/skills:col-start-3"
            // The heading says it all only where it is the row's one place.
            said={
              under?.column === "who" &&
              whoKeys(row).every((key) => key === under.key)
            }
          />
        ) : (
          <FromCell
            bot={bot}
            from={fromValue(environment, bot, row)}
            said={under?.column === "from"}
          />
        )}
        <SourceCell
          environment={environment}
          row={row}
          blank={under?.column === "source"}
        />
        {skill === null ? (
          <TooltipWrapper
            label={UPDATES_WITH_THE_APP}
            side="top"
            sideOffset={undefined}
            align="start"
          >
            <span
              role="cell"
              className="ms-auto shrink-0 ps-2.5 text-ui-xs text-muted-foreground @xl/skills:col-start-5 @xl/skills:row-start-1 @xl/skills:ms-0 @xl/skills:justify-self-start"
            >
              {skillModeLabel(row.setting)}
            </span>
          </TooltipWrapper>
        ) : (
          <RowControls className="ms-auto flex min-w-0 @3xs/skills:shrink-0 @xl/skills:col-start-5 @xl/skills:row-start-1 @xl/skills:ms-0 @xl/skills:shrink">
            <SkillSettingPicker
              environmentId={environment.environmentId}
              skill={skill}
              look="quiet"
              onReview={(change) => props.onReview(skill, change)}
            />
          </RowControls>
        )}
      </span>
      <span role="cell" className="contents">
        <RowControlsPart className="flex justify-end @max-3xs/skills:col-span-full @3xs/skills:col-start-3 @3xs/skills:row-start-1 @xl/skills:col-start-6">
          {skill === null ? (
            <TraycerSkillSwitchAndBin
              place="row"
              environment={environment}
              bot={bot}
              name={row.name}
              off={row.off}
            />
          ) : (
            <SkillSwitchAndBin
              place="row"
              environment={environment}
              bot={bot}
              skill={skill}
              onDeleted={() => undefined}
            />
          )}
        </RowControlsPart>
        <DiffersOn row={row} overrides={props.overrides} />
      </span>
    </TableRow>
  );
}

function NameCell(props: { readonly row: ListRow }): ReactNode {
  const { row } = props;
  const sourceUpdate = row.waiting
    .map(sourceUpdateName)
    .find((publisher): publisher is string => publisher !== null);
  return (
    <span role="cell" className="col-start-2 row-start-1 flex min-w-0 flex-col">
      <span className="flex min-w-0 items-center gap-1.5 font-medium @max-3xs/skills:flex-wrap">
        {row.waiting.length === 0 ? null : (
          <SkillWaitingDot
            words={
              sourceUpdate === undefined
                ? needsApproval(row.waiting.length)
                : `${sourceUpdate} has an update.`
            }
          />
        )}
        <RowOpener
          rowKey={row.key}
          className={cn(
            (row.notInUse !== null || row.off !== null) &&
              "text-muted-foreground",
          )}
        >
          {row.name}
        </RowOpener>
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

/** Where the bot has the skill from. The cell stays empty for its own ones, which a screen reader is told. */
function FromCell(props: {
  readonly bot: BotPlace;
  readonly from: PlaceValue;
  /** The heading over the row says it already. */
  readonly said: boolean;
}): ReactNode {
  const { from } = props;
  return (
    <span
      role="cell"
      className="flex min-w-0 text-ui-xs text-muted-foreground @xl/skills:col-start-3 @xl/skills:row-start-1"
    >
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
    <span
      role="cell"
      className="flex min-w-0 text-ui-xs text-muted-foreground @xl/skills:col-start-4 @xl/skills:row-start-1"
    >
      {props.blank ? null : (
        <TooltipWrapper
          label={mark?.kind === "repository" ? label : null}
          side="top"
          sideOffset={undefined}
          align="start"
        >
          <span className="flex min-w-0 items-center gap-1">
            {mark === null ? null : <SkillValueMark mark={mark} />}
            <SkillValueName mark={mark} name={label} />
          </span>
        </TooltipWrapper>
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
    <RowControlsPart className="col-span-full flex @3xs/skills:col-start-2 @3xs/skills:row-start-3 @xl/skills:row-start-2">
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
    </RowControlsPart>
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
