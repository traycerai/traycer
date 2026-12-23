import { FilterSection, FilterOption } from "./history-filter-section";
import { OrganizationHistoryFilters } from "@/components/organization/organization-history-controls";
import { useLayoutEffect, useRef, type ReactNode } from "react";
import { Button } from "@/components/ui/button";
import { Layers, User, Users } from "lucide-react";
import type { TaskKind } from "@traycer/protocol/host/epic/task-kind";
import {
  Popover,
  PopoverContent,
  PopoverTrigger,
} from "@/components/ui/popover";
import { MatchModeToggle } from "@/components/home/toolbar/match-mode-toggle";
import type {
  HistoryMatchMode,
  HistoryOwnershipScope,
  HistoryWorkspaceRef,
} from "@/components/home/data/home-page.data";
import {
  dedupSortWorkspaces,
  workspaceKey,
} from "@/components/home/data/home-page.data";
import type { HostDirectoryEntry } from "@traycer-clients/shared/host-client/host-directory";
import { useHostDirectoryList } from "@/hooks/host/use-host-directory-list-query";
import { useHostNegotiatedMethodVersion } from "@/hooks/host/use-host-negotiated-method-version";
import { EpicsFilterTrigger } from "@/components/epics/epics-filter-trigger";
import { FactoryBadge } from "@/components/task-bots/factory-badge";
import { useTaskListEnvironmentsRead } from "@/components/layout/tabs/side-strip/use-task-list-environments";
import type { HistoryFacets } from "@/hooks/home/use-history-query";
import { fitWholeRows } from "@/lib/dom/fit-whole-rows";
import { useOptionalHostClient } from "@/lib/host";
import { distinctMachineNames } from "@/lib/host/distinct-machine-names";
import {
  FoldedFilterChoices,
  LongFilterList,
  type LongFilterChoice,
} from "@/components/epics/history-long-filter-list";
import {
  MAX_HISTORY_ENVIRONMENT_IDS,
  negotiatedOrganizationHistorySupportsV14,
} from "@/lib/cloud-epic-tasks-query/environment-filter-admission";
import { negotiatedOrganizationHistorySupportsTaskKinds } from "@/lib/cloud-epic-tasks-query/task-kinds-filter-admission";
import {
  NO_HISTORY_FILTERS,
  type HistorySearchPatch,
  type HistorySearchState,
} from "@/lib/history-search";

interface EpicsFilterPopoverProps {
  readonly availableRepos: ReadonlyArray<string>;
  readonly availableWorkspaces: ReadonlyArray<HistoryWorkspaceRef>;
  readonly search: HistorySearchState;
  readonly onSearchChange: (patch: HistorySearchPatch) => void;
  readonly facets: HistoryFacets | undefined;
}

/** One row of the Hosts section. */
interface ChatHostOption {
  readonly hostId: string;
  readonly label: string;
  /** What the label leaves out, on hover. */
  readonly full: string | undefined;
}

interface ChatHostOptions {
  readonly named: ReadonlyArray<ChatHostOption>;
  /** The hosts no list names: only their ids tell them apart. */
  readonly unnamed: ReadonlyArray<ChatHostOption>;
}

interface EnvironmentFilterOption {
  readonly id: string;
  readonly label: string;
  readonly kind: "personal" | "team" | "unknown";
}

function environmentIconFor(kind: EnvironmentFilterOption["kind"]): ReactNode {
  if (kind === "personal")
    return <User className="size-3.5 shrink-0 text-muted-foreground" />;
  if (kind === "team")
    return <Users className="size-3.5 shrink-0 text-muted-foreground" />;
  return undefined;
}

const OWNERSHIP_OPTIONS: ReadonlyArray<{
  readonly value: HistoryOwnershipScope;
  readonly label: string;
}> = [
  { value: "mine", label: "Mine" },
  { value: "shared", label: "Shared" },
];

