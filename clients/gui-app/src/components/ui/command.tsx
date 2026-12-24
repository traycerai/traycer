import * as React from "react";
import { Command as CommandPrimitive, useCommandState } from "cmdk";

import { cn } from "@/lib/utils";
import {
  InputGroup,
  InputGroupAddon,
  InputGroupButton,
} from "@/components/ui/input-group";
import { SearchIcon, CheckIcon, XIcon } from "lucide-react";
import { Kbd } from "@/components/ui/kbd";
import {
  ClearSearchShownContext,
  useClearSearchShown,
} from "@/components/ui/clear-search-context";
import { NoMatchState } from "@/components/ui/empty-state";
import { ShortcutHint } from "@/components/ui/shortcut-hint";
import { TooltipWrapper } from "@/components/ui/tooltip-wrapper";
import { useEscapeClearsSearch } from "@/hooks/ui/use-escape-clears-search";
import { fitWholeRows } from "@/lib/dom/fit-whole-rows";
import { mergeRefs } from "@/lib/merge-refs";

/**
 * The query of a list whose caller does not hold it (one that passes `value`
 * to `CommandInput` keeps its own), and the field's way to empty either, for
 * `CommandNoMatch`.
 */
const CommandSearchContext = React.createContext<{
  readonly search: string;
  readonly setSearch: (search: string) => void;
  readonly clearRef: React.RefObject<(() => void) | null>;
  /** The list says "Clear search" itself, so the field does not as well. */
  readonly clearShown: boolean;
}>({
  search: "",
  setSearch: () => undefined,
  clearRef: { current: null },
  clearShown: false,
});

function Command({
  className,
  variant = "standalone",
  selection = "lifted",
  ...props
}: React.ComponentProps<typeof CommandPrimitive> & {
  /**
   * `standalone` is the palette drawn as its own plate. `embedded` is the same
   * list inside a surface that already drew one - a popover, a pane - so it
   * contributes no plate of its own. `opener` is the inline empty-pane opener,
   * which shares the embedded chrome without a plate while tailoring the search
   * box, group rhythm, and empty copy to the pane layout.
   */
  readonly variant?: "standalone" | "embedded" | "opener";
  /**
   * How the keyboard cursor is drawn. `lifted` is the default palette row: a
   * primary tint, a border and a shadow, for a list of ACTIONS where the
   * cursor is the only state a row has.
   *
   * `flat` is for a picker of VALUES, where the cursor is a menu's neutral
   * highlight. Either way the fill is the cursor and the trailing check, at the
   * row's own colour, is the current value (`data-checked`).
   */
  readonly selection?: "lifted" | "flat";
}) {
  const [search, setSearch] = React.useState("");
  const clearRef = React.useRef<(() => void) | null>(null);
  const { shown: clearShown, report: reportClear } = useClearSearchShown();
  const heldSearch = React.useMemo(
    () => ({ search, setSearch, clearRef, clearShown }),
    [search, clearShown],
  );
  return (
    <CommandSearchContext value={heldSearch}>
      <ClearSearchShownContext value={reportClear}>
        <CommandPrimitive
          data-slot="command"
          data-variant={variant}
          data-selection={selection}
          className={cn(
            "group/command flex size-full flex-col overflow-hidden text-popover-foreground",
            variant === "embedded" || variant === "opener"
              ? "bg-transparent p-0"
              : "rounded-xl bg-[var(--command-surface-background,var(--popover))] p-1",
            className,
          )}
          {...props}
        />
      </ClearSearchShownContext>
    </CommandSearchContext>
  );
}

