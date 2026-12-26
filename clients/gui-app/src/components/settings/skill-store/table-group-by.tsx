import type { ReactNode } from "react";
import { ChevronDown, Rows3 } from "lucide-react";
import { Button } from "@/components/ui/button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuRadioGroup,
  DropdownMenuRadioItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { ALL_FOLDED, ALL_OPEN, type Folding } from "./table-values";

/** "Group by" and its value; with headings on the table, also folds or opens them all. */
export function TableGroupBy<Column extends string>(props: {
  /** The columns the table can be grouped by, as they are called. */
  readonly columns: readonly {
    readonly id: Column;
    readonly label: string;
  }[];
  readonly groupBy: Column | null;
  readonly onGroupBy: (column: Column | null) => void;
  readonly onFold: (folding: Folding) => void;
}): ReactNode {
  const { columns, groupBy } = props;
  const on = columns.find(({ id }) => id === groupBy);
  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <Button type="button" variant="outline" size="sm">
          <Rows3 aria-hidden />
          <span className="font-normal text-muted-foreground">Group by</span>
          {on === undefined ? "None" : on.label}
          <ChevronDown
            aria-hidden
            data-icon="inline-end"
            className="text-muted-foreground"
          />
        </Button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="start" className="w-max min-w-0">
        <DropdownMenuRadioGroup
          value={groupBy ?? "none"}
          onValueChange={(picked) => {
            props.onGroupBy(
              columns.find(({ id }) => id === picked)?.id ?? null,
            );
          }}
        >
          <DropdownMenuRadioItem value="none">None</DropdownMenuRadioItem>
          {columns.map(({ id, label }) => (
            <DropdownMenuRadioItem key={id} value={id}>
              {label}
            </DropdownMenuRadioItem>
          ))}
        </DropdownMenuRadioGroup>
        {on === undefined ? null : (
          <>
            <DropdownMenuSeparator />
            <DropdownMenuItem onSelect={() => props.onFold(ALL_FOLDED)}>
              Fold all
            </DropdownMenuItem>
            <DropdownMenuItem onSelect={() => props.onFold(ALL_OPEN)}>
              Open all
            </DropdownMenuItem>
          </>
        )}
      </DropdownMenuContent>
    </DropdownMenu>
  );
}