const TASK_KIND_OPTIONS: ReadonlyArray<{
  readonly value: TaskKind;
  readonly label: string;
}> = [
  { value: "task", label: "Task" },
  { value: "factory", label: "Factory" },
];

function historyFilterActiveCount(search: HistorySearchState): number {
  return (
    (search.taskKinds?.length ?? 0) +
    (search.labelNames?.length ?? 0) +
    (search.environmentIds?.length ?? 0) +
    search.ownershipScopes.length +
    search.repos.length +
    search.workspaces.length +
    search.chatHosts.length
  );
}

export function EpicsFilterPopover(props: EpicsFilterPopoverProps): ReactNode {
  const ownershipCounts = new Map(
    props.facets?.ownershipScopes.map((facet) => [facet.value, facet.count]) ??
      [],
  );
  const repoCounts = new Map(
    props.facets?.repos.map((facet) => [facet.label, facet.count]) ?? [],
  );
  const workspaceCounts = new Map(
    props.facets?.workspaces.map((facet) => [
      workspaceKey(facet.workspace),
      facet.count,
    ]) ?? [],
  );
  const repoOptions = Array.from(
    new Set([
      ...props.availableRepos,
      ...(props.facets?.repos.map((facet) => facet.label) ?? []),
      ...props.search.repos,
    ]),
  ).sort((left, right) => left.localeCompare(right));
  const workspaceOptions = dedupSortWorkspaces(
    props.availableWorkspaces,
    props.facets?.workspaces.map((facet) => facet.workspace) ?? [],
    props.search.workspaces,
  );
  const workspacePathCounts = countWorkspacePaths(workspaceOptions);
  const hostDirectory = useHostDirectoryList();
  const workspaceHostNames = hostNames(
    workspaceOptions.map((workspace) => workspace.hostId),
    hostDirectory.data ?? [],
  );
  const activeCount = historyFilterActiveCount(props.search);

  return (
    <Popover>
      <PopoverTrigger asChild>
        <EpicsFilterTrigger selectedCount={activeCount} />
      </PopoverTrigger>
      <PopoverContent
        layout="bare"
        align="end"
        className="w-[min(90vw,24rem)]"
        data-testid="epics-filter-popover"
      >
        <FilterList>
          {/* Short lists first: a long one would push them out of sight. */}
          <FilterSection label="Ownership" trailing={null}>
            {OWNERSHIP_OPTIONS.map((option) => (
              <FilterOption
                key={option.value}
                label={option.label}
                truncateLabel="end"
                fullLabel={undefined}
                count={ownershipCounts.get(option.value)}
                leadingIcon={undefined}
                trailing={undefined}
                checked={props.search.ownershipScopes.includes(option.value)}
                disabled={undefined}
                onToggle={() => {
                  props.onSearchChange({
                    ownershipScopes: withToggledValue(
                      props.search.ownershipScopes,
                      option.value,
                    ),
                  });
                }}
              />
            ))}
          </FilterSection>
          <TaskKindFilterSection
            search={props.search}
            onSearchChange={props.onSearchChange}
          />
          <OrganizationHistoryFilters
            search={props.search}
            onSearchChange={props.onSearchChange}
          />
          <EnvironmentFilterSection
            search={props.search}
            onSearchChange={props.onSearchChange}
          />
          <RepositoryFilterSection
            repos={repoOptions}
            counts={repoCounts}
            search={props.search}
            onSearchChange={props.onSearchChange}
          />
          <FilterSection
            label="Folders"
            trailing={
              props.search.workspaces.length > 1 ? (
                <MatchModeToggle
                  value={props.search.workspaceMode}
                  selectedLabel="folders"
                  onChange={(workspaceMode) => {
                    props.onSearchChange({ workspaceMode });
                  }}
                />
              ) : null
            }
          >
            {workspaceOptions.length === 0 ? (
              <p className="px-1 py-1.5 text-ui-xs text-muted-foreground">
                No folders yet
              </p>
            ) : (
              <LongFilterList
                things="folders"
                choices={workspaceOptions.map((workspace) => {
                  const key = workspaceKey(workspace);
                  const label = workspaceOptionLabel(
                    workspace,
                    workspacePathCounts,
                    workspaceHostNames,
                  );
                  const checked = props.search.workspaces.some(
                    (selected) => workspaceKey(selected) === key,
                  );
                  return {
                    key,
                    text: label,
                    checked,
                    node: (
                      <FilterOption
                        key={key}
                        label={label}
                        truncateLabel="middle"
                        fullLabel={label}
                        count={workspaceCounts.get(key)}
                        leadingIcon={undefined}
                        trailing={undefined}
                        checked={checked}
                        disabled={undefined}
                        onToggle={() => {
                          props.onSearchChange({
                            workspaces: withToggledWorkspace(
                              props.search.workspaces,
                              workspace,
                            ),
                          });
                        }}
                      />
                    ),
                  };
                })}
              />
            )}
          </FilterSection>
          <ChatHostFilterSection
            facets={props.facets}
            selected={props.search.chatHosts}
            matchMode={props.search.chatHostMode}
            onSearchChange={props.onSearchChange}
          />
          {activeCount === 0 ? null : (
            <Button
              type="button"
              variant="ghost"
              size="sm"
              className="w-full"
              onClick={() => props.onSearchChange(NO_HISTORY_FILTERS)}
            >
              Clear filters
            </Button>
          )}
        </FilterList>
      </PopoverContent>
    </Popover>
  );
}

