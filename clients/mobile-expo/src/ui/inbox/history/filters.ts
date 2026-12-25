import type { SFSymbol } from "expo-symbols";
import type { LabelDefinition } from "@traycer/protocol/host/organization/schemas";
import { labelNameKey } from "@traycer/protocol/host/organization/label-name";
import type {
  HistoryFilterGroup,
  HistoryFilterOption,
} from "@/components/epics/history-filter-sections";
import {
  workspaceKey,
  type HistoryMatchMode,
  type HistoryOwnershipScope,
  type HistoryWorkspaceRef,
} from "@/components/home/data/home-page.data";
import { compareLabels } from "@/components/organization/label-order";
import type { HistoryFacets } from "@/hooks/home/use-history-query";
import { MAX_HISTORY_ENVIRONMENT_IDS } from "@/lib/cloud-epic-tasks-query/environment-filter-admission";
import {
  withToggledLabelName,
  withToggledValue,
  withToggledWorkspace,
} from "@/lib/history-filter-values";
import type {
  HistorySearchPatch,
  HistorySearchState,
} from "@/lib/history-search";

export interface FilterOption extends HistoryFilterOption {
  /** Null draws `color` as a dot. */
  readonly icon: SFSymbol | null;
  readonly color: string | null;
}

export interface FilterSection {
  readonly group: HistoryFilterGroup;
  readonly heading: string;
  /** Most tasks first where counted. */
  readonly options: readonly FilterOption[];
  readonly selected: ReadonlySet<string>;
  /** Null where a section has no Any / All. */
  readonly mode: HistoryMatchMode | null;
  readonly toggle: (value: string) => HistorySearchPatch;
  readonly setMode: (mode: HistoryMatchMode) => HistorySearchPatch;
  /** False when only filters that are already on can be changed. */
  readonly canAdd: boolean;
  readonly note: string | null;
}

export interface FilterComputer {
  readonly name: string;
  readonly kind: "computer" | "sandbox";
  readonly removed: boolean;
}

export interface FilterEnvironment {
  readonly value: string;
  readonly label: string;
  readonly personal: boolean;
}

export interface FilterFacts {
  /** The whole history's counts, or null when this computer cannot say. */
  readonly whole: HistoryFacets | null;
  /** The current list's own. */
  readonly listed: HistoryFacets | null;
  /** What the listed tasks name beyond the counts. */
  readonly repos: readonly string[];
  readonly workspaces: readonly HistoryWorkspaceRef[];
  readonly labels: readonly LabelDefinition[];
  readonly labelNames: readonly string[];
  /** Why there are no labels to show yet. */
  readonly labelNote: string | null;
  readonly userId: string | null;
  readonly environments: readonly FilterEnvironment[];
  /** Whether environments, and kinds together with labels, can be asked for. */
  readonly combines: boolean;
  readonly computerOf: (hostId: string) => FilterComputer;
}

/** The cloud refuses a request that names more labels than this. */
const MAX_LABELS = 50;
const NONE = {
  count: null,
  detail: null,
  host: null,
  color: null,
} as const;

/** Every filter History offers. A section with nothing to say is left out. */
export function filterSections(
  search: HistorySearchState,
  facts: FilterFacts,
): readonly FilterSection[] {
  return [
    labelSection(search, facts),
    ownerSection(search, facts),
    environmentSection(search, facts),
    hostSection(search, facts),
    repoSection(search, facts),
    folderSection(search, facts),
  ].filter((section) => section.options.length > 0 || section.note !== null);
}

/** Counts by value: the whole history's where known, else the list's. */
function countsOf<T extends { readonly count: number }>(
  facts: FilterFacts,
  read: (facets: HistoryFacets) => readonly T[] | null,
  valueOf: (facet: T) => string,
): ReadonlyMap<string, number> {
  return new Map(
    [facts.listed, facts.whole].flatMap((facets) =>
      ((facets && read(facets)) ?? []).map((facet): [string, number] => [
        valueOf(facet),
        facet.count,
      ]),
    ),
  );
}

function byTasksThenName(left: FilterOption, right: FilterOption): number {
  return (
    (right.count ?? -1) - (left.count ?? -1) ||
    left.label.localeCompare(right.label) ||
    left.value.localeCompare(right.value)
  );
}

