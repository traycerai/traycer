// Virtuoso may draw a patch outside the viewport while a visible row is
// loading. Check the actual hit in Pierre's shadow tree and return its host
// so the pane can check containment and identity across two frames.
export function visibleReviewContent(
  root: HTMLElement | null,
): HTMLElement | null {
  if (!root) return null;
  const viewport = root.getBoundingClientRect();
  for (const target of root.querySelectorAll<HTMLElement>(
    "diffs-container, [data-review-decoded] img.image-preview-outline",
  )) {
    const box = target.getBoundingClientRect();
    const top = Math.max(0, viewport.top, box.top);
    const bottom = Math.min(window.innerHeight, viewport.bottom, box.bottom);
    const left = Math.max(0, viewport.left, box.left);
    const right = Math.min(window.innerWidth, viewport.right, box.right);
    if (bottom <= top || right <= left) continue;
    for (const fraction of [0.5, 0.25, 0.75]) {
      const y = top + fraction * (bottom - top);
      for (const column of [0.25, 0.75]) {
        const x = left + column * (right - left);
        if (isRenderedContent(target, x, y)) return target;
      }
    }
  }
  return null;
}

function isRenderedContent(target: HTMLElement, x: number, y: number): boolean {
  if (document.elementFromPoint(x, y) !== target) return false;
  if (target instanceof HTMLImageElement) {
    return (
      target.complete && target.naturalWidth > 0 && target.naturalHeight > 0
    );
  }
  const row = target.shadowRoot
    ?.elementFromPoint(x, y)
    ?.closest("[data-line][data-line-index]");
  if (!row) return false;
  // A blank added or removed line is a real change, even in a one-line file.
  const type = row.getAttribute("data-line-type");
  return (
    type === "change-addition" ||
    type === "change-deletion" ||
    Boolean(row.textContent.trim())
  );
}
