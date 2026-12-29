/** The element of one draft's row in `list`, or `null` when it lists none. */
export function findDraftRowElement(
  list: HTMLElement | null,
  rowId: string,
): HTMLElement | null {
  const rows = list?.querySelectorAll<HTMLElement>("[data-draft-row-id]") ?? [];
  return (
    Array.from(rows).find((row) => row.dataset.draftRowId === rowId) ?? null
  );
}
