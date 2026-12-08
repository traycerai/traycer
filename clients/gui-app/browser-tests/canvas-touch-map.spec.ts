import { expect, test, type Locator, type Page } from "@playwright/test";

import { fixture } from "./support/fixtures.ts";

// Where the app's page keeps the touches over a canvas drawn in a canvas page
// (`components/canvas-artifact/canvas-moving-layer.tsx`). The map is read
// from real boxes: clipping, the top layer and a control's touch target are
// the browser's, which jsdom has none of. The rules themselves stay in Vitest
// (`canvas-moving-layer.test.tsx`).

// A touch screen, where the app's small controls reach past their boxes.
test.use({
  viewport: { width: 1000, height: 700 },
  hasTouch: true,
  isMobile: true,
  actionTimeout: 10_000,
});

interface Area {
  readonly x: number;
  readonly y: number;
  readonly width: number;
  readonly height: number;
}

interface TouchMap {
  readonly areas: readonly Area[];
  readonly exclusions: readonly Area[];
}

interface ProbeWindow extends Window {
  __canvasTouchMap?: TouchMap;
}

async function touchMap(page: Page): Promise<TouchMap> {
  return page.evaluate(() => {
    const probe: ProbeWindow = window;
    return probe.__canvasTouchMap ?? { areas: [], exclusions: [] };
  });
}

async function boxOf(locator: Locator): Promise<Area> {
  const box = await locator.boundingBox();
  if (box === null) throw new Error(`no layout box for ${locator.toString()}`);
  return box;
}

/** Whether `outer` holds all of `inner`, to the pixel. */
function covers(outer: Area, inner: Area): boolean {
  return (
    outer.x <= inner.x + 1 &&
    outer.y <= inner.y + 1 &&
    outer.x + outer.width >= inner.x + inner.width - 1 &&
    outer.y + outer.height >= inner.y + inner.height - 1
  );
}

function overlaps(a: Area, b: Area): boolean {
  return (
    a.x < b.x + b.width &&
    b.x < a.x + a.width &&
    a.y < b.y + b.height &&
    b.y < a.y + a.height
  );
}

function rounded(area: Area): Area {
  return {
    x: Math.round(area.x),
    y: Math.round(area.y),
    width: Math.round(area.width),
    height: Math.round(area.height),
  };
}

/** Loads the fixture and waits for the map to know the canvas's control. */
async function openCanvas(page: Page): Promise<Area> {
  await page.goto(fixture("canvas-touch-map"));
  await expect
    .poll(async () => (await touchMap(page)).exclusions.length)
    .toBeGreaterThan(0);
  expect(
    await page.evaluate(() => window.matchMedia("(pointer: coarse)").matches),
  ).toBe(true);
  return boxOf(page.getByTestId("stage"));
}

test("the canvas cutout clears its ancestor fills and preserves the adjacent pane", async ({
  page,
}) => {
  await openCanvas(page);
  const colours = await page.getByTestId("stage").evaluate((stage) => {
    if (!(stage instanceof HTMLElement)) throw new Error("no canvas stage");
    const adjacent = stage.previousElementSibling;
    if (!(adjacent instanceof HTMLElement)) throw new Error("no adjacent pane");

    const ancestors: HTMLElement[] = [];
    for (
      let element: HTMLElement | null = stage;
      element !== null;
      element = element.parentElement
    ) {
      ancestors.push(element);
    }
    for (const element of [...ancestors, adjacent]) {
      element.style.backgroundColor = "rgb(40, 60, 80)";
      element.style.backgroundImage = "linear-gradient(red, blue)";
    }
    return {
      ancestors: ancestors.map((element) => {
        const style = getComputedStyle(element);
        return [style.backgroundColor, style.backgroundImage];
      }),
      adjacent: getComputedStyle(adjacent).backgroundColor,
    };
  });

  expect(colours.ancestors.length).toBeGreaterThan(2);
  expect(colours.ancestors).toEqual(
    colours.ancestors.map(() => ["rgba(0, 0, 0, 0)", "none"]),
  );
  expect(colours.adjacent).toBe("rgb(40, 60, 80)");
});

test("a wide table and a long code line scrolled in the chat claim none of the canvas", async ({
  page,
}) => {
  const stage = await openCanvas(page);
  const { exclusions } = await touchMap(page);

  for (const id of ["wide-table", "long-line"]) {
    const box = await boxOf(page.getByTestId(id));
    const pastThePane = box.x + box.width - stage.x;
    expect(pastThePane).toBeGreaterThan(0);
    const hidden = {
      x: stage.x,
      y: box.y,
      width: pastThePane,
      height: box.height,
    };
    expect(exclusions.filter((area) => overlaps(area, hidden))).toEqual([]);
  }
});

test("a control over the canvas claims its box and no more", async ({
  page,
}) => {
  await openCanvas(page);
  const control = await boxOf(page.getByTestId("control"));

  expect((await touchMap(page)).exclusions.map(rounded)).toEqual([
    rounded(control),
  ]);
});

test("a toast over the canvas claims its card, not its close button's reach above it", async ({
  page,
}) => {
  await openCanvas(page);
  await page.getByRole("button", { name: "Show toast" }).click();
  const card = page.locator("[data-sonner-toast]");
  await expect(card).toBeVisible();
  const aboveTheCard = async (): Promise<{ x: number; y: number }> => {
    const box = await boxOf(card);
    const close = await boxOf(card.locator("[data-close-button]"));
    return { x: close.x + close.width / 2, y: box.y - 3 };
  };

  // The accepted cost: just above the card, the browser still gives the close
  // button the touch, and the map gives it to the canvas.
  await expect
    .poll(async () =>
      page.evaluate(
        ({ x, y }) =>
          (document.elementFromPoint(x, y)?.closest("[data-close-button]") ??
            null) !== null,
        await aboveTheCard(),
      ),
    )
    .toBe(true);

  await expect
    .poll(async () => {
      const box = await boxOf(card);
      const point = { ...(await aboveTheCard()), width: 0.5, height: 0.5 };
      const { exclusions } = await touchMap(page);
      return {
        card: exclusions.some((area) => covers(area, box)),
        above: exclusions.some((area) => overlaps(area, point)),
      };
    })
    .toEqual({ card: true, above: false });
});

test("an open modal menu claims the whole canvas", async ({ page }) => {
  const stage = await openCanvas(page);
  await page.getByRole("button", { name: "Open menu" }).click();
  await expect(page.getByRole("menu")).toBeVisible();

  await expect
    .poll(async () => (await touchMap(page)).exclusions.map(rounded))
    .toEqual([rounded(stage)]);
});

test("a popover shown from inside a clipped row claims what it shows", async ({
  page,
}) => {
  await openCanvas(page);
  const popover = page.getByTestId("popover");
  await popover.evaluate((element: HTMLElement) => element.showPopover());
  await expect(popover).toBeVisible();
  const box = await boxOf(popover);

  await expect
    .poll(async () =>
      (await touchMap(page)).exclusions.some((area) => covers(area, box)),
    )
    .toBe(true);
});
