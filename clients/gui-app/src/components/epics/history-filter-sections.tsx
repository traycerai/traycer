import { useEffect, useState, type ReactNode } from "react";
import {
  Book,
  Box,
  CircleUser,
  Folder,
  Laptop,
  Monitor,
  Share2,
  User,
  Users,
} from "lucide-react";
import type { HostDirectoryEntry } from "@traycer-clients/shared/host-client/host-directory";
import { isRemoteHostDirectoryEntry } from "@traycer-clients/shared/host-client/remote-fetcher";
import { labelNameKey } from "@traycer/protocol/host/organization/label-name";
import type { LabelDefinition } from "@traycer/protocol/host/organization/schemas";
import {
  useHistoryComputers,
  type HistoryComputer,
} from "@/components/epics/use-history-computers";
import {
  workspaceKey,
  type HistoryMatchMode,
  type HistoryOwnershipScope,
  type HistoryWorkspaceRef,
} from "@/components/home/data/home-page.data";
import { useTaskListEnvironmentsRead } from "@/components/layout/tabs/side-strip/use-task-list-environments";
import { compareLabels } from "@/components/organization/label-order";
import { OrganizationDot } from "@/components/organization/organization-metadata";
import {
  mapHistoryFacets,
  type HistoryFacets,
} from "@/hooks/home/use-history-query";
import { useHostDirectoryList } from "@/hooks/host/use-host-directory-list-query";
import { useHostNegotiatedMethodVersion } from "@/hooks/host/use-host-negotiated-method-version";
import {
  useOrganization,
  useOrganizationView,
} from "@/hooks/organization/organization-context";
import { useOrganizationHistoryFacetsQuery } from "@/hooks/organization/use-organization-history-facets-query";
import {
  MAX_HISTORY_ENVIRONMENT_IDS,
  negotiatedOrganizationHistorySupportsV14,
} from "@/lib/cloud-epic-tasks-query/environment-filter-admission";
import {
  withToggledLabelName,
  withToggledValue,
  withToggledWorkspace,
} from "@/lib/history-filter-values";
import type {
  HistorySearchPatch,
  HistorySearchState,
} from "@/lib/history-search";
import { useOptionalHostClient } from "@/lib/host";
import { useAuthStore } from "@/stores/auth/auth-store";

export type HistoryFilterGroup =
  | "label"
  | "owner"
  | "environment"
  | "host"
  | "repo"
  | "folder";

export interface HistoryFilterOption {
  /** The value the filter stores: label name, host id, repository, folder key. */
  readonly value: string;
  readonly label: string;
  readonly icon: ReactNode;
  /** How many tasks, or null when the app does not know. */
  readonly count: number | null;
  /** Second line or tooltip: a folder's computer, a repository's full name. */
  readonly detail: string | null;
  /** Computers only. */
  readonly host: {
    readonly kind: "computer" | "sandbox";
    readonly local: boolean;
    readonly removed: boolean;
  } | null;
}

export interface HistoryFilterSection {
  readonly group: HistoryFilterGroup;
  readonly heading: string;
  /** Every option, in display order: most tasks first where counted. */
  readonly options: ReadonlyArray<HistoryFilterOption>;
  /** Values of `options` that are on. */
  readonly selected: ReadonlySet<string>;
  /** null for owner and environment, which have no Any / All. */
  readonly mode: HistoryMatchMode | null;
  readonly onToggle: (value: string) => void;
  readonly onModeChange: ((mode: HistoryMatchMode) => void) | null;
  /** False when only filters that are already on can be changed. */
  readonly canAdd: boolean;
  /** Why nothing more can be added, or why the section is empty. */
  readonly note: string | null;
}

/** The cloud refuses a request that names more labels than this. */
const MAX_HISTORY_LABELS = 50;

const NO_LABEL_NAMES: ReadonlyArray<string> = [];
const NO_COUNTS: ReadonlyMap<string, number> = new Map();
const ICON_CLASS = "size-4 shrink-0 text-muted-foreground";

/**
 * Every filter History offers, one section each, in display order. A section
 * with nothing to pick and nothing to say is left out.
 *
 * Options and counts come from the whole history rather than the filtered
 * list, so turning a filter on neither hides its neighbours nor moves them.
 */
