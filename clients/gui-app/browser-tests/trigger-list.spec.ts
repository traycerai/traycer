import { expect, test, type Locator, type Page } from "@playwright/test";

import { boxOf, fixture, nextFrames } from "./support/fixtures.ts";
import { hitAreaOf } from "./support/hit-area.ts";

const BOT_ID = "bot-row-idle";

const WIDE = { name: "wide", width: 1152, height: 700, touch: false };
const PHONE = { name: "phone", width: 390, height: 844, touch: true };
type Size = typeof WIDE;

type Rgba = readonly [number, number, number, number];
type Rgb = readonly [number, number, number];

async function openTriggers(
  page: Page,
  size: Size,
  scene: string,
): Promise<Locator> {
  await page.emulateMedia({ reducedMotion: "reduce" });
  await page.goto(
    `${fixture("task-panel-bot-row")}?settings-dialog&theme=dark&settings-triggers=${scene}`,
  );
  await page.waitForFunction("window.__botRowProbe?.ready === true");
  await page
    .locator(`[data-testid="task-panel-bot-row"][data-chat-id="${BOT_ID}"]`)
    .getByTestId(`epic-sidebar-more-${BOT_ID}`)
    .click();
  await page.getByTestId(`task-panel-bot-edit-${BOT_ID}`).click();
  const dialog = page.getByRole("dialog", { name: "Release helper settings" });
  await dialog.getByRole("tab", { name: "Triggers" }).click();
  await expect(
    dialog.getByRole("button", { name: "Add by hand" }),
  ).toBeVisible();
  if (size.touch) {
    const cdp = await page.context().newCDPSession(page);
    await cdp.send("Emulation.setTouchEmulationEnabled", {
      enabled: true,
      maxTouchPoints: 5,
    });
    await expect
      .poll(() =>
        page.evaluate(() => window.matchMedia("(pointer: coarse)").matches),
      )
      .toBe(true);
  }
  await nextFrames(page, 3);
  return dialog;
}

async function setTheme(page: Page, theme: "dark" | "light"): Promise<void> {
  await page.evaluate(`(async () => {
    const { useSettingsStore } = await import("/src/stores/settings/settings-store.ts");
    useSettingsStore.getState().setTheme("${theme}");
  })()`);
  await expect
    .poll(() =>
      page.evaluate(() =>
        document.documentElement.classList.contains("dark") ? "dark" : "light",
      ),
    )
    .toBe(theme);
  await nextFrames(page, 3);
}

/** Nothing in `surface` sticks out of it, scrolls sideways or leaves the window. */
async function expectInside(surface: Locator): Promise<void> {
  const faults = await surface.evaluate((root) => {
    const outer = root.getBoundingClientRect();
    const found: string[] = [];
    if (
      document.documentElement.scrollWidth >
      document.documentElement.clientWidth
    )
      found.push("document scrolls sideways");
    if (outer.left < -0.5 || outer.right > window.innerWidth + 0.5)
      found.push(`surface ${outer.left}..${outer.right} leaves the window`);
    for (const node of [root, ...root.querySelectorAll("*")]) {
      const box = node.getBoundingClientRect();
      if (box.width <= 1) continue;
      const name = `${node.tagName}.${String(node.getAttribute("class"))}`;
      if (box.left < outer.left - 0.5 || box.right > outer.right + 0.5)
        found.push(`${name} ${box.left}..${box.right} past the surface`);
      const { overflowX, overflowY } = getComputedStyle(node);
      if (
        [overflowX, overflowY].some((v) => v === "auto" || v === "scroll") &&
        node.scrollWidth > node.clientWidth
      )
        found.push(`${name} scrolls sideways`);
    }
    return found;
  });
  expect(faults).toEqual([]);
}

/** None of `texts` is cut short by its box. */
async function expectWhole(texts: Locator): Promise<void> {
  const cut = await texts.evaluateAll((nodes) =>
    nodes
      .filter((node) => node.scrollWidth > node.clientWidth)
      .map((node) => `${node.textContent}: ${node.clientWidth} wide`),
  );
  expect(await texts.count()).toBeGreaterThan(0);
  expect(cut).toEqual([]);
}

