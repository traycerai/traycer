/**
 * Classes the dashboard's lists share. Below 36rem a list keeps two columns,
 * what the row is and its main figure, and says the rest in a second line.
 */
export const LIST_ONLY_WIDE = "hidden @min-[36rem]:table-cell";
export const LIST_ONLY_NARROW = "@min-[36rem]:hidden";
export const LIST_HEAD =
  "hidden border-b border-border text-ui-xs text-muted-foreground @min-[36rem]:table-header-group";
export const LIST_HEAD_CELL =
  "pb-2 pl-4 font-normal whitespace-nowrap first:pl-0";
/** A narrow row gives its first cell what the second leaves. */
export const LIST_ROW =
  "flex items-center border-b border-border last:border-b-0 @min-[36rem]:table-row";
/**
 * The first cell is what is left after the figures, and may be narrower than
 * its name, which then ends in "…" rather than widening the list.
 */
export const LIST_CELL =
  "shrink-0 py-1.5 pl-4 first:min-w-0 first:flex-1 first:pl-0 @min-[36rem]:first:w-full @min-[36rem]:first:max-w-0";
/** What stands in a list's place when it did not load. */
export const LIST_HEIGHT = "min-h-24";
/**
 * The first rule stands in for the header a narrow list does not show. A
 * narrow list's rows are one column, held to the list's width.
 */
export const LIST_TABLE =
  "w-full border-t border-border text-left text-ui-sm @max-[36rem]:table-fixed @min-[36rem]:border-t-0";
