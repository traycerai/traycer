import { createContext, use } from "react";

/**
 * Where a message's action stands in the focus menu, top to bottom: the
 * conversation's actions, then the message's own, then its details under a
 * rule.
 */
export type CourierFocusSlot =
  | "reply"
  | "thread"
  | "copy"
  | "edit"
  | "other"
  | "details";

export const COURIER_FOCUS_SLOTS: ReadonlyArray<CourierFocusSlot> = [
  "reply",
  "thread",
  "copy",
  "edit",
  "other",
  "details",
];

/** The slot of a bubble action, by the name it is given. */
export function courierFocusSlotOf(label: string): CourierFocusSlot {
  switch (label) {
    case "Reply":
      return "reply";
    case "Create thread":
    case "Open thread":
      return "thread";
    case "Copy text":
      return "copy";
    case "Edit":
      return "edit";
    case "Message details":
      return "details";
    default:
      return "other";
  }
}

/**
 * Marks a bubble action that quotes or copies the text on screen, which works
 * while the chat's host still asks whether it may be opened (`HeldPresses`).
 */
export function beforeAccessMark(label: string): "" | undefined {
  const slot = courierFocusSlotOf(label);
  return slot === "reply" || slot === "copy" ? "" : undefined;
}

/**
 * The open focus overlay, as each of a message's actions drawn in it sees
 * it: the element each action draws itself into, so the menu reads in its
 * own order whatever order the actions are given in, and how an action taken
 * closes the overlay.
 */
export interface CourierFocusMenu {
  readonly pill: HTMLElement;
  readonly rows: ReadonlyMap<CourierFocusSlot, HTMLElement>;
  /** An action was taken: the overlay closes, and the action's result shows. */
  readonly done: () => void;
  /**
   * The message the overlay is open on, where a card opened from it hands
   * the person's focus back and finds its chat: the overlay is drawn outside
   * the chat, and is gone by the time the card closes.
   */
  readonly bubble: HTMLElement;
}

export const CourierFocusMenuContext = createContext<CourierFocusMenu | null>(
  null,
);

/** The focus overlay a message's actions are drawn in, or `null` elsewhere. */
export function useCourierFocusMenu(): CourierFocusMenu | null {
  return use(CourierFocusMenuContext);
}
