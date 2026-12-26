import { expect, test, type Locator, type Page } from "@playwright/test";
import { boxOf, fixture, type Box } from "./support/fixtures.ts";

/**
 * What a person presses on the canvas. The agents are left out: they are its
 * picture, and move with its camera.
 */
const CONTROLS =
  'button:not([data-testid^="comm-graph-node-"], [aria-label^="Open "])';

function overlaps(a: Box, b: Box): boolean {
  return (
    a.x < b.x + b.width &&
    b.x < a.x + a.width &&
    a.y < b.y + b.height &&
    b.y < a.y + a.height
  );
}

function expectInside(inner: Box, outer: Box): void {
  expect(inner.x).toBeGreaterThanOrEqual(outer.x);
  expect(inner.y).toBeGreaterThanOrEqual(outer.y);
  expect(inner.x + inner.width).toBeLessThanOrEqual(outer.x + outer.width);
  expect(inner.y + inner.height).toBeLessThanOrEqual(outer.y + outer.height);
}

/** The graph's or the office's own area, which the notice is on or above. */
const canvas = (page: Page) => page.locator('[role="status"] + *');

interface Camera {
  readonly x: number;
  readonly y: number;
  readonly zoom: number;
}

const cameraText = (page: Page) => page.getByLabel("Camera");

/** The camera the canvas asked to keep, once it differs from `previous`. */
async function cameraAfter(page: Page, previous: string): Promise<Camera> {
  await expect(cameraText(page)).not.toHaveText(previous);
  return JSON.parse(await cameraText(page).innerText()) as Camera;
}

async function pointAt(page: Page, box: Box): Promise<void> {
  await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
}

test.describe("communication graph notice on its canvas", () => {
  for (const { mode, width, font, above, controls } of [
    { mode: "office", width: 120, font: 16, above: true, controls: 7 },
    { mode: "office", width: 240, font: 16, above: false, controls: 7 },
    { mode: "graph", width: 120, font: 16, above: true, controls: 5 },
    { mode: "graph", width: 240, font: 16, above: false, controls: 5 },
    // The graph's own controls do not shrink with the text.
    { mode: "graph", width: 240, font: 10, above: false, controls: 5 },
    // Too narrow by the limit in pixels alone, then by the one in rem alone.
    { mode: "graph", width: 200, font: 10, above: true, controls: 5 },
    { mode: "office", width: 240, font: 20, above: true, controls: 7 },
  ]) {
    test(`on a ${String(width)}px ${mode} with a ${String(font)}px font lies ${above ? "above" : "on"} the canvas, clear of its controls`, async ({
      page,
    }) => {
      await page.goto(
        `${fixture("comm-graph-notice")}?mode=${mode}&width=${String(width)}&font=${String(font)}`,
      );
      const tile = page.getByTestId("tile");
      const notice = page.getByTestId("comm-graph-notice");
      const retry = page.getByRole("button", { name: "Try again" });
      const others = tile.locator(CONTROLS).filter({ hasNotText: "Try again" });
      await expect(others).toHaveCount(controls);
      await expect(page.locator("html")).toHaveCSS(
        "font-size",
        `${String(font)}px`,
      );

      const [outer, area, line, button] = [
        await boxOf(tile),
        await boxOf(canvas(page)),
        await boxOf(notice),
        await boxOf(retry),
      ];
      expectInside(line, outer);
      expectInside(button, outer);
      if (above) {
        expect(line.y + line.height).toBeLessThanOrEqual(area.y);
      } else {
        expectInside(line, area);
      }
      for (const control of await others.all()) {
        const box = await boxOf(control);
        expect(overlaps(line, box), control.toString()).toBe(false);
        expect(overlaps(button, box), control.toString()).toBe(false);
      }

      await retry.click();

      await expect(page.getByLabel("Retries")).toHaveText("1");
    });
  }
});

