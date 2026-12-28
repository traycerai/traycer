import type { PointerEvent as ReactPointerEvent } from "react";
import {
  PointerSensor,
  type Activators,
  type PointerSensorOptions,
  type Sensor,
} from "@dnd-kit/core";

/**
 * The chat of the row that `target` is in, `null` where nothing is pulled. The
 * grip of a row that can be pulled carries its id.
 */
export function pulledChatAt(target: EventTarget | null): string | null {
  if (!(target instanceof Element)) return null;
  const grip = target.closest("button")?.querySelector("[data-pull]");
  return grip?.getAttribute("data-pull") ?? null;
}

const activators: Activators<PointerSensorOptions> = [
  {
    eventName: "onPointerDown",
    handler: ({ nativeEvent }: ReactPointerEvent): boolean =>
      nativeEvent.isPrimary &&
      nativeEvent.button === 0 &&
      // A finger scrolls the list.
      nativeEvent.pointerType !== "touch" &&
      pulledChatAt(nativeEvent.target) !== null,
  },
];

const BasePointerSensor: Sensor<PointerSensorOptions> = PointerSensor;

/** Pulls a row that has a grip, with the mouse or a pen. */
export class ChatPullSensor extends BasePointerSensor {
  static activators = activators;
}
