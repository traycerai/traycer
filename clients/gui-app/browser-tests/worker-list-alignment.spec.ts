import { expect, test, type Locator, type Page } from "@playwright/test";

import { fixture, nextFrames } from "./support/fixtures.ts";

// The worker lists above a bot's message box (the working list and the failed
// list) as columns every row shares, and the muted working line beside the
// chips. The fixture seeds six working workers (Claude, Codex, an unknown
// harness and none; titles from three characters to exactly 120; a short
// doing line, one of about 150 characters, and waiting) and four failed ones.
// Layout is read from boundingBox and computed style, never from a picture;
// the shots test only saves pictures.

const LONG_TITLE =
  "MIGRATE THE BILLING SERVICE TO THE NEW LEDGER SCHEMA AND BACKFILL EVERY HISTORICAL INVOICE BEFORE MONTH-END CLOSE MMMMMM";

const ROWS = '[data-testid="courier-worker-row"]';
const STATUS = '[data-testid="courier-working-status"]';
const TILE = '[data-testid="wla-tile"]';

const SIDE = process.env["WLA_SIDE"] ?? "after";

type ListName = "working" | "failed";
type Theme = "light" | "dark";

function workerList(page: Page, list: ListName): Locator {
  const dataList = page.locator(`[data-worker-list="${list}"]`);
  if ((page.viewportSize()?.width ?? 768) < 768) {
    return page.getByRole("tabpanel").and(dataList);
  }
  return page.getByRole("group", {
    name: list === "working" ? "Workers working" : "Workers failed",
  });
}

interface OpenOptions {
  readonly list: ListName;
  readonly theme: Theme;
  /** Width of the row the line sits in, 0 for the whole page. */
  readonly tile: number;
  readonly waiting: boolean;
  /** `11` seeds the eleven-row working list. */
  readonly rows: 6 | 11;
  /** Every working worker has a Stop, a short title and a one-line state. */
  readonly stops: boolean;
  /** The page's text size in pixels; 15 is the app's default. */
  readonly root: number;
  /** The bot's own step, a `CourierBotDoing`. */
  readonly doing: string;
}

async function open(page: Page, options: Partial<OpenOptions>): Promise<void> {
  const query = new URLSearchParams({
    list: options.list ?? "working",
    theme: options.theme ?? "dark",
    tile: String(options.tile ?? 0),
    doing: options.doing ?? "thinking",
    waiting: options.waiting === true ? "1" : "0",
    rows: String(options.rows ?? 6),
    root: String(options.root ?? 15),
    ...(options.stops === true ? { stops: "all" } : {}),
  });
  await page.goto(`${fixture("worker-list-alignment")}?${query.toString()}`);
  await expect(workerList(page, options.list ?? "working")).toBeVisible();
  await nextFrames(page, 4);
}

interface Rect {
  readonly x: number;
  readonly y: number;
  readonly width: number;
  readonly height: number;
  readonly right: number;
}

/** A text's first visible start, its line count, and what clips it. */
interface TextReading {
  readonly text: string;
  /** Where the first character starts (a Range over the text, not a box). */
  readonly x: number;
  readonly lines: number;
  /** The middle of the first line. */
  readonly midY: number;
  /** Of the element holding the text, to tell a cut line from a whole one. */
  readonly scrollWidth: number;
  readonly clientWidth: number;
  /** The visible line boxes: the Range's, clipped to the element holding the text. */
  readonly boxes: ReadonlyArray<Rect>;
}

interface RowReading {
  readonly row: Rect;
  readonly icon: Rect | null;
  /** The row's own child that holds the title button. */
  readonly titleCell: Rect;
  readonly title: TextReading;
  /** The row's own child that holds the state wording. */
  readonly state: Rect;
  /** Where the typing dots of a worker in a turn start; `null` for the rest. */
  readonly dotsX: number | null;
  /** The state wording (the host's line, "Working", "Waiting", "Failed"). */
  readonly doing: TextReading;
}

/**
 * Every row of the open list, as the page lays it out now. Cells are found by
 * what they hold (the row's first icon, its title button, the `<small>` with
 * the state wording) and not by where the markup puts them, so the same
 * reading works on the grid of subgrid rows and on the older flex rows.
 */
function readRows(page: Page): Promise<ReadonlyArray<RowReading>> {
  return page.evaluate((selector) => {
    const rect = (element: Element): Rect => {
      const box = element.getBoundingClientRect();
      return {
        x: box.x,
        y: box.y,
        width: box.width,
        height: box.height,
        right: box.right,
      };
    };
    const textOf = (element: Element): TextReading => {
      const walker = document.createTreeWalker(element, NodeFilter.SHOW_TEXT);
      const node = walker.nextNode();
      if (node === null || node.parentElement === null) {
        throw new Error("no text in a row");
      }
      const range = document.createRange();
      range.selectNodeContents(node);
      // A clamped or cut line still has its hidden lines in the Range, so
      // only what the element shows counts.
      const clip = node.parentElement.getBoundingClientRect();
      const visible = Array.from(range.getClientRects()).flatMap((box) => {
        const left = Math.max(box.left, clip.left);
        const right = Math.min(box.right, clip.right);
        const top = Math.max(box.top, clip.top);
        const bottom = Math.min(box.bottom, clip.bottom);
        return right - left > 0.5 && bottom - top > 1
          ? [
              {
                x: left,
                y: top,
                width: right - left,
                height: bottom - top,
                right,
              },
            ]
          : [];
      });
      const rects = visible.map((box) => ({
        left: box.x,
        top: box.y,
        height: box.height,
      }));
      const first = rects.at(0);
      if (first === undefined) throw new Error("text without a box");
      return {
        text: element.textContent,
        x: first.left,
        lines: new Set(rects.map((box) => Math.round(box.top))).size,
        midY: first.top + first.height / 2,
        boxes: visible,
        scrollWidth: node.parentElement.scrollWidth,
        clientWidth: node.parentElement.clientWidth,
      };
    };
    const childHolding = (row: Element, inner: Element): Element => {
      let current: Element | null = inner;
      while (current !== null && current.parentElement !== row) {
        current = current.parentElement;
      }
      if (current === null) throw new Error("a cell is outside its row");
      return current;
    };
    return Array.from(document.querySelectorAll(selector)).map((row) => {
      const button = row.querySelector("button");
      const small = row.querySelector("small");
      if (button === null || small === null) {
        throw new Error("a row has no title button or no state wording");
      }
      const icon = row.querySelector("svg, img");
      const stateCell = childHolding(row, small);
      const dots =
        row.getAttribute("data-worker-state") === "working"
          ? stateCell.firstElementChild
          : null;
      const doing = textOf(small);
      return {
        row: rect(row),
        icon: icon === null ? null : rect(icon),
        titleCell: rect(childHolding(row, button)),
        title: textOf(button),
        state: rect(stateCell),
        dotsX: dots === null ? null : dots.getBoundingClientRect().left,
        doing,
      };
    });
  }, ROWS);
}

