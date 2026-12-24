/** A list's own box over the boxes of its rows: ticked once every row that can be is. */
export function headerCheckboxState(
  selectableCount: number,
  selectedCount: number,
): boolean | "indeterminate" {
  if (selectedCount === 0) return false;
  if (selectableCount > 0 && selectedCount === selectableCount) return true;
  return "indeterminate";
}
