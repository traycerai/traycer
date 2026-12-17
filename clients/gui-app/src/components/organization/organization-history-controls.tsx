import { labelNameKey } from "@traycer/protocol/host/organization/label-name";
import { useHostQuery } from "@/hooks/host/use-host-query";
import { MoreHorizontal, Tag } from "lucide-react";
import {
  useOrganization,
  organizationPreflight,
} from "@/hooks/organization/organization-context";
import { LIST_CLOUD_TASKS_REQUEST } from "@/lib/cloud-epic-tasks-query";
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
  return <LabelHistoryFilters {...props} />;
}
type OrganizationFilterProps = {
  readonly search: HistorySearchState;
  readonly onSearchChange: (patch: HistorySearchPatch) => void;
};
function LabelHistoryFilters(props: OrganizationFilterProps) {
  const organization = useOrganization();
  const client = organization?.client ?? null;
  const facets = useHostQuery({
    client,
    method: "organization.history",
    params: { ...LIST_CLOUD_TASKS_REQUEST, limit: 1, filters: null },
    cacheKeyIdentity: [organization?.userId ?? null],
    preflight: organizationPreflight(
      client,
      organization?.userId ?? null,
      "organization.history",
    ),
    options: { enabled: organization?.supported === true, staleTime: 30_000 },
  });
  const selectedLabels = props.search.labelNames ?? [];
  const selectedLabelKeys = new Set(selectedLabels.map(labelNameKey));
  const labelNames = [
    ...new Map(
      [
        ...selectedLabels,
        ...(facets.data?.organizationFacets?.labelNames ?? []),
      ].map((name) => [labelNameKey(name), name]),
    ),
  ].sort(([, a], [, b]) => a.localeCompare(b));
  return (
    <FilterSection
      label="Labels"
      trailing={
        selectedLabelKeys.size > 1 ? (
          <MatchModeToggle
            value={props.search.labelMode ?? "any"}
            selectedLabel="labels"
            onChange={(labelMode) => props.onSearchChange({ labelMode })}
          />
        ) : null
      }
    >
      <div className="max-h-44 overflow-y-auto">
        {labelNames.map(([key, name]) => (
          <FilterOption
            key={key}
            label={name}
            truncateLabelFromStart={false}
            count={undefined}
            checked={selectedLabelKeys.has(key)}
            onToggle={() =>
              props.onSearchChange({
                labelNames: selectedLabelKeys.has(key)
                  ? selectedLabels.filter(
                      (selected) => labelNameKey(selected) !== key,
                    )
                  : [...selectedLabels, name],
              })
            }
          />
        ))}
        <LabelFilterStatus
          pending={facets.isPending}
          failed={facets.isError}
          empty={labelNames.length === 0}
        />
      </div>
    </FilterSection>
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
