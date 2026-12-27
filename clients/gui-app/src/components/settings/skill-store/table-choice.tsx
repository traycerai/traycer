import type { ReactNode } from "react";
import { ChevronDown, type LucideIcon } from "lucide-react";
import { Button } from "@/components/ui/button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuRadioGroup,
  DropdownMenuRadioItem,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";

export interface TableOption<Id extends string> {
  readonly id: Id;
  readonly label: string;
}

/** One choice over a table with its value on the button, such as "Group by None". */
export function TableChoice<Id extends string>(props: {
  readonly icon: LucideIcon;
  readonly label: string;
  readonly options: readonly TableOption<Id>[];
  readonly value: Id;
  readonly onChoose: (id: Id) => void;
  /** What else its menu holds, under the options; null for nothing. */
  readonly children: ReactNode;
}): ReactNode {
  const { icon: Icon, options, value } = props;
  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <Button type="button" variant="outline" size="sm">
          <Icon aria-hidden />
          <span className="font-normal text-muted-foreground">
            {props.label}
          </span>
          {options.find(({ id }) => id === value)?.label}
          <ChevronDown
            aria-hidden
            data-icon="inline-end"
            className="text-muted-foreground"
          />
        </Button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="start" className="w-max min-w-0">
        <DropdownMenuRadioGroup
          value={value}
          onValueChange={(picked) => {
            const option = options.find(({ id }) => id === picked);
            if (option !== undefined) props.onChoose(option.id);
          }}
        >
          {options.map(({ id, label }) => (
            <DropdownMenuRadioItem key={id} value={id}>
              {label}
            </DropdownMenuRadioItem>
          ))}
        </DropdownMenuRadioGroup>
        {props.children}
      </DropdownMenuContent>
    </DropdownMenu>
  );
}
