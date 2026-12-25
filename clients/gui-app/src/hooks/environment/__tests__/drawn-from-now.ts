import { onTestFinished } from "vitest";

/**
 * What `read` gives now, and every different value it gives after a change to
 * the page. A value drawn for one commit only is in the list, as long as what
 * changes the page is not wrapped in `act`, which puts several commits in one.
 */
export function drawnFromNow(read: () => string): readonly string[] {
  const drawn = [read()];
  const page = new MutationObserver(() => {
    const now = read();
    if (drawn.at(-1) !== now) drawn.push(now);
  });
  page.observe(document.body, {
    attributes: true,
    childList: true,
    characterData: true,
    subtree: true,
  });
  onTestFinished(() => page.disconnect());
  return drawn;
}
