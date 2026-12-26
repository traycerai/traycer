import { act } from "@testing-library/react";

const paneVisibility = {
  visible: true,
  selected: true,
  listeners: new Set<() => void>(),
};

/** Shows or hides the mounted tile the way a tab host keeps a tab behind another. */
export function setEvictedTilePaneVisible(visible: boolean): void {
  paneVisibility.visible = visible;
  announce();
}

/** Puts the mounted tile's tab behind another of its pane, or brings it back. */
export function setEvictedTileTabSelected(selected: boolean): void {
  paneVisibility.selected = selected;
  announce();
}

function announce(): void {
  act(() => {
    for (const listener of paneVisibility.listeners) listener();
  });
}

export function resetEvictedTilePaneVisible(): void {
  paneVisibility.visible = true;
  paneVisibility.selected = true;
}

export function subscribeEvictedTilePaneVisible(
  listener: () => void,
): () => void {
  paneVisibility.listeners.add(listener);
  return () => {
    paneVisibility.listeners.delete(listener);
  };
}

export function evictedTilePaneVisible(): boolean {
  return paneVisibility.visible;
}

export function evictedTileTabSelected(): boolean {
  return paneVisibility.selected;
}
