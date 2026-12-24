/**
 * Classes the dashboard's lists share. Below 36rem a list keeps two columns,
 * what the row is and its main figure, and says the rest in a second line.
 */
export const LIST_ONLY_WIDE = "hidden @min-[36rem]:table-cell";
export const LIST_ONLY_NARROW = "@min-[36rem]:hidden";
export const LIST_HEAD =
  "hidden border-b border-border text-ui-xs text-muted-foreground @min-[36rem]:table-header-group";
export const LIST_HEAD_CELL = "pb-2 pl-3 font-normal first:pl-0";
export const LIST_ROW = "border-b border-border last:border-b-0";
export const LIST_CELL = "py-2.5 pl-3 first:pl-0";
/** The first rule stands in for the header a narrow list does not show. */
export const LIST_TABLE =
  "w-full border-t border-border text-left text-ui-sm @min-[36rem]:border-t-0";
