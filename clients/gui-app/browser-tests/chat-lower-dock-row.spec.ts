import { mkdir, writeFile } from "node:fs/promises";
import path from "node:path";
import { expect, test, type Locator, type Page } from "@playwright/test";

import { fixture, nextFrames, wheelsDelivered } from "./support/fixtures.ts";

// The row above a bot's message box: the working line (what the bot is doing,
// or "Waiting on workers") at the left and the chips at the right end of
// the same row: the workers chip first, then the dock's (file changes,
// background tasks, the Todo). The line truncates where the tile is too narrow,
// and the chips stay on its row. The working line and pill are opaque.
// A wheel over the status scrolls the transcript, but pressing there must
// not activate a control underneath. Empty space passes pointer input
// through. In a non-bot chat in Detailed view the pill stays on the right,
// and even the empty part of the dock's opaque band takes pointer input.
//
// The fixture is the real `ChatLowerInteractionSurfaces` in the positioning
// layer a chat tile puts it in, over a scrolled transcript of filler text.
// Where an element is, what it paints and what the pointer reaches are the
// claims, so each reads layout, computed style, hit testing and rendered
// pixels in the page and the wheel is real input.
//
// Pictures: the page is attached; LOWER_DOCK_SHOTS_DIR=<dir> also writes each
// into <dir>.

const SHOTS_DIR = process.env.LOWER_DOCK_SHOTS_DIR;

import type {
  ChatMode,
  ChipsState,
  ViewState,
  WorkingState,
} from "./support/lower-dock-probe.d.ts";

test.use({ viewport: { width: 1000, height: 700 }, deviceScaleFactor: 1 });

const PILL = '[data-testid="chat-dock-compact-strip"]';
const CHIP_ROW = '[data-testid="chat-dock-chip-row"]';
const WORKERS_CHIP = '[data-testid="courier-workers-chip"]';
const SECTION_CHIPS = 'button[data-testid^="chat-dock-chip-"]';
const CHIPS =
  '[data-testid="chat-dock-compact-strip"] button[data-chat-dock-chip]';
const TRANSCRIPT = '[data-testid="lower-dock-transcript"]';
const OVERLAY = "[data-chat-lower-surfaces-overlay]";

/** What the page is opened in; the names are the fixture's switches. */
interface Start {
  readonly working: WorkingState;
  readonly chips: ChipsState;
  readonly view?: ViewState;
  readonly chat?: ChatMode;
  readonly preset?: "compact" | "detailed";
  readonly agents?: number;
  readonly background?: number;
  readonly failed?: number;
  readonly list?: "none" | "working" | "failed";
  readonly theme?: "light" | "dark";
  readonly doing?: string;
  readonly question?: boolean;
  readonly queue?: boolean;
  readonly reconnecting?: boolean;
  readonly restored?: boolean;
}

const START_DEFAULTS = {
  view: "bots",
  chat: "bot",
  preset: "compact",
  agents: 3,
  background: 0,
  failed: 0,
  list: "none",
  theme: "light",
  doing: "thinking",
} as const;

async function open(page: Page, given: Start): Promise<void> {
  const start = { ...START_DEFAULTS, ...given };
  const query = new URLSearchParams({
    working: start.working,
    chips: start.chips,
    view: start.view,
    chat: start.chat,
    preset: start.preset,
    agents: String(start.agents),
    background: String(start.background),
    failed: String(start.failed),
    list: start.list,
    theme: start.theme,
    doing: start.doing,
    question: start.question === true ? "1" : "0",
    queue: start.queue === true ? "1" : "0",
    reconnecting: start.reconnecting === true ? "1" : "0",
    restored: start.restored === true ? "1" : "0",
  });
  await page.goto(`${fixture("chat-lower-dock-row")}?${query.toString()}`);
  await page.waitForFunction(() => window.__lowerDock?.ready === true);
  await expect(page.locator("[data-composer-shell]")).toBeVisible();
  if (start.restored === true) {
    await expect(page.locator("[data-opening-chat-dock-pane]")).toBeVisible();
    const siblingPanes = await page.evaluate((transcriptSelector) => {
      const transcript = document.querySelector(transcriptSelector);
      const restoredPane = document.querySelector(
        "[data-opening-chat-dock-pane]",
      );
      const chatPane = transcript?.closest("[data-chat-pane]") ?? null;
      return (
        transcript !== null &&
        restoredPane !== null &&
        chatPane !== null &&
        restoredPane.parentElement === chatPane.parentElement &&
        !chatPane.contains(restoredPane)
      );
    }, TRANSCRIPT);
    expect(siblingPanes).toBe(true);
  }
  if (start.chips !== "none") {
    await expect(page.locator(CHIPS).first()).toBeVisible();
  }
  const lineShown =
    start.working !== "none" && start.chat === "bot" && start.question !== true;
  if (lineShown) {
    await expect(workingLine(page)).toBeVisible();
    if (
      (start.working === "agents" || start.working === "waiting") &&
      start.failed === 0
    ) {
      await expect(page.locator(WORKERS_CHIP)).toHaveAttribute(
        "aria-label",
        new RegExp(`^Workers, ${String(start.agents)} working(?:; also .+)?$`),
      );
    }
  }
  await nextFrames(page, 4);
}

interface Box {
  readonly x: number;
  readonly y: number;
  readonly width: number;
  readonly height: number;
}

async function boxOf(locator: Locator): Promise<Box> {
  const box = await locator.boundingBox();
  if (box === null) {
    throw new Error(`no layout box for ${locator.toString()}`);
  }
  return box;
}

const right = (box: Box): number => box.x + box.width;
const bottom = (box: Box): number => box.y + box.height;

/** The message box's frame: the edge the row is laid against. */
function composer(page: Page): Locator {
  return page.locator("[data-composer-shell]");
}

/** The working line's text, the part of the row that takes the pointer. */
function workingLine(page: Page): Locator {
  return page.locator('[data-testid="courier-working-status"]');
}

async function chipBoxes(page: Page): Promise<Box[]> {
  const chips = page.locator(CHIPS);
  const count = await chips.count();
  const boxes: Box[] = [];
  for (let index = 0; index < count; index += 1) {
    boxes.push(await boxOf(chips.nth(index)));
  }
  return boxes;
}

/**
 * How far short of the message box's edge the pill may end and still be flush
 * with the box's right edge.
 */
const RIGHT_END_SLACK = 2;

const near = (actual: number, expected: number, within: number): boolean =>
  Math.abs(actual - expected) <= within;

/** The alpha a computed colour carries: `rgb(...)` is opaque, `transparent` is 0. */
function alphaOf(color: string): number {
  if (color === "transparent") return 0;
  const slash = /\/\s*([\d.]+)(%?)\s*\)/.exec(color);
  if (slash !== null) {
    const value = Number(slash[1]);
    return slash[2] === "%" ? value / 100 : value;
  }
  const comma =
    /^rgba\(\s*[\d.]+\s*,\s*[\d.]+\s*,\s*[\d.]+\s*,\s*([\d.]+)\s*\)$/.exec(
      color,
    );
  if (comma !== null) return Number(comma[1]);
  return 1;
}

interface Painted {
  readonly element: string;
  readonly alpha: number;
}

/**
 * Each element from `selector` up to the lower surfaces' layer, with what it
 * paints behind itself, and what its `::before` and `::after` paint where it
 * has them: nothing of those may hide the transcript.
 */
async function paintedFrom(page: Page, selector: string): Promise<Painted[]> {
  const readings = await page.evaluate(
    ([from, layer]) => {
      const out: Array<{ element: string; color: string }> = [];
      const start = document.querySelector(from);
      if (start === null) return out;
      let current: Element | null = start;
      while (current !== null) {
        const testId = current.getAttribute("data-testid");
        const element = `<${current.tagName.toLowerCase()}${testId === null ? "" : ` ${testId}`} .${[...current.classList].slice(0, 3).join(".")}>`;
        out.push({
          element,
          color: getComputedStyle(current).backgroundColor,
        });
        for (const pseudo of ["::before", "::after"]) {
          const style = getComputedStyle(current, pseudo);
          // A pseudo-element with no content is not drawn, whatever its style.
          const drawn = style.content !== "none" && style.content !== "normal";
          out.push({
            element: `${element}${pseudo}`,
            color: drawn ? style.backgroundColor : "transparent",
          });
        }
        if (current.matches(layer)) break;
        current = current.parentElement;
      }
      return out;
    },
    [selector, OVERLAY],
  );
  return readings.map((reading) => ({
    element: reading.element,
    alpha: alphaOf(reading.color),
  }));
}

