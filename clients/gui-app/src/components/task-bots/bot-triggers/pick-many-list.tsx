import { ExternalLink, RefreshCw } from "lucide-react";
import {
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  type ReactNode,
} from "react";
import {
  FailedLine,
  LoadingLine,
} from "@/components/task-bots/bot-triggers/read-lines";
import { useListCollisionPadding } from "@/components/task-bots/bot-triggers/use-list-collision-padding";
import {
  Command,
  CommandGroup,
  CommandInput,
  CommandItem,
  CommandList,
} from "@/components/ui/command";
import {
  DropdownMenu,
  DropdownMenuCheckboxItem,
  DropdownMenuContent,
  DropdownMenuItem,
} from "@/components/ui/dropdown-menu";
import { Popover, PopoverContent } from "@/components/ui/popover";
import { SelectTrigger } from "@/components/ui/select";

export type PickManyOption = {
  readonly value: string;
  readonly label: string;
  /** Said at the end of the row, such as a number. */
  readonly detail: string | null;
  /** Said under the label. */
  readonly note: string | null;
  /** An option that can't be ticked until a person follows this. */
  readonly fix: { readonly label: string; readonly open: () => void } | null;
};

/** Where a list that is read has got to. */
export type PickManyRead =
  | { readonly status: "loading"; readonly text: string }
  | {
      readonly status: "failed";
      readonly text: string;
      readonly retry: (() => void) | null;
    }
  | { readonly status: "ready"; readonly refresh: () => void };

type PickManyListProps = {
  readonly label: string;
  /** What the closed control says. */
  readonly summary: string;
  readonly any: string | null;
  /** False leaves the `any` row out while it would let nothing through. */
  readonly offersAny: boolean;
  readonly emptiable: boolean;
  /** What the box over the list says; null for a list with no box. */
  readonly search: string | null;
  readonly options: readonly PickManyOption[];
  readonly values: readonly string[] | null;
  /** Null for a list that is always here. */
  readonly read: PickManyRead | null;
  readonly disabled: boolean;
  readonly testId: string;
  readonly onOpen: (() => void) | null;
  readonly onValues: (values: readonly string[] | null) => void;
};

/**
 * A closed control that opens a list where any number of options can be
 * ticked. `values` is null while nothing is left out. With `any` a first row
 * says so; without it every option is ticked then, and the last one stays.
 * With `emptiable`, unticking the last one leaves an empty list rather than
 * nothing left out.
 */
