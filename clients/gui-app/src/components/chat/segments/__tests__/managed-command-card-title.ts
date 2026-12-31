/**
 * Matches a background command's card title by its whole text, which is drawn
 * in two spans.
 */
export function cardTitle(
  title: string,
): (ownText: string, element: Element | null) => boolean {
  return (_ownText, element) =>
    element?.textContent === title &&
    Array.from(element.children).every((child) => child.textContent !== title);
}