/**
 * A point in the largest gap, side to side within the message box's edges, of
 * what sits in the row at `rowY`: the working line and the chips there.
 */
async function emptyPointInRow(
  page: Page,
  rowY: number,
): Promise<{ readonly x: number; readonly y: number; readonly span: number }> {
  const frame = await boxOf(composer(page));
  const occupied: Box[] = [];
  if ((await workingLine(page).count()) > 0) {
    occupied.push(await boxOf(workingLine(page)));
  }
  occupied.push(...(await chipBoxes(page)));
  const inRow = occupied
    .filter((box) => box.y <= rowY && rowY <= bottom(box))
    .sort((left, other) => left.x - other.x);
  let best = { from: frame.x, to: right(frame) };
  let from = frame.x;
  let widest = 0;
  for (const box of [
    ...inRow,
    { x: right(frame), y: rowY, width: 0, height: 0 },
  ]) {
    const gap = box.x - from;
    if (gap > widest) {
      widest = gap;
      best = { from, to: box.x };
    }
    from = Math.max(from, right(box));
  }
  return {
    x: Math.round((best.from + best.to) / 2),
    y: Math.round(rowY),
    span: widest,
  };
}

/** The fixture's `tintTranscript` colour, as a screenshot's bytes. */
const TINT = [255, 0, 255];

/** The colour the screen shows at a point, as `[red, green, blue]`. */
async function pixelAt(
  page: Page,
  point: { readonly x: number; readonly y: number },
): Promise<number[]> {
  const shot = await page.screenshot({
    animations: "disabled",
    clip: { x: point.x, y: point.y, width: 1, height: 1 },
  });
  return page.evaluate(
    async (source) => {
      const image = new Image();
      image.src = source;
      await image.decode();
      const canvas = document.createElement("canvas");
      canvas.width = 1;
      canvas.height = 1;
      const context = canvas.getContext("2d");
      if (context === null) throw new Error("no 2d context");
      context.drawImage(image, 0, 0);
      return [...context.getImageData(0, 0, 1, 1).data.slice(0, 3)];
    },
    `data:image/png;base64,${shot.toString("base64")}`,
  );
}

async function tintTranscript(page: Page): Promise<void> {
  await page.evaluate(() => {
    window.__lowerDock?.set({ tintTranscript: true });
  });
  await nextFrames(page, 4);
}

/** What the pointer reaches at a point: inside the transcript, or not. */
async function hitsTranscript(
  page: Page,
  point: { readonly x: number; readonly y: number },
): Promise<{ readonly inTranscript: boolean; readonly described: string }> {
  return page.evaluate(
    ([x, y, transcript]) => {
      const hit = document.elementFromPoint(x, y);
      if (hit === null) return { inTranscript: false, described: "nothing" };
      const testId = hit.getAttribute("data-testid");
      return {
        inTranscript: hit.closest(transcript) !== null,
        described: `<${hit.tagName.toLowerCase()}${testId === null ? "" : ` ${testId}`} .${[...hit.classList].slice(0, 3).join(".")}>`,
      };
    },
    [point.x, point.y, TRANSCRIPT] as const,
  );
}

function scrollTop(page: Page): Promise<number> {
  return page.evaluate(
    (selector) => document.querySelector(selector)?.scrollTop ?? -1,
    TRANSCRIPT,
  );
}

async function scrollTranscript(
  page: Page,
  end: "top" | "bottom",
): Promise<void> {
  await page.evaluate((to) => {
    window.__lowerDock?.scrollTo(to);
  }, end);
  await nextFrames(page, 2);
}

async function restoredStatusPointWithButton(page: Page): Promise<{
  readonly x: number;
  readonly y: number;
}> {
  await open(page, { working: "plain", chips: "many", restored: true });
  await scrollTranscript(page, "top");
  const label = await boxOf(workingLine(page));
  const point = {
    x: Math.round(label.x + label.width / 2),
    y: Math.round(label.y + label.height / 2),
  };
  await page.evaluate(
    ([selector, x, y]) => {
      const transcript = document.querySelector(selector);
      if (!(transcript instanceof HTMLElement)) {
        throw new Error("missing chat transcript");
      }
      transcript.dataset.pressEvents = "0";
      for (const type of [
        "pointerdown",
        "pointerup",
        "mousedown",
        "mouseup",
        "click",
      ]) {
        transcript.addEventListener(type, () => {
          const count = Number(transcript.dataset.pressEvents ?? "0");
          transcript.dataset.pressEvents = String(count + 1);
        });
      }
      const button = document.createElement("button");
      button.type = "button";
      button.dataset.underStatus = "";
      button.style.position = "fixed";
      button.style.left = `${String(x - 12)}px`;
      button.style.top = `${String(y - 12)}px`;
      button.style.width = "24px";
      button.style.height = "24px";
      button.style.opacity = "0";
      button.addEventListener("click", () => {
        button.dataset.activated = "true";
      });
      transcript.append(button);
      if (document.elementFromPoint(x, y) !== button) {
        throw new Error("transcript button is not under the status text");
      }
    },
    [TRANSCRIPT, point.x, point.y] as const,
  );
  return point;
}

async function expectTranscriptButtonNotActivated(page: Page): Promise<void> {
  await expect(
    page.locator(`${TRANSCRIPT} [data-under-status]`),
  ).not.toHaveAttribute("data-activated", "true");
}

async function removeTranscriptButton(page: Page): Promise<void> {
  await page
    .locator(`${TRANSCRIPT} [data-under-status]`)
    .evaluate((node) => node.remove());
}

async function picture(page: Page, name: string): Promise<void> {
  const shot = await page.screenshot({ animations: "disabled" });
  await test.info().attach(name, { body: shot, contentType: "image/png" });
  if (SHOTS_DIR !== undefined) {
    await mkdir(SHOTS_DIR, { recursive: true });
    await writeFile(path.join(SHOTS_DIR, `${name}.png`), shot);
  }
}

function note(type: string, description: string): void {
  test.info().annotations.push({ type, description });
}

