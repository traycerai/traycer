import { expect, test, type Page } from "@playwright/test";

import { fixture, nextFrames } from "./support/fixtures.ts";

// A task-list row draws its task's labels as a bar on its leading edge: one
// label is the whole bar, two or three split it, and past three the bar keeps
// two colour pieces and a last place holding three dots. Which colours, in
// what order and how many pieces are in `side-tab-strip.test.tsx`; here, the
// claims only real layout answers, on the 32px row of the desktop task list:
// split pieces stay bar-shaped, a lone bar is rounded as a coloured task's
// always was, and the dots are big enough, apart and visible in both themes.

test.use({ viewport: { width: 900, height: 900 } });

const TASK_ID = "fixture-zeta";
const COLORS = ["#81c995", "#c58af9", "#fcad70", "#8ab4f8", "#f28b82"];

type Theme = "light" | "dark";

interface Box {
  readonly x: number;
  readonly y: number;
  readonly width: number;
  readonly height: number;
}

interface Piece extends Box {
  /** The piece's computed top-left corner radius, in px. */
  readonly radius: number;
}

interface BarReading {
  readonly rowHeight: number;
  readonly bar: Box;
  readonly pieces: ReadonlyArray<Piece>;
  readonly more: Box | null;
  readonly dots: ReadonlyArray<Box>;
}

async function openRowWithLabels(
  page: Page,
  count: number,
  theme: Theme,
): Promise<void> {
  await page.goto(
    `${fixture("side-tab-strip")}?edge=left${theme === "dark" ? "&theme=dark" : ""}`,
  );
  await page.waitForFunction("window.__sideTabStripProbe?.ready === true");
  await page.evaluate(`(async () => {
    const { seedTaskLabelColors } = await import("/src/__tests__/browser/organization-seed.ts");
    seedTaskLabelColors({ kind: "epic", id: "${TASK_ID}" }, ${JSON.stringify(COLORS.slice(0, count))});
  })()`);
  await expect(
    page
      .locator(`[data-task-list-row="${TASK_ID}"]`)
      .locator("[data-accent-piece]"),
  ).toHaveCount(count > 3 ? 2 : count);
  await page.mouse.move(1, 1);
  await nextFrames(page, 4);
}

const READ_BAR = `(() => {
  const row = document.querySelector('[data-task-list-row="${TASK_ID}"]');
  const bar = row?.querySelector('[data-testid="side-tab-accent"]');
  if (row === null || row === undefined || bar === null || bar === undefined)
    throw new Error("no bar on the row");
  const box = (node) => {
    const r = node.getBoundingClientRect();
    return { x: r.x, y: r.y, width: r.width, height: r.height };
  };
  const more = bar.querySelector("[data-accent-more]");
  return {
    rowHeight: box(row).height,
    bar: box(bar),
    pieces: [...bar.querySelectorAll("[data-accent-piece]")].map((node) => ({
      ...box(node),
      radius: Number.parseFloat(getComputedStyle(node).borderTopLeftRadius),
    })),
    more: more === null ? null : box(more),
    dots: more === null ? [] : [...more.children].map(box),
  };
})()`;

function readBar(page: Page): Promise<BarReading> {
  return page.evaluate<BarReading>(READ_BAR);
}

/**
 * The WCAG contrast of the overflow dots against the strip they sit on. Both
 * colours are resolved by painting them, so a theme's token in any colour
 * syntax reads as the RGB the screen shows.
 */