function spread(values: ReadonlyArray<number>): number {
  return Math.max(...values) - Math.min(...values);
}

function stopOf(page: Page, index: number) {
  return page.locator(ROWS).nth(index).getByRole("button", { name: "Stop" });
}

// ---------------------------------------------------------------------------
// Claims 1-7: the layout, at three sizes and in both lists, with a mouse.
// ---------------------------------------------------------------------------

const SIZES = [
  { name: "1280", viewport: { width: 1280, height: 800 }, tile: 0, wide: true },
  {
    name: "320-tile",
    viewport: { width: 1280, height: 800 },
    tile: 320,
    wide: false,
  },
  { name: "390", viewport: { width: 390, height: 844 }, tile: 0, wide: false },
] as const;

const ROOTS = [15, 20] as const;

for (const root of ROOTS) {
  for (const size of SIZES) {
    for (const list of ["working", "failed"] as const) {
      test.describe(`${list} list at ${size.name}, root ${String(root)}, mouse`, () => {
        test.use({ viewport: size.viewport, deviceScaleFactor: 1 });

        test("rows share one height, states one x, icons one x and size", async ({
          page,
        }) => {
          await open(page, { list, tile: size.tile, root });
          const rows = await readRows(page);
          expect(rows.length).toBe(list === "working" ? 6 : 4);

          // 1. Every row has the same height.
          expect(
            spread(rows.map((r) => r.row.height)),
            `row heights ${rows.map((r) => String(r.row.height)).join(", ")}`,
          ).toBeLessThanOrEqual(0.5);

          // C. With a mouse a one-line row is 2rem tall (30px at 15, 40 at 20),
          // and every row here is one line.
          if (size.wide) {
            expect(
              rows[0]?.row.height ?? Number.NaN,
              `row height against 2rem at root ${String(root)}`,
            ).toBeCloseTo(2 * root, 0);
            expect(
              spread(rows.map((r) => r.doing.x)),
              `state words x, waiting rows included: ${rows.map((r) => String(r.doing.x)).join(", ")}`,
            ).toBeLessThanOrEqual(0.5);
          }

          // 2. The state's words (a Range over the text) start at one x on
          // every row, within 1px, and so do the dots of the working rows.
          expect(
            spread(rows.map((r) => r.doing.x)),
            `state words x ${rows.map((r) => String(r.doing.x)).join(", ")}`,
          ).toBeLessThanOrEqual(1);
          const dots = rows.flatMap((r) => (r.dotsX === null ? [] : [r.dotsX]));
          expect(dots.length).toBe(list === "working" ? 4 : 0);
          if (dots.length > 0) {
            expect(
              spread(dots),
              `dots x ${dots.join(", ")}`,
            ).toBeLessThanOrEqual(1);
          }

          // 6. One left x and one size (1rem) for the icons, each centred in the
          // row's 2rem.
          expect(
            spread(rows.map((r) => r.icon?.x ?? Number.NaN)),
          ).toBeLessThanOrEqual(0.5);
          for (const [index, r] of rows.entries()) {
            if (r.icon === null)
              throw new Error(`row ${String(index)}: no icon`);
            expect(r.icon.width, `row ${String(index)} icon width`).toBeCloseTo(
              root,
              0,
            );
            expect(
              r.icon.height,
              `row ${String(index)} icon height`,
            ).toBeCloseTo(root, 0);
            const centre = r.icon.y + r.icon.height / 2;
            expect(
              Math.abs(centre - (r.row.y + root)),
              `row ${String(index)} icon centre ${String(centre)} against ${String(r.row.y + root)}`,
            ).toBeLessThanOrEqual(1);
            // The title starts at least 8px right of its icon.
            expect(
              r.title.x - r.icon.right,
              `row ${String(index)} title gap`,
            ).toBeGreaterThanOrEqual(8);
          }
        });

        test("the 120-character title is one line, cut where it runs out of room, named in full", async ({
          page,
        }) => {
          expect(LONG_TITLE.length).toBe(120);
          await open(page, { list, tile: size.tile, root });
          const rows = await readRows(page);
          const long = rows.find((r) => r.title.text === LONG_TITLE);
          if (long === undefined)
            throw new Error("the long title is not drawn");
          const short = rows.find((r) => r.title.text.length < 5);
          if (short === undefined)
            throw new Error("the short title is not drawn");

          // 3. One line, however much is cut.
          for (const r of [long, short]) {
            expect(r.title.lines, `${r.title.text} lines`).toBe(1);
          }
          // Cut where the room runs out. On the wide page the state column
          // stays narrow whatever the states say, so 120 characters can fit.
          if (!size.wide) {
            expect(long.title.scrollWidth).toBeGreaterThan(
              long.title.clientWidth,
            );
          }
          expect(short.title.scrollWidth).toBeLessThanOrEqual(
            short.title.clientWidth,
          );

          const button = page.getByRole("button", {
            name: LONG_TITLE,
            exact: true,
          });
          await expect(button).toHaveCount(1);

          // The tooltip, on hover and then on keyboard focus, holds the full
          // title and says it opens the worker.
          await button.hover();
          const tooltip = page.getByRole("tooltip").first();
          await expect(tooltip).toContainText(LONG_TITLE);
          await expect(tooltip).toContainText("Open this worker");

          // The keyboard half, on a fresh page: no tooltip left from the hover.
          await open(page, { list, tile: size.tile, root });
          for (let step = 0; step < 20; step += 1) {
            await page.keyboard.press("Tab");
            if (
              await button.evaluate((node) => node === document.activeElement)
            )
              break;
          }
          await expect(button).toBeFocused();
          await expect(page.getByRole("tooltip").first()).toContainText(
            LONG_TITLE,
          );
        });

        test("hovering a row moves no row and no state cell", async ({
          page,
        }) => {
          await open(page, { list, tile: size.tile, root });
          const before = await readRows(page);
          const target = page.locator(ROWS).nth(1);
          const box = await target.boundingBox();
          if (box === null) throw new Error("no row box");
          await page.mouse.move(box.x + box.width - 2, box.y + 2);
          if (list === "working") {
            await expect(stopOf(page, 1)).toHaveCount(1);
            await expect
              .poll(() =>
                stopOf(page, 1)
                  .locator("xpath=..")
                  .evaluate((node) => getComputedStyle(node).opacity),
              )
              .toBe("1");
          }
          const after = await readRows(page);
          for (const [index, r] of before.entries()) {
            const now = after.at(index);
            if (now === undefined) throw new Error("a row went away");
            expect(now.row, `row ${String(index)}`).toEqual(r.row);
            expect(now.state, `state ${String(index)}`).toEqual(r.state);
            expect(now.titleCell, `title ${String(index)}`).toEqual(
              r.titleCell,
            );
          }
        });

        if (list === "working") {
          test("a 150-character doing line is one cut line and leaves the title room", async ({
            page,
          }) => {
            await open(page, { list, tile: size.tile, root });
            const rows = await readRows(page);
            const long = rows.find((r) => r.title.text === "Fix");
            if (long === undefined) {
              throw new Error("the long doing line is not drawn");
            }
            // 4. One line, cut.
            expect(long.doing.lines).toBe(1);
            expect(long.doing.scrollWidth).toBeGreaterThan(
              long.doing.clientWidth,
            );
            // Where the row is wide the title column keeps 40% of it. On a phone
            // or in a narrow tile the icon, the gaps and Stop take much of the
            // 60% the state leaves, so there the rule is the product's own: the
            // state column takes at most 40% of the row, and the title column
            // has a floor (72px at root 15, a fifth of the row at a larger root).
            for (const [index, r] of rows.entries()) {
              const widths = `row ${String(index)}: row ${String(r.row.width)}, state ${String(r.state.width)}, title ${String(r.titleCell.width)}`;
              if (size.wide) {
                expect(r.titleCell.width, widths).toBeGreaterThanOrEqual(
                  r.row.width * 0.4 - 1,
                );
              } else {
                expect(r.state.width, widths).toBeLessThanOrEqual(
                  r.row.width * 0.4 + 1,
                );
                // At the app's own text size the title column is at least
                // 72px; at a larger one the icon, gaps and Stop (all in rems)
                // take more of the row, so the floor is a fifth of it.
                expect(r.titleCell.width, widths).toBeGreaterThanOrEqual(
                  root === 15 ? 72 : r.row.width * 0.2,
                );
              }
            }
          });
        }
      });
    }
  }
}