test.describe("the bots view, at desktop width", () => {
  test("a working line with agents and the chips share one row, the chips at its right end", async ({
    page,
  }) => {
    await open(page, { working: "agents", chips: "many" });
    await scrollTranscript(page, "top");
    await picture(page, "working-chips-desktop");

    const frame = await boxOf(composer(page));
    const line = await boxOf(workingLine(page));
    const chips = await chipBoxes(page);
    expect(chips.length).toBeGreaterThan(1);
    const lastChip = chips[chips.length - 1];
    // The chips end where the message box ends.
    expect(
      near(right(lastChip), right(frame), RIGHT_END_SLACK),
      `the last chip ends at ${String(right(lastChip))}, the message box at ${String(right(frame))}`,
    ).toBe(true);
    // One row: each chip's box overlaps the line's, top to bottom, and sits
    // after it.
    for (const chip of chips) {
      expect(
        chip.y < bottom(line) && line.y < bottom(chip),
        `a chip at y ${String(chip.y)}-${String(bottom(chip))} is not on the working line's row, y ${String(line.y)}-${String(bottom(line))}`,
      ).toBe(true);
      expect(chip.x).toBeGreaterThanOrEqual(right(line));
    }
  });

  test.describe("the chips alone, while the bot is not working", () => {
    for (const chips of ["one", "many"] as const) {
      test(`${chips === "one" ? "a chip" : "several chips"} sit at the right`, async ({
        page,
      }) => {
        await open(page, { working: "none", chips });
        if (chips === "many") {
          await scrollTranscript(page, "top");
          await picture(page, "chips-only-desktop");
        }

        await expect(workingLine(page)).toHaveCount(0);
        const frame = await boxOf(composer(page));
        const pill = await boxOf(page.locator(PILL));
        const boxes = await chipBoxes(page);
        expect(
          near(right(pill), right(frame), RIGHT_END_SLACK),
          `the pill ends at ${String(right(pill))}, the message box at ${String(right(frame))}`,
        ).toBe(true);
        expect(boxes[0].x).toBeGreaterThan(frame.x + 100);
      });
    }
  });

  test("the working line alone is at the left, with no chip and an opaque band", async ({
    page,
  }) => {
    await open(page, { working: "plain", chips: "none" });
    await scrollTranscript(page, "top");
    await picture(page, "working-only-desktop");

    const frame = await boxOf(composer(page));
    const line = await boxOf(workingLine(page));
    await expect(page.locator(CHIPS)).toHaveCount(0);
    await expect(page.locator(PILL)).toHaveCount(0);
    expect(line.x).toBeLessThan(frame.x + 40);
    const row = await paintedFrom(page, CHIP_ROW);
    expect(row[0].alpha, "the line's band").toBe(1);
  });

  test("a pending question takes the working line away and leaves the chips at the right", async ({
    page,
  }) => {
    await open(page, { working: "agents", chips: "many", question: true });

    await expect(workingLine(page)).toHaveCount(0);
    const frame = await boxOf(composer(page));
    const pill = await boxOf(page.locator(PILL));
    const chips = await chipBoxes(page);
    expect(chips.length).toBeGreaterThan(1);
    expect(
      near(right(pill), right(frame), RIGHT_END_SLACK),
      `the pill ends at ${String(right(pill))}, the message box at ${String(right(frame))}`,
    ).toBe(true);
  });

  test("the line and the pill are opaque across the reading column", async ({
    page,
  }) => {
    await open(page, { working: "agents", chips: "many" });

    const row = await paintedFrom(page, CHIP_ROW);
    expect(row[0].alpha, "the line's band").toBe(1);
    const pill = await paintedFrom(page, PILL);
    expect(pill[0].alpha, "the pill").toBe(1);
  });

  test("the opaque line covers the transcript across the reading column", async ({
    page,
  }) => {
    await open(page, { working: "agents", chips: "many" });
    await tintTranscript(page);

    const line = await boxOf(workingLine(page));
    const overlay = await boxOf(page.locator(OVERLAY));
    const point = await emptyPointInRow(page, line.y + line.height / 2);
    expect(point.span).toBeGreaterThan(40);
    expect(await pixelAt(page, { x: point.x, y: overlay.y - 4 })).toEqual(TINT);
    expect(
      await pixelAt(page, point),
      `the pixel at ${String(point.x)},${String(point.y)} shows the transcript through the line`,
    ).not.toEqual(TINT);
  });

  test("only the pill takes the pointer, while a wheel over the status text still scrolls the conversation", async ({
    page,
  }) => {
    await open(page, { working: "plain", chips: "many" });
    await scrollTranscript(page, "top");

    const label = await boxOf(workingLine(page));
    const statusPoint = {
      x: Math.round(label.x + label.width / 2),
      y: Math.round(label.y + label.height / 2),
    };
    await page.evaluate(
      ([selector, x, y]) => {
        const transcript = document.querySelector(selector);
        if (!(transcript instanceof HTMLElement))
          throw new Error("missing transcript");
        transcript.dataset.pressEvents = "0";
        for (const type of [
          "pointerdown",
          "pointerup",
          "mousedown",
          "mouseup",
          "click",
          "dblclick",
          "auxclick",
          "contextmenu",
        ]) {
          transcript.addEventListener(type, () => {
            const count = Number(transcript.dataset.pressEvents ?? "0");
            transcript.dataset.pressEvents = String(count + 1);
          });
        }
        const button = document.createElement("button");
        button.type = "button";
        button.dataset.underStatus = "";
        button.style.position = "fixed";
        button.style.left = `${String(x - 12)}px`;
        button.style.top = `${String(y - 12)}px`;
        button.style.width = "24px";
        button.style.height = "24px";
        button.style.opacity = "0";
        button.addEventListener("click", () => {
          button.dataset.activated = "true";
        });
        transcript.append(button);
        if (document.elementFromPoint(x, y) !== button) {
          throw new Error("the transcript button is not under the status text");
        }
      },
      [TRANSCRIPT, statusPoint.x, statusPoint.y] as const,
    );
    await page.mouse.click(statusPoint.x, statusPoint.y);
    expect(
      await page.locator(TRANSCRIPT).getAttribute("data-press-events"),
    ).toBe("0");
    expect(
      await page
        .locator(`${TRANSCRIPT} [data-under-status]`)
        .getAttribute("data-activated"),
    ).toBeNull();
    await page
      .locator(`${TRANSCRIPT} [data-under-status]`)
      .evaluate((node) => node.remove());

    await page.mouse.move(statusPoint.x, statusPoint.y);
    await page.mouse.wheel(0, 240);
    await expect.poll(() => scrollTop(page)).toBeGreaterThan(0);

    const pillBox = await boxOf(page.locator(PILL));
    const pillPoint = {
      x: Math.round(pillBox.x + pillBox.width / 2),
      y: Math.round(pillBox.y + pillBox.height / 2),
    };
    const pillHit = await hitsTranscript(page, pillPoint);
    expect(pillHit.inTranscript).toBe(false);
    expect(
      await page.evaluate(
        ([x, y, selector]) =>
          (document.elementFromPoint(x, y)?.closest(selector) ?? null) !== null,
        [pillPoint.x, pillPoint.y, PILL] as const,
      ),
    ).toBe(true);
  });

  test("a restored dock swallows a status press over the transcript and keeps wheel scrolling", async ({
    page,
  }) => {
    const statusPoint = await restoredStatusPointWithButton(page);
    await page.mouse.click(statusPoint.x, statusPoint.y);
    expect(
      await page.locator(TRANSCRIPT).getAttribute("data-press-events"),
    ).toBe("0");
    await expectTranscriptButtonNotActivated(page);
    await removeTranscriptButton(page);

    await page.mouse.move(statusPoint.x, statusPoint.y);
    await page.mouse.wheel(0, 240);
    await expect.poll(() => scrollTop(page)).toBeGreaterThan(0);
  });

  test.describe("a restored dock with touch input", () => {
    test.use({ hasTouch: true });

    test("a touch tap on the status does not activate the transcript button", async ({
      page,
    }) => {
      const statusPoint = await restoredStatusPointWithButton(page);
      await page.touchscreen.tap(statusPoint.x, statusPoint.y);
      await expectTranscriptButtonNotActivated(page);
      await removeTranscriptButton(page);
    });
  });

  test("a wheel in the row's empty part scrolls the transcript behind it, and the pointer reaches the transcript there", async ({
    page,
  }) => {
    await open(page, { working: "agents", chips: "many" });
    await scrollTranscript(page, "top");

    const line = await boxOf(workingLine(page));
    const point = await emptyPointInRow(page, line.y + line.height / 2);
    expect(
      point.span,
      "the row has an empty part to wheel over",
    ).toBeGreaterThan(40);
    const hit = await hitsTranscript(page, point);
    expect(
      hit.inTranscript,
      `the pointer at ${String(point.x)},${String(point.y)} reaches ${hit.described}`,
    ).toBe(true);

    expect(await scrollTop(page)).toBe(0);
    await page.mouse.move(point.x, point.y);
    await page.mouse.wheel(0, 240);
    await expect
      .poll(() => scrollTop(page), {
        message: "the transcript did not scroll under a wheel in the row's gap",
      })
      .toBeGreaterThan(0);
  });

  test("the chips' row is as empty to the pointer between the chips and the box's edge", async ({
    page,
  }) => {
    await open(page, { working: "none", chips: "many" });
    await scrollTranscript(page, "top");

    const chips = await chipBoxes(page);
    const point = await emptyPointInRow(page, chips[0].y + chips[0].height / 2);
    expect(point.span).toBeGreaterThan(40);
    const hit = await hitsTranscript(page, point);
    expect(
      hit.inTranscript,
      `the pointer at ${String(point.x)},${String(point.y)} reaches ${hit.described}`,
    ).toBe(true);
    await page.mouse.move(point.x, point.y);
    await page.mouse.wheel(0, 240);
    await expect.poll(() => scrollTop(page)).toBeGreaterThan(0);
  });

  for (const working of ["agents", "plain"] as const) {
    test(`the working line (${working === "agents" ? "with workers" : "alone"}) sits at most 12px above the message box`, async ({
      page,
    }) => {
      await open(page, { working, chips: "many" });

      const frame = await boxOf(composer(page));
      const line = await boxOf(workingLine(page));
      const overlay = await boxOf(page.locator(OVERLAY));
      const chips = await chipBoxes(page);
      const below = Math.round(frame.y - bottom(line));
      const rowTop = Math.min(line.y, ...chips.map((chip) => chip.y));
      const above = Math.round(rowTop - overlay.y);
      const chipsAboveLine = chips.every((chip) => bottom(chip) <= line.y)
        ? Math.round(line.y - Math.max(...chips.map((chip) => bottom(chip))))
        : 0;
      note(
        "measured",
        `${working}: working line bottom to message box top ${String(below)}px; row top below the lower layer's top edge ${String(above)}px; chips' bottom to the working line's top ${String(chipsAboveLine)}px`,
      );
      process.stdout.write(
        `[lower-dock] ${working}: below the line ${String(below)}px, above the row ${String(above)}px, chips to line ${String(chipsAboveLine)}px\n`,
      );
      expect(below).toBeGreaterThanOrEqual(0);
      expect(
        below,
        `the line's bottom edge to the message box's top edge`,
      ).toBeLessThanOrEqual(12);
    });
  }

  test("the line and overlay keep one height as chips appear and disappear", async ({
    page,
  }) => {
    const lineHeights: number[] = [];
    const overlayHeights: number[] = [];
    for (const chips of ["many", "one", "none"] as const) {
      await open(page, { working: "plain", chips, agents: 0, failed: 0 });
      const line = await boxOf(page.locator(CHIP_ROW));
      const overlay = await boxOf(page.locator(OVERLAY));
      lineHeights.push(line.height);
      overlayHeights.push(overlay.height);
    }
    expect(new Set(lineHeights).size).toBe(1);
    expect(new Set(overlayHeights).size).toBe(1);
  });

  test("scrolled to the bottom, the last line ends above the row: no line is hidden under a chip", async ({
    page,
  }) => {
    await open(page, { working: "agents", chips: "many" });
    await scrollTranscript(page, "bottom");

    const last = await boxOf(page.locator("[data-transcript-line]").last());
    const line = await boxOf(workingLine(page));
    const chips = await chipBoxes(page);
    const rowTop = Math.min(line.y, ...chips.map((chip) => chip.y));
    expect(
      bottom(last),
      `the last line ends at ${String(bottom(last))}, the row starts at ${String(rowTop)}`,
    ).toBeLessThanOrEqual(rowTop);
    expect(bottom(last)).toBeGreaterThan(0);
  });
});

