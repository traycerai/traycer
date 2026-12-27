import { expect, type Page } from "@playwright/test";
import { resize } from "./comm-graph-tile.ts";
import type { Box } from "./fixtures.ts";

/**
 * The bar's controls and texts as a person sees them, and the tile widths at
 * which the live button gives up its words.
 */

/** How much of a button's words, or of its icon, is drawn. */
export type Drawn = "whole" | "cut" | "none";

/** Each part's box, or `null` for one that is not there or hidden. */
export interface BarBoxes {
  readonly play: Box | null;
  readonly speed: Box | null;
  readonly earlier: Box | null;
  readonly later: Box | null;
  /** The room of the time, which it has while live too. */
  readonly clock: Box | null;
  readonly live: Box | null;
  readonly track: Box | null;
}

export interface BarReading {
  readonly boxes: BarBoxes;
  /** What the bar has inside its padding. */
  readonly inside: Box;
  /** The speed, inside its button. */
  readonly speed: Drawn;
  /** The time as it is drawn, in whichever form, or `null` where none is. */
  readonly time: string | null;
  /** Whether all of that text is drawn, inside the bar. */
  readonly isTimeWhole: boolean;
  /** Whether the time's middle is level with the live button's. */
  readonly isOnButtonsLine: boolean;
  /** Whether the time lies over another control of the bar. */
  readonly meetsControl: boolean;
  /** The live button's words, and the icon it has in their place. */
  readonly words: Drawn;
  readonly icon: Drawn;
}

/**
 * Reads the bar as it stands. Not through a locator: there is nothing to wait
 * for, and its time limit would fail a page that is only slow.
 */
