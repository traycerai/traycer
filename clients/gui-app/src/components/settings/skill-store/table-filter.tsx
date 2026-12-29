import { useRef, useState, type ReactNode } from "react";
import { flushSync } from "react-dom";
import { ChevronRight, ListFilter, Search } from "lucide-react";
import { CornerCountBadge } from "@/components/corner-count-badge";
import { HistoryFilterChips } from "@/components/epics/history-filter-chips";
import {
  FilterOption,
  FilterSection,
} from "@/components/epics/history-filter-section";
import { Button } from "@/components/ui/button";
import {
  InputGroup,
  InputGroupAddon,
  InputGroupInput,
} from "@/components/ui/input-group";
import {
  Popover,
  PopoverContent,
  PopoverTrigger,
} from "@/components/ui/popover";
import { cn } from "@/lib/utils";
import { SkillValueMark } from "./skill-value-mark";
import {
  tickState,
  tickedPart,
  tickedValues,
  withToggled,
  type FilterColumn,
  type TableValue,
} from "./table-values";

/** "Filter": every column's values under its name, any of which can be ticked. */
export function TableFilter(props: {
  readonly columns: readonly FilterColumn<string>[];
}): ReactNode {
  const { columns } = props;
  const count = columns.flatMap(({ values, ticked }) =>
    tickedValues(values, ticked),
  ).length;
  return (
    <Popover>
      <PopoverTrigger asChild>
        <Button
          type="button"
          variant="outline"
          size="sm"
          className="relative"
          aria-label={count === 0 ? "Filter" : `Filter, ${String(count)} on`}
        >
          <ListFilter aria-hidden />
          Filter
          <CornerCountBadge count={count} />
        </Button>
      </PopoverTrigger>
      <PopoverContent
        align="start"
        aria-label="Filter"
        className="max-h-[min(var(--radix-popover-content-available-height,70vh),28rem)] w-[min(90vw,20rem)] overflow-y-auto"
      >
        {columns.map((column) => (
          <ColumnValues key={column.id} column={column} />
        ))}
      </PopoverContent>
    </Popover>
  );
}

/** What is ticked, a chip each, and what takes them all off; nothing while nothing is. */
export function TableFilterChips(props: {
  readonly columns: readonly FilterColumn<string>[];
  readonly onClear: () => void;
  /** Where the keyboard goes when the chip it was on was the last. */
  readonly onFocusSearch: () => void;
}): ReactNode {
  const sections = props.columns.flatMap((column) => {
    const on = tickedValues(column.values, column.ticked);
    if (on.length === 0) return [];
    return [
      {
        group: column.id,
        options: on.map(({ key, label, mark }) => ({
          value: key,
          label,
          icon: mark === null ? null : <SkillValueMark mark={mark} />,
        })),
        selected: new Set(on.map(({ key }) => key)),
        onToggle: (key: string) => {
          const value = on.find((ticked) => ticked.key === key);
          if (value !== undefined)
            column.onTicks((stand) => withToggled(value, stand));
        },
      },
    ];
  });
  if (sections.length === 0) return null;
  return (
    <HistoryFilterChips
      sections={sections}
      onClear={props.onClear}
      onFocusSearch={props.onFocusSearch}
    />
  );
}

/** More values than this, a task's bots among them, and their list gets a search. */
const LIST_WITHOUT_SEARCH = 10;

