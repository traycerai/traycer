import type { ReactNode } from "react";
import { Rows3 } from "lucide-react";
import {
  DropdownMenuItem,
  DropdownMenuSeparator,
} from "@/components/ui/dropdown-menu";
import { TableChoice, type TableOption } from "./table-choice";
import { ALL_FOLDED, ALL_OPEN, type Folding } from "./table-values";

/** "Group by" and its value; with headings on the table, also folds or opens them all. */
export function TableGroupBy<Column extends string>(props: {
  /** The columns the table can be grouped by, as they are called. */
  readonly columns: readonly TableOption<Column>[];
  readonly groupBy: Column | null;
  readonly onGroupBy: (column: Column | null) => void;
  readonly onFold: (folding: Folding) => void;
}): ReactNode {
  return (
    <TableChoice<Column | "none">
      icon={Rows3}
      label="Group by"
      options={[{ id: "none", label: "None" }, ...props.columns]}
      value={props.groupBy ?? "none"}
      onChoose={(id) => props.onGroupBy(id === "none" ? null : id)}
    >
      {props.groupBy === null ? null : (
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
    </TableChoice>
  );
}
