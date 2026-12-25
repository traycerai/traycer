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
import {
  ALL_FOLDED,
  ALL_OPEN,
  type Folding,
  type ValueColumn,
} from "./skill-list-view";
import { COLUMN_NAMES } from "./skill-table-model";

/** "Group by" and its value; with headings on the table, also folds or opens them all. */
export function SkillGroupByMenu(props: {
  /** The columns the table can be grouped by. */
  readonly columns: readonly ValueColumn[];
  readonly groupBy: ValueColumn | null;
  readonly onGroupBy: (column: ValueColumn | null) => void;
  readonly onFold: (folding: Folding) => void;
}): ReactNode {
  const { groupBy } = props;
  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <Button type="button" variant="outline" size="sm">
          <Rows3 aria-hidden />
          <span className="font-normal text-muted-foreground">Group by</span>
          {groupingName(groupBy)}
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
              props.columns.find((column) => column === picked) ?? null,
            );
          }}
        >
          {[null, ...props.columns].map((column) => (
            <DropdownMenuRadioItem key={column} value={column ?? "none"}>
              {groupingName(column)}
            </DropdownMenuRadioItem>
          ))}
        </DropdownMenuRadioGroup>
        {groupBy === null ? null : (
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

function groupingName(column: ValueColumn | null): string {
  return column === null ? "None" : COLUMN_NAMES[column];
}
