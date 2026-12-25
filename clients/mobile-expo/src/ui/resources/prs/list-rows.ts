import {
  filterPrRepoGroups,
  formatRepoGroupLabel,
  groupPrItemsByRepo,
  prListRowKey,
  prMatchesSearch,
  prSearchTerms,
  prStackRailEntries,
  type PrRepoBlock,
} from "@/lib/pr/pr-list-projection";
import type { PrStateFilter } from "@/stores/epics/pr-panel-persisted";
import type { PrLightItem } from "@traycer/protocol/host/pr-schemas";

export type PrStack = Extract<PrRepoBlock, { readonly kind: "stack" }>;
/** Where a row sits on the line that joins a stack. */
export type Rail = "first" | "next";

export type PrListRow =
  | {
      readonly kind: "repo";
      readonly key: string;
      readonly label: string;
      readonly count: number;
      readonly open: boolean;
    }
  | {
      readonly kind: "pull";
      readonly key: string;
      readonly item: PrLightItem;
      readonly rail: Rail | null;
    }
  | { readonly kind: "stack"; readonly key: string; readonly stack: PrStack }
  | {
      readonly kind: "absent";
      readonly key: string;
      readonly count: number;
      readonly rail: Rail;
    }
  | {
      readonly kind: "base";
      readonly key: string;
      readonly name: string;
      readonly rail: Rail;
    };

function blockRows(block: PrRepoBlock, hostId: string): readonly PrListRow[] {
  if (block.kind === "single")
    return [
      {
        kind: "pull",
        key: prListRowKey(block.item, hostId),
        item: block.item,
        rail: null,
      },
    ];
  const entries = prStackRailEntries(block);
  return [
    { kind: "stack", key: `stack:${block.key}`, stack: block },
    ...entries.map((entry, index): PrListRow => {
      const rail = index === 0 ? "first" : "next";
      return entry.kind === "layer"
        ? {
            kind: "pull",
            key: prListRowKey(entry.item, hostId),
            item: entry.item,
            rail,
          }
        : {
            kind: "absent",
            key: `absent:${block.key}:${entry.topPosition}`,
            count: entry.count,
            rail,
          };
    }),
    {
      kind: "base",
      key: `base:${block.key}`,
      name: block.baseRefName ?? "unknown base",
      rail: entries.length === 0 ? "first" : "next",
    },
  ];
}

/** Searching opens every repository, so a match is never behind a fold. */
export function prListRows({
  items,
  state,
  query,
  folded,
  hostId,
}: {
  items: readonly PrLightItem[];
  state: PrStateFilter;
  query: string;
  folded: ReadonlySet<string>;
  hostId: string;
}): readonly PrListRow[] {
  const terms = prSearchTerms(query);
  const all = groupPrItemsByRepo(items);
  const groups =
    state === "all" && terms.length === 0
      ? all
      : filterPrRepoGroups(
          all,
          (item) =>
            (state === "all" || item.state === state) &&
            prMatchesSearch(item, terms),
        );
  return groups.flatMap((group): readonly PrListRow[] => {
    const label = formatRepoGroupLabel(group.repoIdentifier);
    const open = terms.length > 0 || !folded.has(label);
    return [
      {
        kind: "repo",
        key: `repo:${label}`,
        label,
        count: group.items.length,
        open,
      },
      ...(open
        ? group.blocks.flatMap((block) => blockRows(block, hostId))
        : []),
    ];
  });
}

/** Matches of the search in the states the filter hides. */
export function matchesElsewhere(
  items: readonly PrLightItem[],
  state: PrStateFilter,
  query: string,
): number {
  if (state === "all") return 0;
  const terms = prSearchTerms(query);
  return items.filter(
    (item) => item.state !== state && prMatchesSearch(item, terms),
  ).length;
}
