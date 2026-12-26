import type { ReactElement, ReactNode } from "react";
import type { ProviderId } from "@traycer/protocol/host/provider-schemas";
import { TruncatedTextWithTooltip } from "@/components/settings/truncated-text-with-tooltip";
import { Button } from "@/components/ui/button";
import {
  Popover,
  PopoverContent,
  PopoverTitle,
  PopoverTrigger,
} from "@/components/ui/popover";
import { TooltipWrapper } from "@/components/ui/tooltip-wrapper";
import { providerDisplayName } from "@/lib/provider-ordering";
import {
  BY_PROVIDER,
  INSTALLED_VALUES,
  installedWords,
  namesOf,
  shortPath,
  type InstalledSkill,
} from "./installed-skills";
import {
  TableBox,
  TableHeads,
  TableRow,
  type TableColumns,
} from "./skill-table-parts";
import { SkillValueMark } from "./skill-value-mark";
import { TableRowsBody, TableRowsTools } from "./table-rows";
import { useTableRows } from "./use-table-rows";

const COLUMNS: TableColumns = {
  grid: "@xl/skills:grid-cols-[minmax(0,1fr)_minmax(0,1.3fr)_minmax(0,1.7fr)]",
  count: 3,
};

/** A folder that many providers share would have marks and no room for a name. */
const MOST_MARKS = 4;

const HEADS = ["Skill", "Found by", "Folder"];

export function InstalledTable(props: {
  readonly skills: readonly InstalledSkill[];
}): ReactNode {
  const table = useTableRows({
    rows: props.skills,
    wordsOf: installedWords,
    filterBy: INSTALLED_VALUES,
    groupings: INSTALLED_VALUES,
    opensGroupedBy: BY_PROVIDER,
  });
  return (
    <>
      <TableRowsTools
        table={table}
        searchLabel="Search installed skills"
        countedAs={{ one: "skill", many: "skills" }}
        before={null}
        after={null}
      />
      <TableBox label="Installed skills" rowCount={table.rowCount}>
        <div className="@max-xl/skills:sr-only">
          <TableHeads columns={COLUMNS}>
            {HEADS.map((head) => (
              <span key={head} role="columnheader">
                {head}
              </span>
            ))}
          </TableHeads>
        </div>
        {/* Narrow, only a screen reader has the heads, so the line over what comes first goes under the box's own. */}
        <div className="@max-xl/skills:-mt-px">
          <TableRowsBody
            table={table}
            columns={COLUMNS}
            noneMatch="No skills match."
            renderRow={drawInstalled}
          />
        </div>
      </TableBox>
    </>
  );
}

function drawInstalled(skill: InstalledSkill, rowIndex: number): ReactElement {
  return <InstalledRow key={skill.path} skill={skill} rowIndex={rowIndex} />;
}

function InstalledRow(props: {
  readonly skill: InstalledSkill;
  readonly rowIndex: number;
}): ReactNode {
  const { name, path, foundBy } = props.skill;
  const names = namesOf(foundBy);
  return (
    <TableRow
      columns={COLUMNS}
      rowIndex={props.rowIndex}
      onOpen={null}
      ticked={false}
      className="min-h-10 grid-cols-[minmax(0,1fr)] gap-y-0.5"
    >
      <span role="cell" className="flex min-w-0 font-medium">
        <TruncatedTextWithTooltip
          text={name}
          className="block min-w-0 truncate"
        />
      </span>
      <TooltipWrapper
        label={names}
        side="top"
        sideOffset={undefined}
        align="start"
      >
        <span
          role="cell"
          className="flex min-w-0 items-center gap-1.5 text-muted-foreground"
        >
          <span className="flex shrink-0 items-center gap-0.5">
            {foundBy.slice(0, MOST_MARKS).map((providerId) => (
              <SkillValueMark
                key={providerId}
                mark={{ kind: "provider", providerId }}
              />
            ))}
          </span>
          <span className="min-w-0 truncate">{names}</span>
        </span>
      </TooltipWrapper>
      <TooltipWrapper
        label={path}
        side="top"
        sideOffset={undefined}
        align="start"
      >
        <span
          role="cell"
          className="min-w-0 truncate font-mono text-ui-xs text-muted-foreground"
        >
          {shortPath(path)}
        </span>
      </TooltipWrapper>
    </TableRow>
  );
}

/** Under the table: how many providers read none, and which on a press. */
export function ProvidersWithoutSkills(props: {
  readonly providers: readonly ProviderId[];
}): ReactNode {
  const { providers } = props;
  if (providers.length === 0) return null;
  return (
    <div className="flex">
      <Popover>
        <PopoverTrigger asChild>
          <Button type="button" variant="quiet-link" size="inline-xs-wrap">
            {providers.length === 1
              ? "1 other provider has no skills on this computer"
              : `${String(providers.length)} other providers have no skills on this computer`}
          </Button>
        </PopoverTrigger>
        <PopoverContent align="start" className="w-[min(90vw,18rem)]">
          <PopoverTitle>No skills on this computer</PopoverTitle>
          <ul className="grid grid-cols-2 gap-x-3 gap-y-1.5 text-ui-sm">
            {providers.map((providerId) => (
              <li
                key={providerId}
                className="flex min-w-0 items-center gap-1.5"
              >
                <SkillValueMark mark={{ kind: "provider", providerId }} />
                <span className="truncate">
                  {providerDisplayName(providerId)}
                </span>
              </li>
            ))}
          </ul>
        </PopoverContent>
      </Popover>
    </div>
  );
}
