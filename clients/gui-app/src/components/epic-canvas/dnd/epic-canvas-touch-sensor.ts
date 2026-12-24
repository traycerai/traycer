/**
 * The root DndContext's touch sensor: a finger drags a task panel bot or
 * thread row once it has held the row still for the hold that also opens the
 * row's menu, so the row lifts as its menu shows and a move from there is the
 * drag. A press that moves first never activates, and stays the list's scroll.
 *
 * Every other source keeps no touch drag at all (`useDragSourceDisabled`),
 * and `EpicCanvasPointerSensor` refuses a finger's press, so this is the only
 * way a touch starts a root drag.
 *
 * It listens to touch events, where the pointer sensor listens to pointer
 * events: once the hold has completed it cancels each `touchmove`, which is
 * what keeps the page from scrolling under the drag. A pointer event cannot
 * do that.
 */
import type { TouchEvent as ReactTouchEvent } from "react";
import {
  TouchSensor,
  type Activators,
  type Sensor,
  type TouchSensorOptions,
} from "@dnd-kit/core";
import {
  SIDEBAR_NODE_DND_TYPE,
  isRecord,
} from "@/components/epic-canvas/dnd/dnd";

/** How far (px) a finger may drift during the hold and still lift the row. */
export const TOUCH_HOLD_DRAG_TOLERANCE = 8;

/** Whether the pressed draggable is a task panel row (`rowKind`). */
function isTaskPanelRow(data: unknown): boolean {
  return (
    isRecord(data) &&
    data.kind === SIDEBAR_NODE_DND_TYPE &&
    typeof data.rowKind === "string"
  );
}

const activators: Activators<TouchSensorOptions> = [
  {
    eventName: "onTouchStart",
    handler: (
      event: ReactTouchEvent,
      options: TouchSensorOptions,
      context,
    ): boolean => {
      const nativeEvent = event.nativeEvent;
      if (nativeEvent.touches.length > 1) return false;
      if (!isTaskPanelRow(context.active.data.current)) return false;
      options.onActivation?.({ event: nativeEvent });
      return true;
    },
  },
];

/** Widened as `EpicCanvasPointerSensor`'s base is, for the same reason. */
const BaseTouchSensor: Sensor<TouchSensorOptions> = TouchSensor;

export class EpicCanvasTouchSensor extends BaseTouchSensor {
  static activators = activators;
}
