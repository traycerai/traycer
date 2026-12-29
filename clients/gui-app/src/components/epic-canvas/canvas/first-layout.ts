import {
  findFixedPane,
  sizesForGroup,
  type TileLayoutNode,
  type TilePane,
} from "@/stores/epics/canvas/tile-tree";
import type { SizesByGroupId } from "@/stores/epics/canvas/types";
/** Stands in the drawn layout for the panes {@link MergedTabGroupView} draws. */
const MERGED_PANE: TilePane = {
  kind: "pane",
  id: "merged",
  tabInstanceIds: [],
  activeTabId: null,
  previewTabId: null,
  activationHistory: [],
};

export function layoutBesideFixedChat(
  root: TileLayoutNode | null,
  sizesByGroupId: SizesByGroupId,
) {
  if (root === null || findFixedPane(root) === null) return null;
  if (root.kind === "pane") {
    return {
      root,
      sizesByGroupId,
      merged: null,
      storedSizes: (sizes: ReadonlyArray<number>) => sizes,
    };
  }
  const [chat, ...others] = root.children;
  const [chatSize, ...otherSizes] = sizesForGroup(sizesByGroupId, root);
  return {
    root: { ...root, children: [chat, MERGED_PANE] },
    sizesByGroupId: { [root.id]: [chatSize, 1 - chatSize] },
    merged: { ...root, children: others },
    storedSizes: ([nextChat, next]: ReadonlyArray<number>) => [
      nextChat,
      ...otherSizes.map((size) => (size * next) / (1 - chatSize)),
    ],
  };
}