/** What the line says for each of the bot's steps, and while it waits. */
const STEPS: ReadonlyArray<readonly [string, string]> = [
  ["thinking", "Thinking"],
  ["writingToYou", "Writing to you"],
  ["messagingWorker", "Messaging a worker"],
  ["messagingBot", "Messaging a bot"],
  ["messagingThread", "Messaging a thread"],
  ["sendingMessage", "Sending a message"],
  ["reading", "Reading files"],
  ["searching", "Searching"],
  ["editing", "Editing files"],
  ["runningCommand", "Running a command"],
  ["browsing", "Browsing"],
  ["usingTool", "Using a tool"],
  ["runningSubagent", "Running a subagent"],
  ["compacting", "Compacting"],
  ["retrying", "Retrying"],
  ["stopping", "Stopping"],
  ["working", "Working"],
];

const WORDINGS: ReadonlyArray<{
  readonly patch: { readonly working: WorkingState; readonly doing: string };
  readonly text: string;
}> = [
  ...STEPS.map(([doing, text]) => ({
    patch: { working: "agents" as const, doing },
    text,
  })),
  {
    patch: { working: "waiting", doing: "working" },
    text: "Waiting on workers",
  },
];

/**
 * The row's height and each chip's place, as the page reads them: the claim is
 * that none of them moves with the wording, so a step change never shifts a
 * chip under the person's pointer.
 */
async function rowGeometry(page: Page): Promise<string> {
  const row = await boxOf(page.locator('[data-testid="chat-dock-chip-row"]'));
  const chips = await chipBoxes(page);
  return JSON.stringify({
    rowHeight: row.height,
    chips: chips.map((chip) => [chip.x, chip.y, chip.width, chip.height]),
  });
}

for (const width of [1000, 390] as const) {
  test.describe(`the row at ${String(width)}px wide`, () => {
    test.use({ viewport: { width, height: 844 } });

    test("the row's height and every chip's place hold across every wording", async ({
      page,
    }) => {
      await open(page, { working: "agents", chips: "many", agents: 13 });
      const held = await rowGeometry(page);
      if (width >= 768) {
        expect(
          (await chipBoxes(page)).length,
          "the workers chip and the dock's chips",
        ).toBeGreaterThan(2);
      } else {
        expect(
          (await chipBoxes(page)).length,
          "one phone chip in the pill",
        ).toBe(1);
      }

      for (const wording of WORDINGS) {
        await page.evaluate((patch) => {
          window.__lowerDock?.set(patch);
        }, wording.patch);
        // The line holds each wording 600 ms, so the text is awaited.
        await expect(workingLine(page)).toHaveText(wording.text);
        await nextFrames(page, 2);
        expect(await rowGeometry(page), wording.text).toBe(held);
      }
    });
  });
}

test.describe("the workers chip", () => {
  test("stands left of the dock's chips", async ({ page }) => {
    await open(page, { working: "agents", chips: "many", agents: 13 });

    const workers = await boxOf(page.locator(WORKERS_CHIP));
    const strip = await boxOf(page.locator(SECTION_CHIPS).first());
    expect(right(workers)).toBeLessThanOrEqual(strip.x);
  });
});

test.describe("at a phone's width, 390 by 844", () => {
  test.use({ viewport: { width: 390, height: 844 } });

  test("the line stays one line, the status truncates before the pill, and nothing overflows sideways", async ({
    page,
  }) => {
    await open(page, {
      working: "waiting",
      chips: "many",
      agents: 13,
    });
    await scrollTranscript(page, "top");
    await picture(page, "working-chips-390");

    const row = await boxOf(page.locator(CHIP_ROW));
    const pill = await boxOf(page.locator(PILL));
    const line = await boxOf(workingLine(page));
    expect(row.height).toBeLessThanOrEqual(pill.height + 1);
    expect(right(line)).toBeLessThanOrEqual(pill.x + 0.5);

    const chips = await chipBoxes(page);
    expect(chips.length).toBe(1);
    for (const chip of chips) {
      expect(right(chip)).toBeLessThanOrEqual(390);
      expect(chip.x).toBeGreaterThanOrEqual(0);
    }
    const overflow = await page.evaluate((layer) => {
      const root = document.documentElement;
      const overlay = document.querySelector(layer);
      return {
        page: root.scrollWidth - root.clientWidth,
        layer:
          overlay === null ? -1 : overlay.scrollWidth - overlay.clientWidth,
      };
    }, OVERLAY);
    expect(overflow.page).toBeLessThanOrEqual(0);
    expect(overflow.layer).toBeLessThanOrEqual(0);
  });
});

test.describe("at a phone's width, with a dock list open", () => {
  test.use({ viewport: { width: 390, height: 844 } });

  for (const section of ["filesChanged", "background"] as const) {
    test(`the status keeps room for its first word and the phone chip stays in view with ${section} open`, async ({
      page,
    }) => {
      await open(page, {
        working: "waiting",
        chips: "many",
        agents: 13,
      });
      await page.locator("[data-dock-phone-chip] button").click();
      await page
        .locator(`[data-testid="chat-dock-switcher-${section}"]`)
        .click();
      await nextFrames(page, 6);

      const room = await workingLine(page)
        .locator(".truncate")
        .evaluate((text) => text.clientWidth);
      expect(
        room,
        "the status text is wide enough to read its first word",
      ).toBeGreaterThanOrEqual(40);
      const chips = await chipBoxes(page);
      expect(chips.length).toBe(1);
      for (const chip of chips) {
        expect(chip.width).toBeGreaterThan(0);
        expect(chip.x).toBeGreaterThanOrEqual(0);
        expect(right(chip)).toBeLessThanOrEqual(390);
      }
      expect(
        (await boxOf(workingLine(page))).width,
        "the status box itself",
      ).toBeGreaterThanOrEqual(room);
    });
  }
});

