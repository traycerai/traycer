import { useMemo, useState } from "react";
import {
  HOST_CHOICE_SHORTLIST_LIMIT,
  projectHostChoices,
  type HostChoice,
  type HostTypeFilter,
} from "./host-choice-model";

interface HostChoiceRowsInput {
  readonly choices: readonly HostChoice[];
  readonly selectedId: string | null;
  readonly recentIds: readonly string[];
  readonly search: string;
  readonly expanded: boolean;
  readonly filter: HostTypeFilter;
  readonly ownerKey: string | null;
}

/** Keep a row in its opening slot as health changes, but never retain its data or permission. */
export function useHostChoiceRows(input: HostChoiceRowsInput): {
  readonly rows: readonly HostChoice[];
  readonly hasMore: boolean;
} {
  const { choices, selectedId, recentIds, search, expanded, filter, ownerKey } =
    input;
  const [openingIds, setOpeningIds] = useState<readonly string[]>([]);
  const result = useMemo(() => {
    const source = {
      choices,
      selectedId,
      recentIds,
      search,
      browse: expanded,
      ownerKey,
    };
    const projection = projectHostChoices({ ...source, filter });
    if (expanded) return { ...projection, openingIds };
    const permitted = new Set(choices.map((row) => row.hostId));
    const ids = new Set<string>();
    for (const id of openingIds) if (permitted.has(id)) ids.add(id);
    for (const row of projection.rows) ids.add(row.hostId);
    const nextIds = [...ids].slice(0, HOST_CHOICE_SHORTLIST_LIMIT);
    // A pick from outside a full list takes the last slot, so no other row moves.
    if (
      selectedId !== null &&
      permitted.has(selectedId) &&
      !nextIds.includes(selectedId)
    )
      nextIds[HOST_CHOICE_SHORTLIST_LIMIT - 1] = selectedId;
    let byId = new Map(projection.rows.map((row) => [row.hostId, row]));
    if (nextIds.some((id) => !byId.has(id))) {
      // A now-offline row no longer ranks, but its current reason and duplicate
      // qualifiers still come from the same projection as Browse.
      const inventory = projectHostChoices({
        ...source,
        browse: true,
        filter: "all",
      });
      byId = new Map(inventory.rows.map((row) => [row.hostId, row]));
    }
    const rows = nextIds.flatMap((id) => byId.get(id) ?? []);
    return { rows, hasMore: permitted.size > rows.length, openingIds: nextIds };
  }, [
    choices,
    selectedId,
    recentIds,
    search,
    expanded,
    filter,
    ownerKey,
    openingIds,
  ]);

  if (
    result.openingIds.length !== openingIds.length ||
    result.openingIds.some((id, index) => id !== openingIds[index])
  ) {
    setOpeningIds(result.openingIds);
  }
  return result;
}