/**
 * Asserts the page is in its touch layout: a coarse pointer and a first worker
 * row of at least 44px. Called just before a touch picture, so a picture of
 * the mouse layout cannot pass as the phone's.
 */
async function expectTouchLayout(page: Page): Promise<void> {
  expect(
    await page.evaluate(() => matchMedia("(pointer: coarse)").matches),
    "the page reads a coarse pointer",
  ).toBe(true);
  const first = await page.locator(ROWS).first().boundingBox();
  if (first === null) throw new Error("no first row");
  expect(first.height, "the first worker row's height").toBeGreaterThanOrEqual(
    43.5,
  );
}

/**
 * Whether the points `dy` above and below a control's centre land on that
 * control (or inside it), and not on whatever lies beside it: the reach of the
 * touch slop, measured where a finger would land.
 */
function reachOf(
  target: Locator,
  dy: number,
): Promise<{ readonly above: boolean; readonly below: boolean }> {
  return target.evaluate((node, offset) => {
    const box = node.getBoundingClientRect();
    const x = box.left + box.width / 2;
    const y = box.top + box.height / 2;
    const lands = (py: number): boolean => {
      const hit = document.elementFromPoint(x, py);
      return hit !== null && (hit === node || node.contains(hit));
    };
    return { above: lands(y - offset), below: lands(y + offset) };
  }, dy);
}

// ---------------------------------------------------------------------------
// Claim 8: touch.
// ---------------------------------------------------------------------------

