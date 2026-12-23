import type { ReactNode } from "react";
import {
  DndContext,
  KeyboardSensor,
  useSensor,
  useSensors,
} from "@dnd-kit/core";
import {
  readEpicCanvasDragSourceData,
  type EpicCanvasDragSourceData,
} from "@/components/epic-canvas/dnd/dnd";
import {
  EPIC_CANVAS_DRAG_ACTIVATION_DISTANCE,
  EpicCanvasPointerSensor,
} from "@/components/epic-canvas/dnd/epic-canvas-pointer-sensor";

/** The root DndContext's two sensors around a drag source, reporting what a drag carries. */
export function DragSurface(props: {
  readonly onDrag: (source: EpicCanvasDragSourceData | null) => void;
  readonly children: ReactNode;
}): ReactNode {
  const sensors = useSensors(
    useSensor(EpicCanvasPointerSensor, {
      activationConstraint: { distance: EPIC_CANVAS_DRAG_ACTIVATION_DISTANCE },
    }),
    useSensor(KeyboardSensor),
  );
  return (
    <DndContext
      sensors={sensors}
      onDragStart={(event) =>
        props.onDrag(readEpicCanvasDragSourceData(event.active.data.current))
      }
    >
      {props.children}
    </DndContext>
  );
}