export function useHistoryFilterSections(input: {
  readonly visible?: boolean;
  readonly search: HistorySearchState;
  readonly onSearchChange: (patch: HistorySearchPatch) => void;
  /** The list's own facets, or undefined before its first page. */
  readonly facets: HistoryFacets | undefined;
  /** What the listed tasks name beyond the facets: tasks only on this computer. */
  readonly availableRepos: ReadonlyArray<string>;
  readonly availableWorkspaces: ReadonlyArray<HistoryWorkspaceRef>;
}): ReadonlyArray<HistoryFilterSection> {
  const { search, onSearchChange } = input;
  const organization = useOrganization();
  const client = useOptionalHostClient();
  const supportsV14 = negotiatedOrganizationHistorySupportsV14(
    useHostNegotiatedMethodVersion(client, "organization.history"),
  );
  const whole = useOrganizationHistoryFacetsQuery(organization);
  // These counts take precedence over the listed page's. Join any mount
  // read, or refresh the whole-history counts once on opening the panel.
  const { refetch } = whole;
  const visible = input.visible === true && organization?.supported === true;
  useEffect(() => {
    if (visible) void refetch({ cancelRefetch: false });
  }, [visible, refetch]);
  const catalog = useOrganizationView((view) => view?.catalog, Object.is);
  const { environments } = useTaskListEnvironmentsRead();
  const directory = useHostDirectoryList().data;
  const listed = useHeldFacets(input.facets);
  const wholeFacets =
    whole.data?.facets === undefined
      ? null
      : mapHistoryFacets(whole.data.facets);
  const facets = { whole: wholeFacets, listed };
  const computerOf = useHistoryComputers(directory, [
    ...search.chatHosts,
    ...[...search.workspaces, ...input.availableWorkspaces].map(
      (folder) => folder.hostId,
    ),
    ...[wholeFacets, listed].flatMap((read) => [
      ...(read?.chatHosts ?? []).map((facet) => facet.hostId),
      ...(read?.workspaces ?? []).map((facet) => facet.workspace.hostId),
    ]),
  ]);

  const sections: ReadonlyArray<HistoryFilterSection> = [
    labelSection({
      search,
      onSearchChange,
      names: whole.data?.organizationFacets?.labelNames ?? NO_LABEL_NAMES,
      catalog: catalog ?? [],
      combinesWithKinds: supportsV14,
      status: labelReadStatus(organization?.supported === true, whole),
    }),
    ownerSection({ search, onSearchChange, facets }),
    environmentSection({
      search,
      onSearchChange,
      supported: supportsV14,
      environments: environments.flatMap((environment) =>
        environment.directoryId === null
          ? []
          : [
              {
                value: environment.directoryId,
                label: environment.label,
                personal: environment.bucket === "personal",
              },
            ],
      ),
    }),
    hostSection({ search, onSearchChange, facets, directory, computerOf }),
    repoSection({
      search,
      onSearchChange,
      facets,
      available: input.availableRepos,
    }),
    folderSection({
      search,
      onSearchChange,
      facets,
      available: input.availableWorkspaces,
      computerOf,
    }),
  ];
  return sections.filter(
    (section) => section.options.length > 0 || section.note !== null,
  );
}

interface FilterFacets {
  readonly whole: HistoryFacets | null;
  readonly listed: HistoryFacets | undefined;
}

interface SectionInput {
  readonly search: HistorySearchState;
  readonly onSearchChange: (patch: HistorySearchPatch) => void;
}

/**
 * The list reports empty facets while a changed search is on its way. Holding
 * the last real ones keeps the sections in place on a host that cannot answer
 * for the whole history. They are one account's: History in its dialog stays
 * mounted when another signs in.
 */
function useHeldFacets(
  facets: HistoryFacets | undefined,
): HistoryFacets | undefined {
  const accountId = useAuthStore(
    (state) => state.contextMetadata?.userId ?? null,
  );
  const [last, setLast] = useState({ accountId, facets });
  const held = last.accountId === accountId ? last.facets : undefined;
  if (facets !== undefined && facets !== held && hasFacets(facets)) {
    setLast({ accountId, facets });
    return facets;
  }
  return held ?? facets;
}

