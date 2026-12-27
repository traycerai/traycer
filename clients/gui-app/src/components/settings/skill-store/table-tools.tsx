import type { ReactNode, Ref } from "react";
import { Search } from "lucide-react";
import { Button } from "@/components/ui/button";
import {
  InputGroup,
  InputGroupAddon,
  InputGroupInput,
} from "@/components/ui/input-group";

/** The line over a table: its search, "Filter", "Group by" and how many rows there are. */
export function TableToolbar(props: {
  readonly children: ReactNode;
}): ReactNode {
  return (
    <div className="flex min-w-0 flex-wrap items-center gap-2">
      {props.children}
    </div>
  );
}

export function TableSearch(props: {
  readonly field: Ref<HTMLInputElement>;
  /** "Search skills". */
  readonly label: string;
  readonly value: string;
  readonly onChange: (value: string) => void;
}): ReactNode {
  const { field, label, value, onChange } = props;
  return (
    // It gives way first, so that the line over a table stays one line.
    <InputGroup className="h-7 w-full sm:w-auto sm:max-w-60 sm:min-w-36 sm:flex-1 sm:basis-36">
      <InputGroupAddon align="inline-start">
        <Search className="size-3.5" aria-hidden />
      </InputGroupAddon>
      <InputGroupInput
        ref={field}
        type="search"
        value={value}
        onChange={(event) => onChange(event.target.value)}
        placeholder={label}
        aria-label={label}
        autoComplete="off"
        spellCheck={false}
      />
    </InputGroup>
  );
}

/** What a table counts: "1 skill", "9 skills". */
export interface CountedAs {
  readonly one: string;
  readonly many: string;
}

/** "168 skills", or "3 of 168" while a search or a tick leaves some out. */
export function TableTally(props: {
  readonly shown: number;
  readonly all: number;
  readonly as: CountedAs;
}): ReactNode {
  const { shown, all, as } = props;
  return (
    <span className="ms-auto shrink-0 text-ui-xs whitespace-nowrap text-muted-foreground tabular-nums">
      {shown < all
        ? `${shown.toLocaleString()} of ${all.toLocaleString()}`
        : `${all.toLocaleString()} ${all === 1 ? as.one : as.many}`}
    </span>
  );
}

/** In place of rows that a search and ticks leave out, with the way back to them. */
export function NothingMatches(props: {
  /** "No skills match." */
  readonly words: string;
  readonly onClear: () => void;
}): ReactNode {
  return (
    <div className="flex flex-col items-center gap-2.5">
      <p role="status" className="text-ui-sm text-muted-foreground">
        {props.words}
      </p>
      <Button type="button" variant="outline" size="sm" onClick={props.onClear}>
        Clear
      </Button>
    </div>
  );
}