function compositeOver(fg: Rgba, bg: Rgb): Rgb {
  const [r, g, b, a] = fg;
  return [
    r * a + bg[0] * (1 - a),
    g * a + bg[1] * (1 - a),
    b * a + bg[2] * (1 - a),
  ];
}

function luminance([r, g, b]: Rgb): number {
  const channel = (value: number): number => {
    const c = value / 255;
    return c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
  };
  return 0.2126 * channel(r) + 0.7152 * channel(g) + 0.0722 * channel(b);
}

function contrastRatio(a: Rgb, b: Rgb): number {
  const [light, dark] = [luminance(a), luminance(b)].sort((x, y) => y - x);
  return (light + 0.05) / (dark + 0.05);
}

async function textContrast(
  target: Locator,
  theme: "dark" | "light",
): Promise<number> {
  const { fg, layers } = await target.evaluate((node) => {
    const canvas = document.createElement("canvas");
    canvas.width = 1;
    canvas.height = 1;
    const ctx = canvas.getContext("2d", { willReadFrequently: true });
    if (ctx === null) throw new Error("no 2d canvas");
    const toRgba = (css: string): [number, number, number, number] => {
      ctx.clearRect(0, 0, 1, 1);
      ctx.fillStyle = "rgba(0, 0, 0, 0)";
      ctx.fillStyle = css;
      ctx.fillRect(0, 0, 1, 1);
      const [r, g, b, a] = ctx.getImageData(0, 0, 1, 1).data;
      return [r, g, b, a / 255];
    };
    const bgs: Array<[number, number, number, number]> = [];
    let opacity = 1;
    let current: Element | null = node;
    while (current !== null) {
      const style = getComputedStyle(current);
      opacity *= Number(style.opacity);
      bgs.unshift(toRgba(style.backgroundColor));
      current = current.parentElement;
    }
    const [r, g, b, a] = toRgba(getComputedStyle(node).color);
    return {
      fg: [r, g, b, a * opacity] as const,
      layers: bgs,
    };
  });
  let bg: Rgb = theme === "dark" ? [0, 0, 0] : [255, 255, 255];
  for (const layer of layers) {
    bg = compositeOver(layer, bg);
  }
  return contrastRatio(compositeOver(fg, bg), bg);
}

for (const size of [WIDE, PHONE]) {
  test(`mixed Sentry and GitHub rows fit without sideways scroll or clipping at ${String(size.width)} px`, async ({
    page,
  }) => {
    await page.setViewportSize({ width: size.width, height: size.height });
    const dialog = await openTriggers(page, size, "listed-services");
    const section = dialog.getByTestId("bot-triggers");
    const list = section.getByRole("list", { name: "Event triggers" });

    await expect(list.getByRole("listitem")).toHaveCount(3);
    await expect(list.getByText("All projects · Issue created")).toBeVisible();
    await expect(
      list.getByText("acme/checkout-web", { exact: true }),
    ).toBeVisible();
    await expect(list.getByText("acme", { exact: true })).toBeVisible();

    await expectInside(dialog);
    await expectWhole(list.locator("li span:not(.sr-only)"));
  });
}

test("at 390 px each control stands under the words and reaches 44 px for a finger", async ({
  page,
}) => {
  await page.setViewportSize({ width: PHONE.width, height: PHONE.height });
  const dialog = await openTriggers(page, PHONE, "listed");
  const section = dialog.getByTestId("bot-triggers");
  const list = section.getByRole("list", { name: "Event triggers" });
  const rows = list.getByRole("listitem");
  await expect(rows).toHaveCount(2);

  for (let index = 0; index < 2; index += 1) {
    const row = rows.nth(index);
    const wordsBottom = await row
      .locator(":scope > div")
      .first()
      .evaluate((node) => node.getBoundingClientRect().bottom);
    const controls = row.locator('button, [role="switch"]');
    const count = await controls.count();
    expect(count).toBe(3);
    const short: string[] = [];
    for (let c = 0; c < count; c += 1) {
      const control = controls.nth(c);
      const [box, hit, label] = await Promise.all([
        boxOf(control),
        hitAreaOf(control),
        control.evaluate(
          (el) =>
            el.getAttribute("aria-label") ?? (el.textContent || el.tagName),
        ),
      ]);
      expect(box.y).toBeGreaterThanOrEqual(wordsBottom - 0.5);
      if (hit.height < 43.5) {
        short.push(`${label}: ${String(hit.height)}px`);
      }
    }
    expect(short).toEqual([]);
  }

  await rows
    .first()
    .getByRole("button", { name: /^Remove / })
    .click();
  const undo = rows.first().getByRole("button", { name: /^Undo:/ });
  await expect(undo).toBeVisible();
  expect((await hitAreaOf(undo)).height).toBeGreaterThanOrEqual(43.5);

  for (const label of ["Ask in chat", "Add by hand"]) {
    const button = section.getByRole("button", { name: label });
    expect((await hitAreaOf(button)).height).toBeGreaterThanOrEqual(43.5);
  }
});