test.describe("working list on a phone, touch", () => {
  test.use({
    viewport: { width: 390, height: 844 },
    isMobile: true,
    hasTouch: true,
    deviceScaleFactor: 1,
  });

  test("states share an x, titles and states take at most two lines, a wrapped doing line starts level with its title", async ({
    page,
  }) => {
    await open(page, { list: "working" });
    expect(
      await page.evaluate(() => matchMedia("(pointer: coarse)").matches),
    ).toBe(true);
    const rows = await readRows(page);

    expect(spread(rows.map((r) => r.doing.x))).toBeLessThanOrEqual(1);
    for (const r of rows) {
      expect(r.title.lines, `${r.title.text} lines`).toBeLessThanOrEqual(2);
      expect(r.doing.lines, `${r.doing.text} lines`).toBeLessThanOrEqual(2);
    }

    const wrapped = rows.filter((r) => r.doing.lines > 1);
    expect(wrapped.length, "a doing line wraps on touch").toBeGreaterThan(0);
    for (const r of wrapped) {
      const firstLine = r.doing.midY;
      const title = r.title.midY;
      expect(Math.abs(firstLine - title)).toBeLessThanOrEqual(2);
      if (r.icon !== null) {
        expect(
          Math.abs(r.icon.y + r.icon.height / 2 - title),
        ).toBeLessThanOrEqual(2);
      }
    }
  });

  for (const root of ROOTS) {
    test(`adjacent Stops and titles at root ${String(root)}: a tap lands on its own row, and each row is level and 44px tall`, async ({
      page,
    }) => {
      await open(page, { list: "working", stops: true, root });
      const readings = await readRows(page);
      expect(readings.length).toBe(6);
      const rows = page.locator(ROWS);
      for (let index = 0; index < 6; index += 1) {
        const r = readings.at(index);
        if (r === undefined || r.icon === null) throw new Error("no row");
        const which = `row ${String(index)} at root ${String(root)}`;
        expect(r.row.height, `${which} height`).toBeGreaterThanOrEqual(43.5);

        // Icon, the title's first line, the state's first line and Stop are
        // level, within 1px.
        const row = rows.nth(index);
        const stop = row.getByRole("button", { name: "Stop" });
        const stopBox = await stop.boundingBox();
        if (stopBox === null) throw new Error(`${which}: no Stop`);
        const centres = {
          icon: r.icon.y + r.icon.height / 2,
          title: r.title.midY,
          state: r.doing.midY,
          stop: stopBox.y + stopBox.height / 2,
        };
        expect(
          spread(Object.values(centres)),
          `${which} centres ${JSON.stringify(centres)}`,
        ).toBeLessThanOrEqual(1);

        // The points 20px above and below the Stop's centre, and the title's,
        // land on that control, never on the neighbour's.
        const stopReach = await reachOf(stop, 20);
        expect(
          [stopReach.above, stopReach.below],
          `${which}: 20px above and below Stop's centre land on it`,
        ).toEqual([true, true]);
        const titleReach = await reachOf(row.locator("button").first(), 20);
        expect(
          [titleReach.above, titleReach.below],
          `${which}: 20px above and below the title's centre land on it`,
        ).toEqual([true, true]);
      }
    });
  }

  test("eleven rows of mixed titles and states stay apart, level, inside the panel and scrollable", async ({
    page,
  }) => {
    await open(page, { list: "working", rows: 11 });
    const rows = await readRows(page);
    expect(rows.length).toBe(11);

    const overlaps = (a: Rect, b: Rect): boolean =>
      a.x < b.right - 0.5 &&
      b.x < a.right - 0.5 &&
      a.y < b.y + b.height - 0.5 &&
      b.y < a.y + a.height - 0.5;

    // No row lies on the next one, and no text box on any other row's.
    for (let index = 0; index + 1 < rows.length; index += 1) {
      const here = rows.at(index);
      const next = rows.at(index + 1);
      if (here === undefined || next === undefined) throw new Error("rows");
      expect(
        here.row.y + here.row.height,
        `row ${String(index)} ends where row ${String(index + 1)} starts`,
      ).toBeLessThanOrEqual(next.row.y + 0.5);
    }
    for (const [i, one] of rows.entries()) {
      for (const [j, other] of rows.entries()) {
        if (j <= i) continue;
        for (const a of [...one.title.boxes, ...one.doing.boxes]) {
          for (const b of [...other.title.boxes, ...other.doing.boxes]) {
            expect(
              overlaps(a, b),
              `text of row ${String(i)} and row ${String(j)} overlap`,
            ).toBe(false);
          }
        }
      }
    }

    for (const [index, r] of rows.entries()) {
      expect(r.title.lines, `title ${String(index)} lines`).toBeLessThanOrEqual(
        2,
      );
      expect(r.doing.lines, `state ${String(index)} lines`).toBeLessThanOrEqual(
        2,
      );
      if (r.icon === null) throw new Error(`row ${String(index)}: no icon`);
      const icon = r.icon.y + r.icon.height / 2;
      expect(
        Math.abs(r.title.midY - icon),
        `row ${String(index)} title against icon`,
      ).toBeLessThanOrEqual(2);
      expect(
        Math.abs(r.doing.midY - icon),
        `row ${String(index)} state against icon`,
      ).toBeLessThanOrEqual(2);
    }
    expect(
      spread(rows.map((r) => r.state.right)),
      `state right edges ${rows.map((r) => String(r.state.right)).join(", ")}`,
    ).toBeLessThanOrEqual(1);
    expect(
      spread(rows.map((r) => r.doing.x)),
      `state words x ${rows.map((r) => String(r.doing.x)).join(", ")}`,
    ).toBeLessThanOrEqual(1);

    // The panel stays on the page and above whatever stands under it: here
    // the tile's own bottom edge (the fixture has no message box).
    const group = workerList(page, "working");
    const panel = await group.boundingBox();
    const tile = await page.locator(TILE).boundingBox();
    if (panel === null || tile === null) throw new Error("no panel box");
    expect(panel.y).toBeGreaterThanOrEqual(0);
    expect(panel.y + panel.height).toBeLessThanOrEqual(tile.y + tile.height);

    // It scrolls, and its last row ends up wholly inside it.
    const scroll = await group.evaluate((node) => ({
      scrollHeight: node.scrollHeight,
      clientHeight: node.clientHeight,
    }));
    expect(scroll.scrollHeight).toBeGreaterThan(scroll.clientHeight);
    await group.evaluate((node) => {
      node.scrollTop = node.scrollHeight;
    });
    await nextFrames(page, 2);
    const last = await page.locator(ROWS).last().boundingBox();
    const view = await group.boundingBox();
    if (last === null || view === null) throw new Error("no box");
    expect(last.y).toBeGreaterThanOrEqual(view.y - 0.5);
    expect(last.y + last.height).toBeLessThanOrEqual(
      view.y + view.height + 0.5,
    );
  });

  test("Stop is a finger-sized target on every row that has one", async ({
    page,
  }) => {
    await open(page, { list: "working", rows: 11 });
    const group = workerList(page, "working");
    const stops = page.locator(ROWS).getByRole("button", { name: "Stop" });
    expect(await stops.count()).toBe(6);
    let measured = 0;
    for (let index = 0; index < 6; index += 1) {
      const stop = stops.nth(index);
      await stop.evaluate((node) => {
        node.scrollIntoView({ block: "center" });
      });
      await nextFrames(page, 2);
      const box = await stop.boundingBox();
      const panel = await group.boundingBox();
      if (box === null || panel === null) throw new Error("no box");
      const cx = box.x + box.width / 2;
      const cy = box.y + box.height / 2;
      // The touch slop is vertical: a button 28px tall reaches 44px. Where
      // the panel cuts that reach off (the first and last rows cannot be
      // centred), part of it cannot be touched at all, so that row is not
      // measured.
      const fits = cy - 22 >= panel.y && cy + 22 <= panel.y + panel.height;
      if (!fits) continue;
      measured += 1;
      const reach = await stop.evaluate(
        (node, centre) => {
          const lands = (x: number, y: number): boolean => {
            const hit = document.elementFromPoint(x, y);
            return hit !== null && (hit === node || node.contains(hit));
          };
          return {
            above: lands(centre.x, centre.y - 20),
            below: lands(centre.x, centre.y + 20),
          };
        },
        { x: cx, y: cy },
      );
      expect(
        [reach.above, reach.below],
        `Stop ${String(index)}: the points 20px above and below its centre land on it`,
      ).toEqual([true, true]);
    }
    expect(
      measured,
      "Stop buttons with their whole 44px of height to test",
    ).toBeGreaterThanOrEqual(2);
  });

  test("in the real dock the eleven-row list stays above the message box and inside the page", async ({
    page,
  }, testInfo) => {
    const query = new URLSearchParams({
      working: "agents",
      chips: "many",
      view: "bots",
      theme: "dark",
      agents: "11",
      background: "3",
      failed: "0",
      list: "working",
      doing: "thinking",
      titles: "mixed",
      root: "15",
    });
    await page.goto(`${fixture("chat-lower-dock-row")}?${query.toString()}`);
    await page.waitForFunction("window.__lowerDock?.ready === true");
    const group = page.locator('[data-worker-list="working"][role="tabpanel"]');
    await expect(group).toBeVisible();
    await expect(page.locator("[data-composer-shell]")).toBeVisible();
    await nextFrames(page, 4);

    const rows = page.locator(ROWS);
    expect(await rows.count()).toBe(11);
    const composer = await page.locator("[data-composer-shell]").boundingBox();
    const panel = await group.boundingBox();
    if (composer === null || panel === null) throw new Error("no box");
    expect(panel.y, "the panel's top").toBeGreaterThanOrEqual(0);
    expect(
      panel.y + panel.height,
      `the panel's bottom against the message box's top ${String(composer.y)}`,
    ).toBeLessThanOrEqual(composer.y + 0.5);

    const boxes: Rect[] = [];
    for (let index = 0; index < 11; index += 1) {
      const box = await rows.nth(index).boundingBox();
      if (box === null) throw new Error("no row box");
      boxes.push({ ...box, right: box.x + box.width });
    }
    for (let index = 0; index + 1 < boxes.length; index += 1) {
      const here = boxes.at(index);
      const next = boxes.at(index + 1);
      if (here === undefined || next === undefined) throw new Error("rows");
      expect(
        here.y + here.height,
        `row ${String(index)} ends where row ${String(index + 1)} starts`,
      ).toBeLessThanOrEqual(next.y + 0.5);
    }

    const scroll = await group.evaluate((node) => ({
      scrollHeight: node.scrollHeight,
      clientHeight: node.clientHeight,
    }));
    expect(scroll.scrollHeight).toBeGreaterThan(scroll.clientHeight);
    await group.evaluate((node) => {
      node.scrollTop = node.scrollHeight;
    });
    await nextFrames(page, 2);
    const last = await rows.last().boundingBox();
    const view = await group.boundingBox();
    if (last === null || view === null) throw new Error("no box");
    expect(last.y).toBeGreaterThanOrEqual(view.y - 0.5);
    expect(last.y + last.height).toBeLessThanOrEqual(
      view.y + view.height + 0.5,
    );

    await group.evaluate((node) => {
      node.scrollTop = 0;
    });
    await nextFrames(page, 2);
    await expectTouchLayout(page);
    await page.screenshot({
      path: testInfo.outputPath(`${SIDE}-working-390-eleven-dock.png`),
      animations: "disabled",
    });
  });

  test("shot: the eleven-row list, from the top", async ({
    page,
  }, testInfo) => {
    await open(page, { list: "working", rows: 11, theme: "dark" });
    await workerList(page, "working").evaluate((node) => {
      node.scrollTop = 0;
    });
    await nextFrames(page, 2);
    await expectTouchLayout(page);
    await page.screenshot({
      path: testInfo.outputPath(`${SIDE}-working-390-eleven.png`),
      animations: "disabled",
    });
  });
});

