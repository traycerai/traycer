import { expect, type Page } from "@playwright/test";
import { resize } from "./comm-graph-tile.ts";

/**
 * The bar's time and live button as a person sees them, and the tile widths at
 * which the button gives up its words.
 */

export interface TimeAndLive {
  /** Whether all of the time's text is drawn, inside the bar. */
  readonly isTimeWhole: boolean;
  /** Whether the time's middle is level with the live button's. */
  readonly isOnButtonsLine: boolean;
  /** Whether the time lies over another control of the bar. */
  readonly meetsControl: boolean;
  readonly showsWords: boolean;
  readonly showsIcon: boolean;
}

export async function readTimeAndLive(page: Page): Promise<TimeAndLive> {
  return page.getByTestId("comm-graph-transport").evaluate((bar) => {
    const time = bar.querySelector(
      '[data-testid="comm-graph-transport-cursor-time"]',
    );
    const live = bar.querySelector(
      '[data-testid="comm-graph-transport-follow-live"]',
    );
    if (time === null || live === null) throw new Error("no time or button");
    /** What of `box` nothing from `element` outwards clips away. */
    const drawn = (element: Element, box: DOMRect): DOMRect => {
      let { left, top, right, bottom } = box;
      for (
        let around: Element | null = element;
        around !== null && around !== bar.parentElement;
        around = around.parentElement
      ) {
        if (getComputedStyle(around).overflow === "visible") continue;
        const clip = around.getBoundingClientRect();
        left = Math.max(left, clip.left);
        top = Math.max(top, clip.top);
        right = Math.min(right, clip.right);
        bottom = Math.min(bottom, clip.bottom);
      }
      return new DOMRect(
        left,
        top,
        Math.max(0, right - left),
        Math.max(0, bottom - top),
      );
    };
    const textBox = (node: Node): DOMRect => {
      const range = document.createRange();
      range.selectNodeContents(node);
      return range.getBoundingClientRect();
    };
    const words = textBox(time);
    const seen = drawn(time, words);
    const around = bar.getBoundingClientRect();
    const button = live.getBoundingClientRect();
    const texts = document.createTreeWalker(live, NodeFilter.SHOW_TEXT);
    let showsWords = false;
    for (let node = texts.nextNode(); node !== null; node = texts.nextNode()) {
      const holder = node.parentElement;
      if (holder === null || node.textContent !== "Follow live") continue;
      if (!holder.checkVisibility({ visibilityProperty: true })) continue;
      if (drawn(holder, textBox(node)).width > 1) showsWords = true;
    }
    return {
      isTimeWhole:
        words.width > 0 &&
        seen.width >= words.width - 0.1 &&
        seen.height >= words.height - 1 &&
        words.left >= around.left - 0.1 &&
        words.right <= around.right + 0.1 &&
        words.top >= around.top - 0.5 &&
        words.bottom <= around.bottom + 0.5,
      isOnButtonsLine:
        Math.abs(
          words.top + words.height / 2 - (button.top + button.height / 2),
        ) <= 2,
      meetsControl: [...bar.querySelectorAll('button, [role="slider"]')].some(
        (control) => {
          const box = control.getBoundingClientRect();
          return (
            Math.min(words.right, box.right) - Math.max(words.left, box.left) >
              0.5 &&
            Math.min(words.bottom, box.bottom) - Math.max(words.top, box.top) >
              0.5
          );
        },
      ),
      showsWords,
      showsIcon: [...live.querySelectorAll("svg")].some(
        (icon) =>
          icon.checkVisibility({ visibilityProperty: true }) &&
          icon.getBoundingClientRect().width > 1,
      ),
    };
  });
}

/**
 * A width past the switch in every text size and font. A wider tile with 20px
 * text gives the words up again, as more comes into the row.
 */
const MOST_PX = 350;

/**
 * The tile width from which the live button shows its words, to 1/64px, found
 * by what the page shows.
 */
export async function wordsFrom(page: Page, height: number): Promise<number> {
  const showsWordsAt = async (width: number): Promise<boolean> => {
    await resize(page, { width, height });
    return (await readTimeAndLive(page)).showsWords;
  };
  expect(await showsWordsAt(MOST_PX), "words at the most width").toBe(true);
  // Down to the icon, and no further: in a tile narrower still the time and the
  // button have a row of their own, with the words again.
  let without = MOST_PX - 8;
  while (await showsWordsAt(without)) {
    without -= 8;
    expect(without, "a width with the icon").toBeGreaterThan(160);
  }
  let withWords = without + 8;
  while (withWords - without > 1 / 64) {
    const middle = (without + withWords) / 2;
    if (await showsWordsAt(middle)) withWords = middle;
    else without = middle;
  }
  return withWords;
}

/** What is wrong with the bar in a tile of `width`, which should show `form`. */
export async function barFaultsAt(
  page: Page,
  size: { readonly width: number; readonly height: number },
  form: "icon" | "words" | "either",
): Promise<string[]> {
  await resize(page, size);
  const bar = await readTimeAndLive(page);
  const faults: string[] = [];
  if (!bar.isTimeWhole) faults.push("time not whole");
  if (!bar.isOnButtonsLine) faults.push("time off the button's line");
  if (form === "icon" && (bar.showsWords || !bar.showsIcon)) {
    faults.push("not the icon");
  }
  if (form === "words" && !bar.showsWords) faults.push("not the words");
  return faults.map((fault) => `${String(size.width)}px: ${fault}`);
}

/**
 * The bar a quarter pixel below and above the switch, and every 1/8px of the
 * pixel around it: the time stays whole on the button's line throughout.
 */
export async function switchFaults(
  page: Page,
  height: number,
): Promise<string[]> {
  const from = await wordsFrom(page, height);
  const faults = [
    ...(await barFaultsAt(page, { width: from - 0.25, height }, "icon")),
    ...(await barFaultsAt(page, { width: from + 0.25, height }, "words")),
  ];
  for (let eighth = -4; eighth <= 4; eighth += 1) {
    if (Math.abs(eighth) === 2) continue;
    faults.push(
      ...(await barFaultsAt(
        page,
        { width: from + eighth / 8, height },
        "either",
      )),
    );
  }
  return faults;
}