const DOT_CONTRAST = `(() => {
  const row = document.querySelector('[data-task-list-row="${TASK_ID}"]');
  const dot = row?.querySelector("[data-accent-more] > *");
  if (row === null || row === undefined || dot === null || dot === undefined)
    throw new Error("no overflow dot on the row");
  let ground = row.parentElement;
  while (ground !== null) {
    const color = getComputedStyle(ground).backgroundColor;
    if (color !== "rgba(0, 0, 0, 0)" && color !== "transparent") break;
    ground = ground.parentElement;
  }
  if (ground === null) throw new Error("nothing under the row is painted");
  const canvas = document.createElement("canvas");
  canvas.width = 1;
  canvas.height = 1;
  const context = canvas.getContext("2d", { willReadFrequently: true });
  const rgb = (color) => {
    context.clearRect(0, 0, 1, 1);
    context.fillStyle = color;
    context.fillRect(0, 0, 1, 1);
    return [...context.getImageData(0, 0, 1, 1).data.slice(0, 3)];
  };
  const luminance = ([r, g, b]) => {
    const channel = (value) => {
      const c = value / 255;
      return c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
    };
    return 0.2126 * channel(r) + 0.7152 * channel(g) + 0.0722 * channel(b);
  };
  const a = luminance(rgb(getComputedStyle(dot).backgroundColor));
  const b = luminance(rgb(getComputedStyle(ground).backgroundColor));
  return (Math.max(a, b) + 0.05) / (Math.min(a, b) + 0.05);
})()`;

test("a five-label bar is on a 34px row with two colour pieces and the dots", async ({
  page,
}) => {
  await openRowWithLabels(page, 5, "light");

  const bar = await readBar(page);

  expect(bar.rowHeight).toBe(34);
  expect(bar.pieces).toHaveLength(2);
  expect(bar.dots).toHaveLength(3);
});

for (const count of [3, 5]) {
  test(`each colour piece of a ${String(count)}-label bar is bar-shaped: 1.4 times as tall as it is wide, with a 1px corner`, async ({
    page,
  }) => {
    await openRowWithLabels(page, count, "light");

    const { pieces } = await readBar(page);

    for (const piece of pieces) {
      expect(piece.height).toBeGreaterThanOrEqual(piece.width * 1.4);
      expect(piece.radius).toBe(1);
    }
  });
}

test("a lone label's bar is rounded at both ends, as a coloured task's bar was", async ({
  page,
}) => {
  await openRowWithLabels(page, 1, "light");

  const { bar, pieces } = await readBar(page);
  const whole = pieces.at(0);
  if (whole === undefined) throw new Error("the bar has no piece");

  expect(whole.height).toBe(bar.height);
  expect(whole.radius).toBeGreaterThanOrEqual(whole.width / 2);
});

test("the dots of a five-label bar are 1.5px, apart from one another, and inside the bar's last place", async ({
  page,
}) => {
  await openRowWithLabels(page, 5, "light");

  const { bar, more, dots } = await readBar(page);
  if (more === null) throw new Error("the bar has no last place");

  for (const dot of dots) {
    expect(dot.width).toBeCloseTo(1.5, 1);
    expect(dot.height).toBeCloseTo(1.5, 1);
    expect(dot.x).toBeGreaterThanOrEqual(more.x);
    expect(dot.y).toBeGreaterThanOrEqual(more.y);
    expect(dot.x + dot.width).toBeLessThanOrEqual(more.x + more.width);
    expect(dot.y + dot.height).toBeLessThanOrEqual(more.y + more.height);
  }
  for (const [index, dot] of dots.slice(1).entries()) {
    const above = dots.at(index);
    if (above === undefined) throw new Error("no dot above");
    expect(dot.y - (above.y + above.height)).toBeGreaterThanOrEqual(0.9);
  }
  expect(more.y + more.height).toBeLessThanOrEqual(bar.y + bar.height + 0.01);
});

for (const theme of ["light", "dark"] as const) {
  test(`the overflow dots stand out from the strip in ${theme}`, async ({
    page,
  }, testInfo) => {
    await openRowWithLabels(page, 5, theme);

    const contrast = await page.evaluate<number>(DOT_CONTRAST);
    const row = page.locator(`[data-task-list-row="${TASK_ID}"]`);
    await testInfo.attach(`five-label row, ${theme}`, {
      body: await row.screenshot({ scale: "device" }),
      contentType: "image/png",
    });

    // The non-text floor: a mark that tells something must clear 3:1.
    expect(contrast).toBeGreaterThanOrEqual(3);
  });
}
