/**
 * Find's units in a question card: its title, and for each question what it
 * asks and what stands under it (its details, choices and answer). The card
 * and find's projection both take them from here, so what is counted is what
 * can be highlighted.
 */

export function questionTitleFindUnitId(cardId: string): string {
  return `question:${cardId}:title`;
}

export function questionLabelFindUnitId(cardId: string, index: number): string {
  return `question:${cardId}:${String(index)}:label`;
}

export function questionBodyFindUnitId(cardId: string, index: number): string {
  return `question:${cardId}:${String(index)}:body`;
}

/** Which of a card's `count` questions a unit belongs to, `null` for none. */
export function questionIndexOfFindUnit(
  cardId: string,
  count: number,
  unitId: string | null,
): number | null {
  if (unitId === null) return null;
  for (let index = 0; index < count; index += 1) {
    if (
      unitId === questionLabelFindUnitId(cardId, index) ||
      unitId === questionBodyFindUnitId(cardId, index)
    ) {
      return index;
    }
  }
  return null;
}
