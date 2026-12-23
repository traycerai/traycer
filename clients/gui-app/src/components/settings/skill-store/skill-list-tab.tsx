import { useDeferredValue, useRef, type ReactNode, type Ref } from "react";
import { Search } from "lucide-react";
import { useEnvironmentOverrideHosts } from "@/components/settings/environment/environment-host-controls-model";
import { ClearFiltersButton } from "@/components/home/toolbar/clear-filters-button";
import {
  InputGroup,
  InputGroupAddon,
  InputGroupInput,
} from "@/components/ui/input-group";
import { useHostOverridesSummaryReadQuery } from "@/hooks/environment/use-host-overrides-summary-query";
import { isCoarsePointer } from "@/hooks/ui/use-coarse-pointer";
import type { SkillsPickEnvironment } from "@/lib/skill-store/skills-pick";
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
import { tableContents, ticksInTable } from "./skill-table-model";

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
  // The table follows a moment later, so the search stays quick to type in
  // over thousands of skills.
  const shown = useDeferredValue(props.view);
  const table = tableContents(environment, props.rows, shown.offered);
  const view = { ...shown, ticks: ticksInTable(table, shown.ticks) };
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
      <div className="flex min-w-0 flex-wrap items-center gap-2">
        <SkillSearch
          field={searchField}
          value={props.view.search}
          onChange={(search) => onView((set) => ({ ...set, search }))}
        />
        <SkillGroupByMenu
          groupBy={props.view.groupBy}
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
      </div>
      <SkillTable
        table={table}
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

function SkillSearch(props: {
  readonly field: Ref<HTMLInputElement>;
  readonly value: string;
  readonly onChange: (value: string) => void;
}): ReactNode {
  return (
    <InputGroup className="h-8 w-full sm:max-w-60">
      <InputGroupAddon align="inline-start">
        <Search className="size-3.5" aria-hidden />
      </InputGroupAddon>
      <InputGroupInput
        ref={props.field}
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