export async function readBar(page: Page): Promise<BarReading> {
  return page.evaluate(() => {
    const bar = document.querySelector('[data-testid="comm-graph-transport"]');
    if (bar === null) throw new Error("no bar");
    const part = (name: string) =>
      bar.querySelector(`[data-testid="comm-graph-transport-${name}"]`);
    const isVisible = (element: Element) =>
      element.checkVisibility({ visibilityProperty: true });
    const boxOfPart = (name: string) => {
      const element = part(name);
      if (element === null || !isVisible(element)) return null;
      const box = element.getBoundingClientRect();
      // What only a screen reader has is a pixel wide.
      if (box.width <= 1) return null;
      return { x: box.x, y: box.y, width: box.width, height: box.height };
    };
    const boxes = {
      play: boxOfPart("play"),
      speed: boxOfPart("speed"),
      earlier: boxOfPart("earlier"),
      later: boxOfPart("later"),
      clock: boxOfPart("clock"),
      live: boxOfPart("follow-live"),
      track: boxOfPart("track"),
    };
    const live = part("follow-live");
    const speed = part("speed");
    if (live === null || speed === null) throw new Error("no button");
    /** What of `box` nothing from `element` outwards clips away. */
    const drawn = (element: Element, box: DOMRect): DOMRect => {
      let { left, top, right, bottom } = box;
      for (
        let around: Element | null = element;
        around !== null && around !== bar.parentElement;
        around = around.parentElement
      ) {
        const { overflowX, overflowY } = getComputedStyle(around);
        const clip = around.getBoundingClientRect();
        if (overflowX !== "visible") {
          left = Math.max(left, clip.left);
          right = Math.min(right, clip.right);
        }
        if (overflowY !== "visible") {
          top = Math.max(top, clip.top);
          bottom = Math.min(bottom, clip.bottom);
        }
      }
      return new DOMRect(
        left,
        top,
        Math.max(0, right - left),
        Math.max(0, bottom - top),
      );
    };
    /**
     * How much of `boxes` shows from `element`: whole only where each lies
     * inside what is left visible, but for a pixel of the font's own height.
     */
    const drawnOf = (
      element: Element,
      boxes: ReadonlyArray<DOMRect>,
    ): "whole" | "cut" | "none" => {
      const parts = boxes.map((box) => ({ box, seen: drawn(element, box) }));
      if (!parts.some(({ seen }) => seen.width > 1 && seen.height > 1)) {
        return "none";
      }
      return parts.every(
        ({ box, seen }) =>
          seen.width >= box.width - 0.5 && seen.height >= box.height - 1.5,
      )
        ? "whole"
        : "cut";
    };
    const rangeOf = (node: Node): Range => {
      const range = document.createRange();
      range.selectNodeContents(node);
      return range;
    };
    /** How much of the words of `button` that match shows, inside it. */
    const wordsOf = (
      button: Element,
      wanted: RegExp,
    ): "whole" | "cut" | "none" => {
      const texts = document.createTreeWalker(button, NodeFilter.SHOW_TEXT);
      const around = button.getBoundingClientRect();
      for (
        let node = texts.nextNode();
        node !== null;
        node = texts.nextNode()
      ) {
        const holder = node.parentElement;
        if (holder === null || !wanted.test(node.textContent ?? "")) continue;
        if (!isVisible(holder)) continue;
        const boxes = [...rangeOf(node).getClientRects()];
        const isInside = boxes.every(
          (box) =>
            box.left >= around.left - 0.5 &&
            box.right <= around.right + 0.5 &&
            box.top >= around.top - 1.5 &&
            box.bottom <= around.bottom + 1.5,
        );
        const shown = drawnOf(holder, boxes);
        return shown === "whole" && !isInside ? "cut" : shown;
      }
      return "none";
    };
    const times = [
      "cursor-time",
      "cursor-time-compact",
      "cursor-time-minutes",
    ].flatMap((form) => {
      const text = part(form);
      if (text === null || !isVisible(text)) return [];
      const box = rangeOf(text).getBoundingClientRect();
      const shown = drawnOf(text, [box]);
      return shown === "none" ? [] : [{ text, box, shown }];
    });
    const time = times.at(0);
    const timeBox = time?.box ?? new DOMRect();
    const around = bar.getBoundingClientRect();
    const style = getComputedStyle(bar);
    const start = Number.parseFloat(style.paddingLeft);
    const end = Number.parseFloat(style.paddingRight);
    const button = live.getBoundingClientRect();
    const icons = [...live.querySelectorAll("svg")]
      .filter(isVisible)
      .map((icon) => drawnOf(icon, [icon.getBoundingClientRect()]))
      .filter((icon) => icon !== "none");
    return {
      boxes,
      inside: {
        x: around.x + start,
        y: around.y,
        width: around.width - start - end,
        height: around.height,
      },
      speed: wordsOf(speed, /×$/u),
      time: time?.text.textContent ?? null,
      isTimeWhole:
        times.length === 1 &&
        times[0].shown === "whole" &&
        timeBox.left >= around.left - 0.1 &&
        timeBox.right <= around.right + 0.1 &&
        timeBox.top >= around.top - 0.5 &&
        timeBox.bottom <= around.bottom + 0.5,
      isOnButtonsLine:
        Math.abs(
          timeBox.top + timeBox.height / 2 - (button.top + button.height / 2),
        ) <= 2,
      meetsControl: [...bar.querySelectorAll('button, [role="slider"]')].some(
        (control) => {
          const box = control.getBoundingClientRect();
          return (
            Math.min(timeBox.right, box.right) -
              Math.max(timeBox.left, box.left) >
              0.5 &&
            Math.min(timeBox.bottom, box.bottom) -
              Math.max(timeBox.top, box.top) >
              0.5
          );
        },
      ),
      words: wordsOf(live, /^(?:Follow live|Live)$/u),
      icon: icons.at(0) ?? "none",
    };
  });
}

/**
 * The controls in one row from one side of the bar to the other, in their order,
 * with nothing between them but what is left over after those at the start, and
 * the track in a row below them, across the whole of the bar.
 */
export function expectTwoRows({ boxes, inside }: BarReading): void {
  const isThere = (box: Box | null) => box !== null;
  const { live, play, track } = boxes;
  if (play === null || track === null || live === null) {
    throw new Error("no play, live button or track");
  }
  expect(track.x).toBeCloseTo(inside.x, 1);
  expect(track.width).toBeCloseTo(inside.width, 1);
  const start = [play, boxes.speed, boxes.earlier].filter(isThere);
  const end = [boxes.later, boxes.clock, live].filter(isThere);
  const controls = [...start, ...end];
  const middle = play.y + play.height / 2;
  for (const box of controls) {
    expect(Math.abs(box.y + box.height / 2 - middle)).toBeLessThanOrEqual(1);
    expect(box.y + box.height).toBeLessThanOrEqual(track.y);
  }
  expect(play.x).toBeCloseTo(inside.x, 1);
  expect(live.x + live.width).toBeCloseTo(inside.x + inside.width, 1);
  for (const [index, box] of controls.slice(1).entries()) {
    const before = controls[index];
    const gap = box.x - before.x - before.width;
    expect(gap).toBeGreaterThanOrEqual(-0.1);
    if (index + 1 === start.length) continue;
    expect(gap).toBeLessThanOrEqual(play.width / 3 + 0.1);
  }
}