test.describe("outside a bot's chat, in Detailed view", () => {
  test("the pill sits at the right end of the dock's own band, which the pointer does not pass through", async ({
    page,
  }) => {
    await open(page, {
      working: "agents",
      chips: "many",
      view: "detailed",
      chat: "agent",
    });
    await scrollTranscript(page, "top");
    await picture(page, "detailed-desktop");

    // A non-bot chat has no working line.
    await expect(workingLine(page)).toHaveCount(0);
    const frame = await boxOf(composer(page));
    const pill = await boxOf(page.locator(PILL));
    const chips = await chipBoxes(page);
    expect(chips.length).toBeGreaterThan(1);
    expect(
      near(right(pill), right(frame), RIGHT_END_SLACK),
      `the pill ends at ${String(right(pill))}, the message box at ${String(right(frame))}`,
    ).toBe(true);
    expect(pill.x).toBeGreaterThan(frame.x + 100);
    const stack = await paintedFrom(
      page,
      '[data-testid="chat-lower-dock"] > div',
    );
    expect(stack[0].alpha, "the dock's stack").toBe(1);
    const point = await emptyPointInRow(page, chips[0].y + chips[0].height / 2);
    expect(point.span).toBeGreaterThan(40);
    const hit = await hitsTranscript(page, point);
    expect(
      hit.inTranscript,
      `the pointer at ${String(point.x)},${String(point.y)} reaches ${hit.described}`,
    ).toBe(false);
    expect(
      await page.evaluate(
        ([x, y]) =>
          document
            .elementFromPoint(x, y)
            ?.closest('[data-testid="chat-lower-dock"]') !== null,
        [point.x, point.y] as const,
      ),
      `the pointer there reaches ${hit.described}, not the dock`,
    ).toBe(true);

    expect(await scrollTop(page)).toBe(0);
    await page.mouse.move(point.x, point.y);
    await wheelsDelivered(page, [{ deltaX: 0, deltaY: 240 }], 0);
    await nextFrames(page, 10);
    expect(await scrollTop(page)).toBe(0);

    // On screen too: the transcript's tint shows above the dock, and not at
    // the same point of the row's empty part, which the band covers.
    await tintTranscript(page);
    const overlay = await boxOf(page.locator(OVERLAY));
    expect(await pixelAt(page, { x: point.x, y: overlay.y - 4 })).toEqual(TINT);
    expect(await pixelAt(page, point)).not.toEqual(TINT);
  });
});

for (const width of [1280, 390] as const) {
  test.describe(`the dock frame joined to the message box at ${String(width)}px`, () => {
    test.use({ viewport: { width, height: 720 }, deviceScaleFactor: 1 });

    test("matches the message box width, meets its top with no gap, and squares its top corners only while the frame holds content", async ({
      page,
    }) => {
      await open(page, {
        working: "none",
        chips: "none",
        view: "detailed",
        agents: 0,
        preset: "detailed",
        queue: true,
      });

      const shell = composer(page);
      const dockFrame = page
        .locator('[data-testid="chat-lower-dock"] [data-layout-cluster]')
        .filter({ has: page.getByTestId("queued-message-rows") });
      await expect(dockFrame).toBeVisible();

      const shellBox = await boxOf(shell);
      const frameBox = await boxOf(dockFrame);
      expect(
        Math.abs(frameBox.x - shellBox.x),
        `frame left ${String(frameBox.x)} vs shell left ${String(shellBox.x)}`,
      ).toBeLessThanOrEqual(0.5);
      expect(
        Math.abs(right(frameBox) - right(shellBox)),
        `frame right ${String(right(frameBox))} vs shell right ${String(right(shellBox))}`,
      ).toBeLessThanOrEqual(0.5);
      // `-mb-px` tucks the frame 1px onto the composer border so there is no gap.
      expect(
        shellBox.y - bottom(frameBox),
        `frame bottom ${String(bottom(frameBox))} vs shell top ${String(shellBox.y)}`,
      ).toBeLessThanOrEqual(0.5);
      expect(
        bottom(frameBox) - shellBox.y,
        `frame bottom ${String(bottom(frameBox))} vs shell top ${String(shellBox.y)}`,
      ).toBeLessThanOrEqual(1.5);

      const joinedRadii = await shell.evaluate((element) => {
        const style = getComputedStyle(element);
        return {
          left: style.borderTopLeftRadius,
          right: style.borderTopRightRadius,
        };
      });
      expect(joinedRadii).toEqual({ left: "0px", right: "0px" });

      // Without frame content, the message box keeps rounded top corners.
      await open(page, {
        working: "none",
        chips: "none",
        view: "detailed",
        agents: 0,
        queue: false,
      });
      const unjoinedRadii = await composer(page).evaluate((element) => {
        const style = getComputedStyle(element);
        return {
          left: style.borderTopLeftRadius,
          right: style.borderTopRightRadius,
        };
      });
      expect(unjoinedRadii.left).not.toBe("0px");
      expect(unjoinedRadii.right).not.toBe("0px");
    });
  });
}

test.describe("an open chip list's actions bar", () => {
  test("sits inside the attached panel slot at its top right, above the first row", async ({
    page,
  }) => {
    await open(page, { working: "none", chips: "many", view: "detailed" });
    await page.getByTestId("chat-dock-chip-filesChanged").click();
    await nextFrames(page, 6);

    const slot = page.getByTestId("chat-dock-attached-panel-slot");
    const actions = page.getByTestId("chat-dock-pill-actions");
    const firstRow = page
      .locator(
        '[data-testid="chat-dock-attached-panel"] [data-dock-panel-body] > *',
      )
      .first();

    await expect(slot).toBeVisible();
    await expect(actions).toBeVisible();
    await expect(firstRow).toBeVisible();

    const slotBox = await boxOf(slot);
    const actionsBox = await boxOf(actions);
    const firstRowBox = await boxOf(firstRow);

    // Inside the attached panel slot's rect.
    expect(actionsBox.x).toBeGreaterThanOrEqual(slotBox.x - 0.5);
    expect(actionsBox.y).toBeGreaterThanOrEqual(slotBox.y - 0.5);
    expect(right(actionsBox)).toBeLessThanOrEqual(right(slotBox) + 0.5);
    expect(bottom(actionsBox)).toBeLessThanOrEqual(bottom(slotBox) + 0.5);

    // At the top right of the slot, and above the first row of the list.
    const actionButton = actions.locator("button").last();
    const buttonBox = await boxOf(actionButton);
    expect(right(buttonBox)).toBeGreaterThan(slotBox.x + slotBox.width / 2);
    expect(bottom(actionsBox)).toBeLessThanOrEqual(firstRowBox.y + 0.5);
  });
});

for (const viewport of [
  { width: 667, height: 375 },
  { width: 720, height: 360 },
] as const) {
  test.describe(`short landscape dock frame join at ${String(viewport.width)}x${String(viewport.height)}`, () => {
    test.use({ viewport, deviceScaleFactor: 1 });

    test("matches the message box width, meets its top with no gap, and squares its top corners", async ({
      page,
    }) => {
      await open(page, {
        working: "none",
        chips: "none",
        view: "detailed",
        agents: 0,
        preset: "detailed",
        queue: true,
      });

      const shell = composer(page);
      const dock = page.getByTestId("chat-lower-dock");
      const dockWrapper = dock.locator("..");
      const dockFrame = dock
        .locator("[data-layout-cluster]")
        .filter({ has: page.getByTestId("queued-message-rows") });
      await expect(dockFrame).toBeVisible();

      const shellBox = await boxOf(shell);
      const frameBox = await boxOf(dockFrame);
      const wrapperBox = await boxOf(dockWrapper);

      expect(
        Math.abs(frameBox.x - shellBox.x),
        `frame left ${String(frameBox.x)} vs shell left ${String(shellBox.x)}`,
      ).toBeLessThanOrEqual(0.5);
      expect(
        Math.abs(right(frameBox) - right(shellBox)),
        `frame right ${String(right(frameBox))} vs shell right ${String(right(shellBox))}`,
      ).toBeLessThanOrEqual(0.5);

      const visibleBottom = Math.min(bottom(frameBox), bottom(wrapperBox));
      expect(
        shellBox.y - visibleBottom,
        `visible dock bottom ${String(visibleBottom)} vs shell top ${String(shellBox.y)}`,
      ).toBeLessThanOrEqual(0.5);
      expect(
        visibleBottom - shellBox.y,
        `visible dock bottom ${String(visibleBottom)} vs shell top ${String(shellBox.y)}`,
      ).toBeLessThanOrEqual(1.5);

      const radii = await shell.evaluate((element) => {
        const style = getComputedStyle(element);
        return {
          left: style.borderTopLeftRadius,
          right: style.borderTopRightRadius,
        };
      });
      expect(radii).toEqual({ left: "0px", right: "0px" });
    });
  });
}

