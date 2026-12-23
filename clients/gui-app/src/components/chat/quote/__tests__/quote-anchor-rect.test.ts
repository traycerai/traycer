import { afterEach, describe, expect, it } from "vitest";
import { quotePlacement } from "@/components/chat/quote/quote-anchor-rect";

const PANE_RIGHT = 600;
const BUBBLE_WIDTH = 70;

/** Where the bubble goes for words ending at `wordsRight` in `selector`. */
function placed(selector: string, wordsRight: number): string {
  document.body.innerHTML =
    "<p>Prose</p><table><tbody><tr><td>First</td><td>Last</td></tr></tbody></table>";
  const box = document.querySelector(selector);
  if (box === null) throw new Error(`no ${selector}`);
  // Every cell ends at 300px.
  box.getBoundingClientRect = () => new DOMRect(100, 0, 200, 20);
  const range = document.createRange();
  range.selectNodeContents(box);
  return quotePlacement({
    range,
    anchor: new DOMRect(100, 0, wordsRight - 100, 20),
    bubbleWidth: BUBBLE_WIDTH,
    paneRight: PANE_RIGHT,
  });
}

afterEach(() => {
  document.body.replaceChildren();
});

describe("quotePlacement", () => {
  it("stands above prose", () => {
    expect(placed("p", 200)).toBe("top-start");
  });

  it("stands beside words in a table cell with room for it", () => {
    expect(placed("td:first-child", 200)).toBe("right");
  });

  it("stands above words that fill their cell, clear of the next one", () => {
    expect(placed("td:first-child", 290)).toBe("top-start");
  });

  it("counts the pane's own room beside a row's last cell", () => {
    expect(placed("td:last-child", 290)).toBe("right");
  });
});
