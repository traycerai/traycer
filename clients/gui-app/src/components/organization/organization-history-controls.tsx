import { useId, type ReactNode } from "react";
import type { TaskKind } from "@traycer/protocol/host/epic/task-kind";
import { labelNameKey } from "@traycer/protocol/host/organization/label-name";
import { useHostQuery } from "@/hooks/host/use-host-query";
import { useHostNegotiatedMethodVersion } from "@/hooks/host/use-host-negotiated-method-version";
import { MoreHorizontal, Tag } from "lucide-react";
import {
  useOrganization,
  organizationPreflight,
  type OrganizationContextValue,
} from "@/hooks/organization/organization-context";
import { LIST_CLOUD_TASKS_REQUEST } from "@/lib/cloud-epic-tasks-query";
import { negotiatedOrganizationHistorySupportsTaskKinds } from "@/lib/cloud-epic-tasks-query/task-kinds-filter-admission";
import type {
  HistorySearchPatch,
  HistorySearchState,
} from "@/lib/history-search";
import { Button } from "@/components/ui/button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { MatchModeToggle } from "@/components/home/toolbar/match-mode-toggle";
import {
  FilterSection,
  FilterOption,
} from "@/components/epics/history-filter-section";
import { FactoryBadge } from "@/components/task-bots/factory-badge";