/** The popover's scroller, which never cuts a row in half at rest. */
function FilterList(props: { readonly children: ReactNode }): ReactNode {
  const listRef = useRef<HTMLDivElement>(null);
  useLayoutEffect(
    () =>
      listRef.current === null
        ? undefined
        : fitWholeRows(listRef.current, '[role="checkbox"]'),
    [],
  );
  return (
    <div
      ref={listRef}
      className="max-h-[min(var(--radix-popover-content-available-height,70vh),32rem)] overflow-y-auto"
    >
      <div className="flex flex-col gap-2.5 p-2.5">{props.children}</div>
    </div>
  );
}

function RepositoryFilterSection(props: {
  readonly repos: ReadonlyArray<string>;
  readonly counts: ReadonlyMap<string, number>;
  readonly search: HistorySearchState;
  readonly onSearchChange: (patch: HistorySearchPatch) => void;
}): ReactNode {
  return (
    <FilterSection
      label="Repositories"
      trailing={
        props.search.repos.length > 1 ? (
          <MatchModeToggle
            value={props.search.repoMode}
            selectedLabel="repositories"
            onChange={(repoMode) => {
              props.onSearchChange({ repoMode });
            }}
          />
        ) : null
      }
    >
      {props.repos.length === 0 ? (
        <p className="px-1 py-1.5 text-ui-xs text-muted-foreground">
          No repositories yet
        </p>
      ) : (
        <LongFilterList
          things="repositories"
          choices={props.repos.map((repo) => ({
            key: repo,
            text: repo,
            checked: props.search.repos.includes(repo),
            node: (
              <FilterOption
                key={repo}
                label={repo}
                truncateLabel="end"
                fullLabel={undefined}
                count={props.counts.get(repo)}
                leadingIcon={undefined}
                trailing={undefined}
                checked={props.search.repos.includes(repo)}
                disabled={undefined}
                onToggle={() => {
                  props.onSearchChange({
                    repos: withToggledValue(props.search.repos, repo),
                  });
                }}
              />
            ),
          }))}
        />
      )}
    </FilterSection>
  );
}