// ---------------------------------------------------------------------------
// Claim 9: the working line, muted, dots after the words.
// ---------------------------------------------------------------------------

interface Rgba {
  readonly r: number;
  readonly g: number;
  readonly b: number;
  readonly a: number;
}

/** A computed CSS colour (rgb, oklch, ...) as 8-bit sRGB, converted by the browser. */
function toRgba(page: Page, css: string): Promise<Rgba> {
  return page.evaluate((value) => {
    const canvas = document.createElement("canvas");
    canvas.width = 1;
    canvas.height = 1;
    const context = canvas.getContext("2d", { willReadFrequently: true });
    if (context === null) throw new Error("no canvas context");
    context.clearRect(0, 0, 1, 1);
    context.fillStyle = value;
    context.fillRect(0, 0, 1, 1);
    const [r = 0, g = 0, b = 0, a = 0] = context.getImageData(0, 0, 1, 1).data;
    return { r, g, b, a: a / 255 };
  }, css);
}

function luminance(c: { r: number; g: number; b: number }): number {
  const channel = (v: number): number => {
    const s = v / 255;
    return s <= 0.03928 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4;
  };
  return 0.2126 * channel(c.r) + 0.7152 * channel(c.g) + 0.0722 * channel(c.b);
}

function contrast(
  a: { r: number; g: number; b: number },
  b: { r: number; g: number; b: number },
): number {
  const hi = Math.max(luminance(a), luminance(b));
  const lo = Math.min(luminance(a), luminance(b));
  return (hi + 0.05) / (lo + 0.05);
}