function labelSection(
  search: HistorySearchState,
  facts: FilterFacts,
): FilterSection {
  const chosen = search.labelNames ?? [];
  const chosenKeys = new Set(chosen.map(labelNameKey));
  const definitions = new Map<string, LabelDefinition>();
  for (const label of [...facts.labels].sort(compareLabels(facts.userId))) {
    const key = labelNameKey(label.name);
    if (!definitions.has(key)) definitions.set(key, label);
  }
  const ranks = new Map([...definitions.keys()].map((key, i) => [key, i]));
  const names = new Map(
    [...chosen, ...facts.labelNames].map((name) => [labelNameKey(name), name]),
  );
  const options = [...names]
    // "Automation" is no longer a label; only a saved filter still names it.
    .filter(([key]) => key !== "automation" || chosenKeys.has(key))
    .map(([key, name]) => ({
      rank:
        key === "imported" || key === "automation"
          ? Number.MAX_SAFE_INTEGER
          : (ranks.get(key) ?? definitions.size),
      option: {
        ...NONE,
        value: name,
        label: name,
        icon: null,
        color: definitions.get(key)?.color ?? null,
      },
    }))
    .sort(
      (left, right) =>
        left.rank - right.rank ||
        left.option.label.localeCompare(right.option.label),
    )
    .map(({ option }) => option);
  const blocked = !facts.combines && (search.taskKinds?.length ?? 0) > 0;
  const full = chosen.length >= MAX_LABELS;
  return {
    group: "label",
    heading: "Labels",
    options,
    selected: new Set(
      options
        .map((option) => option.value)
        .filter((name) => chosenKeys.has(labelNameKey(name))),
    ),
    mode: search.labelMode ?? "any",
    toggle: (name) => ({ labelNames: withToggledLabelName(chosen, name) }),
    setMode: (labelMode) => ({ labelMode }),
    canAdd: !blocked && !full,
    note: !options.length
      ? blocked
        ? null
        : facts.labelNote
      : blocked
        ? "Update to combine Type and Labels."
        : full
          ? `Up to ${MAX_LABELS} can be selected.`
          : null,
  };
}

function ownerSection(
  search: HistorySearchState,
  facts: FilterFacts,
): FilterSection {
  const counts = countsOf(
    facts,
    (facets) => facets.ownershipScopes,
    (facet) => facet.value,
  );
  const owner = (
    value: HistoryOwnershipScope,
    label: string,
    icon: SFSymbol,
  ): FilterOption => ({
    ...NONE,
    value,
    label,
    icon,
    count: counts.get(value) ?? null,
  });
  return {
    group: "owner",
    heading: "Owner",
    options: [
      owner("mine", "Mine", "person.crop.circle"),
      owner("shared", "Shared with me", "person.2"),
    ],
    selected: new Set(search.ownershipScopes),
    mode: null,
    toggle: (value) =>
      value === "mine" || value === "shared"
        ? { ownershipScopes: withToggledValue(search.ownershipScopes, value) }
        : {},
    setMode: () => ({}),
    canAdd: true,
    note: null,
  };
}

function environmentSection(
  search: HistorySearchState,
  facts: FilterFacts,
): FilterSection {
  const chosen = search.environmentIds ?? [];
  const chosenIds = new Set(chosen);
  const known = new Set(facts.environments.map(({ value }) => value));
  const options = [
    ...facts.environments
      .filter(({ value }) => facts.combines || chosenIds.has(value))
      .map(({ value, label, personal }) => ({
        ...NONE,
        value,
        label,
        icon: personal ? ("person" as const) : ("person.3" as const),
      })),
    ...chosen
      .filter((id) => !known.has(id))
      .map((id) => ({
        ...NONE,
        value: id,
        label: id,
        icon: "person.3" as const,
      })),
  ];
  const full = chosen.length >= MAX_HISTORY_ENVIRONMENT_IDS;
  return {
    group: "environment",
    heading: "Environments",
    options,
    selected: chosenIds,
    mode: null,
    toggle: (id) => ({ environmentIds: withToggledValue(chosen, id) }),
    setMode: () => ({}),
    canAdd: facts.combines && !full,
    note:
      !facts.combines && options.length > 0
        ? "Update to use this filter."
        : full
          ? `Up to ${MAX_HISTORY_ENVIRONMENT_IDS} can be selected.`
          : null,
  };
}