function TaskKindFilterSection(props: {
  readonly search: HistorySearchState;
  readonly onSearchChange: (patch: HistorySearchPatch) => void;
}): ReactNode {
  const client = useOptionalHostClient();
  const historyVersion = useHostNegotiatedMethodVersion(
    client,
    "organization.history",
  );
  const supportsTaskKinds =
    negotiatedOrganizationHistorySupportsTaskKinds(historyVersion);
  const supportsV14 = negotiatedOrganizationHistorySupportsV14(historyVersion);
  const selectedKinds = props.search.taskKinds ?? [];
  const hasSelectedLabels = (props.search.labelNames?.length ?? 0) > 0;
  if (!supportsTaskKinds && selectedKinds.length === 0) return null;
  const disableAddingKind =
    !supportsTaskKinds ||
    (!supportsV14 && (hasSelectedLabels || selectedKinds.length > 0));
  const showV14Hint =
    supportsTaskKinds &&
    !supportsV14 &&
    (hasSelectedLabels || selectedKinds.length > 0);
  return (
    <FilterSection label="Task / Factory" trailing={null}>
      {showV14Hint ? (
        <p className="px-1 py-0.5 text-ui-xs text-muted-foreground">
          Update to combine Type and Labels or select both types.
        </p>
      ) : null}
      {TASK_KIND_OPTIONS.map((option) => {
        const checked = selectedKinds.includes(option.value);
        return (
          <FilterOption
            key={option.value}
            label={option.label}
            truncateLabel="end"
            fullLabel={undefined}
            count={undefined}
            leadingIcon={
              option.value === "factory" ? (
                <FactoryBadge color={null} className={undefined} />
              ) : (
                <Layers className="size-3.5 shrink-0 text-muted-foreground" />
              )
            }
            trailing={
              option.value === "factory" ? (
                <span
                  aria-hidden="true"
                  className="shrink-0 text-ui-xs whitespace-nowrap text-muted-foreground"
                >
                  System
                </span>
              ) : undefined
            }
            checked={checked}
            disabled={disableAddingKind ? !checked : false}
            onToggle={() => {
              props.onSearchChange({
                taskKinds: withToggledValue(selectedKinds, option.value),
              });
            }}
          />
        );
      })}
    </FilterSection>
  );
}

function EnvironmentFilterSection(props: {
  readonly search: HistorySearchState;
  readonly onSearchChange: (patch: HistorySearchPatch) => void;
}): ReactNode {
  const client = useOptionalHostClient();
  const historyVersion = useHostNegotiatedMethodVersion(
    client,
    "organization.history",
  );
  const supportsV14 = negotiatedOrganizationHistorySupportsV14(historyVersion);
  const { environments } = useTaskListEnvironmentsRead();
  const selected = props.search.environmentIds ?? [];
  if (!supportsV14 && selected.length === 0) return null;
  const directoryOptions: EnvironmentFilterOption[] = environments.flatMap(
    (env) => {
      if (env.directoryId === null) return [];
      return [
        {
          id: env.directoryId,
          label: env.label,
          kind: env.bucket === "personal" ? "personal" : "team",
        },
      ];
    },
  );
  const knownIds = new Set(directoryOptions.map((option) => option.id));
  const unknownSelected: EnvironmentFilterOption[] = selected
    .filter((id) => !knownIds.has(id))
    .map((id, _index, unknown) => ({
      id,
      label: unlistedLabel("Unknown environment", id, unknown.length),
      kind: "unknown",
    }));
  const options = [...directoryOptions, ...unknownSelected];
  const atLimit = selected.length >= MAX_HISTORY_ENVIRONMENT_IDS;
  const disableAdding = !supportsV14 || atLimit;
  let statusMessage: string | null = null;
  if (!supportsV14) statusMessage = "Update to use this filter.";
  else if (atLimit)
    statusMessage = `Up to ${MAX_HISTORY_ENVIRONMENT_IDS} can be selected.`;
  return (
    <FilterSection label="Environment" trailing={null}>
      {statusMessage === null ? null : (
        <p className="px-1 py-0.5 text-ui-xs text-muted-foreground">
          {statusMessage}
        </p>
      )}
      {options.length === 0 ? (
        <p className="px-1 py-1.5 text-ui-xs text-muted-foreground">None yet</p>
      ) : (
        options.map((option) => {
          const checked = selected.includes(option.id);
          return (
            <FilterOption
              key={option.id}
              label={option.label}
              truncateLabel="end"
              fullLabel={undefined}
              count={undefined}
              leadingIcon={environmentIconFor(option.kind)}
              trailing={undefined}
              checked={checked}
              disabled={disableAdding ? !checked : false}
              onToggle={() => {
                props.onSearchChange({
                  environmentIds: withToggledValue(selected, option.id),
                });
              }}
            />
          );
        })
      )}
    </FilterSection>
  );
}

