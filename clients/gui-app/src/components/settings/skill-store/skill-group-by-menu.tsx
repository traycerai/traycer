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

const GROUPINGS: readonly {
  readonly value: string;
  readonly column: ValueColumn | null;
}[] = [
  { value: "none", column: null },
  { value: "who", column: "who" },
  { value: "source", column: "source" },
];

/** "Group by" and its value; with headings on the list, also folds or opens them all. */
export function SkillGroupByMenu(props: {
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
            const grouping = GROUPINGS.find(({ value }) => value === picked);
            if (grouping !== undefined) props.onGroupBy(grouping.column);
          }}
        >
          {GROUPINGS.map(({ value, column }) => (
            <DropdownMenuRadioItem key={value} value={value}>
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
