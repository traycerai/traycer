import { use, useLayoutEffect, type ReactNode } from "react";
import { SearchX, type LucideIcon } from "lucide-react";
import { DropdownMenu as DropdownMenuPrimitive } from "radix-ui";
import { Button } from "@/components/ui/button";
import { ClearSearchShownContext } from "@/components/ui/clear-search-context";
import { InsideMenuContext } from "@/components/ui/inside-menu-context";
import { isCoarsePointer } from "@/hooks/ui/use-coarse-pointer";

/**
 * A list with nothing in it: "No bots yet", and the one next action. The app's
 * only empty state; a query or filter that hid every row is `NoMatchState`.
 * Loading and failed are neither, and keep looks of their own.
 *
 * It starts a fixed distance under the list's heading or search field rather
 * than centred, so it sits at the same height in a short panel and a tall one.
 */
export function EmptyState(props: {
  readonly icon: LucideIcon;
  readonly title: string;
  readonly description: string | null;
  /** The way out, drawn under the text; `null` for none. */
  readonly action: ReactNode;
  readonly testId: string | undefined;
}) {
  const Icon = props.icon;
  return (
    <div
      className="flex min-h-0 flex-1 flex-col items-center gap-2 px-4 pt-12 pb-8 text-center text-muted-foreground"
      data-testid={props.testId}
    >
      <Icon className="size-8 text-muted-foreground/45" aria-hidden />
      <div className="max-w-full space-y-1">
        <p className="text-ui-sm text-foreground">{props.title}</p>
        {props.description === null ? null : (
          <p className="text-ui-xs break-words text-muted-foreground">
            {props.description}
          </p>
        )}
      </div>
      {props.action}
    </div>
  );
}

/**
 * A query or a filter that hid every row: "No bots match", what was asked, and
 * the way back. `panel` fills a list's place; `inline` is the few lines a
 * picker or a menu has.
 */
export function NoMatchState(props: {
  /** What was looked for, in the plural: "bots". */
  readonly things: string;
  /** The search, echoed in quotes; `null` when a filter hid the rows. */
  readonly query: string | null;
  /** Anything true the reader needs besides; `null` for none. */
  readonly note: string | null;
  /** `null` where the caller cannot clear what it did not set. */
  readonly onClear: (() => void) | null;
  readonly size: "panel" | "inline";
  readonly testId: string | undefined;
}) {
  const title = `No ${props.things} match`;
  const quoted = props.query === null ? null : `“${props.query.trim()}”`;
  const clear =
    props.onClear === null ? null : (
      <ClearAction
        clears={props.query === null ? "filters" : "search"}
        size={props.size === "panel" ? "sm" : "xs"}
        onClear={props.onClear}
      />
    );
  if (props.size === "panel") {
    return (
      <EmptyState
        icon={SearchX}
        title={title}
        description={
          [quoted, props.note].filter((line) => line !== null).join(" · ") ||
          null
        }
        action={clear}
        testId={props.testId}
      />
    );
  }
  return (
    <div
      role="status"
      className="flex flex-col items-center gap-2 px-3 py-4 text-center text-ui-sm text-muted-foreground"
      data-testid={props.testId}
    >
      <p className="max-w-full break-words">
        {quoted === null ? title : `${title} ${quoted}`}
      </p>
      {props.note === null ? null : <p className="text-ui-xs">{props.note}</p>}
      {clear}
    </div>
  );
}

/** The way back. In a menu it is an item, the one thing a menu's keys reach. */
function ClearAction(props: {
  readonly clears: "search" | "filters";
  readonly size: "sm" | "xs";
  readonly onClear: () => void;
}): ReactNode {
  const inMenu = use(InsideMenuContext);
  const setShown = use(ClearSearchShownContext);
  const clearsSearch = props.clears === "search";
  useLayoutEffect(() => {
    if (!clearsSearch) return undefined;
    setShown(true);
    return () => setShown(false);
  }, [clearsSearch, setShown]);
  const clear = (control: HTMLElement): void => {
    const field = clearsSearch ? fieldBeside(control) : null;
    // First: this control leaves with the state it is in, and the focus with
    // it. Not on a touch screen, where the field would raise its keyboard.
    if (field !== null && !isCoarsePointer())
      field.focus({ preventScroll: true });
    props.onClear();
  };
  const button = (
    <Button
      type="button"
      variant="outline"
      size={props.size}
      data-clear-no-match=""
      {...(inMenu
        ? undefined
        : {
            onClick: (event) => clear(event.currentTarget),
            // A command list around it takes these for the row it has chosen.
            onKeyDown: (event) => {
              if (event.key === "Enter" || event.key === " ")
                event.stopPropagation();
            },
          })}
    >
      {clearsSearch ? "Clear search" : "Clear filters"}
    </Button>
  );
  if (!inMenu) return button;
  return (
    <DropdownMenuPrimitive.Item
      asChild
      onSelect={(event) => {
        // The menu stays open on the rows that come back.
        event.preventDefault();
        if (event.currentTarget instanceof HTMLElement)
          clear(event.currentTarget);
      }}
    >
      {button}
    </DropdownMenuPrimitive.Item>
  );
}

/** The nearest text field around `control`: the one whose search it answers. */
function fieldBeside(control: HTMLElement): HTMLInputElement | null {
  let around = control.parentElement;
  while (around !== null) {
    const field = around.querySelector<HTMLInputElement>(
      'input:not([type="checkbox"]):not([type="radio"]):not([type="hidden"]):not(:disabled)',
    );
    if (field !== null) return field;
    around = around.parentElement;
  }
  return null;
}