test.describe("a wheel over the office floor and its notice", () => {
  for (const { width, form } of [
    { width: 200, form: "above" },
    { width: 600, form: "on" },
  ]) {
    test(`a swipe that starts on Try again, with the notice ${form} the floor, moves the floor and is not the shell's`, async ({
      page,
    }) => {
      await page.goto(
        `${fixture("comm-graph-notice")}?mode=office&width=${String(width)}`,
      );
      const floor = canvas(page);
      const retry = page.getByRole("button", { name: "Try again" });
      const [area, button] = [await boxOf(floor), await boxOf(retry)];
      expect(button.y + button.height <= area.y).toBe(form === "above");
      // A first swipe on the floor leaves the camera in the person's hands.
      await expect(cameraText(page)).toHaveText("null");
      await pointAt(page, area);
      await page.mouse.wheel(30, 0);
      const before = await cameraAfter(page, "null");
      const beforeText = await cameraText(page).innerText();

      await pointAt(page, button);
      await page.mouse.wheel(30, 0);

      const after = await cameraAfter(page, beforeText);
      expect(after.x).not.toBeCloseTo(before.x, 0);
      expect(after.y).toBeCloseTo(before.y, 5);
      expect(after.zoom).toBe(before.zoom);
      await expect(page.getByLabel("Swipe ownership")).toHaveText(
        JSON.stringify({ back: true, forward: true }),
      );
    });
  }

  test("a ctrl+wheel keeps the point of the floor under the pointer", async ({
    page,
  }) => {
    // The notice is above the floor here, so the floor does not begin where
    // the frame around both does.
    await page.goto(`${fixture("comm-graph-notice")}?mode=office&width=200`);
    const area = await boxOf(canvas(page));
    // Whole pixels, as a wheel event reports its pointer.
    const pointer = {
      x: Math.round(area.x + area.width / 4),
      y: Math.round(area.y + area.height / 4),
    };
    const point = { x: pointer.x - area.x, y: pointer.y - area.y };
    await page.mouse.move(pointer.x, pointer.y);
    await page.mouse.wheel(10, 0);
    const before = await cameraAfter(page, "null");
    const beforeText = await cameraText(page).innerText();

    await page.keyboard.down("Control");
    await page.mouse.wheel(0, -120);
    await page.keyboard.up("Control");

    const after = await cameraAfter(page, beforeText);
    expect(after.zoom).toBeGreaterThan(before.zoom);
    for (const axis of ["x", "y"] as const) {
      expect((point[axis] - after[axis]) / after.zoom).toBeCloseTo(
        (point[axis] - before[axis]) / before.zoom,
        0,
      );
    }
  });
});

interface Tile {
  readonly mode: "office" | "graph";
  readonly width: number;
  readonly height: number;
  readonly font: number;
}

/** A tile with the transport bar, the office in its view of the longest name. */
async function openTile(page: Page, tile: Tile): Promise<void> {
  await page.goto(
    `${fixture("comm-graph-notice")}?mode=${tile.mode}&width=${String(tile.width)}&height=${String(tile.height)}&font=${String(tile.font)}&view=mission-control&bar`,
  );
  await expect(page.locator("html")).toHaveCSS(
    "font-size",
    `${String(tile.font)}px`,
  );
  await expect(page.getByTestId("comm-graph-notice")).toBeVisible();
}

/**
 * The controls the tile shows, and what is wrong with where they and the notice
 * lie: cut off by their container, under something where a person would press,
 * or over one another.
 */
