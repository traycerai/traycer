/**
 * Palette-specific row wrapper around cmdk's raw
 * `Command.Item`. The shadcn `CommandItem` primitive renders a
 * hidden `CheckIcon` with `ml-auto` that, even with `opacity-0`,
 * still takes layout width - visible as a ~16px gap at the right
 * edge of every palette row that has no `CommandShortcut`. The
 * palette never uses the check behavior, so we skip the primitive
 * and apply its className directly here.
 *
 * No `hover:` fill: cmdk already selects the row under a moving pointer,
 * so a hover fill only ever paints a SECOND highlight, on whatever row a
 * resting pointer sits over when the palette opens or the list reorders.
 */
import * as React from "react";
import { Command as CommandPrimitive } from "cmdk";
import { useOpenerRows } from "@/components/command-palette/opener-rows";
import { mergeRefs } from "@/lib/merge-refs";
import { cn } from "@/lib/utils";

const ROW_CLASSNAME =
  "group/command-item relative flex cursor-default items-center gap-2 rounded-sm border border-transparent px-2 py-1.5 text-ui-sm outline-hidden select-none transition-[background-color,border-color,box-shadow,color] duration-150 in-data-[slot=dialog-content]:rounded-lg data-[disabled=true]:pointer-events-none data-[disabled=true]:opacity-50 data-[selected=true]:border-primary/35 dark:data-[selected=true]:border-row-cue data-[selected=true]:bg-[color-mix(in_srgb,var(--primary)_14%,var(--popover))] data-[selected=true]:text-foreground data-[selected=true]:shadow-sm group-data-[variant=opener]/command:data-[selected=true]:shadow-none [&_svg]:pointer-events-none [&_svg]:shrink-0 [&_svg:not([class*='size-'])]:size-4 data-[selected=true]:*:[svg]:text-primary group-data-[variant=opener]/command:data-[selected=true]:*:[svg]:text-foreground";

export function PaletteItemRow({
  className,
  ref,
  ...props
}: React.ComponentProps<typeof CommandPrimitive.Item>) {
  const openerRows = useOpenerRows();
  const inOpener = openerRows !== null;
  const rowsChanged = openerRows?.rowsChanged;
  const rowRef = React.useRef<HTMLDivElement | null>(null);
  const mergedRef = React.useMemo(() => mergeRefs(rowRef, ref), [ref]);

  React.useLayoutEffect(() => {
    rowsChanged?.();
    return () => rowsChanged?.();
  });

  // The pane opener owns its selection. When the row cmdk marks selected
  // unmounts, cmdk selects its first row and focuses its own input, which
  // would pull typing out of whichever split pane has it. A leaving row is
  // therefore never marked selected; a remount restores the mark cmdk set.
  React.useLayoutEffect(() => {
    if (!inOpener) return;
    const node = rowRef.current;
    if (node?.getAttribute("data-selected") === "true") {
      node.setAttribute("aria-selected", "true");
    }
    return () => node?.setAttribute("aria-selected", "false");
  }, [inOpener]);

  return (
    <CommandPrimitive.Item
      data-slot="command-item"
      className={cn(ROW_CLASSNAME, className)}
      ref={mergedRef}
      {...props}
    />
  );
}
