import { describe, expect, it } from "vitest";
import { coveredRequestShift } from "@/lib/chat/covered-request-shift";

type Cards = Parameters<typeof coveredRequestShift>[0]["cards"];

function card(top: number, bottom: number): Cards[number] {
  return { top, bottom, focused: false };
}

/** A view from 0 to 600, whose last 300 the list covers as it opens. */
function opened(cards: Cards): number {
  return coveredRequestShift({
    cards,
    viewTop: 0,
    coverWas: 600,
    coverNow: 300,
    opening: true,
  });
}

describe("coveredRequestShift", () => {
  it("lifts a card the list covers in part by what it covers", () => {
    expect(opened([card(200, 500)])).toBe(200);
  });

  it("lifts a card the list covers whole", () => {
    expect(opened([card(400, 580)])).toBe(280);
  });

  it("shows a tall card's buttons, though its top is above the view", () => {
    expect(opened([card(-200, 560)])).toBe(260);
  });

  it("moves nothing for a card already clear, or one that was out of view", () => {
    expect(opened([card(50, 280)])).toBe(0);
    expect(opened([card(-900, -300)])).toBe(0);
    expect(opened([card(700, 900)])).toBe(0);
    expect(opened([])).toBe(0);
  });

  it("goes by the focused card where several are in view, else the lowest", () => {
    const cards = [card(100, 350), card(400, 590)];
    expect(opened(cards)).toBe(290);
    expect(opened([{ ...cards[0], focused: true }, cards[1]])).toBe(50);
  });

  it("follows the list as it grows, unless the person had scrolled the buttons away", () => {
    const grow = (box: Cards[number]): number =>
      coveredRequestShift({
        cards: [box],
        viewTop: 0,
        coverWas: 300,
        coverNow: 200,
        opening: false,
      });
    expect(grow(card(100, 300))).toBe(100);
    expect(grow(card(250, 500))).toBe(0);
  });
});