async function inspect(page: Page) {
  return page.getByTestId("tile").evaluate((tile, controls) => {
    const area = tile.querySelector(
      '[data-testid="comm-graph-office-canvas"], [data-testid="comm-graph-canvas"]',
    );
    const notice = tile.querySelector('[data-testid="comm-graph-notice"]');
    if (area === null || notice === null) throw new Error("no canvas");
    const side = tile.querySelector("[data-comm-graph-detail-panel]");
    const isCut = (inner: DOMRect, outer: DOMRect) =>
      inner.left < outer.left - 0.5 ||
      inner.right > outer.right + 0.5 ||
      inner.top < outer.top - 0.5 ||
      inner.bottom > outer.bottom + 0.5;
    const meet = (a: DOMRect, b: DOMRect) =>
      Math.min(a.right, b.right) - Math.max(a.left, b.left) > 1 &&
      Math.min(a.bottom, b.bottom) - Math.max(a.top, b.top) > 1;
    const shown = [...tile.querySelectorAll(`${controls}, [role="slider"]`)]
      .filter(
        (element) =>
          element.closest(".sr-only, .react-flow__viewport") === null &&
          element.getAttribute("data-testid") !==
            "comm-graph-detail-resize-handle" &&
          element.checkVisibility({ visibilityProperty: true }),
      )
      .map((element) => ({
        element,
        name:
          element.getAttribute("aria-label") ??
          element.getAttribute("data-testid") ??
          element.textContent.trim(),
        box: element.getBoundingClientRect(),
      }));
    const faults: string[] = [];
    const line = notice.getBoundingClientRect();
    if (isCut(line, tile.getBoundingClientRect())) faults.push("notice cut");
    if (side !== null && meet(line, side.getBoundingClientRect())) {
      faults.push("notice under the panel");
    }
    for (const [index, { element, name, box }] of shown.entries()) {
      const holder = [area, side].find((part) => part?.contains(element));
      if (isCut(box, (holder ?? tile).getBoundingClientRect())) {
        faults.push(`${name} cut`);
      }
      // A quarter in: the corners are rounded.
      const left = box.left + box.width / 4;
      const right = box.right - box.width / 4;
      const pressed = [
        [left, box.top + 3],
        [right, box.bottom - 3],
        [left + box.width / 4, box.top + box.height / 2],
      ];
      if (
        !pressed.every(([x, y]) =>
          element.contains(document.elementFromPoint(x, y)),
        )
      ) {
        faults.push(`${name} covered`);
      }
      if (!notice.contains(element) && meet(box, line)) {
        faults.push(`${name} over the notice`);
      }
      for (const other of shown.slice(index + 1)) {
        if (meet(box, other.box)) faults.push(`${name} over ${other.name}`);
      }
    }
    return { shown: shown.map(({ name }) => name), faults };
  }, CONTROLS);
}

const retryButton = (page: Page) =>
  page.getByRole("button", { name: "Try again", exact: true });
const modeButton = (page: Page, mode: Tile["mode"]) =>
  page.getByTestId(`comm-graph-mode-${mode}`);

/** A button's words take no room where its icon stands alone. */
async function hasWords(button: Locator): Promise<boolean> {
  return (await boxOf(button.locator(".truncate"))).width > 1;
}

async function zoomLie(page: Page): Promise<"row" | "column" | "neither"> {
  const [zoomIn, zoomOut] = [
    await boxOf(page.getByRole("button", { name: /^zoom in$/i })),
    await boxOf(page.getByRole("button", { name: /^zoom out$/i })),
  ];
  if (Math.abs(zoomIn.y - zoomOut.y) < 1) return "row";
  return Math.abs(zoomIn.x - zoomOut.x) < 1 ? "column" : "neither";
}

async function expectForm(page: Page, form: "short" | "full"): Promise<void> {
  const full = form === "full";
  expect({
    office: await hasWords(modeButton(page, "office")),
    graph: await hasWords(modeButton(page, "graph")),
    retry: await hasWords(retryButton(page)),
    zoom: await zoomLie(page),
  }).toEqual({
    office: full,
    graph: full,
    retry: full,
    zoom: full ? "column" : "row",
  });
}

async function expectWhole(
  page: Page,
  controls: ReadonlyArray<string>,
): Promise<void> {
  const { shown, faults } = await inspect(page);
  expect(faults).toEqual([]);
  expect([...shown].sort()).toEqual([...controls].sort());
}

const CANVAS_CONTROLS = {
  office: [
    "Office view",
    "comm-graph-mode-office",
    "comm-graph-mode-graph",
    "What the office signals mean",
    "Zoom in",
    "Zoom out",
    "Fit the office floor",
  ],
  graph: [
    "Zoom In",
    "Zoom Out",
    "Fit View",
    "comm-graph-mode-office",
    "comm-graph-mode-graph",
  ],
};
const BAR_CONTROLS = [
  "Play timeline",
  "Playback speed 1x",
  "Event timeline",
  "comm-graph-transport-follow-live",
];
/** A wide bar has room for these as well. */
const END_MARKS = ["Earlier messages", "Later messages"];

