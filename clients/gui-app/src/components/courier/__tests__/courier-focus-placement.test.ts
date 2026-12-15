import { describe, expect, it } from "vitest";
import {
  placeCourierFocus,
  type FocusBox,
  type FocusSize,
} from "@/components/courier/courier-focus-placement";

const ROOM: FocusBox = { top: 8, bottom: 836, left: 8, right: 382 };
const PILL: FocusSize = { width: 272, height: 52 };
const MENU: FocusSize = { width: 232, height: 245 };

describe("placeCourierFocus", () => {
  it("puts the pill 8px above a mid-screen bot message and the menu 8px below it, aligned to its left", () => {
    const message: FocusBox = { top: 300, bottom: 380, left: 16, right: 260 };

    const placed = placeCourierFocus({
      message,
      lower: 380,
      room: ROOM,
      pill: PILL,
      menu: MENU,
      align: "start",
      prefer: null,
    });

    expect(placed).toEqual({
      pill: { top: 240, left: 16 },
      menu: { top: 388, left: 16 },
      side: "below",
      menuMaxHeight: null,
    });
  });

  it("places the menu 8px under lower when reactions sit below the message", () => {
    const message: FocusBox = { top: 300, bottom: 380, left: 16, right: 260 };

    const placed = placeCourierFocus({
      message,
      lower: 408,
      room: ROOM,
      pill: PILL,
      menu: MENU,
      align: "start",
      prefer: null,
    });

    expect(placed).toEqual({
      pill: { top: 240, left: 16 },
      menu: { top: 416, left: 16 },
      side: "below",
      menuMaxHeight: null,
    });
  });

  it("lines up each right edge with message.right for the person's own message", () => {
    const message: FocusBox = { top: 300, bottom: 380, left: 120, right: 374 };

    const placed = placeCourierFocus({
      message,
      lower: 380,
      room: ROOM,
      pill: PILL,
      menu: MENU,
      align: "end",
      prefer: null,
    });

    expect(placed).toEqual({
      pill: { top: 240, left: 102 },
      menu: { top: 388, left: 142 },
      side: "below",
      menuMaxHeight: null,
    });
  });

  it("stacks the pill 8px under lower and the menu 8px under the pill when near the top", () => {
    const message: FocusBox = { top: 40, bottom: 120, left: 16, right: 260 };

    const placed = placeCourierFocus({
      message,
      lower: 120,
      room: ROOM,
      pill: PILL,
      menu: MENU,
      align: "start",
      prefer: null,
    });

    expect(placed).toEqual({
      pill: { top: 128, left: 16 },
      menu: { top: 188, left: 16 },
      side: "below",
      menuMaxHeight: null,
    });
  });

  it("flips the menu above the message and the pill above the menu when near the bottom", () => {
    const message: FocusBox = { top: 680, bottom: 760, left: 16, right: 260 };

    const placed = placeCourierFocus({
      message,
      lower: 760,
      room: ROOM,
      pill: PILL,
      menu: MENU,
      align: "start",
      prefer: null,
    });

    expect(placed).toEqual({
      pill: { top: 367, left: 16 },
      menu: { top: 427, left: 16 },
      side: "above",
      menuMaxHeight: null,
    });
  });

  it("flips the menu above the message with no pill when near the bottom", () => {
    const message: FocusBox = { top: 680, bottom: 760, left: 16, right: 260 };

    const placed = placeCourierFocus({
      message,
      lower: 760,
      room: ROOM,
      pill: null,
      menu: MENU,
      align: "start",
      prefer: null,
    });

    expect(placed).toEqual({
      pill: null,
      menu: { top: 427, left: 16 },
      side: "above",
      menuMaxHeight: null,
    });
  });

  it("keeps a no-pill menu inside the room when the message starts below its bottom", () => {
    const room: FocusBox = { top: 8, bottom: 836, left: 8, right: 382 };
    const menu: FocusSize = { width: 232, height: 157 };
    const placed = placeCourierFocus({
      message: { top: 850, bottom: 910, left: 16, right: 260 },
      lower: 910,
      room,
      pill: null,
      menu,
      align: "start",
      prefer: null,
    });

    expect(placed.menu.top + menu.height).toBeLessThanOrEqual(room.bottom);
    expect(placed.pill).toBeNull();
  });

  it("keeps the pill above the menu when the message starts below the room", () => {
    const room: FocusBox = { top: 8, bottom: 836, left: 8, right: 382 };
    const pill: FocusSize = { width: 272, height: 52 };
    const menu: FocusSize = { width: 232, height: 157 };
    const placed = placeCourierFocus({
      message: { top: 850, bottom: 910, left: 16, right: 260 },
      lower: 910,
      room,
      pill,
      menu,
      align: "start",
      prefer: null,
    });

    if (placed.pill === null) throw new Error("expected the reaction pill");
    expect(placed.pill.top + pill.height).toBeLessThanOrEqual(
      placed.menu.top - 8,
    );
    expect(placed.menu.top + menu.height).toBeLessThanOrEqual(room.bottom);
  });

  it("keeps the pill and menu together near the top over a tall message", () => {
    const message: FocusBox = { top: -20, bottom: 900, left: 16, right: 260 };

    const placed = placeCourierFocus({
      message,
      lower: 900,
      room: ROOM,
      pill: PILL,
      menu: MENU,
      align: "start",
      prefer: null,
    });

    expect(placed).toEqual({
      pill: { top: 8, left: 16 },
      menu: { top: 68, left: 16 },
      side: "pinned",
      menuMaxHeight: null,
    });
  });

  it("keeps the pill and menu together in a landscape room between the message and either edge", () => {
    const placed = placeCourierFocus({
      message: { top: 239, bottom: 353, left: 16, right: 260 },
      lower: 353,
      room: { top: 8, bottom: 382, left: 8, right: 382 },
      pill: PILL,
      menu: MENU,
      align: "start",
      prefer: null,
    });

    expect(placed.side).toBe("pinned");
    expect(placed.pill).toEqual({ top: 77, left: 16 });
    expect(placed.menu).toEqual({ top: 137, left: 16 });
    expect(placed.menu.top + MENU.height).toBeLessThanOrEqual(382);
    expect(placed.menuMaxHeight).toBeNull();
  });

  it("stacks at the room top for a screen-filling message", () => {
    const placed = placeCourierFocus({
      message: { top: 8, bottom: 382, left: 16, right: 260 },
      lower: 382,
      room: { top: 8, bottom: 382, left: 8, right: 382 },
      pill: PILL,
      menu: MENU,
      align: "start",
      prefer: null,
    });

    expect(placed.side).toBe("pinned");
    expect(placed.pill?.top).toBe(8);
    expect(placed.menu.top).toBe(68);
    expect(placed.menuMaxHeight).toBeNull();
  });

  it("caps the menu when the room cannot fit the pill, gap, and menu", () => {
    const placed = placeCourierFocus({
      message: { top: 80, bottom: 180, left: 16, right: 260 },
      lower: 180,
      room: { top: 8, bottom: 200, left: 8, right: 382 },
      pill: PILL,
      menu: MENU,
      align: "start",
      prefer: null,
    });

    expect(placed.pill?.top).toBe(8);
    expect(placed.menu.top).toBe(68);
    expect(placed.menuMaxHeight).toBe(200 - 68);
  });

  it("clamps x inside room.left and room.right when the message sits near a side edge", () => {
    const nearRight = placeCourierFocus({
      message: { top: 300, bottom: 380, left: 200, right: 380 },
      lower: 380,
      room: ROOM,
      pill: PILL,
      menu: MENU,
      align: "start",
      prefer: null,
    });
    const nearLeft = placeCourierFocus({
      message: { top: 300, bottom: 380, left: 10, right: 150 },
      lower: 380,
      room: ROOM,
      pill: PILL,
      menu: MENU,
      align: "end",
      prefer: null,
    });

    expect(nearRight).toEqual({
      pill: { top: 240, left: 110 },
      menu: { top: 388, left: 150 },
      side: "below",
      menuMaxHeight: null,
    });
    expect(nearLeft).toEqual({
      pill: { top: 240, left: 8 },
      menu: { top: 388, left: 8 },
      side: "below",
      menuMaxHeight: null,
    });
  });
});
