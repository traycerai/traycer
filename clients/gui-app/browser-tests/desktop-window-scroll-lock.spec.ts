import { expect, test, type Page } from "@playwright/test";
import { fixture, nextFrames } from "./support/fixtures.ts";

declare global {
  interface Window {
    __shortListWheelEvents?: number;
  }
}

async function expectGuiStylesheet(page: Page): Promise<void> {
  await expect
    .poll(() => page.evaluate(() => getComputedStyle(document.body).fontFamily))
    .toContain("Figtree");
}

async function readDocumentScrollTop(page: Page): Promise<number> {
  return page.evaluate(() => {
    const element = document.scrollingElement;
    if (element === null) throw new Error("document has no scrolling element");
    return element.scrollTop;
  });
}

test("web fixture exposes document scroll range from the planted node", async ({
  page,
}) => {
  await page.setViewportSize({ width: 360, height: 220 });
  await page.goto(fixture("desktop-window-scroll-lock-web"));
  await expectGuiStylesheet(page);
  await expect
    .poll(() =>
      page.evaluate(() => {
        const element = document.scrollingElement;
        if (element === null)
          throw new Error("document has no scrolling element");
        return element.scrollHeight > window.innerHeight;
      }),
    )
    .toBe(true);
});

test("desktop short-list wheel leaves the window and column at the top", async ({
  page,
}) => {
  await page.setViewportSize({ width: 360, height: 220 });
  await page.goto(fixture("desktop-window-scroll-lock"));
  await expectGuiStylesheet(page);
  const list = page.getByTestId("short-list");
  await list.evaluate((node) => {
    node.addEventListener("wheel", () => {
      window.__shortListWheelEvents = (window.__shortListWheelEvents ?? 0) + 1;
    });
  });
  const box = await list.boundingBox();
  if (box === null) throw new Error("short list has no box");
  await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
  await page.mouse.wheel(0, 160);
  await expect
    .poll(() => page.evaluate(() => window.__shortListWheelEvents ?? 0))
    .toBeGreaterThan(0);
  await nextFrames(page, 3);
  expect(await readDocumentScrollTop(page)).toBe(0);
  expect(
    await page
      .getByTestId("column")
      .evaluate((node) => node.getBoundingClientRect().top),
  ).toBe(0);
});

test("desktop focus on the planted node leaves the document at the top", async ({
  page,
}) => {
  await page.setViewportSize({ width: 360, height: 220 });
  await page.goto(fixture("desktop-window-scroll-lock"));
  await expectGuiStylesheet(page);
  const planted = page.getByTestId("planted");
  await planted.evaluate((node) => (node as HTMLButtonElement).focus());
  await nextFrames(page, 2);
  expect(await readDocumentScrollTop(page)).toBe(0);
});

test("desktop scrollIntoView on the planted node leaves the document at the top", async ({
  page,
}) => {
  await page.setViewportSize({ width: 360, height: 220 });
  await page.goto(fixture("desktop-window-scroll-lock"));
  await expectGuiStylesheet(page);
  const planted = page.getByTestId("planted");
  await planted.evaluate((node) => node.scrollIntoView());
  await nextFrames(page, 2);
  expect(await readDocumentScrollTop(page)).toBe(0);
});

test("desktop real scrollable list still responds to a wheel", async ({
  page,
}) => {
  await page.setViewportSize({ width: 360, height: 220 });
  await page.goto(fixture("desktop-window-scroll-lock"));
  await expectGuiStylesheet(page);
  const list = page.getByTestId("real-list");
  const box = await list.boundingBox();
  if (box === null) throw new Error("real list has no box");
  await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
  await page.mouse.wheel(0, 220);
  await expect
    .poll(() => list.evaluate((node) => node.scrollTop))
    .toBeGreaterThan(0);
});

test("desktop modal retains the lock while Radix scrolls the body", async ({
  page,
}) => {
  await page.setViewportSize({ width: 360, height: 220 });
  await page.goto(fixture("desktop-window-scroll-lock"));
  await expectGuiStylesheet(page);
  await page.getByTestId("open-dialog").click();
  await expect
    .poll(() => page.locator("body").getAttribute("data-scroll-locked"))
    .not.toBeNull();
  const planted = page.getByTestId("planted");
  await planted.evaluate((node) => (node as HTMLButtonElement).focus());
  await planted.evaluate((node) => node.scrollIntoView());
  await nextFrames(page, 2);
  expect(await readDocumentScrollTop(page)).toBe(0);
  expect(
    await page.evaluate(() => getComputedStyle(document.body).position),
  ).toBe("fixed");
});

