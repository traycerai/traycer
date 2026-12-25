import {
  expect,
  test,
  type Locator,
  type Page,
  type TestInfo,
} from "@playwright/test";

import { boxOf, fixture, nextFrames } from "./support/fixtures.ts";

const WIDE = { name: "wide", width: 1280, height: 800, touch: false };
const PHONE = { name: "phone", width: 390, height: 844, touch: true };
type Size = typeof WIDE;

async function open(page: Page, size: Size, scene: string): Promise<Locator> {
  await page.emulateMedia({ reducedMotion: "reduce" });
  await page.goto(`${fixture("standing-list")}?scene=${scene}&theme=dark`);
  const section = page.getByRole("region", { name: "Without asking" });
  await expect(section).toBeVisible();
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
  return section;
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
}

/** The board's picture in both themes, on the page as it stands. */
async function shoot(
  page: Page,
  testInfo: TestInfo,
  board: string,
): Promise<void> {
  for (const theme of ["dark", "light"] as const) {
    await setTheme(page, theme);
    await nextFrames(page, 3);
    await page.screenshot({
      path: testInfo.outputPath(`${board}-${theme}.png`),
      animations: "disabled",
    });
  }
  await setTheme(page, "dark");
}

/** Nothing in the section is cut, sticks out of it, or scrolls the page sideways. */
async function expectWhole(section: Locator): Promise<void> {
  const faults = await section.evaluate((root) => {
    const outer = root.getBoundingClientRect();
    const found: string[] = [];
    const page = document.documentElement;
    if (page.scrollWidth > page.clientWidth)
      found.push(`page scrolls sideways: ${page.scrollWidth}`);
    for (const node of [root, ...root.querySelectorAll("*")]) {
      const box = node.getBoundingClientRect();
      if (box.width <= 1) continue;
      const name = `${node.tagName}.${String(node.getAttribute("class"))}`;
      if (box.left < outer.left - 0.5 || box.right > outer.right + 0.5)
        found.push(`${name} ${box.left}..${box.right} past the section`);
      if (
        node.scrollWidth > node.clientWidth + 0.5 &&
        getComputedStyle(node).overflowX !== "visible"
      )
        found.push(
          `${name} is cut: ${node.scrollWidth} in ${node.clientWidth}`,
        );
    }
    return found;
  });
  expect(faults).toEqual([]);
}

/** In every row the text and the button are side by side, the button at the end. */
async function expectButtonAtEnd(rows: Locator): Promise<void> {
  const measured = await rows.evaluateAll((nodes) =>
    nodes.map((row) => {
      const box = row.getBoundingClientRect();
      const button = row.querySelector("button")?.getBoundingClientRect();
      const text = row.querySelector("div")?.getBoundingClientRect();
      if (button === undefined || text === undefined) return null;
      return {
        gapToEnd: box.right - button.right,
        clear: text.right <= button.left + 0.5,
        inside:
          button.top >= box.top - 0.5 && button.bottom <= box.bottom + 0.5,
      };
    }),
  );
  expect(measured.every((row) => row !== null)).toBe(true);
  for (const row of measured) {
    if (row === null) continue;
    expect(row.clear).toBe(true);
    expect(row.inside).toBe(true);
  }
  const gaps = measured.flatMap((row) => (row === null ? [] : [row.gapToEnd]));
  expect(Math.max(...gaps) - Math.min(...gaps)).toBeLessThanOrEqual(0.5);
  expect(gaps[0]).toBeLessThanOrEqual(12.5);
}

async function expectFinger(target: Locator): Promise<void> {
  expect((await boxOf(target)).height).toBeGreaterThanOrEqual(43.5);
}

for (const size of [WIDE, PHONE]) {
  const prefix = size.touch ? "phone-" : "";
  test.describe(`without asking, ${size.name}`, () => {
    test.use({ viewport: { width: size.width, height: size.height } });

    test("one row: Ask again, then Undo, by click and by Enter", async ({
      page,
    }, info) => {
      const section = await open(page, size, "one");
      const rows = section.getByRole("listitem");
      await expect(rows).toHaveCount(1);
      await expect(rows.getByText("Resolve issues in Sentry")).toBeVisible();
      await expect(rows.getByText("Always · Sam Rivera")).toBeVisible();
      const askAgain = rows.getByRole("button", {
        name: "Ask again: Resolve issues in Sentry",
      });
      await expect(askAgain).toHaveText("Ask again");
      await shoot(page, info, `${prefix}trigger-always`);
      await expectWhole(section);
      await expectButtonAtEnd(rows);
      if (size.touch) await expectFinger(askAgain);

      // A real press, by its coordinates.
      const at = await boxOf(askAgain);
      await page.mouse.click(at.x + at.width / 2, at.y + at.height / 2);
      const undo = rows.getByRole("button", {
        name: "Undo: Resolve issues in Sentry",
      });
      await expect(undo).toBeVisible();
      await expect(rows.getByText("Asks first")).toBeVisible();
      await expect(undo).toBeFocused();
      await shoot(page, info, `${prefix}trigger-always-off`);
      await expectWhole(section);
      await expectButtonAtEnd(rows);
      if (size.touch) await expectFinger(undo);
      await expect
        .poll(() =>
          page.evaluate(
            () =>
              (
                window as Window & {
                  __standingProbe?: { sent: () => ReadonlyArray<string> };
                }
              ).__standingProbe?.sent() ?? [],
          ),
        )
        .toContain("standing.remove");

      // The key does the same, and focus stays on the button.
      await page.keyboard.press("Enter");
      await expect(
        rows.getByRole("button", {
          name: "Ask again: Resolve issues in Sentry",
        }),
      ).toBeFocused();
      await expect(rows.getByText("Always · Sam Rivera")).toBeVisible();
      await page.keyboard.press("Enter");
      await expect(rows.getByRole("button", { name: /^Undo:/ })).toBeFocused();
      await expect(rows.getByText("Asks first")).toBeVisible();
    });

    test("three rows, a long one, another service, nobody known", async ({
      page,
    }, info) => {
      const section = await open(page, size, "many");
      const rows = section.getByRole("listitem");
      await expect(rows).toHaveCount(3);
      await expect(rows.nth(2)).toContainText("Set up in Sentry");
      await expect(rows.nth(2).getByRole("status")).toHaveText("Always");
      await shoot(page, info, `${prefix}standing-many`);
      await expectWhole(section);
      await expectButtonAtEnd(rows);
      if (size.touch)
        for (const button of await rows.getByRole("button").all())
          await expectFinger(button);
    });

    test("a press that fails says Couldn't save in the row", async ({
      page,
    }, info) => {
      const section = await open(page, size, "save-failed");
      const rows = section.getByRole("listitem");
      await rows.getByRole("button", { name: /^Ask again:/ }).click();
      await expect(rows.getByRole("alert")).toHaveText("Couldn't save");
      await expect(rows.getByRole("status")).toHaveText("Always · Sam Rivera");
      await shoot(page, info, `${prefix}standing-save-failed`);
      await expectWhole(section);
      await expectButtonAtEnd(rows);
    });

    test("a list that fails to load offers Try again", async ({
      page,
    }, info) => {
      const section = await open(page, size, "load-failed");
      await expect(section.getByRole("alert")).toHaveText("Couldn't load");
      const retry = section.getByRole("button", { name: "Try again" });
      await expect(retry).toBeVisible();
      await shoot(page, info, `${prefix}standing-load-failed`);
      await expectWhole(section);
      if (size.touch) await expectFinger(retry);
    });
  });
}
