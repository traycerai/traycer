import { useHostNegotiatedMethodVersion } from "@/hooks/host/use-host-negotiated-method-version";
import { negotiatedOrganizationHistorySupportsV14 } from "@/lib/cloud-epic-tasks-query/environment-filter-admission";
import { negotiatedOrganizationHistorySupportsTaskKinds } from "@/lib/cloud-epic-tasks-query/task-kinds-filter-admission";
import type { ListedTaskKind } from "@/lib/epics/listed-task-kind";
import type {
  HistorySearchPatch,
  HistorySearchState,
} from "@/lib/history-search";
import { useOptionalHostClient } from "@/lib/host";

export type HistoryKind = "all" | ListedTaskKind;

export interface HistoryKindView {
  readonly value: HistoryKind;
  readonly onSelect: (value: HistoryKind) => void;
  /** Why Tasks and Factories cannot be picked now, or null when they can. */
  readonly blocked: string | null;
}

/** All / Tasks / Factories, or null on a host that cannot list them apart. */
export function useHistoryKindView(input: {
  readonly search: HistorySearchState;
  readonly onSearchChange: (patch: HistorySearchPatch) => void;
}): HistoryKindView | null {
  const version = useHostNegotiatedMethodVersion(
    useOptionalHostClient(),
    "organization.history",
  );
  const kinds = input.search.taskKinds ?? [];
  const supportsKinds = negotiatedOrganizationHistorySupportsTaskKinds(version);
  if (!supportsKinds && kinds.length === 0) return null;
  let blocked: string | null = null;
  // A version not known yet (`null`) is no evidence that an update is needed.
  if (!supportsKinds && version !== null) blocked = "Update to filter by type.";
  else if (
    !negotiatedOrganizationHistorySupportsV14(version) &&
    (input.search.labelNames?.length ?? 0) > 0
  )
    blocked = "Update to combine Type and Labels.";
  return {
    // Both kinds, from an older link, is every task.
    value: kinds.length === 1 ? kinds[0] : "all",
    onSelect: (value) =>
      input.onSearchChange({ taskKinds: value === "all" ? [] : [value] }),
    blocked,
  };
}