function hasFacets(facets: HistoryFacets): boolean {
  return (
    facets.repos.length > 0 ||
    facets.workspaces.length > 0 ||
    facets.ownershipScopes.length > 0 ||
    (facets.chatHosts?.length ?? 0) > 0
  );
}

/** Counts by value: the whole history's where known, else the list's. */
function countsOf<T extends { readonly count: number }>(
  facets: FilterFacets,
  read: (facets: HistoryFacets) => ReadonlyArray<T> | null,
  valueOf: (facet: T) => string,
): ReadonlyMap<string, number> {
  const listed = facets.listed === undefined ? null : read(facets.listed);
  const whole = facets.whole === null ? null : read(facets.whole);
  if (listed === null && whole === null) return NO_COUNTS;
  return new Map(
    [...(listed ?? []), ...(whole ?? [])].map((facet) => [
      valueOf(facet),
      facet.count,
    ]),
  );
}

/** Most tasks first, uncounted last, then by name. */
function byTasksThenName(
  left: HistoryFilterOption,
  right: HistoryFilterOption,
): number {
  return (
    (right.count ?? -1) - (left.count ?? -1) ||
    left.label.localeCompare(right.label) ||
    left.value.localeCompare(right.value)
  );
}

function labelReadStatus(
  supported: boolean,
  read: { readonly isPending: boolean; readonly isError: boolean },
): string | null {
  if (!supported) return null;
  if (read.isPending) return "Loading labels…";
  return read.isError ? "Labels couldn't be loaded." : null;
}

function labelSection(
  input: SectionInput & {
    readonly names: ReadonlyArray<string>;
    readonly catalog: ReadonlyArray<LabelDefinition>;
    readonly combinesWithKinds: boolean;
    readonly status: string | null;
  },
): HistoryFilterSection {
  const { search, onSearchChange } = input;
  const selectedNames = search.labelNames ?? [];
  const selectedKeys = new Set(selectedNames.map(labelNameKey));
  const definitions = new Map<string, LabelDefinition>();
  for (const label of [...input.catalog].sort(compareLabels)) {
    const key = labelNameKey(label.name);
    if (!definitions.has(key)) definitions.set(key, label);
  }
  const rankByKey = new Map(
    [...definitions.keys()].map((key, index) => [key, index]),
  );
  const namesByKey = new Map(
    [...selectedNames, ...input.names].map((name) => [
      labelNameKey(name),
      name,
    ]),
  );
  const options = [...namesByKey]
    .flatMap(([key, name]) => {
      // "Automation" is no longer a label; only a saved filter still names it.
      if (key === "automation" && !selectedKeys.has(key)) return [];
      const system = key === "imported" || key === "automation";
      return [
        {
          // A label the catalog does not hold follows the ones it orders.
          rank: system
            ? Number.POSITIVE_INFINITY
            : (rankByKey.get(key) ?? definitions.size),
          option: {
            value: name,
            label: name,
            icon: (
              <OrganizationDot color={definitions.get(key)?.color ?? null} />
            ),
            count: null,
            detail: null,
            host: null,
          },
        },
      ];
    })
    .sort((left, right) =>
      left.rank === right.rank
        ? left.option.label.localeCompare(right.option.label)
        : left.rank - right.rank,
    )
    .map(({ option }) => option);
  const blockedByKinds =
    !input.combinesWithKinds && (search.taskKinds?.length ?? 0) > 0;
  const atLimit = selectedNames.length >= MAX_HISTORY_LABELS;
  let note = options.length === 0 ? input.status : null;
  if (blockedByKinds) note = "Update to combine Type and Labels.";
  else if (atLimit) note = `Up to ${MAX_HISTORY_LABELS} can be selected.`;
  return {
    group: "label",
    heading: "Labels",
    options,
    selected: new Set(
      options
        .map((option) => option.value)
        .filter((name) => selectedKeys.has(labelNameKey(name))),
    ),
    mode: search.labelMode ?? "any",
    onToggle: (name) =>
      onSearchChange({ labelNames: withToggledLabelName(selectedNames, name) }),
    onModeChange: (labelMode) => onSearchChange({ labelMode }),
    canAdd: !blockedByKinds && !atLimit,
    note: options.length === 0 && blockedByKinds ? null : note,
  };
}