test.describe("a notice inside the composer above the box", () => {
  test("shows the delayed reconnect notice below a restored sibling dock", async ({
    page,
  }) => {
    await open(page, {
      working: "none",
      chips: "none",
      view: "detailed",
      agents: 0,
      preset: "detailed",
      queue: true,
      restored: true,
      reconnecting: true,
    });

    await expect(page.locator("[data-opening-chat-dock-pane]")).toBeVisible();
    await expect(page.getByTestId("chat-composer-reconnecting")).toHaveCount(0);
    await expect(
      page.getByText(
        "Reconnecting. Your messages go out when the connection is back.",
        { exact: true },
      ),
    ).toBeVisible();
    await expect(page.locator("[data-opening-chat-dock-pane]")).toBeVisible();
  });

  test("keeps the message box top corners rounded while reconnecting, and squares them when clear", async ({
    page,
  }) => {
    await open(page, {
      working: "none",
      chips: "none",
      view: "detailed",
      agents: 0,
      preset: "detailed",
      queue: true,
      reconnecting: true,
    });

    await expect(page.getByTestId("chat-composer-reconnecting")).toHaveCount(0);
    await expect(page.getByTestId("chat-composer-reconnecting")).toBeVisible();
    const withNotice = await composer(page).evaluate((element) => {
      const style = getComputedStyle(element);
      return {
        left: style.borderTopLeftRadius,
        right: style.borderTopRightRadius,
      };
    });
    expect(withNotice.left).not.toBe("0px");
    expect(withNotice.right).not.toBe("0px");

    await open(page, {
      working: "none",
      chips: "none",
      view: "detailed",
      agents: 0,
      preset: "detailed",
      queue: true,
      reconnecting: false,
    });
    await expect(page.getByTestId("chat-composer-reconnecting")).toHaveCount(0);
    const withoutNotice = await composer(page).evaluate((element) => {
      const style = getComputedStyle(element);
      return {
        left: style.borderTopLeftRadius,
        right: style.borderTopRightRadius,
      };
    });
    expect(withoutNotice).toEqual({ left: "0px", right: "0px" });
  });
});

function expectSameBox(
  actual: Box | null,
  expected: Box | null,
  label: string,
): void {
  if (expected === null) {
    expect(actual, `${label} should be absent`).toBeNull();
    return;
  }
  expect(actual, `${label} should be present`).not.toBeNull();
  if (actual === null) return;
  expect(
    Math.abs(actual.x - expected.x),
    `${label} x: ${String(actual.x)} vs ${String(expected.x)}`,
  ).toBeLessThanOrEqual(0.5);
  expect(
    Math.abs(actual.y - expected.y),
    `${label} y: ${String(actual.y)} vs ${String(expected.y)}`,
  ).toBeLessThanOrEqual(0.5);
  expect(
    Math.abs(actual.width - expected.width),
    `${label} width: ${String(actual.width)} vs ${String(expected.width)}`,
  ).toBeLessThanOrEqual(0.5);
  expect(
    Math.abs(actual.height - expected.height),
    `${label} height: ${String(actual.height)} vs ${String(expected.height)}`,
  ).toBeLessThanOrEqual(0.5);
}

for (const width of [1280, 390] as const) {
  for (const preset of ["compact", "detailed"] as const) {
    test.describe(`bot worker line parity between Focus and Detailed at ${String(width)}px (${preset} preset)`, () => {
      test.use({ viewport: { width, height: 800 }, deviceScaleFactor: 1 });

      test("keeps Workers and Failed first, status left of the pill, and identical geometry across views", async ({
        page,
      }) => {
        const readBoxes = async () => ({
          status: await boxOf(workingLine(page)),
          pill: await boxOf(page.locator(PILL)),
          frame: await page.getByTestId("chat-dock-frame").boundingBox(),
          composer: await boxOf(composer(page)),
        });

        await open(page, {
          working: "agents",
          agents: 3,
          failed: 1,
          chips: "many",
          view: "bots",
          preset,
        });
        const botsBoxes = await readBoxes();

        await open(page, {
          working: "agents",
          agents: 3,
          failed: 1,
          chips: "many",
          view: "detailed",
          preset,
        });
        const detailedBoxes = await readBoxes();

        const testIds = await page
          .locator(CHIPS)
          .evaluateAll((nodes) =>
            nodes.map((node) => node.getAttribute("data-testid")),
          );
        if (width >= 600) {
          expect(testIds.slice(0, 2)).toEqual([
            "courier-workers-chip",
            "courier-failed-workers-chip",
          ]);
        } else {
          expect(testIds).toEqual(["courier-failed-workers-chip"]);
        }
        await expect(
          page.getByTestId("chat-dock-chip-activeAgents"),
        ).toHaveCount(0);
        expect(right(detailedBoxes.status)).toBeLessThanOrEqual(
          detailedBoxes.pill.x + 0.5,
        );

        expectSameBox(detailedBoxes.status, botsBoxes.status, "status");
        expectSameBox(detailedBoxes.pill, botsBoxes.pill, "pill");
        expectSameBox(detailedBoxes.frame, botsBoxes.frame, "frame");
        expectSameBox(detailedBoxes.composer, botsBoxes.composer, "composer");
      });
    });
  }
}

test("opening Workers keeps every stop clear of the toggle's original position", async ({
  page,
}) => {
  for (const shape of ["compact", "detailed", "bot"] as const) {
    await open(page, {
      chat: shape === "bot" ? "bot" : "agent",
      view: "detailed",
      preset: shape === "detailed" ? "detailed" : "compact",
      working: "agents",
      chips: "none",
    });

    const toggle =
      shape === "detailed"
        ? page.getByRole("button", { name: "Workers, 3 working" })
        : page.locator(CHIPS);
    const folded = await boxOf(toggle);
    if (shape === "detailed") {
      const stopAll = await boxOf(page.getByTestId("agent-stop-all"));
      expect.soft(stopAll.x - right(folded)).toBeGreaterThanOrEqual(12);
    }

    await toggle.click();
    const list =
      shape === "bot"
        ? page.locator('[data-worker-list="working"]')
        : page.getByTestId("active-agents-list");
    const stops = list.getByRole("button", { name: /^Stop\b/ });
    await expect(stops).toHaveCount(4);
    for (const stop of await stops.all()) {
      const button = await boxOf(stop);
      const gap = Math.max(folded.x - right(button), button.x - right(folded));
      expect.soft(gap).toBeGreaterThanOrEqual(12);
    }

    if (shape !== "detailed") {
      // The chip moves up, leaving an inert part of the last row beneath it.
      const last = list
        .locator(shape === "bot" ? '[data-testid="courier-worker-row"]' : "li")
        .last();
      const x = folded.x + folded.width / 2;
      const y = folded.y + folded.height / 2;
      expect
        .soft(
          await last.evaluate(
            (row, point) =>
              row.contains(document.elementFromPoint(point.x, point.y)),
            { x, y },
          ),
        )
        .toBe(true);
      await page.mouse.click(x, y);
      await nextFrames(page, 2);
      expect(
        await page.evaluate(() => window.__lowerDock?.openedChats()),
      ).toEqual([]);
      expect(await page.evaluate(() => window.__lowerDock?.stops())).toEqual(
        [],
      );
    }
  }
});

test.describe("Stop all in the open working workers list", () => {
  for (const view of ["bots", "detailed"] as const) {
    test(`is visible at the working list's top right in ${view} view`, async ({
      page,
    }) => {
      await open(page, {
        working: "agents",
        agents: 3,
        failed: 1,
        chips: "many",
        list: "working",
        view,
      });

      const list = page.locator('[data-worker-list="working"]');
      const stopAll = page.getByTestId("courier-workers-stop-all");
      const firstRow = list
        .locator('[data-testid="courier-worker-row"]')
        .first();
      await expect(list).toBeVisible();
      await expect(stopAll).toBeVisible();
      await expect(firstRow).toBeVisible();

      const listBox = await boxOf(list);
      const stopAllBox = await boxOf(stopAll);
      const firstRowBox = await boxOf(firstRow);

      expect(stopAllBox.x).toBeGreaterThanOrEqual(listBox.x - 0.5);
      expect(stopAllBox.y).toBeGreaterThanOrEqual(listBox.y - 0.5);
      expect(right(stopAllBox)).toBeLessThanOrEqual(right(listBox) + 0.5);
      expect(right(stopAllBox)).toBeGreaterThan(listBox.x + listBox.width / 2);
      expect(bottom(stopAllBox)).toBeLessThanOrEqual(firstRowBox.y + 0.5);
    });
  }
});