/** The status's computed colours, and those of two probes carrying token classes. */
function readColours(page: Page) {
  return page.evaluate((selector) => {
    const status = document.querySelector(selector);
    if (status === null || status.parentElement === null) {
      throw new Error("no working status");
    }
    const probe = (className: string): string => {
      const element = document.createElement("span");
      element.className = className;
      status.parentElement?.append(element);
      const colour = getComputedStyle(element).color;
      element.remove();
      return colour;
    };
    const paintedBackground = (start: Element): string => {
      let current: Element | null = start;
      while (current !== null) {
        const bg = getComputedStyle(current).backgroundColor;
        if (bg !== "transparent" && bg !== "rgba(0, 0, 0, 0)") return bg;
        current = current.parentElement;
      }
      return getComputedStyle(document.documentElement).backgroundColor;
    };
    const style = getComputedStyle(status);
    return {
      text: style.color,
      background: paintedBackground(status),
      muted: probe("text-muted-foreground"),
      info: probe("text-info-foreground"),
      dark: document.documentElement.classList.contains("dark"),
    };
  }, STATUS);
}

for (const theme of ["light", "dark"] as const) {
  test.describe(`the working line, ${theme}`, () => {
    test.use({ viewport: { width: 1280, height: 800 }, deviceScaleFactor: 1 });

    test("is muted, not blue, readable, with the dots after the words", async ({
      page,
    }) => {
      await open(page, { theme });
      const colours = await readColours(page);
      expect(colours.dark).toBe(theme === "dark");
      expect(colours.text).toBe(colours.muted);
      expect(colours.text).not.toBe(colours.info);

      const status = page.locator(STATUS);
      await expect(status).toHaveText("Thinking");
      expect(await status.textContent()).not.toContain("…");

      const reading = await status.evaluate((node) => {
        const words =
          Array.from(node.children).find((child) => child.textContent !== "") ??
          null;
        const dots = node.lastElementChild;
        const children = Array.from(node.children);
        return {
          wordsIndex: words === null ? -1 : children.indexOf(words),
          count: children.length,
          wordsRight: words?.getBoundingClientRect().right ?? Number.NaN,
          dotsLeft: dots?.getBoundingClientRect().left ?? Number.NaN,
          dotsWidth: dots?.getBoundingClientRect().width ?? 0,
        };
      });
      expect(reading.wordsIndex, "the words come first in the DOM").toBe(0);
      expect(reading.count).toBeGreaterThan(1);
      expect(reading.dotsWidth).toBeGreaterThan(0);
      expect(
        reading.dotsLeft,
        "the dots are drawn after the words",
      ).toBeGreaterThanOrEqual(reading.wordsRight - 0.5);

      const text = await toRgba(page, colours.text);
      const background = await toRgba(page, colours.background);
      expect(background.a, "the status paints an opaque background").toBe(1);
      const blended = {
        r: text.r * text.a + background.r * (1 - text.a),
        g: text.g * text.a + background.g * (1 - text.a),
        b: text.b * text.a + background.b * (1 - text.a),
      };
      expect(contrast(blended, background)).toBeGreaterThanOrEqual(4.5);
    });

    test("waiting: a still hourglass before the words and no dots", async ({
      page,
    }) => {
      await open(page, { theme, waiting: true });
      const status = page.locator(STATUS);
      await expect(status).toHaveText("Waiting on workers");
      await expect(status).toHaveAttribute("data-waiting", /.*/);
      const reading = await status.evaluate((node) => {
        const children = Array.from(node.children);
        const words =
          Array.from(node.children).find((child) => child.textContent !== "") ??
          null;
        const first = children.at(0);
        return {
          count: children.length,
          wordsIndex: words === null ? -1 : children.indexOf(words),
          firstIsIcon: first?.tagName.toLowerCase() === "svg",
          firstRight: first?.getBoundingClientRect().right ?? Number.NaN,
          wordsLeft: words?.getBoundingClientRect().left ?? Number.NaN,
        };
      });
      expect(reading.count, "an hourglass and the words, no dots").toBe(2);
      expect(reading.firstIsIcon).toBe(true);
      expect(reading.wordsIndex).toBe(1);
      expect(reading.firstRight).toBeLessThanOrEqual(reading.wordsLeft + 0.5);
      const colours = await readColours(page);
      expect(colours.text).toBe(colours.muted);
    });
  });
}

// ---------------------------------------------------------------------------
// D: the line in the real dock, at a phone's width, and where it must be cut.
// ---------------------------------------------------------------------------