test.describe("every control of a graph tile with its bar", () => {
  for (const mode of ["office", "graph"] as const) {
    for (const font of [16, 20]) {
      test(`of a 240x240 ${mode} with a ${String(font)}px font is whole and clear of the others`, async ({
        page,
      }) => {
        await openTile(page, { mode, width: 240, height: 240, font });
        await expectWhole(page, [
          "Try again",
          ...BAR_CONTROLS,
          ...CANVAS_CONTROLS[mode],
        ]);
        await expectForm(page, "short");
      });

      test(`of a 600x500 ${mode} with a ${String(font)}px font is whole, in the full form`, async ({
        page,
      }) => {
        await openTile(page, { mode, width: 600, height: 500, font });
        const controls = [
          "Try again",
          ...BAR_CONTROLS,
          ...END_MARKS,
          ...CANVAS_CONTROLS[mode],
        ];
        await expectWhole(page, controls);
        await expectForm(page, "full");
      });
    }
  }
});

test.describe("the limits of the graph's forms", () => {
  // At a 16px font the canvas is too short under 148px, or under 180px where
  // it is narrower than 280px, or under 264px where it is narrower than 208px.
  for (const { width, height, form } of [
    { width: 300, height: 146, form: "short" },
    { width: 300, height: 150, form: "full" },
    { width: 240, height: 178, form: "short" },
    { width: 240, height: 182, form: "full" },
    { width: 200, height: 262, form: "short" },
    { width: 200, height: 266, form: "full" },
  ] as const) {
    test(`a ${String(width)}px office ${String(height)}px high has the ${form} form`, async ({
      page,
    }) => {
      await page.goto(
        `${fixture("comm-graph-notice")}?width=${String(width)}&height=${String(height)}&view=mission-control`,
      );
      await expect(retryButton(page)).toBeVisible();

      await expectForm(page, form);
      await expectWhole(page, ["Try again", ...CANVAS_CONTROLS.office]);
    });
  }
});

test.describe("the short forms' names", () => {
  const named = (page: Page) => [
    { button: modeButton(page, "office"), name: "Office" },
    { button: modeButton(page, "graph"), name: "Graph" },
    { button: retryButton(page), name: "Try again" },
  ];

  test("are kept, and shown on hover", async ({ page }) => {
    await openTile(page, { mode: "office", width: 240, height: 240, font: 16 });
    for (const { button, name } of named(page)) {
      await expect(button).toHaveAccessibleName(name);
      await button.hover();
      await expect(page.getByRole("tooltip")).toHaveText(name);
      // Off the tile in steps: a tooltip holds on through a single jump.
      await page.mouse.move(900, 600, { steps: 5 });
      await expect(page.getByRole("tooltip")).toHaveCount(0);
    }
  });

  test("are not shown on hover in the full form", async ({ page }) => {
    await page.clock.install({ time: new Date("2026-01-01T00:00:00Z") });
    await openTile(page, { mode: "office", width: 600, height: 500, font: 16 });
    for (const { button, name } of named(page)) {
      await expect(button).toHaveAccessibleName(name);
      await button.hover();
      // Past the delay a tooltip opens after.
      await page.clock.runFor(2_000);
      await expect(page.getByRole("tooltip")).toHaveCount(0);
    }
  });

  test("a notice cut to one line shows whole on hover, and is whole for assistive technology", async ({
    page,
  }) => {
    await openTile(page, { mode: "office", width: 160, height: 240, font: 16 });
    const whole = "Messages couldn't be loaded.";
    const line = page.getByTestId("comm-graph-notice").getByText(whole);
    expect(
      await line.evaluate(
        (element) => element.scrollWidth > element.clientWidth,
      ),
    ).toBe(true);
    await expect(
      page.getByRole("status").filter({ hasText: "Try again" }),
    ).toContainText(whole);

    await line.hover();

    await expect(page.getByRole("tooltip")).toHaveText(whole);
  });
});
