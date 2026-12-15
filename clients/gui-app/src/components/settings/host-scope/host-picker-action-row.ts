/**
 * A row of the host picker that is not a host: browse, add, manage, the
 * new-sandbox offer. It repeats a host option's box so every row of the popup
 * shares one icon column and one text column.
 */
export const HOST_PICKER_ACTION_ROW =
  "flex min-h-9 w-full min-w-0 items-center gap-2 rounded-md px-2 py-1.5 text-start text-ui-sm hover:bg-foreground/5 focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none focus-visible:ring-inset disabled:opacity-60 pointer-coarse:min-h-11";

export const HOST_PICKER_ACTION_ICON =
  "size-3.5 shrink-0 text-muted-foreground";

/** A line of the picker's footer that says something, on the rows' icon column. */
export const HOST_PICKER_STATUS_LINE =
  "px-2 py-1 text-ui-xs text-muted-foreground";
