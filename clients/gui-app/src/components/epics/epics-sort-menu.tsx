import type { ReactNode } from "react";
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
  /** The trigger as an icon alone, where a row has no room for the sort's name. */
  readonly compact: boolean;
  /** Menu items of the list's own, drawn under the sorts; `null` for none. */
  readonly viewItems: ReactNode;
}

export function EpicsSortMenu(props: EpicsSortMenuProps) {
  const { value, onChange } = props;
  const options = historySortChoices(props);

  const trigger = props.compact ? (
    <Button
      type="button"
      variant="muted"
      size="icon-sm"
      aria-label={`Sort: ${HISTORY_SORT_LABELS[value]}`}
      data-testid="epics-sort-trigger"
    >
      <ArrowDownUp className="size-4" />
    </Button>
  ) : (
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
        {props.viewItems === null ? null : (
          <>
            <DropdownMenuSeparator />
            {props.viewItems}
          </>
        )}
      </DropdownMenuContent>
    </DropdownMenu>
  );
}