function hostSection(
  search: HistorySearchState,
  facts: FilterFacts,
): FilterSection {
  const counts = countsOf(
    facts,
    (facets) => facets.chatHosts,
    (facet) => facet.hostId,
  );
  const options = [...new Set([...counts.keys(), ...search.chatHosts])]
    .map((hostId): FilterOption => {
      const { name, kind, removed } = facts.computerOf(hostId);
      return {
        ...NONE,
        value: hostId,
        label: name,
        icon: kind === "sandbox" ? "shippingbox" : "desktopcomputer",
        count: counts.get(hostId) ?? null,
        host: { kind, local: false, removed },
      };
    })
    .sort(byTasksThenName);
  return {
    group: "host",
    heading: "Computers",
    options,
    selected: new Set(search.chatHosts),
    mode: search.chatHostMode,
    toggle: (id) => ({ chatHosts: withToggledValue(search.chatHosts, id) }),
    setMode: (chatHostMode) => ({ chatHostMode }),
    canAdd: true,
    note: null,
  };
}

const repoName = (repo: string) => repo.slice(repo.indexOf("/") + 1);

function repoSection(
  search: HistorySearchState,
  facts: FilterFacts,
): FilterSection {
  const counts = countsOf(
    facts,
    (facets) => facets.repos,
    (facet) => facet.label,
  );
  const repos = [
    ...new Set([...counts.keys(), ...facts.repos, ...search.repos]),
  ];
  const named = countBy(repos, repoName);
  return {
    group: "repo",
    heading: "Repositories",
    options: repos
      .map((repo): FilterOption => ({
        ...NONE,
        value: repo,
        // The owner tells two repositories of one name apart.
        label: named.get(repoName(repo)) === 1 ? repoName(repo) : repo,
        icon: "book.closed",
        count: counts.get(repo) ?? null,
        detail: repo,
      }))
      .sort(byTasksThenName),
    selected: new Set(search.repos),
    mode: search.repoMode,
    toggle: (repo) => ({ repos: withToggledValue(search.repos, repo) }),
    setMode: (repoMode) => ({ repoMode }),
    canAdd: true,
    note: null,
  };
}

function folderSection(
  search: HistorySearchState,
  facts: FilterFacts,
): FilterSection {
  const counts = countsOf(
    facts,
    (facets) => facets.workspaces,
    (facet) => workspaceKey(facet.workspace),
  );
  const folders = new Map(
    [
      ...(facts.whole?.workspaces ?? []).map((facet) => facet.workspace),
      ...(facts.listed?.workspaces ?? []).map((facet) => facet.workspace),
      ...facts.workspaces,
      ...search.workspaces,
    ].map((folder) => [workspaceKey(folder), folder]),
  );
  const paths = countBy(
    [...folders.values()],
    (folder) => folder.workspacePath,
  );
  return {
    group: "folder",
    heading: "Folders",
    options: [...folders]
      .map(([key, folder]): FilterOption => {
        const computer = facts.computerOf(folder.hostId).name;
        return {
          ...NONE,
          value: key,
          // One path on two computers is two folders.
          label:
            paths.get(folder.workspacePath) === 1
              ? folder.workspacePath
              : `${folder.workspacePath} (${computer})`,
          icon: "folder",
          count: counts.get(key) ?? null,
          detail: computer,
        };
      })
      .sort(byTasksThenName),
    selected: new Set(search.workspaces.map(workspaceKey)),
    mode: search.workspaceMode,
    toggle: (key) => {
      const folder = folders.get(key);
      return folder
        ? { workspaces: withToggledWorkspace(search.workspaces, folder) }
        : {};
    },
    setMode: (workspaceMode) => ({ workspaceMode }),
    canAdd: true,
    note: null,
  };
}

function countBy<T>(
  values: readonly T[],
  keyOf: (value: T) => string,
): ReadonlyMap<string, number> {
  const counts = new Map<string, number>();
  for (const value of values) {
    const key = keyOf(value);
    counts.set(key, (counts.get(key) ?? 0) + 1);
  }
  return counts;
}