/** Mounted while the filter is open, so each opening starts unsearched with every task closed. */
function ColumnValues(props: {
  readonly column: FilterColumn<string>;
}): ReactNode {
  const { label, values, ticked, countOf, onTicks } = props.column;
  const [search, setSearch] = useState("");
  const [open, setOpen] = useState<ReadonlySet<string>>(() => new Set());
  // Once it is there it stays: a read that leaves fewer values would take what
  // was typed out of sight, and the keyboard with it.
  const [searches, setSearches] = useState(false);
  if (
    !searches &&
    values.flatMap(({ keys }) => keys).length > LIST_WITHOUT_SEARCH
  )
    setSearches(true);
  const listed = searchedValues(values, search);
  const hasBots = values.some(({ bots }) => bots.length > 0);
  const option = (value: TableValue) => {
    const checked = tickState(value, ticked);
    return {
      value,
      checked,
      // Of a task with a bot unticked, what the ticks left on it stand for.
      count: countOf(checked === "mixed" ? tickedPart(value, ticked) : value),
      onToggle: () => onTicks((stand) => withToggled(value, stand)),
    };
  };
  return (
    <FilterSection label={label} trailing={null}>
      {searches ? (
        <InputGroup variant="search">
          <InputGroupAddon align="inline-start">
            <Search className="size-3.5" aria-hidden />
          </InputGroupAddon>
          <InputGroupInput
            type="search"
            value={search}
            onChange={(event) => {
              const next = event.target.value;
              setSearch(next);
              setOpen(openedBySearch(searchedValues(values, next)));
            }}
            placeholder="Search"
            aria-label={`Search ${label}`}
            autoComplete="off"
            spellCheck={false}
          />
        </InputGroup>
      ) : null}
      {listed.length === 0 ? (
        <p
          role="status"
          className="px-1 py-1.5 text-ui-xs text-muted-foreground"
        >
          No matches
        </p>
      ) : (
        listed.map((entry) => {
          const { key } = entry.value;
          return (
            <ValueWithBots
              key={key}
              entry={entry}
              indented={hasBots}
              open={open.has(key)}
              onOpen={() => {
                const next = new Set(open);
                if (!next.delete(key)) next.add(key);
                setOpen(next);
              }}
              option={option}
            />
          );
        })
      )}
    </FilterSection>
  );
}

/** The values whose bots the search found: they open, and can be closed again. */
function openedBySearch(listed: readonly ListedValue[]): ReadonlySet<string> {
  return new Set(
    listed.flatMap(({ value, opened }) => (opened ? [value.key] : [])),
  );
}

/** A value the list shows, with the bots it would open to. */
interface ListedValue {
  readonly value: TableValue;
  readonly bots: readonly TableValue[];
  /** The search found one of its bots. */
  readonly opened: boolean;
}

/** What the list's own search leaves: a task stays for a bot of it that matches. */
function searchedValues(
  values: readonly TableValue[],
  search: string,
): readonly ListedValue[] {
  const needle = search.trim().toLowerCase();
  if (needle === "")
    return values.map((value) => ({ value, bots: value.bots, opened: false }));
  const matches = ({ label }: TableValue) =>
    label.toLowerCase().includes(needle);
  return values.flatMap((value) => {
    const found = value.bots.filter(matches);
    const opened = found.length > 0;
    if (matches(value)) return [{ value, bots: value.bots, opened }];
    return opened ? [{ value, bots: found, opened }] : [];
  });
}

interface OptionProps {
  readonly value: TableValue;
  readonly checked: boolean | "mixed";
  readonly count: number;
  readonly onToggle: () => void;
}

/** A value, and the bots under it while it is open. */
function ValueWithBots(props: {
  readonly entry: ListedValue;
  /** Another value opens to bots, so this one's box lines up with it. */
  readonly indented: boolean;
  readonly open: boolean;
  readonly onOpen: () => void;
  readonly option: (value: TableValue) => OptionProps;
}): ReactNode {
  const { entry, open, option } = props;
  const box = useRef<HTMLDivElement>(null);
  return (
    <div ref={box} className="flex min-w-0 flex-col gap-0.5">
      <div className="flex min-w-0 items-center gap-0.5">
        {entry.bots.length === 0 ? (
          <span
            aria-hidden
            className={cn("size-6 shrink-0", !props.indented && "hidden")}
          />
        ) : (
          <Button
            type="button"
            variant="muted"
            size="icon-xs"
            aria-label="Its bots"
            aria-expanded={open}
            onClick={() => {
              flushSync(props.onOpen);
              // The list scrolls, and the last task's bots open under its edge.
              box.current?.scrollIntoView({ block: "nearest" });
            }}
          >
            <ChevronRight
              aria-hidden
              className={cn("transition-transform", open && "rotate-90")}
            />
          </Button>
        )}
        <ValueOption {...option(entry.value)} />
      </div>
      {open
        ? entry.bots.map((bot) => (
            <div key={bot.key} className="flex min-w-0 ps-12">
              <ValueOption {...option(bot)} />
            </div>
          ))
        : null}
    </div>
  );
}

function ValueOption(props: OptionProps): ReactNode {
  const { value } = props;
  return (
    <FilterOption
      label={value.label}
      truncateLabelFromStart={false}
      count={props.count}
      leadingIcon={
        value.mark === null ? undefined : <SkillValueMark mark={value.mark} />
      }
      trailing={undefined}
      checked={props.checked}
      disabled={undefined}
      onToggle={props.onToggle}
    />
  );
}