export function OrganizationHistoryOverflow() {
  const organization = useOrganization();
  if (!organization?.supported) return null;
  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <Button variant="ghost" size="icon-sm" aria-label="History options">
          <MoreHorizontal />
        </Button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end">
        <DropdownMenuItem
          onSelect={() => organization.openDialog({ kind: "manage-labels" })}
        >
          <Tag />
          Manage Labels
        </DropdownMenuItem>
      </DropdownMenuContent>
    </DropdownMenu>
  );
}
export function OrganizationHistoryFilters(props: {
  readonly search: HistorySearchState;
  readonly onSearchChange: (patch: HistorySearchPatch) => void;
}) {
  const organization = useOrganization();
  if (!organization?.supported) return null;
  return (
    <LabelHistoryFilters
      organization={organization}
      search={props.search}
      onSearchChange={props.onSearchChange}
    />
  );
}
type OrganizationFilterProps = {
  readonly organization: OrganizationContextValue;
  readonly search: HistorySearchState;
  readonly onSearchChange: (patch: HistorySearchPatch) => void;
};
function LabelHistoryFilters(props: OrganizationFilterProps) {
  const { organization, search, onSearchChange } = props;
  const { client, userId } = organization;
  const historyVersion = useHostNegotiatedMethodVersion(
    client,
    "organization.history",
  );
  const supportsTaskKinds =
    negotiatedOrganizationHistorySupportsTaskKinds(historyVersion);
  const facets = useHostQuery({
    client,
    method: "organization.history",
    params: { ...LIST_CLOUD_TASKS_REQUEST, limit: 1, filters: null },
    cacheKeyIdentity: [userId],
    preflight: organizationPreflight(client, userId, "organization.history"),
    options: { enabled: true, staleTime: 30_000 },
  });
  const model = buildHistoryLabelFilterModel(
    search,
    facets.data?.organizationFacets?.labelNames ?? [],
    supportsTaskKinds,
  );
  return (
    <FilterSection
      label="Labels"
      trailing={
        model.totalSelectedCount > 1 ? (
          <MatchModeToggle
            value={search.labelMode ?? "any"}
            selectedLabel="labels"
            onChange={(labelMode) => onSearchChange({ labelMode })}
          />
        ) : null
      }
    >
      <div className="flex max-h-44 flex-col gap-0.5 overflow-y-auto">
        {model.hasSystemLabels ? (
          <SystemLabelFilterGroup
            showFactory={model.showFactory}
            factorySelected={model.factorySelected}
            onToggleFactory={() =>
              onSearchChange({
                taskKinds: toggleTaskKind(model.selectedTaskKinds, "factory"),
              })
            }
            systemLabels={model.systemLabels}
            selectedLabelKeys={model.selectedLabelKeys}
            onToggleLabel={(key, name) =>
              onSearchChange({
                labelNames: toggleLabelName(model.selectedLabels, key, name),
              })
            }
          />
        ) : null}
        {model.hasSystemLabels && model.hasCustomLabels ? (
          <div role="separator" className="my-1 h-px bg-border" />
        ) : null}
        {model.hasCustomLabels ? (
          <CustomLabelFilterGroup
            labels={model.customLabels}
            selectedLabelKeys={model.selectedLabelKeys}
            onToggleLabel={(key, name) =>
              onSearchChange({
                labelNames: toggleLabelName(model.selectedLabels, key, name),
              })
            }
          />
        ) : null}
        <LabelFilterStatus
          pending={facets.isPending}
          failed={facets.isError}
          empty={!model.hasSystemLabels && !model.hasCustomLabels}
        />
      </div>
    </FilterSection>
  );
}
type LabelEntry = readonly [key: string, name: string];
function toggleLabelName(
  selectedLabels: ReadonlyArray<string>,
  key: string,
  name: string,
): ReadonlyArray<string> {
  return selectedLabels.some((selected) => labelNameKey(selected) === key)
    ? selectedLabels.filter((selected) => labelNameKey(selected) !== key)
    : [...selectedLabels, name];
}
function toggleTaskKind(
  selectedTaskKinds: ReadonlyArray<TaskKind>,
  kind: TaskKind,
): ReadonlyArray<TaskKind> {
  return selectedTaskKinds.includes(kind)
    ? selectedTaskKinds.filter((selected) => selected !== kind)
    : [...selectedTaskKinds, kind];
}
function buildHistoryLabelFilterModel(
  search: HistorySearchState,
  facetLabels: ReadonlyArray<string>,
  supportsTaskKinds: boolean,
) {
  const selectedTaskKinds = search.taskKinds ?? [];
  const selectedTaskKindSet = new Set(selectedTaskKinds);
  const factorySelected = selectedTaskKindSet.has("factory");
  const showFactory = supportsTaskKinds || factorySelected;
  const selectedLabels = search.labelNames ?? [];
  const selectedLabelKeys = new Set(selectedLabels.map(labelNameKey));
  const { systemLabels, customLabels } = partitionHistoryLabels(
    selectedLabels,
    selectedLabelKeys,
    facetLabels,
  );
  const hasSystemLabels = showFactory || systemLabels.length > 0;
  const hasCustomLabels = customLabels.length > 0;
  return {
    selectedTaskKinds,
    factorySelected,
    showFactory,
    selectedLabels,
    selectedLabelKeys,
    systemLabels,
    customLabels,
    hasSystemLabels,
    hasCustomLabels,
    totalSelectedCount: selectedTaskKindSet.size + selectedLabelKeys.size,
  };
}
function partitionHistoryLabels(
  selectedLabels: ReadonlyArray<string>,
  selectedLabelKeys: ReadonlySet<string>,
  facetLabels: ReadonlyArray<string>,
): {
  readonly systemLabels: ReadonlyArray<LabelEntry>;
  readonly customLabels: ReadonlyArray<LabelEntry>;
} {
  const uniqueLabels = [
    ...new Map(
      [...selectedLabels, ...facetLabels].map((name) => [
        labelNameKey(name),
        name,
      ]),
    ),
  ].sort(([, a], [, b]) => a.localeCompare(b));
  let importedLabel: LabelEntry | undefined;
  let automationLabel: LabelEntry | undefined;
  const customLabels: LabelEntry[] = [];
  for (const entry of uniqueLabels) {
    if (entry[0] === "imported") {
      importedLabel = entry;
    } else if (entry[0] === "automation") {
      // Retired system label: suppress from facets when unselected, and keep
      // under System labels only if a saved filter still carries it.
      if (selectedLabelKeys.has(entry[0])) automationLabel = entry;
    } else {
      customLabels.push(entry);
    }
  }
  const systemLabels: LabelEntry[] = [];
  if (importedLabel !== undefined) systemLabels.push(importedLabel);
  if (automationLabel !== undefined) systemLabels.push(automationLabel);
  return { systemLabels, customLabels };
}
function SystemLabelFilterGroup(props: {
  readonly showFactory: boolean;
  readonly factorySelected: boolean;
  readonly onToggleFactory: () => void;
  readonly systemLabels: ReadonlyArray<LabelEntry>;
  readonly selectedLabelKeys: ReadonlySet<string>;
  readonly onToggleLabel: (key: string, name: string) => void;
}): ReactNode {
  return (
    <LabelFilterGroup heading="System labels">
      {props.showFactory ? (
        <FilterOption
          label="Factory"
          truncateLabelFromStart={false}
          count={undefined}
          leadingIcon={<FactoryBadge color={null} className={undefined} />}
          trailing={<SystemLabelTag />}
          checked={props.factorySelected}
          onToggle={props.onToggleFactory}
        />
      ) : null}
      {props.systemLabels.map(([key, name]) => (
        <FilterOption
          key={key}
          label={name}
          truncateLabelFromStart={false}
          count={undefined}
          leadingIcon={undefined}
          trailing={<SystemLabelTag />}
          checked={props.selectedLabelKeys.has(key)}
          onToggle={() => props.onToggleLabel(key, name)}
        />
      ))}
    </LabelFilterGroup>
  );
}
function CustomLabelFilterGroup(props: {
  readonly labels: ReadonlyArray<LabelEntry>;
  readonly selectedLabelKeys: ReadonlySet<string>;
  readonly onToggleLabel: (key: string, name: string) => void;
}): ReactNode {
  return (
    <LabelFilterGroup heading="Your & shared labels">
      {props.labels.map(([key, name]) => (
        <FilterOption
          key={key}
          label={name}
          truncateLabelFromStart={false}
          count={undefined}
          leadingIcon={undefined}
          trailing={undefined}
          checked={props.selectedLabelKeys.has(key)}
          onToggle={() => props.onToggleLabel(key, name)}
        />
      ))}
    </LabelFilterGroup>
  );
}
function LabelFilterGroup(props: {
  readonly heading: string;
  readonly children: ReactNode;
}): ReactNode {
  const headingId = useId();
  return (
    <div
      role="group"
      aria-labelledby={headingId}
      className="flex flex-col gap-0.5"
    >
      <p
        id={headingId}
        className="px-1.5 pt-1 pb-0.5 text-ui-xs font-medium text-muted-foreground"
      >
        {props.heading}
      </p>
      {props.children}
    </div>
  );
}
function SystemLabelTag(): ReactNode {
  return (
    <span
      aria-hidden="true"
      className="shrink-0 text-ui-xs whitespace-nowrap text-muted-foreground"
    >
      System
    </span>
  );
}
function LabelFilterStatus(props: {
  readonly pending: boolean;
  readonly failed: boolean;
  readonly empty: boolean;
}) {
  let message: string | null = null;
  if (props.pending) message = "Loading labels…";
  else if (props.failed)
    message = "Labels couldn't be loaded. Reopen to retry.";
  else if (props.empty) message = "No labels yet";
  if (message === null) return null;
  return (
    <p role="status" className="px-1 py-1.5 text-ui-xs text-muted-foreground">
      {message}
    </p>
  );
}
