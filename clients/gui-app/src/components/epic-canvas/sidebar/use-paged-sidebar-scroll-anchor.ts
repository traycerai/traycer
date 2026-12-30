import { useLayoutEffect, useRef, type RefObject } from "react";
import { artifactIndexTreeIndexOf } from "@/stores/epics/artifact-index/artifact-index-tree";
import type { ArtifactIndexTree } from "@/stores/epics/artifact-index/use-artifact-index-tree";

interface ScrollAnchor {
  readonly key: string;
  readonly top: number;
  readonly scrollTop: number;
  readonly index: number;
}

/** Keep the drawn top row at its previous pixel position as a read changes the tree. */
export function usePagedSidebarScrollAnchor(
  list: RefObject<HTMLDivElement | null>,
  tree: ArtifactIndexTree,
  enabled: boolean,
  areaSelector: string,
): void {
  const anchor = useRef<ScrollAnchor | null>(null);
  const previous = useRef(tree.layout);

  useLayoutEffect(() => {
    const element = list.current;
    const area = element?.closest<HTMLElement>(areaSelector) ?? null;
    const layoutChanged = previous.current !== tree.layout;
    previous.current = tree.layout;
    if (!enabled || element === null || area === null || tree.count === 0) {
      anchor.current = null;
      return;
    }

    const capture = (): void => {
      const viewport = area.getBoundingClientRect();
      let first: ScrollAnchor | null = null;
      for (const row of element.querySelectorAll<HTMLElement>(
        "[data-row-key]",
      )) {
        const key = row.dataset.rowKey;
        if (key === undefined) continue;
        const place = tree.layout.loadedByKey.get(key);
        if (place === undefined) continue;
        const box = row.getBoundingClientRect();
        if (box.bottom <= viewport.top || box.top >= viewport.bottom) continue;
        const index = artifactIndexTreeIndexOf(
          tree.layout,
          place.level,
          place.offset,
        );
        if (index === null) continue;
        const top = box.top - viewport.top;
        if (first === null || top < first.top)
          first = { key, top, index, scrollTop: area.scrollTop };
      }
      anchor.current = first;
    };

    const old = anchor.current;
    // The scroll event can trail a page commit. In that case the old anchor
    // describes the last viewport, even though the user has already moved on.
    if (
      layoutChanged &&
      old !== null &&
      Math.abs(area.scrollTop - old.scrollTop) <= 1
    ) {
      const place = tree.layout.loadedByKey.get(old.key);
      const next =
        place === undefined
          ? null
          : artifactIndexTreeIndexOf(tree.layout, place.level, place.offset);
      if (next !== null && next !== old.index) {
        const rect = element.getBoundingClientRect();
        const top = rect.top - area.getBoundingClientRect().top;
        area.scrollTop += top + next * (rect.height / tree.count) - old.top;
      }
    }
    capture();
    area.addEventListener("scroll", capture, { passive: true });
    return () => area.removeEventListener("scroll", capture);
  }, [areaSelector, enabled, list, tree]);
}
