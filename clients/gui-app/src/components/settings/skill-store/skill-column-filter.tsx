import { useRef, useState, type ReactNode } from "react";
import { flushSync } from "react-dom";
import { ChevronRight, ListFilter, Search } from "lucide-react";
import { CornerCountBadge } from "@/components/corner-count-badge";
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
import { TooltipWrapper } from "@/components/ui/tooltip-wrapper";
import { cn } from "@/lib/utils";
import type { ListRow } from "./skill-list-model";
import type { ValueColumn } from "./skill-list-view";
import {
  COLUMN_NAMES,
  offersSearch,
  rowsWith,
  searchedValues,
  tickedNames,
  tickState,
  withToggled,
  type ListedValue,
  type TableContents,
  type TableValue,
} from "./skill-table-model";
import { SkillValueMark } from "./skill-value-mark";

/** Changes the ticks from how they stand, which can be newer than what the filter shows. */
type ChangeTicks = (
  change: (ticked: ReadonlySet<string>) => ReadonlySet<string>,
) => void;

/** The funnel beside a column's head: the column's values, any of which can be ticked. */
export function SkillColumnFilter(props: {
  readonly table: TableContents;
  readonly column: ValueColumn;
  readonly ticked: ReadonlySet<string>;
  /** The rows the search and the other column leave, which each value counts. */
  readonly counted: readonly ListRow[];
  readonly onTicks: ChangeTicks;
}): ReactNode {
  const { column, ticked } = props;
  const name = COLUMN_NAMES[column];
  const names = tickedNames(props.table.values[column], ticked);
  return (
    <Popover>
      <TooltipWrapper
        label={names.length === 0 ? "Filter" : `${name}: ${names.join(", ")}`}
        side="top"
        sideOffset={undefined}
        align="center"
      >
        <PopoverTrigger asChild>
          <Button
            type="button"
            variant="muted"
            size="icon-sm"
            aria-label={`Filter ${name}`}
            className="relative -ms-1.5"
          >
            <ListFilter aria-hidden />
            <CornerCountBadge count={names.length} />
          </Button>
        </PopoverTrigger>
      </TooltipWrapper>
      <PopoverContent
        align="start"
        aria-label={`Filter ${name}`}
        className="max-h-[min(var(--radix-popover-content-available-height,70vh),28rem)] w-[min(90vw,20rem)]"
      >
        <ValueList {...props} nothingTicked={names.length === 0} />
      </PopoverContent>
    </Popover>
  );
}

/** Mounted while the filter is open, so each opening starts unsearched with every task closed. */
function ValueList(props: {
  readonly table: TableContents;
  readonly column: ValueColumn;
  readonly ticked: ReadonlySet<string>;
  readonly counted: readonly ListRow[];
  readonly onTicks: ChangeTicks;
  readonly nothingTicked: boolean;
}): ReactNode {
  const { table, column, ticked } = props;
  const [search, setSearch] = useState("");
  const [open, setOpen] = useState<ReadonlySet<string>>(() => new Set());
  const values = table.values[column];
  const listed = searchedValues(values, search);
  const option = (value: TableValue) => ({
    value,
    checked: tickState(value, ticked),
    count: rowsWith(table, column, value, props.counted).length,
    onToggle: () => props.onTicks((stand) => withToggled(value, stand)),
  });
  return (
    <>
      {offersSearch(values) ? (
        <InputGroup variant="search">
          <InputGroupAddon align="inline-start">
            <Search className="size-3.5" aria-hidden />
          </InputGroupAddon>
          <InputGroupInput
            type="search"
            value={search}
            onChange={(event) => setSearch(event.target.value)}
            placeholder="Search tasks and bots"
            aria-label="Search tasks and bots"
            autoComplete="off"
            spellCheck={false}
          />
        </InputGroup>
      ) : null}
      <FilterSection
        label={COLUMN_NAMES[column]}
        trailing={
          props.nothingTicked ? null : (
            <Button
              type="button"
              variant="muted"
              size="xs"
              onClick={({ currentTarget }) => {
                // The button goes with the last tick; the keyboard stays in
                // the list.
                currentTarget
                  .closest<HTMLElement>('[data-slot="popover-content"]')
                  ?.focus();
                props.onTicks(() => new Set());
              }}
            >
              Clear
            </Button>
          )
        }
      >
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
            const shown = entry.opened || open.has(key);
            return (
              <ValueWithBots
                key={key}
                entry={entry}
                indented={values.some(({ bots }) => bots.length > 0)}
                open={shown}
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
    </>
  );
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
