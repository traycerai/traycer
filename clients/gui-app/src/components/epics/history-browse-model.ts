import type {
  HistoryFilterGroup,
  HistoryFilterOption,
} from "@/components/epics/history-filter-sections";

export type HistoryBrowseType = "all" | "computers" | "sandboxes" | "removed";

/** The words that differ between one section's list and another's. */
export const HISTORY_BROWSE_COPY: Readonly<
  Record<HistoryFilterGroup, { readonly search: string; readonly none: string }>
> = {
  label: { search: "Search labels", none: "No labels match." },
  owner: { search: "Search owners", none: "No owners match." },
  environment: { search: "Search", none: "Nothing matches." },
  host: {
    search: "Search computers and sandboxes",
    none: "No computers match.",
  },
  repo: { search: "Search repositories", none: "No repositories match." },
  folder: { search: "Search folders", none: "No folders match." },
};

function matchesType(
  option: HistoryFilterOption,
  type: HistoryBrowseType,
  searching: boolean,
): boolean {
  const { host } = option;
  if (host === null) return true;
  switch (type) {
    case "all":
      // Browsing leaves removed computers out; a search finds them.
      return searching || !host.removed;
    case "computers":
      return !host.removed && host.kind === "computer";
    case "sandboxes":
      return !host.removed && host.kind === "sandbox";
    case "removed":
      return host.removed;
  }
}

/** The options a search and a type leave, in the order the section gave them. */
export function browseHistoryOptions(
  options: ReadonlyArray<HistoryFilterOption>,
  search: string,
  type: HistoryBrowseType,
): ReadonlyArray<HistoryFilterOption> {
  const terms = search.toLocaleLowerCase().split(/\s+/u).filter(Boolean);
  return options.filter((option) => {
    if (!matchesType(option, type, terms.length > 0)) return false;
    const text = `${option.label} ${option.detail ?? ""}`.toLocaleLowerCase();
    return terms.every((term) => text.includes(term));
  });
}
