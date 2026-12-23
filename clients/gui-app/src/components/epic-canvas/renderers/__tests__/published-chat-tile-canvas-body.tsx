import type { ReactNode } from "react";
import { TabGroupView } from "@/components/epic-canvas/canvas/tab-group-view";
import { useEpicCanvasStore } from "@/stores/epics/canvas/store";
import { collectPanes } from "@/stores/epics/canvas/tile-tree";

export function PoolCanvasBody(props: {
  readonly epicId: string;
  readonly tabId: string;
}): ReactNode {
  const canvas = useEpicCanvasStore(
    (state) => state.canvasByTabId[props.tabId],
  );
  const root = canvas?.root ?? null;
  if (root === null) return null;
  const [pane] = collectPanes(root);
  return <TabGroupView epicId={props.epicId} tabId={props.tabId} pane={pane} />;
}