test("pressing Remove keeps the other rows in place", async ({ page }) => {
  await page.setViewportSize({ width: WIDE.width, height: WIDE.height });
  const dialog = await openTriggers(page, WIDE, "listed-services");
  const list = dialog.getByRole("list", { name: "Event triggers" });
  const rows = list.getByRole("listitem");
  await expect(rows).toHaveCount(3);
  await expect(
    list.getByText("acme/checkout-web", { exact: true }),
  ).toBeVisible();
  await nextFrames(page, 2);

  const [firstBefore, thirdBefore] = await Promise.all([
    boxOf(rows.nth(0)),
    boxOf(rows.nth(2)),
  ]);

  await rows
    .nth(1)
    .getByRole("button", { name: /^Remove / })
    .click();
  await expect(
    rows.nth(1).getByRole("button", { name: /^Undo:/ }),
  ).toBeVisible();
  await nextFrames(page, 2);

  const [firstAfter, thirdAfter] = await Promise.all([
    boxOf(rows.nth(0)),
    boxOf(rows.nth(2)),
  ]);
  expect(firstAfter).toEqual(firstBefore);
  expect(thirdAfter).toEqual(thirdBefore);
});

test("Remove and Undo hand keyboard focus to each other", async ({ page }) => {
  await page.setViewportSize({ width: WIDE.width, height: WIDE.height });
  const dialog = await openTriggers(page, WIDE, "listed");
  const firstRow = dialog
    .getByRole("list", { name: "Event triggers" })
    .getByRole("listitem")
    .first();

  const remove = firstRow.getByRole("button", { name: /^Remove / });
  await remove.focus();
  await expect(remove).toBeFocused();

  await page.keyboard.press("Enter");
  const undo = firstRow.getByRole("button", { name: /^Undo:/ });
  await expect(undo).toBeFocused();

  await page.keyboard.press("Enter");
  await expect(
    firstRow.getByRole("button", { name: /^Remove / }),
  ).toBeFocused();
});

test("Removed and the red alert line keep at least 4.5:1 contrast in dark and light", async ({
  page,
}) => {
  await page.setViewportSize({ width: WIDE.width, height: WIDE.height });
  const dialog = await openTriggers(page, WIDE, "listed-rule-gone");
  const rows = dialog
    .getByRole("list", { name: "Event triggers" })
    .getByRole("listitem");
  await expect(rows).toHaveCount(2);

  const redLine = rows.nth(0).getByText("Rule no longer in Sentry", {
    exact: true,
  });
  await expect(redLine).toBeVisible();

  await rows
    .nth(1)
    .getByRole("button", { name: /^Remove / })
    .click();
  const removedText = rows.nth(1).getByText("Removed", { exact: true });
  await expect(removedText).toBeVisible();

  for (const theme of ["dark", "light"] as const) {
    await setTheme(page, theme);
    const [removedContrast, redContrast] = await Promise.all([
      textContrast(removedText, theme),
      textContrast(redLine, theme),
    ]);
    expect(
      removedContrast,
      `Removed text contrast in ${theme}`,
    ).toBeGreaterThanOrEqual(4.5);
    expect(
      redContrast,
      `Red alert text contrast in ${theme}`,
    ).toBeGreaterThanOrEqual(4.5);
  }
});
