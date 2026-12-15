import { describe, expect, it } from "vitest";
import {
  placeCourierFocus,
  type FocusBox,
  type FocusSize,
} from "@/components/courier/courier-focus-placement";

const ROOM: FocusBox = { top: 8, bottom: 836, left: 8, right: 382 };
const PILL: FocusSize = { width: 272, height: 52 };
const MENU: FocusSize = { width: 232, height: 201 };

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
    });

    expect(placed).toEqual({
      pill: { top: 240, left: 16 },
      menu: { top: 388, left: 16 },
      side: "below",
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
    });

    expect(placed).toEqual({
      pill: { top: 240, left: 16 },
      menu: { top: 416, left: 16 },
      side: "below",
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
    });

    expect(placed).toEqual({
      pill: { top: 240, left: 102 },
      menu: { top: 388, left: 142 },
      side: "below",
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
    });

    expect(placed).toEqual({
      pill: { top: 128, left: 16 },
      menu: { top: 188, left: 16 },
      side: "below",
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
    });

    expect(placed).toEqual({
      pill: { top: 411, left: 16 },
      menu: { top: 471, left: 16 },
      side: "above",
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
    });

    expect(placed).toEqual({
      pill: null,
      menu: { top: 471, left: 16 },
      side: "above",
    });
  });

  it("pins the pill to the top of the room and the menu to its bottom over a tall message without overlap", () => {
    const message: FocusBox = { top: -20, bottom: 900, left: 16, right: 260 };

    const placed = placeCourierFocus({
      message,
      lower: 900,
      room: ROOM,
      pill: PILL,
      menu: MENU,
      align: "start",
    });

    expect(placed).toEqual({
      pill: { top: 8, left: 16 },
      menu: { top: 635, left: 16 },
      side: "pinned",
    });
  });

  it("clamps x inside room.left and room.right when the message sits near a side edge", () => {
    const nearRight = placeCourierFocus({
      message: { top: 300, bottom: 380, left: 200, right: 380 },
      lower: 380,
      room: ROOM,
      pill: PILL,
      menu: MENU,
      align: "start",
    });
    const nearLeft = placeCourierFocus({
      message: { top: 300, bottom: 380, left: 10, right: 150 },
      lower: 380,
      room: ROOM,
      pill: PILL,
      menu: MENU,
      align: "end",
    });

    expect(nearRight).toEqual({
      pill: { top: 240, left: 110 },
      menu: { top: 388, left: 150 },
      side: "below",
    });
    expect(nearLeft).toEqual({
      pill: { top: 240, left: 8 },
      menu: { top: 388, left: 8 },
      side: "below",
    });
  });
});
