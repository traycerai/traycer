import { ExternalLink, RefreshCw } from "lucide-react";
import type { ReactNode } from "react";
import {
  FailedLine,
  LoadingLine,
} from "@/components/task-bots/bot-triggers/read-lines";
import {
  DropdownMenu,
  DropdownMenuCheckboxItem,
  DropdownMenuContent,
  DropdownMenuItem,
} from "@/components/ui/dropdown-menu";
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

/**
 * A closed control that opens a list where any number of options can be
 * ticked. `values` is null while nothing is left out. With `any` a first row
 * says so; without it every option is ticked then, and the last one stays.
 * With `emptiable`, unticking the last one leaves an empty list rather than
 * nothing left out.
 */
export function PickManyList(props: {
  readonly label: string;
  /** What the closed control says. */
  readonly summary: string;
  readonly any: string | null;
  readonly emptiable: boolean;
  readonly options: readonly PickManyOption[];
  readonly values: readonly string[] | null;
  /** Null for a list that is always here. */
  readonly read: PickManyRead | null;
  readonly disabled: boolean;
  readonly testId: string;
  readonly onOpen: (() => void) | null;
  readonly onValues: (values: readonly string[] | null) => void;
}) {
  const { any, onOpen, options, values, read } = props;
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
  return (
    <DropdownMenu
      onOpenChange={(open) => {
        if (open) onOpen?.();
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
      <DropdownMenuContent>
        {any === null ? null : (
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