function ChatHostFilterSection(props: {
  readonly facets: HistoryFacets | undefined;
  readonly selected: ReadonlyArray<string>;
  readonly matchMode: HistoryMatchMode;
  readonly onSearchChange: (patch: HistorySearchPatch) => void;
}): ReactNode {
  const hostDirectory = useHostDirectoryList();
  const counts = new Map(
    props.facets?.chatHosts?.map((facet) => [facet.hostId, facet.count]) ?? [],
  );
  const options = buildChatHostOptions(
    props.facets?.chatHosts?.map((facet) => facet.hostId) ?? [],
    props.selected,
    hostDirectory.data,
  );
  return (
    <FilterSection
      label="Hosts"
      trailing={
        props.selected.length > 1 ? (
          <MatchModeToggle
            value={props.matchMode}
            selectedLabel="hosts"
            onChange={(chatHostMode) => {
              props.onSearchChange({ chatHostMode });
            }}
          />
        ) : null
      }
    >
      <ChatHostFilterOptions
        options={options}
        counts={counts}
        selected={props.selected}
        onSearchChange={props.onSearchChange}
      />
    </FilterSection>
  );
}

function ChatHostFilterOptions(props: {
  readonly options: ChatHostOptions;
  readonly counts: ReadonlyMap<string, number>;
  readonly selected: ReadonlyArray<string>;
  readonly onSearchChange: (patch: HistorySearchPatch) => void;
}): ReactNode {
  const { named, unnamed } = props.options;
  if (named.length + unnamed.length === 0) {
    return (
      <p className="px-1 py-1.5 text-ui-xs text-muted-foreground">
        No hosts yet
      </p>
    );
  }
  const choiceOf = (option: ChatHostOption): LongFilterChoice => {
    const checked = props.selected.includes(option.hostId);
    return {
      key: option.hostId,
      text: `${option.label} ${option.full ?? ""}`,
      checked,
      node: (
        <FilterOption
          key={option.hostId}
          label={option.label}
          truncateLabel="middle"
          fullLabel={option.full}
          count={props.counts.get(option.hostId)}
          leadingIcon={undefined}
          trailing={undefined}
          checked={checked}
          disabled={undefined}
          onToggle={() => {
            props.onSearchChange({
              chatHosts: withToggledValue(props.selected, option.hostId),
            });
          }}
        />
      ),
    };
  };
  const folded = unnamed.length > 1;
  return (
    <>
      <LongFilterList
        things="hosts"
        choices={(folded ? named : [...named, ...unnamed]).map(choiceOf)}
      />
      {folded ? (
        <FoldedFilterChoices
          label="Unknown hosts"
          choices={unnamed.map(choiceOf)}
        />
      ) : null}
    </>
  );
}

function withToggledValue<T extends string>(
  values: ReadonlyArray<T>,
  value: T,
): ReadonlyArray<T> {
  return values.includes(value)
    ? values.filter((current) => current !== value)
    : [...values, value];
}

