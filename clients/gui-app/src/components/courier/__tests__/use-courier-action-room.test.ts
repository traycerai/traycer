import { describe, expect, it } from "vitest";
import { courierActionRoom } from "@/components/courier/use-courier-action-room";

const BUTTONS_ROOM_REM = 8.875;
const DOTS_ROOM_REM = 2.375;
const FIRST_BUTTON_WIDTH: Readonly<
  Record<number, Readonly<Record<number, readonly [number, number]>>>
> = {
  12: { 0: [507, 556], 10: [517, 556] },
  15: { 0: [534, 585], 10: [544, 585] },
  20: { 0: [578, 633], 10: [588, 633] },
};

function firstFit(input: {
  readonly remPx: number;
  readonly scrollbar: number;
  readonly marksAtRight: boolean;
}): number {
  for (
    let transcriptWidth = 280;
    transcriptWidth <= 1400;
    transcriptWidth += 1
  ) {
    const columnRight = 400;
    if (
      courierActionRoom({
        remPx: input.remPx,
        transcriptWidth,
        listWidth: transcriptWidth - input.scrollbar,
        columnRight,
        marksAtRight: input.marksAtRight,
      }).buttonsFit
    ) {
      return transcriptWidth;
    }
  }
  throw new Error("buttons do not fit in the tested width range");
}

describe("courierActionRoom", () => {
  for (const remPx of [12, 15, 20]) {
    for (const scrollbar of [0, 10]) {
      for (const marksAtRight of [false, true]) {
        it(`switches at ${BUTTONS_ROOM_REM}rem button room with ${DOTS_ROOM_REM}rem dots for ${remPx}px text, ${scrollbar}px scrollbar, marks ${marksAtRight ? "right" : "left"}`, () => {
          const threshold = firstFit({ remPx, scrollbar, marksAtRight });
          expect(threshold).toBe(
            FIRST_BUTTON_WIDTH[remPx][scrollbar][marksAtRight ? 1 : 0],
          );
          const args = {
            remPx,
            transcriptWidth: threshold,
            listWidth: threshold - scrollbar,
            columnRight: 400,
            marksAtRight,
          };
          expect(courierActionRoom(args).buttonsFit).toBe(true);
          expect(
            courierActionRoom({
              ...args,
              transcriptWidth: threshold - 1,
              listWidth: threshold - 1 - scrollbar,
            }).buttonsFit,
          ).toBe(false);
          expect(courierActionRoom(args).dotsInset).toBe(0);
        });
      }
    }
  }

  for (const remPx of [12, 15, 20]) {
    for (const scrollbar of [0, 10]) {
      for (const marksAtRight of [false, true]) {
        it(`keeps the dots inside the available edge room at every width for ${remPx}px text, ${scrollbar}px scrollbar, marks ${marksAtRight ? "right" : "left"}`, () => {
          for (
            let transcriptWidth = 280;
            transcriptWidth <= 1400;
            transcriptWidth += 1
          ) {
            const listWidth = transcriptWidth - scrollbar;
            const columnRight = 400;
            const room = courierActionRoom({
              remPx,
              transcriptWidth,
              listWidth,
              columnRight,
              marksAtRight,
            });
            const marksLeft = marksAtRight
              ? transcriptWidth -
                0.75 * remPx -
                Math.min(40, listWidth - columnRight - 0.75 * remPx)
              : listWidth;
            const dotsRight =
              columnRight - room.dotsInset + DOTS_ROOM_REM * remPx;
            expect(room.dotsInset).toBeGreaterThanOrEqual(0);
            expect(dotsRight).toBeLessThanOrEqual(marksLeft);
            expect(room.buttonsFit).toBe(
              transcriptWidth >=
                FIRST_BUTTON_WIDTH[remPx][scrollbar][marksAtRight ? 1 : 0],
            );
          }
        });
      }
    }
  }
});