for (const preset of ["compact", "detailed"] as const) {
  test.describe(`Stop all touch hit target at 390x800 (${preset} preset)`, () => {
    test.use({
      viewport: { width: 390, height: 800 },
      deviceScaleFactor: 1,
      isMobile: true,
      hasTouch: true,
    });

    test("keeps Stop all clear of the first worker row so tapping just below the boundary never stops workers, while tapping Stop all does", async ({
      page,
    }) => {
      await open(page, {
        working: "agents",
        agents: 3,
        failed: 0,
        chips: "many",
        list: "working",
        view: "detailed",
        preset,
      });

      expect(
        await page.evaluate(() => matchMedia("(pointer: coarse)").matches),
        "coarse pointer premise must hold",
      ).toBe(true);

      const stopAllRow = page.getByTestId("courier-workers-stop-all-row");
      const stopAll = page.getByTestId("courier-workers-stop-all");
      const firstRow = page
        .locator(
          '[data-worker-list="working"] [data-testid="courier-worker-row"]',
        )
        .first();
      await expect(stopAllRow).toBeVisible();
      await expect(stopAll).toBeVisible();
      await expect(firstRow).toBeVisible();

      const stopAllRowBox = await boxOf(stopAllRow);
      const stopAllBox = await boxOf(stopAll);
      const firstRowBox = await boxOf(firstRow);

      expect(
        bottom(stopAllRowBox),
        `Stop all row bottom ${String(bottom(stopAllRowBox))} overlaps first row top ${String(firstRowBox.y)}`,
      ).toBeLessThanOrEqual(firstRowBox.y + 0.5);

      await page.evaluate(() => {
        window.__lowerDock?.clearStops();
      });

      // Count clicks directly on Stop all so a tap on the first row's own
      // Stop button is distinguished from Stop all.
      await page.evaluate(() => {
        const button = document.querySelector(
          '[data-testid="courier-workers-stop-all"]',
        );
        if (button instanceof HTMLElement) {
          button.dataset.stopAllClicks = "0";
          button.addEventListener("click", () => {
            button.dataset.stopAllClicks = String(
              Number(button.dataset.stopAllClicks ?? "0") + 1,
            );
          });
        }
      });

      // Tap inside the first worker row at 2 px and 4.5 px below its top edge,
      // directly under Stop all's horizontal centre: neither may click Stop all.
      const tapX = stopAllBox.x + stopAllBox.width / 2;
      for (const offset of [2, 4.5] as const) {
        await page.evaluate(() => {
          window.__lowerDock?.clearStops();
        });
        await page.touchscreen.tap(tapX, firstRowBox.y + offset);
        await nextFrames(page, 6);
        await expect(stopAll).toHaveAttribute("data-stop-all-clicks", "0");
        const stopsAfterRowTap = await page.evaluate(() =>
          (window.__lowerDock?.stops() ?? []).map((s) => s.agentId),
        );
        expect(
          stopsAfterRowTap.includes("chat-lower-dock-bot"),
          `tap at firstRowBox.y + ${String(offset)} should not stop the bot`,
        ).toBe(false);
      }

      // Tapping the centre of Stop all itself clicks it and dispatches one
      // cascading stop for the bot itself.
      await page.evaluate(() => {
        window.__lowerDock?.clearStops();
      });
      await page.touchscreen.tap(tapX, stopAllBox.y + stopAllBox.height / 2);
      await expect(stopAll).toHaveAttribute("data-stop-all-clicks", "1");
      await expect
        .poll(() => page.evaluate(() => window.__lowerDock?.stops() ?? []))
        .toEqual([
          {
            epicId: "epic-lower-dock",
            agentId: "chat-lower-dock-bot",
            cascade: true,
          },
        ]);
    });
  });
}

test.describe("worker row touch hit target at 390x800", () => {
  test.use({
    viewport: { width: 390, height: 800 },
    deviceScaleFactor: 1,
    isMobile: true,
    hasTouch: true,
  });

  test("opens the worker when tapping empty space on its row, while tapping Stop only stops it", async ({
    page,
  }) => {
    await open(page, {
      working: "agents",
      agents: 3,
      failed: 0,
      chips: "many",
      list: "working",
      view: "bots",
    });

    expect(
      await page.evaluate(() => matchMedia("(pointer: coarse)").matches),
      "coarse pointer premise must hold",
    ).toBe(true);

    const list = page.locator('[data-worker-list="working"]');
    const firstRow = list.locator('[data-testid="courier-worker-row"]').first();
    const title = firstRow.getByRole("button", { name: "Filler agent 1" });
    const state = firstRow.getByText("Working");
    const stop = firstRow.getByRole("button", { name: "Stop" });
    await expect(list).toBeVisible();
    await expect(firstRow).toBeVisible();
    await expect(title).toBeVisible();
    await expect(state).toBeVisible();
    await expect(stop).toBeVisible();

    const rowBox = await boxOf(firstRow);
    const titleBox = await boxOf(title);
    const stateBox = await boxOf(state);
    const stopBox = await boxOf(stop);

    await page.evaluate(() => {
      window.__lowerDock?.clearStops();
    });

    // Tapping Stop dispatches the stop without opening the worker or closing the list.
    await page.touchscreen.tap(
      Math.round(stopBox.x + stopBox.width / 2),
      Math.round(stopBox.y + stopBox.height / 2),
    );
    await expect
      .poll(() => page.evaluate(() => window.__lowerDock?.stops() ?? []))
      .toEqual([
        {
          epicId: "epic-lower-dock",
          agentId: "agent-lower-dock-1",
          cascade: true,
        },
      ]);
    await expect(list).toBeVisible();
    expect(
      await page.evaluate(() => window.__lowerDock?.openedChats() ?? []),
    ).toEqual([]);

    // Tapping empty space between the title button and the state text opens
    // the worker and closes the list.
    expect(stateBox.x - right(titleBox)).toBeGreaterThan(20);
    const emptyPoint = {
      x: Math.round((right(titleBox) + stateBox.x) / 2),
      y: Math.round(rowBox.y + rowBox.height / 2),
    };
    const hitInEmptyRowSpace = await page.evaluate(
      ([x, y]) => {
        const hit = document.elementFromPoint(x, y);
        return (
          hit !== null &&
          hit.closest('[data-testid="courier-worker-row"]') !== null &&
          hit.closest("button") === null
        );
      },
      [emptyPoint.x, emptyPoint.y] as const,
    );
    expect(hitInEmptyRowSpace).toBe(true);

    await page.touchscreen.tap(emptyPoint.x, emptyPoint.y);
    await expect(list).toHaveCount(0);
    await expect
      .poll(() => page.evaluate(() => window.__lowerDock?.openedChats() ?? []))
      .toEqual(["agent-lower-dock-1"]);
  });

  test("does not open the worker when a Stop waiting on its reply is tapped again", async ({
    page,
  }) => {
    await open(page, {
      working: "agents",
      agents: 3,
      failed: 0,
      chips: "many",
      list: "working",
      view: "bots",
    });

    expect(
      await page.evaluate(() => matchMedia("(pointer: coarse)").matches),
      "coarse pointer premise must hold",
    ).toBe(true);

    const list = page.locator('[data-worker-list="working"]');
    const firstRow = list.locator('[data-testid="courier-worker-row"]').first();
    const stop = firstRow.getByRole("button", { name: "Stop" });
    await expect(list).toBeVisible();
    await expect(firstRow).toBeVisible();
    await expect(stop).toBeVisible();

    const stopBox = await boxOf(stop);
    const stopPoint = {
      x: Math.round(stopBox.x + stopBox.width / 2),
      y: Math.round(stopBox.y + stopBox.height / 2),
    };

    await page.evaluate(() => {
      window.__lowerDock?.clearStops();
      window.__lowerDock?.holdStops();
    });

    await page.touchscreen.tap(stopPoint.x, stopPoint.y);
    await expect
      .poll(() => page.evaluate(() => window.__lowerDock?.stops() ?? []))
      .toEqual([
        {
          epicId: "epic-lower-dock",
          agentId: "agent-lower-dock-1",
          cascade: true,
        },
      ]);
    await expect(stop).toBeDisabled();

    await page.touchscreen.tap(stopPoint.x, stopPoint.y);
    await nextFrames(page, 4);
    expect(
      await page.evaluate(() => window.__lowerDock?.stops() ?? []),
    ).toHaveLength(1);
    expect(
      await page.evaluate(() => window.__lowerDock?.openedChats() ?? []),
    ).toEqual([]);
    await expect(list).toBeVisible();

    await page.evaluate(() => {
      window.__lowerDock?.releaseStops();
    });
  });
});

