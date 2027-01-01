import {
  Controls,
  useReactFlow,
  useViewportStore,
  useOptionsStore,
} from "@xyflow/react";
import { Maximize, Minus, Plus } from "lucide-react";
import type { ReactNode } from "react";
import { CommGraphCanvasControls } from "@/components/epic-canvas/comm-graph/comm-graph-canvas-controls";

/** The controls on the node graph, inside its `<ReactFlow>`. */
export function CommGraphFlowControls(props: { readonly top: ReactNode }) {
  const { fitView, zoomIn, zoomOut } = useReactFlow();
  const maxZoom = useOptionsStore((flow) => flow.maxZoom);
  const minZoom = useOptionsStore((flow) => flow.minZoom);
  const isNearest = useViewportStore((flow) => flow.transform[2] >= maxZoom);
  const isFarthest = useViewportStore((flow) => flow.transform[2] <= minZoom);
  return (
    <CommGraphCanvasControls
      top={props.top}
      actions={[
        {
          label: "Zoom in",
          Icon: Plus,
          isDisabled: isNearest,
          onSelect: () => void zoomIn(),
        },
        {
          label: "Zoom out",
          Icon: Minus,
          isDisabled: isFarthest,
          onSelect: () => void zoomOut(),
        },
        {
          label: "Fit the graph",
          Icon: Maximize,
          isDisabled: false,
          onSelect: () => void fitView(),
        },
      ]}
      legend={null}
    >
      <Controls
        showInteractive={false}
        // A row in low room, as `orientation="horizontal"` draws it.
        className="comm-graph-room-low:m-2! comm-graph-room-low:flex-row! comm-graph-room-low:[&>button]:border-b-0! comm-graph-room-low:[&>button:not(:last-child)]:border-r! comm-graph-room-low:[&>button]:border-border!"
      />
    </CommGraphCanvasControls>
  );
}
