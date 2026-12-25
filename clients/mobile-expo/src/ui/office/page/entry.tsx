import { CommGraphTile } from "@/components/epic-canvas/renderers/comm-graph-tile";
import { useEpicCanvasStore } from "@/stores/epics/canvas/store";
import { makeCommGraphTileRef } from "@/stores/epics/canvas/tile-schema/comm-graph-tile";
import { mountPage } from "../../tools/page/mount";
import { options } from "./facts";

const tile = makeCommGraphTileRef(options.taskId);

function Page() {
  const view = useEpicCanvasStore((state) => state.view);
  return <CommGraphTile node={{ ...tile, view }} viewTabId="" />;
}

mountPage(<Page />);
