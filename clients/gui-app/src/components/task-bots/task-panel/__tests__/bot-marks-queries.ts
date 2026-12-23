/**
 * What a bot's marks draw, read the way a person sees them. The marks lay out
 * hidden copies of themselves (`inert`) to measure, so a plain query by
 * test id finds each of their parts more than once.
 */

/** The elements under `root` matching `selector`, leaving out the measuring copies. */
export function drawn(root: HTMLElement, selector: string): HTMLElement[] {
  return Array.from(root.querySelectorAll<HTMLElement>(selector)).filter(
    (element) => element.closest("[inert]") === null,
  );
}

export function drawnByTestId(
  root: HTMLElement,
  testId: string,
): HTMLElement[] {
  return drawn(root, `[data-testid="${testId}"]`);
}

/** The one element with `testId` the marks draw. */
export function onlyDrawn(root: HTMLElement, testId: string): HTMLElement {
  const found = drawnByTestId(root, testId);
  const first = found.at(0);
  if (found.length !== 1 || first === undefined) {
    throw new Error(`expected one ${testId}, found ${String(found.length)}`);
  }
  return first;
}

/** A bot's activity as said: its word, then its time where it has one. */
export function activityWords(root: HTMLElement): string {
  const word = onlyDrawn(root, "bot-activity-word").textContent;
  const time = drawnByTestId(root, "bot-activity-time").at(0)?.textContent;
  return time === undefined ? word : `${word} ${time}`;
}