const DOCK_CHIPS = `[data-testid="courier-workers-chip"], [data-testid="courier-failed-workers-chip"], [data-testid="chat-dock-compact-strip"] button`;
const DOCK_OVERLAY = "[data-chat-lower-surfaces-overlay]";

async function openDock(
  page: Page,
  extra: Record<string, string>,
): Promise<void> {
  const query = new URLSearchParams({
    working: "agents",
    chips: "many",
    view: "bots",
    theme: "dark",
    agents: "13",
    background: "0",
    failed: "0",
    list: "none",
    doing: "thinking",
    root: "15",
    ...extra,
  });
  await page.goto(`${fixture("chat-lower-dock-row")}?${query.toString()}`);
  await page.waitForFunction("window.__lowerDock?.ready === true");
  await expect(page.locator("[data-composer-shell]")).toBeVisible();
  await expect(page.locator(STATUS)).toBeVisible();
  await nextFrames(page, 4);
}

/** The line's words (the status's first child with text) and its dots. */
function statusParts(page: Page) {
  return page.locator(STATUS).evaluate((node) => {
    const words =
      Array.from(node.children).find((child) => child.textContent !== "") ??
      null;
    const dots = node.lastElementChild;
    if (words === null || dots === null) throw new Error("no words or dots");
    const wordsBox = words.getBoundingClientRect();
    const dotsBox = dots.getBoundingClientRect();
    return {
      wordsRight: wordsBox.right,
      dotsLeft: dotsBox.left,
      dotsRight: dotsBox.right,
      dotsWidth: dotsBox.width,
      dotsOpacity: Number(getComputedStyle(dots).opacity),
      scrollWidth: words.scrollWidth,
      clientWidth: words.clientWidth,
      textOverflow: getComputedStyle(words).textOverflow,
      text: node.textContent,
    };
  });
}

test.describe("the working line in the real dock at 390", () => {
  test.use({ viewport: { width: 390, height: 844 }, deviceScaleFactor: 1 });

  test("its words are whole, the dots follow them, there is one chip and nothing overflows sideways", async ({
    page,
  }) => {
    await openDock(page, {});
    const parts = await statusParts(page);
    expect(
      parts.scrollWidth,
      "the words element is not cut (scrollWidth against clientWidth)",
    ).toBeLessThanOrEqual(parts.clientWidth);
    expect(parts.dotsWidth).toBeGreaterThan(0);
    expect(
      parts.dotsLeft,
      "the dots come after the words",
    ).toBeGreaterThanOrEqual(parts.wordsRight - 0.5);
    expect(parts.text).not.toContain("…");

    const chips = page.locator(DOCK_CHIPS);
    const count = await chips.count();
    expect(count).toBe(1);
    const line = await page
      .locator('[data-testid="chat-dock-chip-row"]')
      .boundingBox();
    const pill = await page
      .locator('[data-testid="chat-dock-compact-strip"]')
      .boundingBox();
    if (line === null || pill === null) throw new Error("no dock line box");
    expect(line.height).toBeLessThanOrEqual(pill.height + 1);
    for (let index = 0; index < count; index += 1) {
      const box = await chips.nth(index).boundingBox();
      if (box === null) throw new Error("no chip box");
      expect(box.x, `chip ${String(index)} x`).toBeGreaterThanOrEqual(0);
      expect(
        box.x + box.width,
        `chip ${String(index)} right`,
      ).toBeLessThanOrEqual(390);
    }
    const overflow = await page.evaluate((layer) => {
      const root = document.documentElement;
      const overlay = document.querySelector(layer);
      return {
        page: root.scrollWidth - root.clientWidth,
        layer:
          overlay === null ? -1 : overlay.scrollWidth - overlay.clientWidth,
      };
    }, DOCK_OVERLAY);
    expect(overflow.page).toBeLessThanOrEqual(0);
    expect(overflow.layer).toBeLessThanOrEqual(0);
  });

  test("the line keeps one width for every wording", async ({ page }) => {
    await openDock(page, {});
    const wordings: ReadonlyArray<readonly [Record<string, string>, string]> = [
      [{ working: "agents", doing: "thinking" }, "Thinking"],
      [{ working: "agents", doing: "runningCommand" }, "Running a command"],
      [{ working: "agents", doing: "messagingThread" }, "Messaging a thread"],
      [{ working: "agents", doing: "working" }, "Working"],
      [{ working: "waiting" }, "Waiting on workers"],
    ];
    const widths: number[] = [];
    for (const [patch, text] of wordings) {
      await page.evaluate(`window.__lowerDock.set(${JSON.stringify(patch)})`);
      // The line holds each wording 600 ms, so the text is awaited.
      await expect(page.locator(STATUS)).toHaveText(text);
      await nextFrames(page, 2);
      // The line's own cell, which keeps room for the longest wording.
      const cell = await page
        .locator(STATUS)
        .evaluate((node) => node.parentElement?.getBoundingClientRect().width);
      widths.push(cell ?? Number.NaN);
    }
    expect(
      spread(widths),
      `cell widths ${widths.join(", ")}`,
    ).toBeLessThanOrEqual(0.5);
  });
});

test.describe("a row too narrow for the words alone", () => {
  test.use({ viewport: { width: 390, height: 844 }, deviceScaleFactor: 1 });

  test("truncates them with an ellipsis and leaves the dots visible after them", async ({
    page,
  }) => {
    await open(page, { tile: 110, doing: "messagingThread" });
    await expect(page.locator(STATUS)).toBeVisible();
    const parts = await statusParts(page);
    expect(parts.textOverflow).toBe("ellipsis");
    expect(
      parts.scrollWidth,
      "the words are cut (scrollWidth against clientWidth)",
    ).toBeGreaterThan(parts.clientWidth);
    expect(parts.dotsWidth).toBeGreaterThan(0);
    expect(parts.dotsOpacity).toBeGreaterThan(0);
    expect(
      parts.dotsLeft,
      "the dots come after the words",
    ).toBeGreaterThanOrEqual(parts.wordsRight - 0.5);
    // Inside the tile, so they are seen.
    const tile = await page.locator(TILE).boundingBox();
    if (tile === null) throw new Error("no tile box");
    expect(parts.dotsRight).toBeLessThanOrEqual(tile.x + tile.width + 0.5);
    expect(parts.text).not.toContain("…");
  });
});