function withToggledWorkspace(
  values: ReadonlyArray<HistoryWorkspaceRef>,
  value: HistoryWorkspaceRef,
): ReadonlyArray<HistoryWorkspaceRef> {
  const valueKey = workspaceKey(value);
  return values.some((current) => workspaceKey(current) === valueKey)
    ? values.filter((current) => workspaceKey(current) !== valueKey)
    : [...values, value];
}

/**
 * The host rows, ordered by display name, and those no list names.
 *
 * The facet is the source of WHICH hosts to offer - only hosts that actually
 * own chats in the caller's tasks - and the directory supplies the name. The
 * two sets deliberately do not have to agree: a host the directory no longer
 * knows (deregistered, or another machine of the user's that this one has
 * never seen) still owns chats in past tasks, so it stays selectable, by
 * itself, rather than vanishing from a filter that would still match rows.
 * While the directory has not answered, no host is unknown: each reads by the
 * end of its id, in the one list.
 *
 * Selected ids are unioned in for the same reason a repo/workspace selection
 * is: a filter narrow enough to zero out its own facet must still render its
 * checkbox, or it cannot be unchecked.
 */
function buildChatHostOptions(
  facetHostIds: ReadonlyArray<string>,
  selectedHostIds: ReadonlyArray<string>,
  directory: ReadonlyArray<HostDirectoryEntry> | undefined,
): ChatHostOptions {
  const hostIds = Array.from(new Set([...facetHostIds, ...selectedHostIds]));
  const wholeNames = new Map(
    directory?.map((entry) => [entry.hostId, entry.label]) ?? [],
  );
  const optionsNamed = (
    names: ReadonlyMap<string, string>,
  ): ReadonlyArray<ChatHostOption> =>
    Array.from(names, ([hostId, label]): ChatHostOption => {
      const whole = wholeNames.get(hostId) ?? hostId;
      return { hostId, label, full: whole === label ? undefined : whole };
    }).sort(
      (left, right) =>
        left.label.localeCompare(right.label) ||
        left.hostId.localeCompare(right.hostId),
    );
  const placeholder = directory === undefined ? "Host" : "Unknown host";
  const unnamed = optionsNamed(
    distinctMachineNames(
      hostIds
        .filter((hostId) => !wholeNames.has(hostId))
        .map((hostId) => ({ hostId, label: placeholder })),
    ),
  );
  if (directory === undefined) return { named: unnamed, unnamed: [] };
  return { named: optionsNamed(hostNames(hostIds, directory)), unnamed };
}

/** The name of each host the directory lists, distinct among `hostIds`. */
function hostNames(
  hostIds: ReadonlyArray<string>,
  directory: ReadonlyArray<HostDirectoryEntry>,
): ReadonlyMap<string, string> {
  const wanted = new Set(hostIds);
  return distinctMachineNames(
    directory.filter((entry) => wanted.has(entry.hostId)),
  );
}

/** A choice no list names any more; its id only where several need telling apart. */
function unlistedLabel(label: string, id: string, unlisted: number): string {
  return unlisted > 1 ? `${label} (${id})` : label;
}

function countWorkspacePaths(
  workspaces: ReadonlyArray<HistoryWorkspaceRef>,
): ReadonlyMap<string, number> {
  const counts = new Map<string, number>();
  workspaces.forEach((workspace) => {
    counts.set(
      workspace.workspacePath,
      (counts.get(workspace.workspacePath) ?? 0) + 1,
    );
  });
  return counts;
}

function workspaceOptionLabel(
  workspace: HistoryWorkspaceRef,
  workspacePathCounts: ReadonlyMap<string, number>,
  hosts: ReadonlyMap<string, string>,
): string {
  if ((workspacePathCounts.get(workspace.workspacePath) ?? 0) <= 1) {
    return workspace.workspacePath;
  }

  // Workspace filter identity is host-scoped; matching paths on different
  // hosts must remain separate filters while rendering distinct labels.
  const host = hosts.get(workspace.hostId) ?? workspace.hostId;
  return `${workspace.workspacePath} (${host})`;
}