/**
 * The widths of the bar, by half a pixel, at which its controls are not all in
 * one row, or the track is neither between those of the two ends nor in a row
 * below them, from side to side. The box the bar is in takes each width in turn.
 */
export async function splitWidths(
  page: Page,
  range: { readonly from: number; readonly to: number },
): Promise<number[]> {
  return page.evaluate(({ from, to }) => {
    const bar = document.querySelector<HTMLElement>(
      '[data-testid="comm-graph-transport"]',
    );
    const box = bar?.parentElement;
    if (!bar || !box) throw new Error("no bar");
    const track = bar.querySelector('[role="slider"]');
    const [play, ...others] = bar.querySelectorAll("button");
    if (track === null) throw new Error("no track");
    const live = others[others.length - 1];
    const padding = Number.parseFloat(getComputedStyle(bar).paddingLeft);
    const isWhole = (): boolean => {
      const row = play.getBoundingClientRect();
      const slider = track.getBoundingClientRect();
      const isLevel = (rect: DOMRect) => Math.abs(rect.top - row.top) <= 1;
      const buttons = others
        .map((button) => button.getBoundingClientRect())
        .filter((rect) => rect.width > 0);
      if (!buttons.every(isLevel)) return false;
      if (isLevel(slider)) {
        return buttons.every(
          (rect) =>
            rect.right <= slider.left + 0.1 || rect.left >= slider.right - 0.1,
        );
      }
      const around = bar.getBoundingClientRect();
      return (
        slider.top >= row.bottom &&
        Math.abs(slider.left - around.left - padding) <= 0.1 &&
        Math.abs(slider.right - around.right + padding) <= 0.1 &&
        Math.abs(live.getBoundingClientRect().right - slider.right) <= 0.1
      );
    };
    const found: number[] = [];
    for (let width = from; width <= to; width += 0.5) {
      box.style.width = `${String(width)}px`;
      if (!isWhole()) found.push(width);
    }
    return found;
  }, range);
}

/**
 * What is wrong with the bar wherever it stands: the speed is whole, the time is
 * whole and clear of the controls, and the live button shows its whole words or
 * a whole icon, one of the two.
 */
export function barFaults(bar: BarReading): string[] {
  const faults: string[] = [];
  if (bar.speed !== "whole") faults.push("speed not whole");
  if (!bar.isTimeWhole) faults.push("time not whole");
  if (bar.meetsControl) faults.push("time over a control");
  if (bar.words === "cut") faults.push("words cut");
  if (bar.icon === "cut") faults.push("icon cut");
  if (bar.words === "whole" && bar.icon === "whole") {
    faults.push("both the words and the icon");
  }
  if (bar.words === "none" && bar.icon === "none") {
    faults.push("neither the words nor the icon");
  }
  return faults;
}

/** A tile width at which the button shows its words in every text size and font. */
const MOST_PX = 420;

/**
 * The tile width from which the live button shows its words, to 1/64px, found
 * by what the page shows.
 */
export async function wordsFrom(page: Page, height: number): Promise<number> {
  const showsWordsAt = async (width: number): Promise<boolean> => {
    await resize(page, { width, height });
    return (await readBar(page)).words === "whole";
  };
  expect(await showsWordsAt(MOST_PX), "words at the most width").toBe(true);
  // Down to the icon, and no further: a bar narrower still hides its end marks,
  // which leaves the words room again.
  let without = MOST_PX - 16;
  while (await showsWordsAt(without)) {
    without -= 16;
    expect(without, "a width with the icon").toBeGreaterThan(160);
  }
  let withWords = without + 16;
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
  const bar = await readBar(page);
  const faults = barFaults(bar);
  if (!bar.isOnButtonsLine) faults.push("time off the button's line");
  if (form === "icon" && bar.icon !== "whole") faults.push("not the icon");
  if (form === "words" && bar.words !== "whole") faults.push("not the words");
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