function CommandInput({
  className,
  leading,
  asHeader = false,
  value,
  onValueChange,
  ...props
}: React.ComponentProps<typeof CommandPrimitive.Input> & {
  /**
   * Optional leading affordance before the field - e.g. a back button when the
   * surface has drilled into a sub-page.
   */
  leading?: React.ReactNode;
  /** The surface's own header: its line is the edge, and no box is drawn. */
  readonly asHeader?: boolean;
}) {
  const held = React.use(CommandSearchContext);
  const hasLeading = leading !== undefined && leading !== null;
  const changeSearch = (next: string): void => {
    held.setSearch(next);
    onValueChange?.(next);
  };
  React.useImperativeHandle(held.clearRef, () => () => changeSearch(""));
  const wrapper = React.useRef<HTMLDivElement>(null);
  const filled = (value ?? held.search) !== "";
  useEscapeClearsSearch({
    field: wrapper,
    filled,
    onClear: () => changeSearch(""),
  });
  return (
    <div
      ref={wrapper}
      data-slot="command-input-wrapper"
      className={cn(
        "flex items-center p-1 pb-0 group-data-[variant=opener]/command:p-0",
        hasLeading && "@container",
        asHeader && "border-b border-border pb-1",
      )}
    >
      {leading}
      <InputGroup
        variant={asHeader ? "header" : "search"}
        className={cn(
          "min-w-0 flex-1 group-data-[variant=standalone]/command:h-8! group-data-[variant=embedded]/command:h-8! group-data-[variant=opener]/command:h-8 group-data-[variant=opener]/command:focus-within:border-[color-mix(in_srgb,var(--primary)_65%,var(--border))]",
          !asHeader &&
            "bg-[color-mix(in_srgb,var(--input)_30%,var(--popover))]!",
        )}
      >
        <CommandPrimitive.Input
          data-slot="command-input"
          value={value ?? held.search}
          onValueChange={changeSearch}
          className={cn(
            "w-full text-ui-sm outline-hidden disabled:cursor-not-allowed disabled:opacity-50 group-data-[variant=opener]/command:pr-2 placeholder:text-muted-foreground placeholder:opacity-100",
            className,
          )}
          {...props}
        />
        {/* Beside a Back button in a narrow pane, the words need its room. */}
        <InputGroupAddon
          className={hasLeading ? "@max-[16rem]:hidden" : undefined}
        >
          <SearchIcon className="size-4 shrink-0 opacity-50 group-data-[variant=opener]/command:opacity-100" />
        </InputGroupAddon>
        {!filled || held.clearShown ? null : (
          <InputGroupAddon align="inline-end">
            <TooltipWrapper
              label="Clear search"
              side="top"
              sideOffset={undefined}
              align={undefined}
            >
              <InputGroupButton
                size="icon-xs"
                aria-label="Clear search"
                // Enter here clears; the list would take it as its own pick.
                onKeyDown={(event) => {
                  if (event.key === "Enter") event.stopPropagation();
                }}
                onClick={(event) => {
                  changeSearch("");
                  event.currentTarget
                    .closest('[data-slot="input-group"]')
                    ?.querySelector("input")
                    ?.focus();
                }}
              >
                <XIcon />
              </InputGroupButton>
            </TooltipWrapper>
          </InputGroupAddon>
        )}
      </InputGroup>
    </div>
  );
}

function CommandList({
  className,
  ref,
  wholeRows = true,
  ...props
}: React.ComponentProps<typeof CommandPrimitive.List> & {
  /** `false` for a list that fills the height it is given to its last pixel. */
  readonly wholeRows?: boolean;
}) {
  // State, not a ref: a list can mount after its popup opens.
  const [list, setList] = React.useState<HTMLElement | null>(null);
  const mergedRef = React.useMemo(
    () => mergeRefs<HTMLDivElement>(ref, setList),
    [ref],
  );
  React.useLayoutEffect(
    () =>
      list === null || !wholeRows
        ? undefined
        : fitWholeRows(list, "[cmdk-item]"),
    [list, wholeRows],
  );
  return (
    <CommandPrimitive.List
      ref={mergedRef}
      data-slot="command-list"
      className={cn(
        // `overflow-anchor:none` is required: cmdk physically re-sorts the item
        // DOM nodes on every keystroke, and the browser's scroll-anchoring would
        // otherwise fight cmdk's own scroll-into-view and leave the active item
        // scrolled out of view.
        "no-scrollbar max-h-72 scroll-pt-9 scroll-pb-1 overflow-x-hidden overflow-y-auto outline-none [overflow-anchor:none] group-data-[variant=opener]/command:scroll-pt-1",
        className,
      )}
      {...props}
    />
  );
}

function CommandEmpty({
  className,
  ...props
}: React.ComponentProps<typeof CommandPrimitive.Empty>) {
  return (
    <CommandPrimitive.Empty
      data-slot="command-empty"
      className={cn(
        "py-6 text-center text-ui-sm group-data-[variant=opener]/command:px-2 group-data-[variant=opener]/command:text-muted-foreground",
        className,
      )}
      {...props}
    />
  );
}

/**
 * What a command list says when no row is left: that nothing matches what was
 * typed, with the way back, or that there is nothing yet.
 */
function CommandNoMatch({
  things,
  empty,
}: {
  /** What the list holds, in the plural: "tabs". */
  readonly things: string;
  /** What to say with nothing typed; `null` for "No <things> yet". */
  readonly empty: string | null;
}) {
  const { clearRef } = React.use(CommandSearchContext);
  const search = useCommandState((state) => state.search);
  if (search.trim().length === 0) {
    return <CommandEmpty>{empty ?? `No ${things} yet`}</CommandEmpty>;
  }
  return (
    <CommandPrimitive.Empty data-slot="command-empty">
      <NoMatchState
        things={things}
        query={search}
        note={null}
        onClear={() => clearRef.current?.()}
        size="inline"
        testId={undefined}
      />
    </CommandPrimitive.Empty>
  );
}

