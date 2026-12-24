import { useEffect, useMemo } from "react";
import type { SandboxSummary } from "@traycer/protocol/host/sandbox-control";
import {
  withMembersAdded,
  withMembersKept,
  withMemberToggled,
} from "@/lib/immutable-set";
import { sandboxRowSelectable } from "@/lib/sandboxes/sandbox-row-lines";
import {
  selectSandboxes,
  useSandboxesPageView,
} from "@/stores/sandboxes/sandboxes-page-store";

/**
 * A row's tick box. `"none"`: the list has no column for them. `"empty"`: it
 * has, and this row cannot be ticked now.
 */
export type SandboxRowTick = "none" | "empty" | "off" | "on";

export interface SandboxesSelection {
  /** `null` for a row that has no sandbox yet. */
  readonly tickOf: (sandboxId: string | null) => SandboxRowTick;
  /** Whether the list has a column for tick boxes. */
  readonly offered: boolean;
  /** The ticked rows on every page, in the list's order. */
  readonly selected: readonly SandboxSummary[];
  /** This page's rows that can be ticked, and how many of them are. */
  readonly onPage: { readonly selectable: number; readonly selected: number };
  /** Ticks this page's rows, or clears them where all are. Others stay. */
  readonly togglePage: () => void;
  readonly clear: () => void;
}

/**
 * The rows ticked for a batch Destroy. A tick goes for good once its row is
 * not shown on any page or cannot be ticked, so none is ever hidden and a row
 * that comes back comes back without one. While it is not known whether a row
 * is shown, its tick waits, and is not among `selected`.
 */
export function useSandboxesSelection(input: {
  readonly configurationKey: string;
  readonly canEdit: boolean;
  /** `null` until they are read: nothing to check a kept tick against. */
  readonly rows: readonly SandboxSummary[] | null;
  /** Every row the list shows, over all its pages. */
  readonly shownIds: readonly string[];
  /** The listed rows not known to match the filter or not. */
  readonly undecidedIds: ReadonlySet<string>;
  /** Whether the shown row at `place` is on the current page. */
  readonly onPage: (place: number) => boolean;
}): SandboxesSelection {
  const { configurationKey, canEdit, rows, shownIds, undecidedIds } = input;
  const { selectedIds } = useSandboxesPageView(configurationKey);
  const selectable = useMemo(
    () =>
      new Map(
        (rows ?? []).filter(sandboxRowSelectable).map((row) => [row.id, row]),
      ),
    [rows],
  );
  const shown = new Set(shownIds);
  const kept = withMembersKept(
    selectedIds,
    (id) => (shown.has(id) || undecidedIds.has(id)) && selectable.has(id),
  );
  const dropped = rows !== null && kept !== selectedIds;
  useEffect(() => {
    if (dropped) selectSandboxes(configurationKey, () => kept);
  }, [configurationKey, dropped, kept]);

  // Whatever each is doing now: a lone sandbox that is resuming must not take
  // the column away and bring it back.
  const offered =
    canEdit && (rows ?? []).some((row) => row.kind !== "automation");
  const pageIds = shownIds.filter(
    (id, place) => input.onPage(place) && selectable.has(id),
  );
  const pageSelected = pageIds.filter((id) => kept.has(id)).length;
  return {
    offered,
    tickOf: (id) => {
      if (!offered) return "none";
      if (id === null || !selectable.has(id)) return "empty";
      return kept.has(id) ? "on" : "off";
    },
    selected: offered
      ? shownIds.flatMap((id) => {
          const row = kept.has(id) ? selectable.get(id) : undefined;
          return row === undefined ? [] : [row];
        })
      : [],
    onPage: { selectable: pageIds.length, selected: pageSelected },
    togglePage: () =>
      selectSandboxes(configurationKey, (ids) =>
        pageSelected === pageIds.length
          ? withMembersKept(ids, (id) => !pageIds.includes(id))
          : withMembersAdded(ids, pageIds),
      ),
    clear: () =>
      selectSandboxes(configurationKey, (ids) =>
        withMembersKept(ids, () => false),
      ),
  };
}

export function toggleSandboxSelected(
  configurationKey: string,
  sandboxId: string,
): void {
  selectSandboxes(configurationKey, (ids) => withMemberToggled(ids, sandboxId));
}
