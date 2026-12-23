/**
 * Caps a scrolling list's height at the last row that fits whole, so none is
 * cut at rest. The cap follows the list's one child, its parent and the
 * window; the list's own classes say how tall it may get.
 */
export function fitWholeRows(
  list: HTMLElement,
  rowSelector: string,
): () => void {
  const content = list.firstElementChild;
  const parent = list.parentElement;
  if (content === null || parent === null) return () => undefined;
  const fit = (): void => {
    const { scrollTop } = list;
    list.style.maxHeight = "";
    const available = list.clientHeight;
    // A list with room for everything needs no cap, and one would only take
    // its padding away and leave it scrolling by that much.
    if (list.scrollHeight <= available) return;
    const paddingTop = Number.parseFloat(getComputedStyle(list).paddingTop);
    // The list may be measured mid-way through a dialog's zoom.
    const scale = list.getBoundingClientRect().height / list.offsetHeight;
    const top = content.getBoundingClientRect().top;
    const ends = [...content.querySelectorAll(rowSelector)]
      .map(
        (row) =>
          paddingTop + (row.getBoundingClientRect().bottom - top) / scale,
      )
      // `clientHeight` is rounded.
      .filter((end) => end <= available + 1);
    list.style.maxHeight =
      ends.length === 0 ? "" : `${Math.ceil(Math.max(...ends))}px`;
    list.scrollTop = scrollTop;
  };
  const observer = new ResizeObserver(fit);
  observer.observe(parent);
  observer.observe(content);
  window.addEventListener("resize", fit);
  return () => {
    observer.disconnect();
    window.removeEventListener("resize", fit);
    list.style.maxHeight = "";
  };
}