export function PickManyList(props: PickManyListProps) {
  const { any, onOpen, options, values, read } = props;
  const collisionPadding = useListCollisionPadding();
  const [open, setOpen] = useMenuKeptOnLeave();
  const ticked = (value: string): boolean =>
    values === null ? any === null : values.includes(value);
  const toggle = (value: string): void => {
    const next = options
      .map((option) => option.value)
      .filter((item) => (item === value ? !ticked(item) : ticked(item)));
    if (next.length === 0) {
      if (any !== null) props.onValues(props.emptiable ? next : null);
      return;
    }
    const complete = any === null && next.length === options.length;
    props.onValues(complete ? null : next);
  };
  if (props.search !== null)
    return (
      <SearchedList
        {...props}
        search={props.search}
        ticked={ticked}
        onToggle={toggle}
      />
    );
  return (
    <DropdownMenu
      open={open}
      onOpenChange={(next) => {
        setOpen(next);
        if (next) onOpen?.();
      }}
    >
      <SelectTrigger
        popup="menu"
        size="sm"
        className="w-full pointer-coarse:min-h-11"
        disabled={props.disabled}
        aria-label={`${props.label}: ${props.summary}`}
        data-testid={props.testId}
      >
        <span className="min-w-0 truncate">{props.summary}</span>
      </SelectTrigger>
      <DropdownMenuContent collisionPadding={collisionPadding}>
        {any === null || !props.offersAny ? null : (
          <DropdownMenuCheckboxItem
            indicator="box"
            checked={values === null}
            onSelect={stayOpen}
            onCheckedChange={() => props.onValues(null)}
          >
            {any}
          </DropdownMenuCheckboxItem>
        )}
        {options.map((option) =>
          option.fix !== null && !ticked(option.value) ? (
            <FixItem key={option.value} option={option} fix={option.fix} />
          ) : (
            <DropdownMenuCheckboxItem
              key={option.value}
              indicator="box"
              checked={ticked(option.value)}
              onSelect={stayOpen}
              onCheckedChange={() => toggle(option.value)}
            >
              <OptionText option={option} />
              {option.detail === null ? null : (
                <span className="text-muted-foreground tabular-nums">
                  {option.detail}
                </span>
              )}
            </DropdownMenuCheckboxItem>
          ),
        )}
        {read === null ? null : <ReadRows read={read} />}
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

/**
 * Whether a menu is open. A menu closes itself as the window loses the focus.
 * This one stays, for a person who looks something up in the service and comes
 * back to tick it, as the list with a search box does.
 */
function useMenuKeptOnLeave(): readonly [boolean, (open: boolean) => void] {
  const [open, setOpen] = useState(false);
  const leavingRef = useRef(false);
  // The menu adds its own listener in an effect of its own, so it runs between
  // these two: a layout effect is before it, and a parent's effect after it.
  // Capturing alone doesn't put one first, as Chromium runs a window's
  // listeners in the order they were added.
  useLayoutEffect(() => {
    if (!open) return;
    const leaving = (event: FocusEvent): void => {
      // A control inside that loses the focus passes here too.
      leavingRef.current = event.eventPhase === Event.AT_TARGET;
    };
    window.addEventListener("blur", leaving, { capture: true });
    return () => {
      window.removeEventListener("blur", leaving, { capture: true });
    };
  }, [open]);
  useEffect(() => {
    if (!open) return;
    const left = (): void => {
      leavingRef.current = false;
    };
    window.addEventListener("blur", left);
    return () => {
      window.removeEventListener("blur", left);
      leavingRef.current = false;
    };
  }, [open]);
  return [
    open,
    (next) => {
      if (next || !leavingRef.current) setOpen(next);
    },
  ];
}

type SearchedListProps = PickManyListProps & {
  readonly search: string;
  readonly ticked: (value: string) => boolean;
  readonly onToggle: (value: string) => void;
};

/** A menu takes typing for itself, so a list with a search box is a popover. */
function SearchedList(props: SearchedListProps) {
  const collisionPadding = useListCollisionPadding();
  return (
    <Popover
      onOpenChange={(open) => {
        if (open) props.onOpen?.();
      }}
    >
      <SelectTrigger
        popup="dialog"
        size="sm"
        className="w-full pointer-coarse:min-h-11"
        disabled={props.disabled}
        aria-label={`${props.label}: ${props.summary}`}
        data-testid={props.testId}
      >
        <span className="min-w-0 truncate">{props.summary}</span>
      </SelectTrigger>
      <PopoverContent
        align="start"
        layout="bare"
        aria-label={props.label}
        className="w-(--radix-popover-trigger-width)"
        collisionPadding={collisionPadding}
      >
        <SearchedRows {...props} />
      </PopoverContent>
    </Popover>
  );
}

/** What is typed is forgotten as the list closes, which takes this away. */
function SearchedRows(props: SearchedListProps) {
  const { any, read, values } = props;
  const [search, setSearch] = useState("");
  const wanted = search.trim().toLowerCase();
  const rows = props.options.filter(({ label }) =>
    label.toLowerCase().includes(wanted),
  );
  return (
    <Command
      label={props.search}
      variant="embedded"
      selection="flat"
      shouldFilter={false}
    >
      <CommandInput
        value={search}
        onValueChange={setSearch}
        placeholder={props.search}
      />
      <CommandList label={props.label}>
        <CommandGroup>
          {/* Not while searching: Enter takes the first row. */}
          {any === null || !props.offersAny || wanted !== "" ? null : (
            <CommandItem
              value="pick-many:any"
              className="pointer-coarse:min-h-11"
              data-checked={values === null}
              aria-checked={values === null}
              onSelect={() => props.onValues(null)}
            >
              {any}
            </CommandItem>
          )}
          {rows.map((option) => (
            <SearchedRow
              key={option.value}
              option={option}
              checked={props.ticked(option.value)}
              onToggle={props.onToggle}
            />
          ))}
          {rows.length === 0 && wanted !== "" && read?.status !== "loading" ? (
            <p
              role="status"
              className="px-2 py-1.5 text-ui-sm text-muted-foreground"
            >
              No matches
            </p>
          ) : null}
          {read === null ? null : <SearchedRead read={read} />}
        </CommandGroup>
      </CommandList>
    </Command>
  );
}

function SearchedRow(props: {
  readonly option: PickManyOption;
  readonly checked: boolean;
  readonly onToggle: (value: string) => void;
}) {
  const { option, checked } = props;
  const fix = checked ? null : option.fix;
  return (
    <CommandItem
      value={option.value}
      className="pointer-coarse:min-h-11"
      data-checked={checked}
      aria-checked={checked}
      onSelect={() => {
        if (fix === null) props.onToggle(option.value);
        else fix.open();
      }}
    >
      <OptionText option={option} />
      {option.detail === null ? null : (
        <span className="text-muted-foreground tabular-nums">
          {option.detail}
        </span>
      )}
      {fix === null ? null : (
        <span className="flex shrink-0 items-center gap-1 text-primary">
          {fix.label}
          <ExternalLink aria-hidden className="size-3.5" />
        </span>
      )}
    </CommandItem>
  );
}

function SearchedRead({ read }: { readonly read: PickManyRead }) {
  switch (read.status) {
    case "loading":
      return (
        <LoadingLine
          text={read.text}
          className="px-2 py-1.5 pointer-coarse:min-h-11"
        />
      );
    case "failed":
      return (
        <>
          <FailedLine
            text={read.text}
            className="px-2 py-1.5 pointer-coarse:min-h-11"
          />
          {read.retry === null ? null : (
            <ReadAction value="pick-many:retry" onPress={read.retry}>
              Try again
            </ReadAction>
          )}
        </>
      );
    case "ready":
      return (
        <ReadAction value="pick-many:refresh" onPress={read.refresh}>
          <RefreshCw aria-hidden className="size-3.5" />
          Refresh
        </ReadAction>
      );
  }
}

function ReadAction(props: {
  readonly value: string;
  readonly children: ReactNode;
  readonly onPress: () => void;
}) {
  return (
    <CommandItem
      value={props.value}
      className="pointer-coarse:min-h-11"
      onSelect={props.onPress}
    >
      <span className="flex items-center gap-1.5 text-primary">
        {props.children}
      </span>
    </CommandItem>
  );
}

function stayOpen(event: Event): void {
  event.preventDefault();
}

function OptionText({ option }: { readonly option: PickManyOption }) {
  return (
    // Wide enough for a short name; a narrow menu puts what follows below it.
    <span className="flex min-w-0 grow basis-40 flex-col">
      <span className="truncate">{option.label}</span>
      {option.note === null ? null : (
        <span className="text-ui-xs wrap-anywhere text-muted-foreground">
          {option.note}
        </span>
      )}
    </span>
  );
}

function FixItem(props: {
  readonly option: PickManyOption;
  readonly fix: NonNullable<PickManyOption["fix"]>;
}) {
  return (
    <DropdownMenuItem
      inset
      variant="muted"
      className="flex-wrap"
      onSelect={(event) => {
        stayOpen(event);
        props.fix.open();
      }}
    >
      <OptionText option={props.option} />
      <span className="flex shrink-0 items-center gap-1 text-primary">
        {props.fix.label}
        <ExternalLink aria-hidden className="size-3.5" />
      </span>
    </DropdownMenuItem>
  );
}

function ReadRows({ read }: { readonly read: PickManyRead }) {
  switch (read.status) {
    case "loading":
      return (
        <LoadingLine
          text={read.text}
          className="px-1.5 py-1 pointer-coarse:min-h-11"
        />
      );
    case "failed":
      return (
        <>
          <FailedLine
            text={read.text}
            className="px-1.5 py-1 pointer-coarse:min-h-11"
          />
          {read.retry === null ? null : (
            <LinkItem onPress={read.retry}>Try again</LinkItem>
          )}
        </>
      );
    case "ready":
      return (
        <LinkItem onPress={read.refresh}>
          <RefreshCw aria-hidden className="size-3.5" />
          Refresh
        </LinkItem>
      );
  }
}

function LinkItem(props: {
  readonly children: ReactNode;
  readonly onPress: () => void;
}) {
  return (
    <DropdownMenuItem
      onSelect={(event) => {
        stayOpen(event);
        props.onPress();
      }}
    >
      <span className="flex items-center gap-1.5 text-primary">
        {props.children}
      </span>
    </DropdownMenuItem>
  );
}
