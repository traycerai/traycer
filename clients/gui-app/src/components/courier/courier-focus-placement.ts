/** A box on the screen, in CSS px from the viewport's top-left. */
export interface FocusBox {
  readonly top: number;
  readonly bottom: number;
  readonly left: number;
  readonly right: number;
}

export interface FocusSize {
  readonly width: number;
  readonly height: number;
}

export interface FocusPoint {
  readonly top: number;
  readonly left: number;
}

/**
 * How the menu stands against the message: `below` it, flipped `above` it,
 * or `pinned` over it, with the pill, where there is room for neither.
 */
export type FocusMenuSide = "below" | "above" | "pinned";

export interface FocusPlacement {
  readonly pill: FocusPoint | null;
  readonly menu: FocusPoint;
  readonly side: FocusMenuSide;
  /**
   * The menu's height where the room is shorter than the pill and the menu
   * together: it scrolls inside that, so every row stays reachable. `null`
   * where it shows whole.
   */
  readonly menuMaxHeight: number | null;
}

/** Between the message and the pill or the menu, and between those two. */
export const FOCUS_GAP_PX = 8;

/**
 * Where a tapped message's reactions pill and menu stand, the message itself
 * never moving: the pill 8px above the part of the message in view and the
 * menu 8px below the message and its reactions (`lower`). With no room below,
 * the menu goes above the message and the pill above the menu; with no room
 * above for the pill, both go below, the pill first. Where none of these
 * fits, the pill and the menu stay together over the message, as near its
 * top as the room allows, and where the room is shorter than the two the menu
 * scrolls inside what is left (`menuMaxHeight`). Both line up with the edge of the message on its sender's
 * side (`align`) and stay inside `room`: the screen in view less its insets
 * and a gutter.
 */
export function placeCourierFocus(input: {
  /** The part of the message in view. */
  readonly message: FocusBox;
  /** The foot of the message's reactions under it, else of the message. */
  readonly lower: number;
  readonly room: FocusBox;
  /** `null` where the message takes no reaction. */
  readonly pill: FocusSize | null;
  readonly menu: FocusSize;
  readonly align: "start" | "end";
}): FocusPlacement {
  const { message, lower, room, pill, menu, align } = input;
  const left = (width: number): number => {
    const wanted = align === "start" ? message.left : message.right - width;
    return Math.max(room.left, Math.min(wanted, room.right - width));
  };
  const at = (size: FocusSize | null, top: number): FocusPoint | null =>
    size === null ? null : { top, left: left(size.width) };
  const pillNeed = pill === null ? 0 : pill.height + FOCUS_GAP_PX;
  const menuNeed = menu.height + FOCUS_GAP_PX;
  const above = message.top - room.top;
  const below = room.bottom - lower;
  if (pillNeed <= above && menuNeed <= below) {
    return {
      pill: at(pill, message.top - pillNeed),
      menu: { top: lower + FOCUS_GAP_PX, left: left(menu.width) },
      side: "below",
      menuMaxHeight: null,
    };
  }
  if (pillNeed + menuNeed <= above) {
    const menuTop = message.top - menuNeed;
    return {
      pill: at(pill, menuTop - pillNeed),
      menu: { top: menuTop, left: left(menu.width) },
      side: "above",
      menuMaxHeight: null,
    };
  }
  if (pillNeed + menuNeed <= below) {
    const pillTop = lower + FOCUS_GAP_PX;
    return {
      pill: at(pill, pillTop),
      menu: { top: pillTop + pillNeed, left: left(menu.width) },
      side: "below",
      menuMaxHeight: null,
    };
  }
  // Neither fits: the pill and the menu stay together, over the message, as
  // near its top as the room lets them.
  const stack = pillNeed + menu.height;
  if (stack <= room.bottom - room.top) {
    const top = Math.min(
      Math.max(message.top - pillNeed, room.top),
      room.bottom - stack,
    );
    return {
      pill: at(pill, top),
      menu: { top: top + pillNeed, left: left(menu.width) },
      side: "pinned",
      menuMaxHeight: null,
    };
  }
  const menuTop = room.top + pillNeed;
  return {
    pill: at(pill, room.top),
    menu: { top: menuTop, left: left(menu.width) },
    side: "pinned",
    menuMaxHeight: Math.max(0, room.bottom - menuTop),
  };
}