test.describe("worker row mouse press guards at desktop width", () => {
  test("opens the worker when clicking empty space on its row", async ({
    page,
  }) => {
    await open(page, {
      working: "agents",
      agents: 3,
      failed: 0,
      chips: "many",
      list: "working",
      view: "bots",
    });

    const list = page.locator('[data-worker-list="working"]');
    const firstRow = list.locator('[data-testid="courier-worker-row"]').first();
    const title = firstRow.getByRole("button", { name: "Filler agent 1" });
    const state = firstRow.getByText("Working");
    await expect(list).toBeVisible();
    await expect(title).toBeVisible();
    await expect(state).toBeVisible();

    const rowBox = await boxOf(firstRow);
    const titleBox = await boxOf(title);
    const stateBox = await boxOf(state);
    expect(stateBox.x - right(titleBox)).toBeGreaterThan(20);

    const emptyPoint = {
      x: Math.round((right(titleBox) + stateBox.x) / 2),
      y: Math.round(rowBox.y + rowBox.height / 2),
    };
    const hitInEmptyRowSpace = await page.evaluate(
      ([x, y]) => {
        const hit = document.elementFromPoint(x, y);
        return (
          hit !== null &&
          hit.closest('[data-testid="courier-worker-row"]') !== null &&
          hit.closest("button, [data-row-control]") === null
        );
      },
      [emptyPoint.x, emptyPoint.y] as const,
    );
    expect(hitInEmptyRowSpace).toBe(true);

    await page.mouse.click(emptyPoint.x, emptyPoint.y);
    await expect(list).toHaveCount(0);
    await expect
      .poll(() => page.evaluate(() => window.__lowerDock?.openedChats() ?? []))
      .toEqual(["agent-lower-dock-1"]);
  });

  test("does not open or double-stop when clicking a disabled Stop button while its stop is pending", async ({
    page,
  }) => {
    await open(page, {
      working: "agents",
      agents: 3,
      failed: 0,
      chips: "many",
      list: "working",
      view: "bots",
    });

    const list = page.locator('[data-worker-list="working"]');
    const firstRow = list.locator('[data-testid="courier-worker-row"]').first();
    const stop = firstRow.getByRole("button", { name: "Stop" });
    await expect(list).toBeVisible();
    await expect(stop).toBeVisible();

    const stopBox = await boxOf(stop);
    const stopPoint = {
      x: Math.round(stopBox.x + stopBox.width / 2),
      y: Math.round(stopBox.y + stopBox.height / 2),
    };

    await page.evaluate(() => {
      window.__lowerDock?.clearStops();
      window.__lowerDock?.holdStops();
    });

    await page.mouse.click(stopPoint.x, stopPoint.y);
    await expect
      .poll(() => page.evaluate(() => window.__lowerDock?.stops() ?? []))
      .toEqual([
        {
          epicId: "epic-lower-dock",
          agentId: "agent-lower-dock-1",
          cascade: true,
        },
      ]);
    await expect(stop).toBeDisabled();

    await page.mouse.click(stopPoint.x, stopPoint.y);
    await nextFrames(page, 4);
    expect(
      await page.evaluate(() => window.__lowerDock?.openedChats() ?? []),
    ).toEqual([]);
    await expect(list).toBeVisible();
    expect(
      await page.evaluate(() => window.__lowerDock?.stops() ?? []),
    ).toHaveLength(1);

    await page.evaluate(() => {
      window.__lowerDock?.releaseStops();
    });
  });

  test("does not open or stop when pressing Stop and releasing off it on the row", async ({
    page,
  }) => {
    await open(page, {
      working: "agents",
      agents: 3,
      failed: 0,
      chips: "many",
      list: "working",
      view: "bots",
    });

    const list = page.locator('[data-worker-list="working"]');
    const firstRow = list.locator('[data-testid="courier-worker-row"]').first();
    const stop = firstRow.getByRole("button", { name: "Stop" });
    await expect(list).toBeVisible();
    await expect(stop).toBeVisible();

    const stopBox = await boxOf(stop);
    const stopPoint = {
      x: Math.round(stopBox.x + stopBox.width / 2),
      y: Math.round(stopBox.y + stopBox.height / 2),
    };
    const offStopX = Math.round(stopBox.x - 6);
    const offStopHitsRow = await page.evaluate(
      ([x, y]) => {
        const hit = document.elementFromPoint(x, y);
        return (
          hit !== null &&
          hit.closest('[data-testid="courier-worker-row"]') !== null &&
          hit.closest("button, [data-row-control]") === null
        );
      },
      [offStopX, stopPoint.y] as const,
    );
    expect(offStopHitsRow).toBe(true);

    await page.evaluate(() => {
      window.__lowerDock?.clearStops();
    });

    await page.mouse.move(stopPoint.x, stopPoint.y);
    await page.mouse.down();
    await page.mouse.move(offStopX, stopPoint.y);
    await page.mouse.up();
    await nextFrames(page, 4);

    expect(
      await page.evaluate(() => window.__lowerDock?.stops() ?? []),
    ).toEqual([]);
    expect(
      await page.evaluate(() => window.__lowerDock?.openedChats() ?? []),
    ).toEqual([]);
    await expect(list).toBeVisible();
  });

  test("does not open when dragging across a row's state text", async ({
    page,
  }) => {
    await open(page, {
      working: "agents",
      agents: 3,
      failed: 0,
      chips: "many",
      list: "working",
      view: "bots",
    });

    const list = page.locator('[data-worker-list="working"]');
    const firstRow = list.locator('[data-testid="courier-worker-row"]').first();
    const state = firstRow.getByText("Working");
    await expect(list).toBeVisible();
    await expect(state).toBeVisible();

    const stateBox = await boxOf(state);
    const startX = Math.round(stateBox.x + 2);
    const midY = Math.round(stateBox.y + stateBox.height / 2);

    await page.mouse.move(startX, midY);
    await page.mouse.down();
    await page.mouse.move(startX + 30, midY, { steps: 6 });
    await page.mouse.up();
    await nextFrames(page, 4);

    expect(
      await page.evaluate(() => window.__lowerDock?.openedChats() ?? []),
    ).toEqual([]);
    await expect(list).toBeVisible();
  });

  test("does not open the covered row when clicking an open title tooltip", async ({
    page,
  }) => {
    await open(page, {
      working: "agents",
      agents: 3,
      failed: 0,
      chips: "many",
      list: "working",
      view: "bots",
    });

    const list = page.locator('[data-worker-list="working"]');
    const workerRows = list.locator('[data-testid="courier-worker-row"]');
    await expect(workerRows).toHaveCount(3);

    await workerRows.nth(2).getByRole("button").first().hover();
    const tooltip = page.locator('[data-slot="tooltip-content"]').first();
    await expect(tooltip).toBeVisible();
    await expect(tooltip).toContainText("Open this worker");

    const tooltipBox = await boxOf(tooltip);
    const clickPoint = {
      x: Math.round(tooltipBox.x + tooltipBox.width / 2),
      y: Math.round(tooltipBox.y + tooltipBox.height / 2),
    };
    const rowBoxes = [
      await boxOf(workerRows.nth(0)),
      await boxOf(workerRows.nth(1)),
      await boxOf(workerRows.nth(2)),
    ];
    const coversWorkerRow = rowBoxes.some(
      (box) =>
        clickPoint.x >= box.x &&
        clickPoint.x <= right(box) &&
        clickPoint.y >= box.y &&
        clickPoint.y <= bottom(box),
    );
    expect(
      coversWorkerRow,
      `tooltip centre (${String(clickPoint.x)}, ${String(clickPoint.y)}) should cover a worker row`,
    ).toBe(true);

    await workerRows.nth(0).dispatchEvent("pointerdown", {
      button: 0,
      clientX: clickPoint.x,
      clientY: clickPoint.y,
      pointerId: 1,
      pointerType: "mouse",
      isPrimary: true,
    });
    await workerRows.nth(0).dispatchEvent("pointerup", {
      button: 0,
      clientX: clickPoint.x,
      clientY: clickPoint.y,
      pointerId: 1,
      pointerType: "mouse",
      isPrimary: true,
    });
    await workerRows.nth(0).dispatchEvent("click", {
      clientX: clickPoint.x,
      clientY: clickPoint.y,
    });
    await nextFrames(page, 4);

    expect(
      await page.evaluate(() => window.__lowerDock?.openedChats() ?? []),
    ).toEqual([]);
    await expect(list).toBeVisible();
  });
});