// ---------------------------------------------------------------------------
// F: the typing dots' contrast, in both themes.
// ---------------------------------------------------------------------------

/** The first dot's opacity and colour, and the line's own background colour. */
function dotsReading(page: Page) {
  return page.locator(STATUS).evaluate((node) => {
    const dots = node.lastElementChild;
    const dot = dots?.firstElementChild;
    if (dot === null || dot === undefined) throw new Error("no dots");
    const paintedBackground = (start: Element): string => {
      let current: Element | null = start;
      while (current !== null) {
        const bg = getComputedStyle(current).backgroundColor;
        if (bg !== "transparent" && bg !== "rgba(0, 0, 0, 0)") return bg;
        current = current.parentElement;
      }
      return getComputedStyle(document.documentElement).backgroundColor;
    };
    return {
      opacity: Number(getComputedStyle(dot).opacity),
      colour: getComputedStyle(dot).backgroundColor,
      background: paintedBackground(node),
    };
  });
}

/** The dot's colour at `opacity`, composited over the line's background, against that background. */
async function dotContrast(page: Page, opacity: number): Promise<number> {
  const reading = await dotsReading(page);
  const dot = await toRgba(page, reading.colour);
  const background = await toRgba(page, reading.background);
  const blended = {
    r: dot.r * opacity + background.r * (1 - opacity),
    g: dot.g * opacity + background.g * (1 - opacity),
    b: dot.b * opacity + background.b * (1 - opacity),
  };
  return contrast(blended, background);
}

for (const theme of ["light", "dark"] as const) {
  test.describe(`the typing dots, ${theme}`, () => {
    test.use({ viewport: { width: 1280, height: 800 }, deviceScaleFactor: 1 });

    test.describe("with motion reduced", () => {
      test.use({ reducedMotion: "reduce" });

      // The dots keep the same 4.5:1 as the words, against the line's own
      // background, composited at the dots' opacity. The ratio the run
      // measured is in the assertion message.
      test("stay at 0.9 or more and keep 4.5:1 against the line", async ({
        page,
      }) => {
        await open(page, { theme });
        await expect(page.locator(STATUS)).toBeVisible();
        const reading = await dotsReading(page);
        const ratio = await dotContrast(page, reading.opacity);
        expect(
          reading.opacity,
          `dot opacity ${String(reading.opacity)}, contrast ${ratio.toFixed(2)}:1`,
        ).toBeGreaterThanOrEqual(0.9);
        expect(
          ratio,
          `dot contrast ${ratio.toFixed(2)}:1 at opacity ${String(reading.opacity)}`,
        ).toBeGreaterThanOrEqual(4.5);
      });
    });

    test("with motion on, no dot goes below 0.89 over two seconds, and keeps 4.5:1 there", async ({
      page,
    }) => {
      await open(page, { theme });
      await expect(page.locator(STATUS)).toBeVisible();
      const seen = await page.locator(STATUS).evaluate(
        (node) =>
          new Promise<{ min: number; max: number; samples: number }>(
            (resolve) => {
              const dots = Array.from(node.lastElementChild?.children ?? []);
              const start = performance.now();
              let min = 1;
              let max = 0;
              let samples = 0;
              const tick = (): void => {
                for (const dot of dots) {
                  const value = Number(getComputedStyle(dot).opacity);
                  min = Math.min(min, value);
                  max = Math.max(max, value);
                }
                samples += 1;
                if (performance.now() - start < 2000) {
                  requestAnimationFrame(tick);
                } else {
                  resolve({ min, max, samples });
                }
              };
              requestAnimationFrame(tick);
            },
          ),
      );
      expect(seen.samples).toBeGreaterThan(30);
      const ratio = await dotContrast(page, seen.min);
      expect(
        seen.min,
        `lowest dot opacity ${String(seen.min)}, highest ${String(seen.max)}`,
      ).toBeGreaterThanOrEqual(0.89);
      expect(
        ratio,
        `dot contrast ${ratio.toFixed(2)}:1 at the lowest opacity ${String(seen.min)}`,
      ).toBeGreaterThanOrEqual(4.5);
      expect(seen.max, "the dots do move").toBeGreaterThan(seen.min + 0.05);
    });
  });
}

// ---------------------------------------------------------------------------
// Claim 10: pictures, always taken; they claim nothing about the layout.
// ---------------------------------------------------------------------------

for (const width of [1280, 390] as const) {
  test.describe(`pictures at ${String(width)}`, () => {
    test.use({
      viewport: { width, height: width === 1280 ? 800 : 844 },
      deviceScaleFactor: 1,
    });

    for (const list of ["working", "failed"] as const) {
      test(`${list} list`, async ({ page }, testInfo) => {
        await open(page, { list, theme: "dark" });
        await page.screenshot({
          path: testInfo.outputPath(`${SIDE}-${list}-${String(width)}.png`),
          animations: "disabled",
        });
      });
    }
  });
}

test.describe("picture of the real dock at 390", () => {
  test.use({ viewport: { width: 390, height: 844 }, deviceScaleFactor: 1 });

  test("many chips with the working line, from the top", async ({
    page,
  }, testInfo) => {
    await openDock(page, {});
    await page.evaluate('window.__lowerDock.scrollTo("top")');
    await nextFrames(page, 4);
    await page.screenshot({
      path: testInfo.outputPath(`${SIDE}-dock-390-chips.png`),
      animations: "disabled",
    });
  });
});
