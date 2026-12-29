import type { ReactNode } from "react";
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
  BY_PROVIDERS,
  INSTALLED_FILTERS,
  INSTALLED_GROUPINGS,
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
import { underHeadings } from "./under-headings";
import { useTableRows, type KeptRowsView } from "./use-table-rows";

const COLUMNS: TableColumns = {
  grid: "@xl/skills:grid-cols-[minmax(0,1fr)_minmax(0,1.3fr)_minmax(0,1.7fr)]",
  count: 3,
};

/** Without "Found by", which the headings say. */
const COLUMNS_UNDER_PROVIDERS: TableColumns = {
  grid: "@xl/skills:grid-cols-[minmax(0,1fr)_minmax(0,1.6fr)]",
  count: 2,
};

/** The table, a line of its own under its search, beside which the computer's picker has room. Without `skills` only what is `over` it stands. */
export function InstalledTable(props: {
  readonly skills: readonly InstalledSkill[];
  readonly kept: KeptRowsView;
  /** What stands under the search and over the table; null for nothing. */
  readonly over: ReactNode;
}): ReactNode {
  const table = useTableRows({
    rows: props.skills,
    wordsOf: installedWords,
    filterBy: INSTALLED_FILTERS,
    groupings: INSTALLED_GROUPINGS,
    kept: props.kept,
  });
  const underProviders = table.groupBy === BY_PROVIDERS;
  const ungrouped = underProviders ? COLUMNS_UNDER_PROVIDERS : COLUMNS;
  const columns = table.groupBy === null ? ungrouped : underHeadings(ungrouped);
  const heads = underProviders
    ? ["Skill", "Folder"]
    : ["Skill", "Found by", "Folder"];
  const isEmpty = props.skills.length === 0;
  return (
    <>
      {isEmpty ? null : (
        <div className="flex min-w-0 basis-full flex-col gap-4 sm:flex-1">
          <TableRowsTools
            table={table}
            searchLabel="Search installed skills"
            beside={20.75}
            countedAs={{ one: "skill", many: "skills" }}
            after={null}
          />
        </div>
      )}
      {props.over}
      {isEmpty ? null : (
        <div className="w-full">
          <TableBox label="Installed skills" rowCount={table.rowCount}>
            <div className="@max-xl/skills:sr-only">
              <TableHeads columns={columns}>
                {heads.map((head) => (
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
                columns={columns}
                noneMatch="No skills match."
                renderRow={(skill, rowIndex) => (
                  <InstalledRow
                    key={skill.path}
                    skill={skill}
                    rowIndex={rowIndex}
                    columns={columns}
                    foundBy={
                      underProviders ? null : (
                        <FoundBy providers={skill.foundBy} />
                      )
                    }
                  />
                )}
              />
            </div>
          </TableBox>
        </div>
      )}
    </>
  );
}

function InstalledRow(props: {
  readonly skill: InstalledSkill;
  readonly rowIndex: number;
  readonly columns: TableColumns;
  /** Its cell; null under a heading that says it. */
  readonly foundBy: ReactNode;
}): ReactNode {
  const { name, path } = props.skill;
  return (
    <TableRow
      columns={props.columns}
      rowIndex={props.rowIndex}
      onOpen={null}
      ticked={false}
      className="min-h-10 grid-cols-[minmax(0,1fr)] gap-y-0.5"
    >
      <span role="cell" className="flex min-w-0 font-medium">
        <TruncatedTextWithTooltip
          text={name}
          className="block min-w-0 wrap-anywhere @3xs/skills:truncate"
        />
      </span>
      {props.foundBy}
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

function FoundBy(props: {
  readonly providers: readonly ProviderId[];
}): ReactNode {
  const { providers } = props;
  const names = namesOf(providers);
  return (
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
        <SkillValueMark mark={{ kind: "providers", providerIds: providers }} />
        <span className="min-w-0 truncate">{names}</span>
      </span>
    </TooltipWrapper>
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
              ? "1 other provider has no skills here"
              : `${String(providers.length)} other providers have no skills here`}
          </Button>
        </PopoverTrigger>
        <PopoverContent align="start" className="w-[min(90vw,18rem)]">
          <PopoverTitle>No skills here</PopoverTitle>
          <ul className="grid grid-cols-2 gap-x-3 gap-y-1.5 text-ui-sm">
            {providers.map((providerId) => (
              <li
                key={providerId}
                className="flex min-w-0 items-center gap-1.5"
              >
                <SkillValueMark
                  mark={{ kind: "providers", providerIds: [providerId] }}
                />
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
