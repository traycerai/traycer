import { ArrowDownUp, ChevronDown } from "lucide-react";
import { Button } from "@/components/ui/button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuLabel,
  DropdownMenuRadioGroup,
  DropdownMenuRadioItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import type { HistorySortOption } from "@/components/home/data/home-page.data";

interface EpicsSortMenuProps {
  value: HistorySortOption;
  onChange: (next: HistorySortOption) => void;
  /** False on a host that cannot order by creation date. */
  createdSortAvailable: boolean;
  /** Relevance ranks against search text, so it is offered only with some. */
  searching: boolean;
}

const SORT_LABELS: Readonly<Record<HistorySortOption, string>> = {
  recent: "Last updated",
  "last-viewed": "Last viewed",
  relevance: "Relevance",
  "created-desc": "Newest created",
  oldest: "Oldest",
  "title-asc": "Title A → Z",
  "title-desc": "Title Z → A",
};

// `oldest` is no longer offered. A saved `oldest` still applies and keeps its
// label on the trigger until another sort is picked.
const MENU_SORTS: ReadonlyArray<HistorySortOption> = [
  "recent",
  "last-viewed",
  "relevance",
  "created-desc",
  "title-asc",
  "title-desc",
];

export function EpicsSortMenu(props: EpicsSortMenuProps) {
  const { value, onChange, createdSortAvailable, searching } = props;
  const options = MENU_SORTS.filter((sort) => {
    if (sort === "created-desc") return createdSortAvailable;
    // The current pick stays in the list, so the menu always marks one.
    if (sort === "relevance") return searching || value === "relevance";
    return true;
  });

  const trigger = (
    <Button type="button" variant="muted" size="sm">
      <ArrowDownUp className="size-4" />
      {SORT_LABELS[value]}
      <ChevronDown className="size-3" />
    </Button>
  );
  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>{trigger}</DropdownMenuTrigger>
      <DropdownMenuContent align="end" className="min-w-44">
        <DropdownMenuLabel>Sort by</DropdownMenuLabel>
        <DropdownMenuSeparator />
        <DropdownMenuRadioGroup
          value={value}
          onValueChange={(next) => {
            const match = options.find((sort) => sort === next);
            if (match !== undefined) {
              onChange(match);
            }
          }}
        >
          {options.map((sort) => (
            <DropdownMenuRadioItem key={sort} value={sort}>
              {SORT_LABELS[sort]}
            </DropdownMenuRadioItem>
          ))}
        </DropdownMenuRadioGroup>
      </DropdownMenuContent>
    </DropdownMenu>
  );
}
