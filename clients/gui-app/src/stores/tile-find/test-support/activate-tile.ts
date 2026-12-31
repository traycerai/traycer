import { useTileFindStore } from "@/stores/tile-find";

/**
 * Puts the reader in one tile, as focusing its pane does: two panes of a split
 * task can show one artifact, and only the active one takes its keys.
 */
export function activateTile(tileInstanceId: string, contentId: string): void {
  useTileFindStore.setState({
    activeOwner: {
      tileInstanceId,
      contentId,
      viewTabId: "tab-1",
      tileId: contentId,
      epicId: "epic-1",
      tileKind: "canvas",
    },
  });
}

export function leaveEveryTile(): void {
  useTileFindStore.setState({ activeOwner: null });
}