function ownerSection(
  input: SectionInput & { readonly facets: FilterFacets },
): HistoryFilterSection {
  const { search, onSearchChange } = input;
  const counts = countsOf(
    input.facets,
    (facets) => facets.ownershipScopes,
    (facet) => facet.value,
  );
  const owner = (
    value: HistoryOwnershipScope,
    label: string,
    icon: ReactNode,
  ): HistoryFilterOption => ({
    value,
    label,
    icon,
    count: counts.get(value) ?? null,
    detail: null,
    host: null,
  });
  return {
    group: "owner",
    heading: "Owner",
    options: [
      owner("mine", "Mine", <CircleUser className={ICON_CLASS} />),
      owner("shared", "Shared with me", <Share2 className={ICON_CLASS} />),
    ],
    selected: new Set(search.ownershipScopes),
    mode: null,
    onToggle: (value) => {
      if (value !== "mine" && value !== "shared") return;
      onSearchChange({
        ownershipScopes: withToggledValue(search.ownershipScopes, value),
      });
    },
    onModeChange: null,
    canAdd: true,
    note: null,
  };
}

function environmentSection(
  input: SectionInput & {
    readonly supported: boolean;
    readonly environments: ReadonlyArray<{
      readonly value: string;
      readonly label: string;
      readonly personal: boolean;
    }>;
  },
): HistoryFilterSection {
  const { search, onSearchChange, supported } = input;
  const selected = search.environmentIds ?? [];
  const selectedIds = new Set(selected);
  const known = new Set(input.environments.map(({ value }) => value));
  const listed = supported
    ? input.environments
    : input.environments.filter(({ value }) => selectedIds.has(value));
  const options = [
    ...listed.map(({ value, label, personal }) => ({
      value,
      label,
      icon: personal ? (
        <User className={ICON_CLASS} />
      ) : (
        <Users className={ICON_CLASS} />
      ),
    })),
    ...selected
      .filter((id) => !known.has(id))
      .map((id) => ({
        value: id,
        label: id,
        icon: <Users className={ICON_CLASS} />,
      })),
  ].map((option) => ({ ...option, count: null, detail: null, host: null }));
  const atLimit = selected.length >= MAX_HISTORY_ENVIRONMENT_IDS;
  let note: string | null = null;
  if (!supported && options.length > 0) note = "Update to use this filter.";
  else if (atLimit)
    note = `Up to ${MAX_HISTORY_ENVIRONMENT_IDS} can be selected.`;
  return {
    group: "environment",
    heading: "Environments",
    options,
    selected: selectedIds,
    mode: null,
    onToggle: (id) =>
      onSearchChange({ environmentIds: withToggledValue(selected, id) }),
    onModeChange: null,
    canAdd: supported && !atLimit,
    note,
  };
}

function hostSection(
  input: SectionInput & {
    readonly facets: FilterFacets;
    readonly directory: ReadonlyArray<HostDirectoryEntry> | undefined;
    readonly computerOf: (hostId: string) => HistoryComputer;
  },
): HistoryFilterSection {
  const { search, onSearchChange, directory } = input;
  const counts = countsOf(
    input.facets,
    (facets) => facets.chatHosts,
    (facet) => facet.hostId,
  );
  const entries = new Map(directory?.map((entry) => [entry.hostId, entry]));
  const options = [...new Set([...counts.keys(), ...search.chatHosts])]
    .map((hostId): HistoryFilterOption => {
      const entry = entries.get(hostId) ?? null;
      const local = entry?.kind === "local";
      const sandbox =
        entry !== null &&
        isRemoteHostDirectoryEntry(entry) &&
        entry.sandbox !== null;
      const { name, removed } = input.computerOf(hostId);
      return {
        value: hostId,
        label: name,
        icon: hostIcon(local, sandbox),
        count: counts.get(hostId) ?? null,
        detail: null,
        host: { kind: sandbox ? "sandbox" : "computer", local, removed },
      };
    })
    .sort(byTasksThenName);
  return {
    group: "host",
    heading: "Computers",
    options,
    selected: new Set(search.chatHosts),
    mode: search.chatHostMode,
    onToggle: (hostId) =>
      onSearchChange({ chatHosts: withToggledValue(search.chatHosts, hostId) }),
    onModeChange: (chatHostMode) => onSearchChange({ chatHostMode }),
    canAdd: true,
    note: null,
  };
}

