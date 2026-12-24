import { useRef, type ReactNode, type Ref } from "react";
import { Search } from "lucide-react";
import { useEnvironmentOverrideHosts } from "@/components/settings/environment/environment-host-controls-model";
import { ClearFiltersButton } from "@/components/home/toolbar/clear-filters-button";
import {
  InputGroup,
  InputGroupAddon,
  InputGroupInput,
} from "@/components/ui/input-group";
import { SETTINGS_STICKY_TOOLBAR } from "@/components/settings/settings-row-layout";
import { useHostOverridesSummaryReadQuery } from "@/hooks/environment/use-host-overrides-summary-query";
import { isCoarsePointer } from "@/hooks/ui/use-coarse-pointer";
import type { SkillsPickEnvironment } from "@/lib/skill-store/skills-pick";
import { cn } from "@/lib/utils";
import { SkillGroupByMenu } from "./skill-group-by-menu";
import type { ListRow } from "./skill-list-model";
import { SkillListRead } from "./skill-list-read";
import {
  AS_GROUPED,
  NO_TICKS,
  type ChangeSkillListView,
  type SkillListView,
} from "./skill-list-view";
import type { OpenOverList } from "./skill-open-selection";
import { SkillTable } from "./skill-table";
import {
  markedForBot,
  matchingRows,
  placeValue,
  tableContents,
  ticksInTable,
} from "./skill-table-model";

interface SkillListTabProps {
  readonly environment: SkillsPickEnvironment;
  /** The environment's; undefined until the list has answered. */
  readonly rows: readonly ListRow[] | undefined;
  /** The list could not be read; said beside the last list, or alone with none. */
  readonly failed: boolean;
  readonly onRetry: () => void;
  readonly view: SkillListView;
  readonly onView: ChangeSkillListView;
  readonly onOpen: (selection: OpenOverList) => void;
}

/** The Skills tab: every skill of the environment in one table, with its search and its grouping over it. */
export function SkillListTab(props: SkillListTabProps): ReactNode {
  const { rows } = props;
  return (
    <SkillListRead
      environmentName={props.environment.name}
      failed={props.failed}
      onRetry={props.onRetry}
    >
      {rows === undefined ? null : <SkillList {...props} rows={rows} />}
    </SkillListRead>
  );
}

function SkillList(
  props: SkillListTabProps & { readonly rows: readonly ListRow[] },
): ReactNode {
  const { environment, onView } = props;
  const { openedFor } = props.view;
  // Any change to "Who gets it" makes a new set, and the list is no longer
  // about that bot.
  const bot = openedFor?.who === props.view.ticks.who ? openedFor.bot : null;
  const table = tableContents(
    environment,
    bot === null ? props.rows : markedForBot(bot, props.rows),
    openedFor?.bot ?? null,
  );
  const view = { ...props.view, ticks: ticksInTable(table, props.view.ticks) };
  const matching = matchingRows(table, view.search, view.ticks, null);
  const searchField = useRef<HTMLInputElement>(null);
  // "Clear" goes with what it cleared, so the keyboard goes on from the
  // search. On a touch screen that would open the keyboard over the list.
  const clear: ChangeSkillListView = (change) => {
    onView(change);
    if (!isCoarsePointer()) searchField.current?.focus();
  };
  const hosts = useEnvironmentOverrideHosts();
  const summary = useHostOverridesSummaryReadQuery({
    environmentId: environment.environmentId,
    enabled: true,
  });
  const narrowed =
    view.groupBy !== null || view.ticks.who.size + view.ticks.source.size > 0;
  return (
    <>
      <div
        {...SETTINGS_STICKY_TOOLBAR}
        className={cn(SETTINGS_STICKY_TOOLBAR.className, "md:top-0")}
      >
        <div className="flex min-w-0 flex-wrap items-center gap-2 md:flex-nowrap">
          <SkillSearch
            field={searchField}
            value={view.search}
            onChange={(search) => onView((set) => ({ ...set, search }))}
          />
          <SkillGroupByMenu
            groupBy={view.groupBy}
            onGroupBy={(groupBy) =>
              onView((set) => ({ ...set, groupBy, folding: AS_GROUPED }))
            }
            onFold={(folding) => onView((set) => ({ ...set, folding }))}
          />
          {narrowed ? (
            <ClearFiltersButton
              onClick={() =>
                clear((set) => ({
                  ...set,
                  ticks: NO_TICKS,
                  groupBy: null,
                  folding: AS_GROUPED,
                }))
              }
            />
          ) : null}
          <span className="ms-auto shrink-0 text-ui-xs whitespace-nowrap text-muted-foreground tabular-nums">
            {countWords(matching.length, table.rows.length)}
          </span>
        </div>
      </div>
      {bot === null ? null : (
        <p className="text-ui-sm wrap-anywhere text-muted-foreground">
          Everything that reaches {placeValue(environment, bot).label}.
        </p>
      )}
      <SkillTable
        table={table}
        matching={matching}
        view={view}
        onView={onView}
        onClear={() =>
          clear((set) => ({ ...set, search: "", ticks: NO_TICKS }))
        }
        rowOverrides={{ hosts, summary: summary.data }}
        onOpen={props.onOpen}
      />
    </>
  );
}

/** "168 skills", or "3 of 168" while a search or a tick leaves some out. */
function countWords(shown: number, all: number): string {
  if (shown < all)
    return `${shown.toLocaleString()} of ${all.toLocaleString()}`;
  return all === 1 ? "1 skill" : `${all.toLocaleString()} skills`;
}

function SkillSearch(props: {
  readonly field: Ref<HTMLInputElement>;
  readonly value: string;
  readonly onChange: (value: string) => void;
}): ReactNode {
  const { field, value, onChange } = props;
  return (
    <InputGroup className="h-8 w-full min-w-0 sm:max-w-60">
      <InputGroupAddon align="inline-start">
        <Search className="size-3.5" aria-hidden />
      </InputGroupAddon>
      <InputGroupInput
        ref={field}
        type="search"
        value={value}
        onChange={(event) => onChange(event.target.value)}
        placeholder="Search skills"
        aria-label="Search skills"
        autoComplete="off"
        spellCheck={false}
      />
    </InputGroup>
  );
}
