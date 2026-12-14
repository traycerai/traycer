import { createContext } from "react";

/**
 * Free width a slot needs, beyond the eye open to its words, before the
 * words open, and the smaller margin it keeps them at: a row resized around
 * the threshold does not flip between words and tooltip.
 */
const ROOM_TO_OPEN_PX = 16;
const ROOM_TO_KEEP_PX = 4;

/** Whether the eye has room to open to its words; outside a slot it has. */
export const ViewEyeRoomContext = createContext(true);

/**
 * Whether the eye's words fit: `free` is the slot's width less the eye open
 * to its words, `roomyBefore` the last answer.
 */
export function viewEyeRoomy(input: {
  readonly free: number;
  readonly roomyBefore: boolean;
}): boolean {
  return input.free >= (input.roomyBefore ? ROOM_TO_KEEP_PX : ROOM_TO_OPEN_PX);
}