function hostIcon(local: boolean, sandbox: boolean): ReactNode {
  if (local) return <Laptop className={ICON_CLASS} />;
  if (sandbox) return <Box className={ICON_CLASS} />;
  return <Monitor className={ICON_CLASS} />;
}

function repoSection(
  input: SectionInput & {
    readonly facets: FilterFacets;
    readonly available: ReadonlyArray<string>;
  },
): HistoryFilterSection {
  const { search, onSearchChange } = input;
  const counts = countsOf(
    input.facets,
    (facets) => facets.repos,
    (facet) => facet.label,
  );
  const repos = [
    ...new Set([...counts.keys(), ...input.available, ...search.repos]),
  ];
  const owners = countBy(repos, repoName);
  const options = repos
    .map((repo): HistoryFilterOption => ({
      value: repo,
      // The owner tells two repositories of one name apart.
      label: owners.get(repoName(repo)) === 1 ? repoName(repo) : repo,
      icon: <Book className={ICON_CLASS} />,
      count: counts.get(repo) ?? null,
      detail: repo,
      host: null,
    }))
    .sort(byTasksThenName);
  return {
    group: "repo",
    heading: "Repositories",
    options,
    selected: new Set(search.repos),
    mode: search.repoMode,
    onToggle: (repo) =>
      onSearchChange({ repos: withToggledValue(search.repos, repo) }),
    onModeChange: (repoMode) => onSearchChange({ repoMode }),
    canAdd: true,
    note: null,
  };
}

function repoName(repo: string): string {
  return repo.slice(repo.indexOf("/") + 1);
}

function folderSection(
  input: SectionInput & {
    readonly facets: FilterFacets;
    readonly available: ReadonlyArray<HistoryWorkspaceRef>;
    readonly computerOf: (hostId: string) => HistoryComputer;
  },
): HistoryFilterSection {
  const { search, onSearchChange, facets } = input;
  const counts = countsOf(
    facets,
    (read) => read.workspaces,
    (facet) => workspaceKey(facet.workspace),
  );
  const folders = new Map(
    [
      ...(facets.whole?.workspaces ?? []).map((facet) => facet.workspace),
      ...(facets.listed?.workspaces ?? []).map((facet) => facet.workspace),
      ...input.available,
      ...search.workspaces,
    ].map((folder) => [workspaceKey(folder), folder]),
  );
  const paths = countBy(
    [...folders.values()],
    (folder) => folder.workspacePath,
  );
  const options = [...folders]
    .map(([key, folder]): HistoryFilterOption => {
      const computer = input.computerOf(folder.hostId).name;
      return {
        value: key,
        // One path on two computers is two folders.
        label:
          paths.get(folder.workspacePath) === 1
            ? folder.workspacePath
            : `${folder.workspacePath} (${computer})`,
        icon: <Folder className={ICON_CLASS} />,
        count: counts.get(key) ?? null,
        detail: computer,
        host: null,
      };
    })
    .sort(byTasksThenName);
  return {
    group: "folder",
    heading: "Folders",
    options,
    selected: new Set(search.workspaces.map(workspaceKey)),
    mode: search.workspaceMode,
    onToggle: (key) => {
      const folder = folders.get(key);
      if (folder === undefined) return;
      onSearchChange({
        workspaces: withToggledWorkspace(search.workspaces, folder),
      });
    },
    onModeChange: (workspaceMode) => onSearchChange({ workspaceMode }),
    canAdd: true,
    note: null,
  };
}

function countBy<T>(
  values: ReadonlyArray<T>,
  keyOf: (value: T) => string,
): ReadonlyMap<string, number> {
  const counts = new Map<string, number>();
  for (const value of values) {
    const key = keyOf(value);
    counts.set(key, (counts.get(key) ?? 0) + 1);
  }
  return counts;
}