function CommandGroup({
  className,
  ...props
}: React.ComponentProps<typeof CommandPrimitive.Group>) {
  return (
    <CommandPrimitive.Group
      data-slot="command-group"
      className={cn(
        "overflow-clip p-1 text-foreground group-data-[variant=opener]/command:p-0 **:[[cmdk-group-heading]]:px-2 **:[[cmdk-group-heading]]:py-1.5 **:[[cmdk-group-heading]]:text-ui-sm **:[[cmdk-group-heading]]:font-semibold **:[[cmdk-group-heading]]:text-foreground/85",
        // The heading stays while its rows scroll, on the opaque plate every
        // such list is on; the list's `scroll-pt` keeps the keyboard's row out
        // from under it. The opener's list is on its pane, whose ground is not
        // known here.
        "**:[[cmdk-group-heading]]:sticky **:[[cmdk-group-heading]]:top-0 **:[[cmdk-group-heading]]:z-10 **:[[cmdk-group-heading]]:bg-popover group-data-[variant=opener]/command:**:[[cmdk-group-heading]]:static group-data-[variant=opener]/command:**:[[cmdk-group-heading]]:bg-transparent",
        className,
      )}
      {...props}
    />
  );
}

function CommandSeparator({
  className,
  ...props
}: React.ComponentProps<typeof CommandPrimitive.Separator>) {
  return (
    <CommandPrimitive.Separator
      data-slot="command-separator"
      className={cn("-mx-1 h-px bg-border", className)}
      {...props}
    />
  );
}

/**
 * Selected-state utilities are spelled `data-[selected=true]:`, never the
 * shorter bare `data-selected:`. cmdk sets the attribute on EVERY item
 * (`"data-selected": !!selected`, which React stringifies to `"false"`), and
 * Tailwind compiles the bare form to an attribute-PRESENCE selector - so it
 * matches every row and the "selected" styling has no unselected state to
 * contrast with. That held for this row's fill, border, shadow and icon tint
 * simultaneously, which is why it read as a theme rather than as a bug.
 *
 * `src/__tests__/data-selected-value-form-lint.test.ts` keeps the bare form
 * out of the tree; `__tests__/command-selected-state.test.tsx` checks that the
 * compiled rules actually discriminate.
 *
 * No `hover:` fill: cmdk moves the cursor to the row under a moving pointer, so
 * a hover fill only ever paints a second highlight under a resting one.
 */
function CommandItem({
  className,
  children,
  "data-checked": checked,
  ...props
}: React.ComponentProps<typeof CommandPrimitive.Item> & {
  /** The picker's current value: the check, never a fill. */
  readonly "data-checked"?: boolean | "true" | "false";
}) {
  return (
    <CommandPrimitive.Item
      data-slot="command-item"
      data-checked={checked}
      aria-current={checked === true || checked === "true" ? "true" : undefined}
      className={cn(
        "group/command-item relative flex cursor-default items-center gap-2 rounded-sm border border-transparent px-2 py-1.5 text-ui-sm outline-hidden select-none transition-[background-color,border-color,box-shadow,color] duration-150 in-data-[slot=dialog-content]:rounded-lg active:press-scrim data-[disabled=true]:pointer-events-none data-[disabled=true]:opacity-50 data-[selected=true]:border-primary/35 dark:data-[selected=true]:border-row-cue data-[selected=true]:bg-[color-mix(in_srgb,var(--primary)_14%,var(--popover))] data-[selected=true]:text-foreground data-[selected=true]:shadow-sm [&_svg]:pointer-events-none [&_svg]:shrink-0 [&_svg:not([class*='size-'])]:size-4 data-[selected=true]:*:[svg]:text-primary",
        // `selection="flat"` (see `Command`): a menu's highlight.
        "group-data-[selection=flat]/command:data-[selected=true]:border-row-cue group-data-[selection=flat]/command:data-[selected=true]:bg-row-highlight group-data-[selection=flat]/command:data-[selected=true]:shadow-none group-data-[selection=flat]/command:data-[selected=true]:*:[svg]:text-current",
        className,
      )}
      {...props}
    >
      {children}
      <CheckIcon className="ml-auto opacity-0 group-has-data-[slot=command-shortcut]/command-item:hidden group-data-[checked=true]/command-item:opacity-100" />
    </CommandPrimitive.Item>
  );
}

// The row's trailing chord chip. Gated as a whole rather than at its one call
// site: the wrapper span is also what `CommandItem` keys its check-mark off
// (`group-has-data-[slot=command-shortcut]`), so a bound command must either
// show its chord or read as a plain row.
function CommandShortcut({
  className,
  children,
  ...props
}: React.ComponentProps<"span">) {
  return (
    <ShortcutHint>
      <span
        data-slot="command-shortcut"
        className={cn(
          "ml-auto text-ui-xs text-muted-foreground group-data-[selected=true]/command-item:text-foreground",
          className,
        )}
        {...props}
      >
        {/* Repeated on the keycap because the span above only sets an INHERITED
            color, and `Kbd` paints its own `text-muted-foreground` directly on
            the element, which beats it. */}
        <Kbd
          className="tabular-nums group-data-[selected=true]/command-item:text-foreground"
          variant="mono"
        >
          {children}
        </Kbd>
      </span>
    </ShortcutHint>
  );
}

export {
  Command,
  CommandInput,
  CommandList,
  CommandEmpty,
  CommandNoMatch,
  CommandGroup,
  CommandItem,
  CommandShortcut,
  CommandSeparator,
};
