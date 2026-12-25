import { ArrowDownUp } from "lucide-react";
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
import {
  HISTORY_SORT_LABELS,
  historySortChoices,
  type HistorySortAvailability,
} from "@/components/epics/history-sort-choices";
import type { HistorySortOption } from "@/components/home/data/home-page.data";

interface EpicsSortMenuProps extends HistorySortAvailability {
  value: HistorySortOption;
  onChange: (next: HistorySortOption) => void;
}

export function EpicsSortMenu(props: EpicsSortMenuProps) {
  const { value, onChange } = props;
  const options = historySortChoices(props);

  const trigger = (
    <Button type="button" variant="muted" size="sm">
      <ArrowDownUp className="size-4" />
      {HISTORY_SORT_LABELS[value]}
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
              {HISTORY_SORT_LABELS[sort]}
            </DropdownMenuRadioItem>
          ))}
        </DropdownMenuRadioGroup>
      </DropdownMenuContent>
    </DropdownMenu>
  );
}