const SCREENS = [
  {
    name: "host runtime boot",
    face: "runtime",
    testId: "host-runtime-boot-fallback",
  },
  { name: "host readiness gate", face: "gate", testId: "host-ready-gate" },
  { name: "app error", face: "error", testId: "app-error-screen" },
] as const;
const VARIANTS = ["desktop", "web"] as const;

async function openScreen(
  page: Page,
  face: (typeof SCREENS)[number]["face"],
  variant: (typeof VARIANTS)[number],
  height: number,
) {
  await page.setViewportSize({ width: height === 220 ? 360 : 1200, height });
  await page.goto(
    `${fixture(`desktop-window-scroll-screens-${variant}`)}?face=${face}`,
  );
  await expectGuiStylesheet(page);
  const definition = SCREENS.find((screen) => screen.face === face);
  if (definition === undefined) throw new Error(`unknown screen face ${face}`);
  const screen = page.getByTestId(definition.testId);
  await expect(screen).toBeVisible();
  return screen;
}

for (const screenSpec of SCREENS) {
  for (const variant of VARIANTS) {
    test(`${screenSpec.name} (${variant}) scrolls the last button into view, permits a click, and returns to the top`, async ({
      page,
    }) => {
      const screen = await openScreen(page, screenSpec.face, variant, 220);
      const lastButton = screen.getByRole("button").last();
      await expect(lastButton).toBeAttached();
      const screenBox = await screen.boundingBox();
      if (screenBox === null) throw new Error("screen has no box");
      const center = {
        x: screenBox.x + screenBox.width / 2,
        y: screenBox.y + screenBox.height / 2,
      };
      await page.mouse.move(center.x, center.y);
      await page.mouse.wheel(0, 1000);
      await expect
        .poll(() => screen.evaluate((node) => node.scrollTop))
        .toBeGreaterThan(0);
      const buttonBox = await lastButton.boundingBox();
      if (buttonBox === null) throw new Error("last screen button has no box");
      const point = {
        x: buttonBox.x + buttonBox.width / 2,
        y: buttonBox.y + buttonBox.height / 2,
      };
      expect(
        await lastButton.evaluate(
          (button, coordinates) =>
            button.contains(
              document.elementFromPoint(coordinates.x, coordinates.y),
            ),
          point,
        ),
      ).toBe(true);
      await page.mouse.click(point.x, point.y);
      await page.mouse.move(center.x, center.y);
      await page.mouse.wheel(0, -1200);
      await expect
        .poll(() => screen.evaluate((node) => node.scrollTop))
        .toBe(0);
      const card = screen.locator('[data-slot="card"]').first();
      const cardTop = await card.evaluate(
        (node) => node.getBoundingClientRect().top,
      );
      const screenTop = await screen.evaluate(
        (node) => node.getBoundingClientRect().top,
      );
      expect(cardTop).toBeGreaterThanOrEqual(screenTop - 1);
    });

    test(`${screenSpec.name} (${variant}) centres the card in a roomy viewport`, async ({
      page,
    }) => {
      const screen = await openScreen(page, screenSpec.face, variant, 800);
      const card = screen.locator('[data-slot="card"]').first();
      await expect(card).toBeVisible();
      const difference = await card.evaluate((node) => {
        const cardBox = node.getBoundingClientRect();
        for (
          let parent = node.parentElement;
          parent !== null;
          parent = parent.parentElement
        ) {
          const style = getComputedStyle(parent);
          if (
            style.display === "flex" &&
            style.justifyContent.includes("center") &&
            style.alignItems.includes("center")
          ) {
            const region = parent.getBoundingClientRect();
            return Math.abs(
              cardBox.top +
                cardBox.height / 2 -
                (region.top + region.height / 2),
            );
          }
        }
        throw new Error("card has no centering flex region");
      });
      expect(difference).toBeLessThanOrEqual(2);
    });
  }
}
