export interface RequestCardBox {
  readonly top: number;
  readonly bottom: number;
  /** Holds the keyboard's focus. */
  readonly focused: boolean;
}

/**
 * How far the conversation moves up so that the list drawn over its end hides
 * no open request's buttons, which are at the foot of its card. All in one
 * coordinate space, down the screen; `0` leaves the conversation where it is.
 *
 * Only a card the person could see is moved for: with none in view they are
 * reading something else. Of several, the focused one counts, else the lowest.
 */
export function coveredRequestShift(input: {
  readonly cards: ReadonlyArray<RequestCardBox>;
  /** The top of the conversation's view. */
  readonly viewTop: number;
  /** Where the cover began before it grew, and where it begins now. */
  readonly coverWas: number;
  readonly coverNow: number;
  /**
   * The list has just opened. Later, a card whose buttons were already out of
   * view was scrolled there by the person, and stays.
   */
  readonly opening: boolean;
}): number {
  const { coverNow, coverWas, opening, viewTop } = input;
  const seen = input.cards.filter(
    (card) =>
      card.top < coverWas &&
      card.bottom > viewTop &&
      (opening || card.bottom <= coverWas),
  );
  const card =
    seen.find((candidate) => candidate.focused) ??
    seen.toSorted((left, right) => right.bottom - left.bottom).at(0);
  return card === undefined ? 0 : Math.max(0, card.bottom - coverNow);
}
