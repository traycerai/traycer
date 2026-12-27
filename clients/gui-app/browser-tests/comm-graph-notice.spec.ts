import { expect, test, type Locator, type Page } from "@playwright/test";
import {
  isCut,
  meet,
  readGraphTile,
  windowErrors,
} from "./support/comm-graph-tile.ts";
import { boxOf, fixture, nextFrames, type Box } from "./support/fixtures.ts";
import {
  barFaults,
  readBarTexts,
  switchFaults,
} from "./support/comm-graph-bar.ts";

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

async function openPage(page: Page, query: string): Promise<void> {
  await page.goto(`${fixture("comm-graph-notice")}?${query}`);
  await expect(page.getByTestId("tile")).toBeVisible();
  await page.evaluate(() => document.fonts.ready);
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
      await openPage(
        page,
        `mode=${mode}&width=${String(width)}&font=${String(font)}`,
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

      // Laid out again as the page's own font arrives.
      await expect(async () => {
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
      }).toPass();

      await retry.click();

      await expect(page.getByLabel("Retries")).toHaveText("1");
    });
  }
});

test.describe("the empty part of the row of upper controls", () => {
  for (const mode of ["office", "graph"] as const) {
    test(`lets a wheel and a drag through to the ${mode}`, async ({ page }) => {
      await openPage(page, `mode=${mode}&width=600`);
      // Level with the view modes, which stand at the row's other end.
      const toggle = await boxOf(modeButton(page, mode));
      const at = {
        x: (await boxOf(canvas(page))).x + 30,
        y: toggle.y + toggle.height / 2,
      };
      await page.mouse.move(at.x, at.y);
      const before = await cameraText(page).innerText();

      await page.mouse.wheel(40, 30);
      const wheeled = await cameraAfter(page, before);
      const wheeledText = await cameraText(page).innerText();
      await page.mouse.down();
      await page.mouse.move(at.x + 80, at.y + 60, { steps: 5 });
      await page.mouse.up();

      expect(await cameraAfter(page, wheeledText)).not.toEqual(wheeled);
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
      await openPage(page, `mode=office&width=${String(width)}`);
      const floor = canvas(page);
      const retry = page.getByRole("button", { name: "Try again" });
      await expect
        .poll(async () => {
          const [area, button] = [await boxOf(floor), await boxOf(retry)];
          return button.y + button.height <= area.y;
        })
        .toBe(form === "above");
      const [area, button] = [await boxOf(floor), await boxOf(retry)];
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
    await openPage(page, `mode=office&width=200`);
    const opened = await boxOf(canvas(page));
    // Whole pixels, as a wheel event reports its pointer.
    const pointer = {
      x: Math.round(opened.x + opened.width / 4),
      y: Math.round(opened.y + opened.height / 4),
    };
    await page.mouse.move(pointer.x, pointer.y);
    await page.mouse.wheel(10, 0);
    const before = await cameraAfter(page, "null");
    const beforeText = await cameraText(page).innerText();

    await page.keyboard.down("Control");
    await page.mouse.wheel(0, -120);
    await page.keyboard.up("Control");

    const after = await cameraAfter(page, beforeText);
    expect(after.zoom).toBeGreaterThan(before.zoom);
    // Where the floor was at the wheel: the notice above it can have been
    // laid out again in the page's own font since the page opened.
    const area = await boxOf(canvas(page));
    const point = { x: pointer.x - area.x, y: pointer.y - area.y };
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
  await openPage(
    page,
    `mode=${tile.mode}&width=${String(tile.width)}&height=${String(tile.height)}&font=${String(tile.font)}&view=mission-control&bar`,
  );
  await expect(page.locator("html")).toHaveCSS(
    "font-size",
    `${String(tile.font)}px`,
  );
  await expect(page.getByTestId("comm-graph-notice")).toBeVisible();
}

/** A press on the track, part of the way along it, which leaves live. */
async function replayByTrack(page: Page): Promise<void> {
  const slider = page.getByRole("slider", { name: "Event timeline" });
  const track = await boxOf(slider);
  await page.mouse.click(
    track.x + track.width * 0.6,
    track.y + track.height / 2,
  );
  await page.mouse.move(0, 700);
  await expect(slider).toHaveAttribute("aria-valuetext", /^Event \d+, /);
}

const panel = (page: Page) => page.locator("[data-comm-graph-detail-panel]");

const isFocused = (target: Locator) =>
  target.evaluate((element) => element === document.activeElement);

/** Moves the focus to `target` by Tab. */
async function tabTo(page: Page, target: Locator): Promise<void> {
  // More presses than once round the page takes.
  for (let press = 0; press < 60; press += 1) {
    if (await isFocused(target)) return;
    await page.keyboard.press("Tab");
  }
  await expect(target).toBeFocused();
}

const agentA = (page: Page, mode: Tile["mode"]) =>
  page.getByTestId(
    `comm-graph-${mode === "office" ? "office-agent" : "node"}-a`,
  );
const closeButton = (page: Page) =>
  page.getByRole("button", { name: "Close details" });

/** By key: in a short tile the agent can lie under a control. */
async function openPanel(page: Page, mode: Tile["mode"]): Promise<void> {
  await tabTo(page, agentA(page, mode));
  await page.keyboard.press("Enter");
  await expect(panel(page)).toBeVisible();
}

/**
 * Moves the pointer over the floor until a character there is under it, which
 * the floor shows by its cursor.
 */
async function pointAtAnAgentOnTheFloor(
  page: Page,
  floor: Locator,
): Promise<void> {
  const box = await boxOf(floor);
  // Outward from the middle, where the fitted floor has its characters.
  const points: { x: number; y: number }[] = [];
  for (let y = box.y + 8; y < box.y + box.height; y += 8) {
    for (let x = box.x + 8; x < box.x + box.width; x += 12) {
      points.push({ x, y });
    }
  }
  const fromMiddle = (at: { x: number; y: number }): number =>
    Math.hypot(at.x - box.x - box.width / 2, at.y - box.y - box.height / 2);
  points.sort((a, b) => fromMiddle(a) - fromMiddle(b));
  for (const { x, y } of points) {
    await page.mouse.move(x, y);
    // A move is handled with the next frame.
    await page.evaluate(
      () => new Promise((done) => requestAnimationFrame(done)),
    );
    // Read from the floor itself: a character under the pointer has the
    // trigger of its hover card laid over it.
    const found = await floor.evaluate(
      (element) => element.style.cursor === "pointer",
    );
    if (found) return;
  }
  throw new Error("no character on the floor");
}

async function closePanel(page: Page): Promise<void> {
  await tabTo(page, closeButton(page));
  await page.keyboard.press("Enter");
  await expect(panel(page)).toHaveCount(0);
}

/**
 * The controls the tile shows, and what is wrong with where they and the notice
 * lie: cut off by their container, under something where a person would press,
 * or over one another.
 */
async function inspect(page: Page) {
  const { controls, notice, panel, tile } = await readGraphTile(
    page,
    `${CONTROLS}, [data-testid="comm-graph-agent-panel-open"], [role="slider"]`,
  );
  if (notice === null) throw new Error("no notice");
  const shown = controls.filter((control) => !control.isResizeHandle);
  const faults: string[] = [];
  if (isCut(notice, tile)) faults.push("notice cut");
  if (panel !== null && meet(notice, panel)) {
    faults.push("notice under the panel");
  }
  for (const [index, control] of shown.entries()) {
    const { box, name } = control;
    if (isCut(box, control.holder)) faults.push(`${name} cut`);
    if (!control.hitAcross) faults.push(`${name} covered`);
    if (!control.inNotice && meet(box, notice)) {
      faults.push(`${name} over the notice`);
    }
    for (const other of shown.slice(index + 1)) {
      if (meet(box, other.box)) faults.push(`${name} over ${other.name}`);
    }
  }
  return { shown: shown.map(({ name }) => name), faults };
}

const areaOf = (page: Page, mode: Tile["mode"]) =>
  page.getByTestId(
    mode === "office" ? "comm-graph-office-canvas" : "comm-graph-canvas",
  );
const retryButton = (page: Page) =>
  page.getByRole("button", { name: "Try again", exact: true });
const modeButton = (page: Page, mode: Tile["mode"]) =>
  page.getByTestId(`comm-graph-mode-${mode}`);

/** A button's words take no room where its icon stands alone. */
async function hasWords(button: Locator): Promise<boolean> {
  return (await boxOf(button.locator(".truncate"))).width > 1;
}

type ZoomLie = "row" | "column" | "gone" | "neither";

async function zoomLie(page: Page): Promise<ZoomLie> {
  // A button with no room is not drawn, and a box of it would be waited for.
  const boxOfZoom = async (name: string) => {
    const button = page.locator(`[aria-label="${name}" i]`);
    return (await button.count()) === 0 ? null : button.boundingBox();
  };
  const [zoomIn, zoomOut] = [
    await boxOfZoom("zoom in"),
    await boxOfZoom("zoom out"),
  ];
  if (zoomIn === null || zoomOut === null) {
    return zoomIn === zoomOut ? "gone" : "neither";
  }
  if (Math.abs(zoomIn.y - zoomOut.y) < 1) return "row";
  return Math.abs(zoomIn.x - zoomOut.x) < 1 ? "column" : "neither";
}

/** What of the graph's controls has its full form. */
interface Form {
  /** Whether the two view modes show their names. */
  readonly names: boolean;
  /** Whether Try again shows its words. */
  readonly retry: boolean;
  readonly zoom: ZoomLie;
}

const SHORT: Form = { names: false, retry: false, zoom: "row" };
const FULL: Form = { names: true, retry: true, zoom: "column" };

async function expectForm(page: Page, form: Form): Promise<void> {
  await expect
    .poll(async () => ({
      office: await hasWords(modeButton(page, "office")),
      graph: await hasWords(modeButton(page, "graph")),
      retry: await hasWords(retryButton(page)),
      zoom: await zoomLie(page),
    }))
    .toEqual({
      office: form.names,
      graph: form.names,
      retry: form.retry,
      zoom: form.zoom,
    });
}

async function expectWhole(
  page: Page,
  controls: ReadonlyArray<string>,
): Promise<void> {
  await expect
    .poll(async () => {
      const { shown, faults } = await inspect(page);
      return { faults, shown: [...shown].sort() };
    })
    .toEqual({ faults: [], shown: [...controls].sort() });
}

async function expectPanel(
  page: Page,
  mode: Tile["mode"],
  lies: "covers" | "beside",
): Promise<void> {
  await expect(async () => {
    const [tile, area, side] = [
      await boxOf(page.getByTestId("tile")),
      await boxOf(areaOf(page, mode)),
      await boxOf(panel(page)),
    ];
    if (lies === "covers") {
      expect(side.x).toBeCloseTo(tile.x, 0);
      expect(side.width).toBeCloseTo(tile.width, 0);
    } else {
      expect(side.x).toBeGreaterThanOrEqual(area.x + area.width - 0.5);
    }
  }).toPass();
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
const PANEL_CONTROLS = ["Open agent", "Close details"];
/** The office's and the graph's, and the office's legend with them. */
const ZOOM_AND_LEGEND = [
  "Zoom in",
  "Zoom out",
  "Fit the office floor",
  "What the office signals mean",
  "Zoom In",
  "Zoom Out",
  "Fit View",
];
/** `controls` where the canvas has no room for those, which More has then. */
const withMore = (controls: ReadonlyArray<string>): string[] => [
  ...controls.filter((control) => !ZOOM_AND_LEGEND.includes(control)),
  "More",
];
const NOTICE_TEXT = "Messages couldn't be loaded.";
/** A notice cut off at the end of its line is a button, at 240px with 20px text. */
const cutNotice = (font: number) => (font === 20 ? [NOTICE_TEXT] : []);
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
      test(`of a 240x240 ${mode} with a ${String(font)}px font is whole and clear of the others, with the panel closed and open`, async ({
        page,
      }) => {
        await openTile(page, { mode, width: 240, height: 240, font });
        const bar = ["Try again", ...cutNotice(font), ...BAR_CONTROLS];
        await expectWhole(page, [...bar, ...CANVAS_CONTROLS[mode]]);
        await expectForm(page, {
          ...SHORT,
          zoom: font === 16 ? "column" : "row",
        });

        await openPanel(page, mode);

        await expectWhole(page, [...bar, ...PANEL_CONTROLS]);
        await expectPanel(page, mode, "covers");
        expect(await hasWords(retryButton(page))).toBe(false);
      });

      // A tile of 240 less its tab strip, where the panel has its low form.
      test(`of a 240x195 ${mode} with a ${String(font)}px font is whole and clear of the others, with the panel closed and open`, async ({
        page,
      }) => {
        await openTile(page, { mode, width: 240, height: 195, font });
        const bar = ["Try again", ...cutNotice(font), ...BAR_CONTROLS];
        // At 20px no room is left for the zoom buttons or the legend's.
        await expectWhole(page, [
          ...bar,
          ...(font === 20
            ? withMore(CANVAS_CONTROLS[mode])
            : CANVAS_CONTROLS[mode]),
        ]);

        await openPanel(page, mode);

        await expect(
          panel(page).locator("[data-comm-graph-list-note], p > span"),
        ).toHaveCount(1);
        await expectWhole(page, [...bar, ...PANEL_CONTROLS]);
      });

      // Wide enough for the panel to lie beside the canvas.
      const wide = font === 16 ? 600 : 700;
      test(`of a ${String(wide)}x500 ${mode} with a ${String(font)}px font is whole, in the full form, with the panel closed and beside`, async ({
        page,
      }) => {
        await openTile(page, { mode, width: wide, height: 500, font });
        const controls = [
          "Try again",
          ...BAR_CONTROLS,
          ...END_MARKS,
          ...CANVAS_CONTROLS[mode],
        ];
        await expectWhole(page, controls);
        await expectForm(page, FULL);

        await openPanel(page, mode);

        await expectWhole(page, [...controls, ...PANEL_CONTROLS]);
        await expectPanel(page, mode, "beside");
        await expectForm(page, FULL);
      });
    }
  }
});

test.describe("the limits of the graph's forms", () => {
  // At a 16px font a canvas is short under 148px, or under 180px where it is
  // narrower than 280px, or under 264px where it is narrower than 208px: Try
  // again is then its icon, and so are the view modes, which in the office are
  // too where it is narrower than 280px. The zoom buttons stand in a row where
  // under 104px are left below the upper controls, and go under 44px.
  interface Size extends Form {
    readonly mode: Tile["mode"];
    readonly width: number;
    readonly height: number;
    readonly notice: ReadonlyArray<string>;
  }
  const officeSizes: ReadonlyArray<
    Form & { readonly width: number; readonly height: number }
  > = [
    { width: 300, height: 146, ...SHORT },
    { width: 300, height: 150, ...FULL },
    { width: 240, height: 178, names: false, retry: false, zoom: "column" },
    { width: 240, height: 182, names: false, retry: true, zoom: "column" },
    { width: 279, height: 384, names: false, retry: true, zoom: "column" },
    { width: 281, height: 384, ...FULL },
    { width: 240, height: 172, ...SHORT },
    { width: 240, height: 176, names: false, retry: false, zoom: "column" },
    { width: 240, height: 112, names: false, retry: false, zoom: "gone" },
    { width: 240, height: 116, ...SHORT },
  ];
  const sizes: ReadonlyArray<Size> = [
    ...officeSizes.map((size): Size => ({
      ...size,
      mode: "office",
      notice: [],
    })),
    // One line in 200px cuts the notice off.
    {
      mode: "office",
      width: 200,
      height: 262,
      names: false,
      retry: false,
      zoom: "column",
      notice: [NOTICE_TEXT],
    },
    {
      mode: "office",
      width: 200,
      height: 266,
      names: false,
      retry: true,
      zoom: "column",
      notice: [],
    },
    { mode: "graph", width: 279, height: 384, ...FULL, notice: [] },
  ];
  for (const { mode, width, height, names, retry, zoom, notice } of sizes) {
    test(`a ${String(width)}x${String(height)} ${mode} has ${names ? "the names" : "the icons"} of its view modes, ${retry ? "the words" : "the icon"} of Try again and its zoom buttons ${zoom === "gone" ? "gone" : `in a ${zoom}`}`, async ({
      page,
    }) => {
      await openPage(
        page,
        `mode=${mode}&width=${String(width)}&height=${String(height)}&view=mission-control&font=16`,
      );

      await expectForm(page, { names, retry, zoom });
      const controls = CANVAS_CONTROLS[mode];
      await expectWhole(page, [
        "Try again",
        ...notice,
        ...(zoom === "gone" ? withMore(controls) : controls),
      ]);
    });
  }

  // At 35rem the panel has room beside the canvas.
  for (const { width, font, lies } of [
    { width: 559, font: 16, lies: "covers" },
    { width: 560, font: 16, lies: "beside" },
    { width: 699, font: 20, lies: "covers" },
    { width: 700, font: 20, lies: "beside" },
  ] as const) {
    test(`a panel in a ${String(width)}px tile with a ${String(font)}px font ${lies === "covers" ? "covers the canvas" : "lies beside the canvas"}`, async ({
      page,
    }) => {
      await openPage(page, `width=${String(width)}&font=${String(font)}`);
      await expect(page.locator("html")).toHaveCSS(
        "font-size",
        `${String(font)}px`,
      );

      await openPanel(page, "office");

      await expectPanel(page, "office", lies);
    });
  }
});

test("a wheel on the notice above a panel that covers the office leaves the floor where it is", async ({
  page,
}) => {
  await page.clock.install({ time: new Date("2026-01-01T00:00:00Z") });
  await openTile(page, { mode: "office", width: 240, height: 300, font: 16 });
  await openPanel(page, "office");
  const wheel = async (): Promise<void> => {
    await page.mouse.wheel(30, 0);
  };
  const pinch = async (): Promise<void> => {
    await page.keyboard.down("Control");
    await page.mouse.wheel(0, -120);
    await page.keyboard.up("Control");
  };

  await pointAt(page, await boxOf(retryButton(page)));
  await wheel();
  await pinch();
  await expect(page.getByLabel("Swipe ownership")).toHaveText(
    JSON.stringify({ back: true, forward: true }),
  );
  // Past the wait before a camera is kept.
  await page.clock.runFor(2_000);
  await expect(cameraText(page)).toHaveText("null");

  await closePanel(page);
  await pointAt(page, await boxOf(retryButton(page)));
  await wheel();
  const panned = await cameraAfter(page, "null");
  const pannedText = await cameraText(page).innerText();
  await pinch();

  const zoomed = await cameraAfter(page, pannedText);
  expect(zoomed.zoom).toBeGreaterThan(panned.zoom);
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
    const line = page.locator("[data-comm-graph-notice-line]");
    await expect
      .poll(() =>
        line.evaluate((element) => element.scrollWidth > element.clientWidth),
      )
      .toBe(true);
    await expect(
      page.getByRole("status").filter({ hasText: "Try again" }),
    ).toContainText(whole);

    await line.hover();

    await expect(page.getByRole("tooltip")).toHaveText(whole);
  });
});

test.describe("a canvas that a panel covers", () => {
  /** Where the focus is, of the parts of the tile. */
  const focused = (page: Page) =>
    page.evaluate(() => {
      const parts = [
        ["panel", "[data-comm-graph-detail-panel]"],
        ["bar", '[data-testid="comm-graph-transport"]'],
        [
          "canvas",
          '[data-testid="comm-graph-office-canvas"], [data-testid="comm-graph-canvas"]',
        ],
      ];
      const part = parts.find(([, selector]) =>
        document.activeElement?.closest(selector),
      );
      return part === undefined ? "elsewhere" : part[0];
    });

  for (const mode of ["office", "graph"] as const) {
    test(`of the ${mode} is out of reach of Tab and of assistive technology, and comes back as it was`, async ({
      page,
    }) => {
      await openTile(page, { mode, width: 240, height: 300, font: 16 });
      const area = areaOf(page, mode);
      const agent = agentA(page, mode);
      // The graph keeps the camera of its first fit; the office keeps none.
      if (mode === "graph") {
        await expect(cameraText(page)).not.toHaveText("null");
      }
      const fitted = await cameraText(page).innerText();
      // A camera of the person's own, which nothing refits.
      await pointAt(page, await boxOf(area));
      await page.mouse.wheel(30, 30);
      await expect(cameraText(page)).not.toHaveText(fitted);
      const before = {
        area: await boxOf(area),
        agent: await boxOf(agent),
        camera: await cameraText(page).innerText(),
      };
      // Its controls, and its agents as buttons of their own.
      const buttons = area.getByRole("button");
      const agentButton = area.getByRole("button", { name: /Bot a/ });
      const count = await buttons.count();
      await expect(agentButton).toHaveCount(1);
      await openPanel(page, mode);
      await expect(buttons).toHaveCount(0);

      // Opening put the focus on Close.
      await expect(closeButton(page)).toBeFocused();
      await page.keyboard.press("Shift+Tab");
      await page.keyboard.press("Shift+Tab");
      await expect(retryButton(page)).toBeFocused();
      const stops: string[] = [];
      for (let press = 0; press < 20; press += 1) {
        await page.keyboard.press("Tab");
        const part = await focused(page);
        if (part !== stops.at(-1)) stops.push(part);
        if (part === "elsewhere") break;
      }
      expect(stops).toEqual(["panel", "bar", "elsewhere"]);

      await closePanel(page);

      await expect(buttons).toHaveCount(count);
      await expect(agentButton).toHaveCount(1);
      expect(await boxOf(area)).toEqual(before.area);
      expect(await boxOf(agent)).toEqual(before.agent);
      await expect(cameraText(page)).toHaveText(before.camera);
    });
  }
});

const list = (page: Page) => panel(page).getByTestId(/-events$/);
const emptyText = (page: Page) => panel(page).getByTestId(/-empty$/);
const listNote = (page: Page) =>
  panel(page).locator("[data-comm-graph-list-note]");
const headerTitle = (page: Page) =>
  panel(page).locator("header").getByText("Bot a");
const newestToggle = (page: Page) =>
  panel(page)
    .getByTestId(/^comm-graph-detail-toggle-/)
    .last();

/**
 * For each line of the text of `element`, whether it lies wholly in the panel's
 * scrolling area with nothing over it.
 */
async function linesInView(element: Locator): Promise<boolean[]> {
  return element.evaluate((text) => {
    const holder = text.closest(
      '[data-testid$="-events"], [data-testid$="-empty"]',
    );
    if (holder === null) throw new Error("no scrolling area");
    const area = holder.getBoundingClientRect();
    const range = document.createRange();
    range.selectNodeContents(text);
    return [...range.getClientRects()].map(
      (line) =>
        line.left >= area.left - 0.5 &&
        line.right <= area.right + 0.5 &&
        line.top >= area.top - 0.5 &&
        line.bottom <= area.bottom + 0.5 &&
        [0.02, 0.25, 0.5, 0.75, 0.98].every((across) =>
          [line.top + 2, line.top + line.height / 2, line.bottom - 2].every(
            (y) =>
              text.contains(
                document.elementFromPoint(line.left + line.width * across, y),
              ),
          ),
        ),
    );
  });
}

async function isInView(element: Locator): Promise<boolean> {
  const lines = await linesInView(element);
  return lines.length > 0 && lines.every(Boolean);
}

/** Turns the wheel over `scroller`, by more than it has to go where asked. */
async function wheelOver(
  page: Page,
  scroller: Locator,
  by: number,
): Promise<void> {
  await pointAt(page, await boxOf(scroller));
  await page.mouse.wheel(0, by);
}

async function scrollToEnd(page: Page, scroller: Locator): Promise<void> {
  await wheelOver(page, scroller, 10_000);
  await expect
    .poll(() =>
      scroller.evaluate(
        (element) =>
          element.scrollHeight - element.clientHeight - element.scrollTop,
      ),
    )
    .toBeLessThan(1);
}

async function scrollToStart(page: Page, scroller: Locator): Promise<void> {
  await wheelOver(page, scroller, -10_000);
  await expect
    .poll(() => scroller.evaluate((element) => element.scrollTop))
    .toBe(0);
}

/** Scrolls until `element` is wholly in view with nothing over it. */
async function bringIntoView(
  page: Page,
  scroller: Locator,
  element: Locator,
): Promise<void> {
  const below = (await boxOf(element)).y - (await boxOf(scroller)).y;
  await wheelOver(page, scroller, below - 4);
  await expect.poll(() => isInView(element)).toBe(true);
}

/** Close and Open are whole, in reach, and not over what scrolls. */
async function expectButtonsClear(
  page: Page,
  scroller: Locator,
): Promise<void> {
  const [side, scrolled] = [await boxOf(panel(page)), await boxOf(scroller)];
  for (const button of [
    page.getByRole("button", { name: "Close details" }),
    page.getByTestId("comm-graph-agent-panel-open"),
  ]) {
    const box = await boxOf(button);
    expectInside(box, side);
    expect(overlaps(box, scrolled)).toBe(false);
    expect(
      await button.evaluate((element) => {
        const own = element.getBoundingClientRect();
        return [0.25, 0.5, 0.75].every((part) =>
          element.contains(
            document.elementFromPoint(
              own.left + own.width * part,
              own.top + own.height * part,
            ),
          ),
        );
      }),
    ).toBe(true);
  }
}

async function openMessages(
  page: Page,
  size: { readonly height: number; readonly font: number },
  extra: "&bar" | "",
): Promise<void> {
  await openPage(
    page,
    `width=240&height=${String(size.height)}&font=${String(size.font)}&messages${extra}`,
  );
  await openPanel(page, "office");
}

test.describe("a low detail panel", () => {
  // Only the larger text is more, without messages, than the panel holds.
  for (const { font, overflows } of [
    { font: 16, overflows: false },
    { font: 20, overflows: true },
  ]) {
    test(`with a ${String(font)}px font can be read line by line, its title at the start`, async ({
      page,
    }) => {
      await openMessages(page, { height: 195, font }, "&bar");
      const rows = list(page);
      await newestToggle(page).click();
      const line = (number: number) =>
        rows.getByText(`Line ${String(number)} of the newest message.`, {
          exact: true,
        });
      await expect(line(12)).toBeAttached();

      await scrollToEnd(page, rows);
      expect((await linesInView(line(12))).at(-1)).toBe(true);
      await expectButtonsClear(page, rows);

      // The end of the message, then its middle.
      for (const number of [12, 6]) {
        await bringIntoView(page, rows, line(number));
        await expectButtonsClear(page, rows);
      }

      await scrollToStart(page, rows);
      await expect(listNote(page)).toHaveText("Bot a");
      expect(await isInView(listNote(page).getByText("Bot a"))).toBe(true);
      await expectButtonsClear(page, rows);
    });

    test(`with a ${String(font)}px font, for an agent without activity, can be read to its last line above the bar`, async ({
      page,
    }) => {
      await openTile(page, { mode: "office", width: 240, height: 195, font });
      await openPanel(page, "office");
      const empty = emptyText(page);
      // Whether there is more text than room for it.
      expect(
        await empty.evaluate(
          (element) => element.scrollHeight > element.clientHeight,
        ),
      ).toBe(overflows);
      expect(await isInView(empty.getByText("Bot a"))).toBe(true);
      await expectButtonsClear(page, empty);

      await scrollToEnd(page, empty);

      expect((await linesInView(empty)).at(-1)).toBe(true);
      await expectButtonsClear(page, empty);
      const [text, bar] = [
        await boxOf(empty),
        await boxOf(page.getByTestId("comm-graph-transport")),
      ];
      expect(text.y + text.height).toBeLessThanOrEqual(bar.y);
    });
  }

  // Without the bar, a panel that covers the canvas is the tile less the
  // notice's line, 28px, and one beside it is the tile. The newest message's
  // heading stays over its text only in a panel that is not low, beside the
  // canvas.
  for (const { width, height, lies, form } of [
    { width: 240, height: 167, lies: "covers", form: "low" },
    { width: 240, height: 169, lies: "covers", form: "full" },
    { width: 800, height: 139, lies: "beside", form: "low" },
    { width: 800, height: 141, lies: "beside", form: "full" },
  ] as const) {
    const panelHeight = lies === "covers" ? height - 28 : height;
    test(`a panel ${String(panelHeight)}px high that ${lies === "covers" ? "covers the canvas" : "lies beside the canvas"} has the ${form} form`, async ({
      page,
    }) => {
      await openPage(
        page,
        `width=${String(width)}&height=${String(height)}&font=16&messages`,
      );
      await openPanel(page, "office");
      expect((await boxOf(panel(page))).height).toBe(panelHeight);
      await newestToggle(page).click();
      await expect(list(page).getByText("Line 12 of")).toBeAttached();
      await scrollToEnd(page, list(page));
      const full = form === "full";

      await expect(headerTitle(page)).toBeVisible({ visible: full });
      await expect(listNote(page)).toHaveCount(full ? 0 : 1);
      const [heading, scrolled] = [
        await boxOf(newestToggle(page)),
        await boxOf(list(page)),
      ];
      expect(heading.y >= scrolled.y - 0.5).toBe(full && lies === "beside");
    });
  }

  /** The first row in view, and how far below the list's top it begins. */
  const readersRow = (page: Page) =>
    list(page).evaluate((element) => {
      const top = element.getBoundingClientRect().top;
      const row = [...element.children]
        .filter((child) => !child.hasAttribute("data-comm-graph-list-note"))
        .find((child) => child.getBoundingClientRect().bottom > top);
      if (row === undefined) throw new Error("no row in view");
      return {
        id: row.getAttribute("data-testid"),
        offset: row.getBoundingClientRect().top - top,
      };
    });

  test("keeps the reader's row where it was in the list as its form changes", async ({
    page,
  }) => {
    await openMessages(page, { height: 169, font: 16 }, "");
    await newestToggle(page).click();
    await expect(list(page).getByText("Line 12 of")).toBeAttached();
    const fitted = await list(page).evaluate((element) => element.scrollTop);
    await wheelOver(page, list(page), -150);
    await expect
      .poll(() => list(page).evaluate((element) => element.scrollTop))
      .toBeLessThan(fitted);
    const before = await readersRow(page);
    const resize = (height: number) =>
      page.getByTestId("tile").evaluate((tile, pixels) => {
        tile.style.height = `${String(pixels)}px`;
      }, height);

    for (const { height, notes } of [
      { height: 167, notes: 1 },
      { height: 169, notes: 0 },
    ]) {
      await resize(height);
      await expect(listNote(page)).toHaveCount(notes);

      const now = await readersRow(page);
      expect(now.id).toBe(before.id);
      expect(Math.abs(now.offset - before.offset)).toBeLessThanOrEqual(1);
    }
  });
});

/** A tile with the bar and messages, so that the two agents have an edge. */
async function openTalking(
  page: Page,
  tile: Pick<Tile, "mode" | "width">,
): Promise<void> {
  await openPage(
    page,
    `mode=${tile.mode}&width=${String(tile.width)}&height=400&font=16&messages&bar`,
  );
  await expect(page.getByTestId("comm-graph-notice")).toBeVisible();
}

test.describe("a panel the transport bar leaves no room for its buttons", () => {
  const play = (page: Page) =>
    page.getByRole("button", { name: "Play timeline" });
  const setTileHeight = (page: Page, height: number) =>
    page.getByTestId("tile").evaluate(
      (tile: HTMLElement, to: string) => {
        tile.style.height = to;
      },
      `${String(height)}px`,
    );
  const tall = { mode: "office", width: 240, height: 300, font: 16 } as const;
  const LOW = 130;

  test("covers the bar until the tile is taller again or it closes", async ({
    page,
  }) => {
    await openTile(page, tall);
    await openPanel(page, "office");
    await expect(play(page)).toBeVisible();

    await setTileHeight(page, LOW);

    // No control of the bar is left, to press or to reach by Tab.
    await expect(play(page)).toHaveCount(0);
    await expectWhole(page, ["Try again", ...PANEL_CONTROLS]);

    await setTileHeight(page, tall.height);
    await expect(play(page)).toBeVisible();

    await setTileHeight(page, LOW);
    await expect(play(page)).toHaveCount(0);
    await closePanel(page);

    await expect(play(page)).toBeVisible();
  });

  test("takes the focus from the bar to Close as it covers it", async ({
    page,
  }) => {
    await openTile(page, tall);
    await openPanel(page, "office");
    await tabTo(page, play(page));

    await setTileHeight(page, LOW);

    await expect(closeButton(page)).toBeFocused();
  });
});

test.describe("the focus as a panel opens and closes", () => {
  const openers = [
    {
      name: "a graph node",
      mode: "graph" as const,
      opener: (page: Page) => agentA(page, "graph"),
      hasOpen: true,
    },
    {
      name: "an edge",
      mode: "graph" as const,
      opener: (page: Page) => page.locator(".react-flow__edge"),
      hasOpen: false,
    },
    {
      name: "an office agent",
      mode: "office" as const,
      opener: (page: Page) => agentA(page, "office"),
      hasOpen: true,
    },
  ];
  for (const key of ["Enter", "Space"]) {
    for (const { name, mode, opener, hasOpen } of openers) {
      test(`goes to Close as ${key} on ${name} opens a covering panel, and back`, async ({
        page,
      }) => {
        await openTalking(page, { mode, width: 240 });
        await tabTo(page, opener(page));
        await page.keyboard.press(key);
        await expect(closeButton(page)).toBeFocused();

        if (hasOpen) {
          await page.keyboard.press("Shift+Tab");
          await expect(
            page.getByTestId("comm-graph-agent-panel-open"),
          ).toBeFocused();
        }
        await page.keyboard.press("Shift+Tab");
        await expect(retryButton(page)).toBeFocused();

        await tabTo(page, closeButton(page));
        await page.keyboard.press(key);

        await expect(panel(page)).toHaveCount(0);
        await expect(opener(page)).toBeFocused();
      });

      test(`stays on ${name} as ${key} opens a panel beside it, and returns from Close`, async ({
        page,
      }) => {
        await openTalking(page, { mode, width: 600 });
        await tabTo(page, opener(page));
        await page.keyboard.press(key);
        await expect(panel(page)).toBeVisible();
        await expect(opener(page)).toBeFocused();

        await tabTo(page, closeButton(page));
        await page.keyboard.press(key);

        await expect(panel(page)).toHaveCount(0);
        await expect(opener(page)).toBeFocused();
      });
    }
  }

  /** Narrows the tile from 600px to 300px, and waits for the frame that does. */
  async function narrow(page: Page): Promise<void> {
    await page.getByTestId("tile").evaluate(async (tile) => {
      tile.style.width = "300px";
      await new Promise((done) =>
        requestAnimationFrame(() => requestAnimationFrame(done)),
      );
    });
  }

  for (const { on, control, goes } of [
    {
      on: "a zoom button",
      control: (page: Page) => page.getByRole("button", { name: /^zoom in$/i }),
      goes: true,
    },
    {
      on: "the panel's resize handle",
      control: (page: Page) =>
        page.getByTestId("comm-graph-detail-resize-handle"),
      goes: true,
    },
    { on: "Try again", control: retryButton, goes: false },
    {
      on: "the bar",
      control: (page: Page) =>
        page.getByRole("button", { name: "Play timeline" }),
      goes: false,
    },
  ]) {
    test(`on ${on} ${goes ? "goes to Close" : "stays"} as a resize covers the canvas`, async ({
      page,
    }) => {
      await openTalking(page, { mode: "office", width: 600 });
      await openPanel(page, "office");
      await tabTo(page, control(page));

      await narrow(page);

      await expectPanel(page, "office", "covers");
      await expect(goes ? closeButton(page) : control(page)).toBeFocused();
    });
  }

  for (const mode of ["office", "graph"] as const) {
    test(`goes to the ${mode}'s view toggle when what opened the panel is gone`, async ({
      page,
    }) => {
      await openTalking(page, { mode, width: 240 });
      await openPanel(page, mode);
      await tabTo(
        page,
        page.getByRole("button", { name: "Take Bot a off the canvas" }),
      );
      await page.keyboard.press("Enter");
      await expect(agentA(page, mode)).toHaveCount(0);
      await expect(panel(page)).toBeVisible();

      await closePanel(page);

      await expect(modeButton(page, mode)).toBeFocused();
    });
  }

  test("a click on a node under a covering panel puts it on Close, with no tooltip", async ({
    page,
  }) => {
    await page.clock.install({ time: new Date("2026-01-01T00:00:00Z") });
    await openTalking(page, { mode: "graph", width: 240 });

    await agentA(page, "graph").click();

    await expect(closeButton(page)).toBeFocused();
    // Past the delay a tooltip opens after.
    await page.clock.runFor(2_000);
    await expect(
      page.getByRole("tooltip", { name: "Close details" }),
    ).toHaveCount(0);
  });
});

test.describe("the focus as a panel that went with its agent is closed", () => {
  for (const mode of ["office", "graph"] as const) {
    test(`goes to the ${mode}'s view toggle, not to where the person was as the panel came back`, async ({
      page,
    }) => {
      await openTile(page, { mode, width: 600, height: 500, font: 16 });
      await openPanel(page, mode);
      // Pressed by no pointer, so that the focus stays where it is.
      const press = (name: string): Promise<void> =>
        page.getByRole("button", { name }).dispatchEvent("click");
      const outside = page.getByRole("textbox", { name: "Outside the tile" });

      await press("Go to before Bot a");
      await expect(panel(page)).toHaveCount(0);
      await outside.click();
      await press("Return to live");
      await expect(panel(page)).toBeVisible();
      await expect(outside).toBeFocused();

      await closePanel(page);

      await expect(modeButton(page, mode)).toBeFocused();
    });
  }

  // The hover card's trigger lies over the character and takes the press, and
  // is gone by the time the panel closes.
  test("goes to the view toggle from a character pressed on the office floor", async ({
    page,
  }) => {
    await openTile(page, { mode: "office", width: 600, height: 500, font: 16 });
    await pointAtAnAgentOnTheFloor(
      page,
      page.getByRole("img", {
        name: "Office view of the communication graph",
      }),
    );
    await expect(
      page.locator('[data-slot="hover-card-content"]'),
    ).toBeVisible();
    await page.mouse.down();
    await page.mouse.up();
    await expect(panel(page)).toBeVisible();

    await closeButton(page).click();

    await expect(panel(page)).toHaveCount(0);
    await expect(modeButton(page, "office")).toBeFocused();
  });
});

test.describe("what a canvas opens outside itself, as a panel comes to cover it", () => {
  const hoverCard = (page: Page) =>
    page.locator('[data-slot="hover-card-content"]');
  const resize = (page: Page, width: number): Promise<void> =>
    page.getByTestId("tile").evaluate((tile, next) => {
      tile.style.width = `${String(next)}px`;
    }, width);

  /** A tile wide enough for the panel beside the canvas, with it open. */
  async function openBeside(page: Page, mode: Tile["mode"]): Promise<void> {
    await openTile(page, { mode, width: 700, height: 500, font: 16 });
    await openPanel(page, mode);
    await expectPanel(page, mode, "beside");
  }

  const START = new Date("2026-01-01T00:00:00Z");
  /**
   * Stops the page's timers, so that a card goes only for being covered, not by
   * the delay after the pointer or the focus has left it.
   */
  const stopTimers = (page: Page): Promise<void> =>
    page.clock.pauseAt(new Date(START.getTime() + 60_000));

  /** A card that is up, and not on its way out. */
  const openCard = (page: Page) =>
    page.locator('[data-slot="hover-card-content"][data-state="open"]');

  async function cover(page: Page, mode: Tile["mode"]): Promise<void> {
    await resize(page, 400);
    await expectPanel(page, mode, "covers");
  }

  test("closes the office's view menu, and gives the page back", async ({
    page,
  }) => {
    await openBeside(page, "office");
    await tabTo(page, page.getByTestId("comm-graph-office-view-picker"));
    await page.keyboard.press("Enter");
    await expect(page.getByRole("menu")).toBeVisible();
    await expect(page.locator("body")).toHaveCSS("pointer-events", "none");

    await cover(page, "office");

    await expect(page.getByRole("menu")).toHaveCount(0);
    await expect(closeButton(page)).toBeFocused();
    await expect(page.locator("body")).not.toHaveCSS("pointer-events", "none");

    await page.keyboard.press("Escape");
    await expect(panel(page)).toBeVisible();
    await expect(closeButton(page)).toBeFocused();

    await resize(page, 700);
    await expectPanel(page, "office", "beside");
    await expect(page.getByRole("menu")).toHaveCount(0);
  });

  for (const mode of ["office", "graph"] as const) {
    test(`closes the ${mode}'s More menu, and gives the page back`, async ({
      page,
    }) => {
      await openBeside(page, mode);
      // So low that the canvas has no room for its buttons.
      await page.getByTestId("tile").evaluate((tile: HTMLElement) => {
        tile.style.height = "110px";
      });
      await page.getByTestId("comm-graph-more").click();
      await expect(page.getByRole("menu")).toBeVisible();

      await cover(page, mode);

      await expect(page.getByRole("menu")).toHaveCount(0);
      await expect(page.locator("body")).not.toHaveCSS(
        "pointer-events",
        "none",
      );
    });
  }

  for (const { place, width, height, inTile } of [
    { place: "on the canvas", width: 1200, height: 700, inTile: 1 },
    { place: "outside the tile", width: 700, height: 200, inTile: 0 },
  ]) {
    test(`closes the office's legend ${place}, for good`, async ({ page }) => {
      await openTile(page, { mode: "office", width, height, font: 16 });
      await openPanel(page, "office");
      await expectPanel(page, "office", "beside");
      const toggle = page.getByTestId("comm-graph-office-legend-toggle");
      const legend = page.getByTestId("comm-graph-office-legend-card");
      await toggle.click();
      await expect(legend).toBeVisible();
      await expect(
        page.getByTestId("tile").getByTestId("comm-graph-office-legend-card"),
      ).toHaveCount(inTile);

      await cover(page, "office");
      await expect(legend).toHaveCount(0);

      await resize(page, width);
      await expectPanel(page, "office", "beside");
      await expect(legend).toHaveCount(0);
    });
  }

  test("closes the card of a node the pointer rests on", async ({ page }) => {
    await page.clock.install({ time: START });
    await openBeside(page, "graph");
    // The focus off the node, so that only the pointer holds its card.
    await tabTo(page, closeButton(page));
    await agentA(page, "graph").hover();
    await expect(openCard(page)).toBeVisible();
    await expect(agentA(page, "graph")).not.toBeFocused();

    await stopTimers(page);

    await cover(page, "graph");

    await expect(openCard(page)).toHaveCount(0);
    // Its way out takes the page's timers.
    await page.clock.resume();
    await expect(hoverCard(page)).toHaveCount(0);
  });

  test("closes the card of a node that has the focus", async ({ page }) => {
    await page.clock.install({ time: START });
    await openBeside(page, "graph");
    // The press that opened the panel closed the node's card, and left the
    // focus on the node. It opens again as the focus comes back.
    await tabTo(page, closeButton(page));
    await tabTo(page, agentA(page, "graph"));
    await expect(openCard(page)).toBeVisible();

    await stopTimers(page);

    await cover(page, "graph");

    await expect(openCard(page)).toHaveCount(0);
    // Its way out takes the page's timers.
    await page.clock.resume();
    await expect(hoverCard(page)).toHaveCount(0);
    await expect(closeButton(page)).toBeFocused();
  });

  test("closes the card of a character the pointer rests on", async ({
    page,
  }) => {
    await page.clock.install({ time: START });
    await openBeside(page, "office");
    await pointAtAnAgentOnTheFloor(
      page,
      page.getByRole("img", {
        name: "Office view of the communication graph",
      }),
    );
    await expect(openCard(page)).toBeVisible();

    await stopTimers(page);

    await cover(page, "office");

    await expect(openCard(page)).toHaveCount(0);
    // Its way out takes the page's timers.
    await page.clock.resume();
    await expect(hoverCard(page)).toHaveCount(0);
  });
});

test.describe("a notice cut off at the end of its line", () => {
  test.use({ hasTouch: true });

  const narrow = { mode: "office", width: 150, height: 240, font: 16 } as const;
  const text = (page: Page) =>
    page.getByTestId("comm-graph-notice").getByText(NOTICE_TEXT);
  const tooltip = (page: Page) => page.getByRole("tooltip");

  test("is shown whole to the keyboard, and hidden by Escape", async ({
    page,
  }) => {
    await openTile(page, narrow);
    const button = page.getByRole("button", { name: NOTICE_TEXT });

    await tabTo(page, button);
    await expect(tooltip(page)).toHaveText(NOTICE_TEXT);
    // A press does not close what the focus showed. The trigger says so at
    // once, where a closing tooltip stays in the page while it fades.
    await page.keyboard.press("Enter");
    await expect(button).not.toHaveAttribute("data-state", "closed");
    await page.keyboard.press("Escape");
    await expect(tooltip(page)).toHaveCount(0);
    await page.keyboard.press("Enter");

    await expect(tooltip(page)).toHaveText(NOTICE_TEXT);
  });

  test("is shown whole by a tap, and hidden by a tap elsewhere", async ({
    page,
  }) => {
    await openTile(page, narrow);

    await text(page).tap();
    await expect(tooltip(page)).toHaveText(NOTICE_TEXT);
    await page.touchscreen.tap(900, 600);

    await expect(tooltip(page)).toHaveCount(0);
  });

  test("is no button and no stop of Tab where the text fits", async ({
    page,
  }) => {
    await openTile(page, { ...narrow, width: 600, height: 500 });
    await expect(text(page)).toBeVisible();
    await expect(page.getByRole("button", { name: NOTICE_TEXT })).toHaveCount(
      0,
    );

    // The text is the stop before Try again, where it is one.
    await tabTo(page, retryButton(page));
    await page.keyboard.press("Shift+Tab");

    await expect(text(page)).not.toBeFocused();
  });
});

test.describe("the focus on a notice as it changes", () => {
  const FAILED = NOTICE_TEXT;
  const LOADING = "Loading messages around 00:00";
  test.use({ locale: "en-US", timezoneId: "UTC" });

  /** Pressed by no pointer, so that the focus stays where it is. */
  const change = (page: Page, name: string): Promise<void> =>
    page.getByRole("button", { name }).dispatchEvent("click");
  const words = (page: Page, text: string) =>
    page.getByRole("button", { name: text });
  const tooltip = (page: Page) => page.getByRole("tooltip");
  const resize = (page: Page, width: number, height: number): Promise<void> =>
    page.getByTestId("tile").evaluate(
      (tile, size) => {
        tile.style.width = `${String(size.width)}px`;
        tile.style.height = `${String(size.height)}px`;
      },
      { width, height },
    );

  /** A tile whose line cuts off each thing the notice says here. */
  async function openCut(
    page: Page,
    extra: "&retry-loads" | "",
  ): Promise<void> {
    await openPage(page, `width=150&height=240${extra}`);
    await change(page, "Ask for messages around a time");
  }

  test("stays on the same button as what it says changes", async ({ page }) => {
    await openCut(page, "");
    await change(page, "Start loading");
    await tabTo(page, words(page, LOADING));
    await expect(tooltip(page)).toHaveText(LOADING);
    const button = await words(page, LOADING).elementHandle();

    await change(page, "Fail to load");

    await expect(words(page, FAILED)).toBeFocused();
    expect(
      await words(page, FAILED).evaluate(
        (element, before) => element === before,
        button,
      ),
    ).toBe(true);
    await expect(tooltip(page)).toHaveText(FAILED);
  });

  for (const { state, text, to } of [
    { state: "Fail to load", text: FAILED, to: "Try again" },
    { state: "Start loading", text: LOADING, to: "the view toggle" },
  ] as const) {
    test(`goes to ${to} as the tile gets room for the whole of it`, async ({
      page,
    }) => {
      await openCut(page, "");
      await change(page, state);
      await tabTo(page, words(page, text));
      await expect(tooltip(page)).toHaveText(text);

      await resize(page, 600, 500);

      await expect(words(page, text)).toHaveCount(0);
      await expect(
        to === "Try again" ? retryButton(page) : modeButton(page, "office"),
      ).toBeFocused();
      await expect(tooltip(page)).toHaveCount(0);
    });
  }

  for (const { panelled, to } of [
    { panelled: true, to: "Close, where a panel covers the canvas" },
    { panelled: false, to: "the view toggle" },
  ]) {
    test(`goes to ${to}, when the notice goes`, async ({ page }) => {
      await openCut(page, "");
      if (panelled) await openPanel(page, "office");
      await tabTo(page, words(page, FAILED));

      await change(page, "Hold the messages");

      await expect(page.getByTestId("comm-graph-notice")).toHaveCount(0);
      await expect(
        panelled ? closeButton(page) : modeButton(page, "office"),
      ).toBeFocused();
    });
  }

  test("needs no tooltip that a resting pointer opened, as the tile gets room for the whole of it", async ({
    page,
  }) => {
    await openCut(page, "");
    await words(page, FAILED).hover();
    await expect(tooltip(page)).toHaveText(FAILED);

    await resize(page, 600, 500);

    await expect(words(page, FAILED)).toHaveCount(0);
    await expect(tooltip(page)).toHaveCount(0);
  });

  test("goes from Try again to the text as the messages load again", async ({
    page,
  }) => {
    await openCut(page, "&retry-loads");
    await tabTo(page, retryButton(page));

    await page.keyboard.press("Enter");

    await expect(retryButton(page)).toHaveCount(0);
    await expect(words(page, LOADING)).toBeFocused();
  });
});

test.describe("the title of a panel that crosses into its low form", () => {
  // A panel is low under 8.75rem, 140px here: it is 132px high in a tile of
  // the first height, and 162px in one of the second.
  const LOW = 160;
  const FULL = 190;
  /** The agent's mark with its name beside it, shown or not. */
  const titles = (page: Page) =>
    panel(page).locator('span:has(> svg + span:text-is("Bot a"))');

  for (const { messages, extra } of [
    { messages: "no messages", extra: "" },
    { messages: "messages", extra: "&messages" },
  ]) {
    for (const [first, second] of [
      [LOW, FULL],
      [FULL, LOW],
    ]) {
      test(`is mounted once with ${messages}, as its height goes from ${String(first)}px to ${String(second)}px and back`, async ({
        page,
      }) => {
        await openPage(
          page,
          `width=240&height=${String(first)}&font=16${extra}`,
        );
        await openPanel(page, "office");

        for (const height of [first, second, first]) {
          await page.getByTestId("tile").evaluate((tile, next) => {
            tile.style.height = `${String(next)}px`;
          }, height);
          // Where the title stands shows that the panel has taken its form.
          await expect(
            panel(page).locator("header").getByText("Bot a"),
          ).toHaveCount(height === LOW ? 0 : 1);
          await expect(titles(page)).toHaveCount(1);
        }
      });
    }
  }
});

test.describe("a message row in a narrow panel", () => {
  // The longest clock: "12:00:08 AM".
  test.use({ locale: "en-US", timezoneId: "UTC" });

  /**
   * That a pointer at the middle of `control` and at both its ends hits it, and
   * that it lies wholly inside `holder`.
   */
  async function expectHit(control: Locator, holder: Locator): Promise<void> {
    expectInside(await boxOf(control), await boxOf(holder));
    expect(
      await control.evaluate((element) => {
        const box = element.getBoundingClientRect();
        const y = box.top + box.height / 2;
        return [box.left + 2, box.left + box.width / 2, box.right - 2].map(
          (x) => element.contains(document.elementFromPoint(x, y)),
        );
      }),
    ).toEqual([true, true, true]);
  }

  /** The row of the newest message, which can be expanded. */
  async function expectRowReadable(
    page: Page,
    letters: "Re" | "Rele",
  ): Promise<void> {
    const row = list(page).locator('[data-collapsible="true"]');
    await expect(row).toHaveCount(1);
    await expect(row.locator("time")).toHaveText("12:00:08 AM");
    const links = [row.getByTestId(/-sender$/), row.getByTestId(/-receiver$/)];
    const toggle = row.getByTestId(/-toggle-/);
    for (const control of [...links, toggle]) {
      await control.scrollIntoViewIfNeeded();
      await expectHit(control, list(page));
    }
    for (const link of links) {
      const { room, needed, spill } = await link.evaluate((element, start) => {
        const name = element.querySelector("span");
        const context = document.createElement("canvas").getContext("2d");
        if (name === null || context === null) throw new Error("no name");
        context.font = getComputedStyle(name).font;
        const edge = element.getBoundingClientRect().right;
        return {
          room: name.clientWidth,
          needed: context.measureText(`${start}\u2026`).width,
          // How far the link's words and arrow run past it.
          spill: Math.max(
            ...[...element.children].map(
              (child) => child.getBoundingClientRect().right - edge,
            ),
          ),
        };
      }, letters);
      expect(room).toBeGreaterThanOrEqual(needed);
      expect(spill).toBeLessThanOrEqual(0.5);
    }
    const parts = [...links, row.locator("time"), toggle];
    const boxes = await Promise.all(parts.map((part) => boxOf(part)));
    for (const [index, box] of boxes.entries()) {
      for (const other of boxes.slice(index + 1)) {
        expect(overlaps(box, other)).toBe(false);
      }
    }
  }

  for (const font of [16, 20]) {
    // The widest tile the panel covers is one less than the limit.
    const limit = 35 * font;
    for (const { width, lies } of [
      { width: 320, lies: "covers" },
      { width: 321, lies: "covers" },
      { width: limit, lies: "beside" },
    ] as const) {
      // A panel is low under 8.75rem.
      for (const { height, form } of [
        { height: 500, form: "full" },
        { height: font === 16 ? 136 : 170, form: "low" },
      ] as const) {
        test(`of a ${String(width)}px tile with a ${String(font)}px font, in the panel's ${form} form, has both names and its button whole`, async ({
          page,
        }) => {
          await openPage(
            page,
            `width=${String(width)}&height=${String(height)}&font=${String(font)}&messages&long-names`,
          );
          await expect(page.locator("html")).toHaveCSS(
            "font-size",
            `${String(font)}px`,
          );
          await openPanel(page, "office");
          await expectPanel(page, "office", lies);
          await expect(listNote(page)).toHaveCount(form === "low" ? 1 : 0);

          // Four letters of each name are promised where the panel lies
          // beside the canvas; a narrower tile still shows its start.
          await expectRowReadable(page, lies === "beside" ? "Rele" : "Re");
          if (lies === "beside") {
            for (const mode of ["office", "graph"] as const) {
              await expectHit(modeButton(page, mode), areaOf(page, "office"));
            }
          }
        });
      }
    }
  }
});

test.describe("the panel's handle", () => {
  const handle = (page: Page) =>
    page.getByTestId("comm-graph-detail-resize-handle");
  const panelWidth = async (page: Page): Promise<number> =>
    (await boxOf(panel(page))).width;

  // A row needs 17.5rem, and no panel is narrower than 280px.
  for (const { font, least } of [
    { font: 16, least: 280 },
    { font: 20, least: 350 },
  ]) {
    test(`with a ${String(font)}px font makes the panel no narrower than ${String(least)}px`, async ({
      page,
    }) => {
      await openPage(page, `width=1000&height=500&font=${String(font)}`);
      await expect(page.locator("html")).toHaveCSS(
        "font-size",
        `${String(font)}px`,
      );
      await openPanel(page, "office");
      await expect(handle(page)).toHaveAttribute(
        "aria-valuemin",
        String(least),
      );

      await tabTo(page, handle(page));
      // More presses than take it from its widest to its narrowest.
      for (let press = 0; press < 20; press += 1) {
        await page.keyboard.press("ArrowRight");
      }
      expect(await panelWidth(page)).toBeCloseTo(least, 0);
      // One step back widens it at once.
      await page.keyboard.press("ArrowLeft");
      expect(await panelWidth(page)).toBeCloseTo(least + 24, 0);

      await pointAt(page, await boxOf(handle(page)));
      await page.mouse.down();
      await page.mouse.move(990, 200, { steps: 10 });
      expect(await panelWidth(page)).toBeCloseTo(least, 0);
      await page.mouse.up();
      expect(await panelWidth(page)).toBeCloseTo(least, 0);
    });
  }

  const expectDrawn = (page: Page, width: number) =>
    expect.poll(() => panelWidth(page)).toBeCloseTo(width, 0);
  const setTileWidth = (page: Page, width: number) =>
    page.getByTestId("tile").evaluate(
      (tile: HTMLElement, to: string) => {
        tile.style.width = to;
      },
      `${String(width)}px`,
    );
  const press = async (page: Page, key: string, times: number) => {
    for (let count = 0; count < times; count += 1) {
      await page.keyboard.press(key);
    }
  };
  /** A tile wide enough for any width of the panel shows the one saved. */
  async function expectSaved(page: Page, width: number): Promise<void> {
    await setTileWidth(page, 1400);
    await expectDrawn(page, width);
  }

  test("is in reach of the pointer along its whole height, beside the headings that stay in view", async ({
    page,
  }) => {
    await openPage(page, "width=700&height=500&font=16&messages");
    await openPanel(page, "office");
    await expect(list(page).locator("[data-kind]").first()).toBeVisible();

    await expect
      .poll(() =>
        handle(page).evaluate((element) => {
          const { bottom, left, top, width } = element.getBoundingClientRect();
          let missed = 0;
          for (let y = top + 1; y < bottom; y += 2) {
            const hit = document.elementFromPoint(left + width / 2, y);
            if (!element.contains(hit)) missed += 1;
          }
          return missed;
        }),
      )
      .toBe(0);
  });

  // The panel is over the canvas, or half the tile is its least width.
  for (const { width, font } of [
    { width: 540, font: "" },
    { width: 560, font: "" },
    { width: 560, font: "&font=16" },
  ]) {
    test(`is not there in a ${String(width)}px tile${font === "" ? "" : " with a 16px font"}, which has one width for the panel`, async ({
      page,
    }) => {
      await openPage(page, `width=${String(width)}&height=500${font}`);

      await openPanel(page, "office");

      await expect(handle(page)).toHaveCount(0);
    });
  }

  for (const { width, font, min, max, now } of [
    { width: 700, font: 16, min: 280, max: 350, now: 350 },
    { width: 800, font: 16, min: 280, max: 400, now: 384 },
    { width: 800, font: 20, min: 350, max: 400, now: 384 },
  ]) {
    test(`in a ${String(width)}px tile with a ${String(font)}px font tells the widths the panel can be drawn at`, async ({
      page,
    }) => {
      await openPage(
        page,
        `width=${String(width)}&height=500&font=${String(font)}`,
      );

      await openPanel(page, "office");

      await expect(handle(page)).toHaveAttribute("aria-valuemin", String(min));
      await expect(handle(page)).toHaveAttribute("aria-valuemax", String(max));
      await expect(handle(page)).toHaveAttribute("aria-valuenow", String(now));
      await expectDrawn(page, now);
      await tabTo(page, handle(page));
      await press(page, "ArrowLeft", 8);
      await expectDrawn(page, max);
      await press(page, "ArrowRight", 8);
      await expectDrawn(page, min);
    });
  }

  for (const { press: key, drawn, saved } of [
    { press: "ArrowLeft", drawn: 350, saved: 384 },
    { press: "ArrowRight", drawn: 326, saved: 326 },
  ]) {
    test(`at its widest, with a wider width saved, saves ${String(saved)}px after ${key}`, async ({
      page,
    }) => {
      await openPage(page, "width=700&height=500&font=16");
      await openPanel(page, "office");
      await tabTo(page, handle(page));

      await page.keyboard.press(key);

      await expectDrawn(page, drawn);
      await expectSaved(page, saved);
    });
  }

  test("keeps the saved width past its limit when pressed and let go", async ({
    page,
  }) => {
    await openPage(page, "width=700&height=500&font=16");
    await openPanel(page, "office");
    await expectDrawn(page, 350);

    await pointAt(page, await boxOf(handle(page)));
    await page.mouse.down();
    await page.mouse.up();

    await expectSaved(page, 384);
  });

  test("saves the width it was drawn at when taken to its floor", async ({
    page,
  }) => {
    await openPage(page, "width=800&height=500&font=20");
    await openPanel(page, "office");
    await tabTo(page, handle(page));
    await press(page, "ArrowRight", 4);
    await expectDrawn(page, 350);

    await page.getByRole("button", { name: "Use a 16px font" }).click();

    await expect(handle(page)).toHaveAttribute("aria-valuemin", "280");
    await expectDrawn(page, 350);
  });

  test("hands its focus to Close as the tile leaves it nothing to choose", async ({
    page,
  }) => {
    await openPage(page, "width=800&height=500&font=16");
    await openPanel(page, "office");
    await tabTo(page, handle(page));

    await setTileWidth(page, 540);

    await expect(handle(page)).toHaveCount(0);
    await expect(closeButton(page)).toBeFocused();
  });
});

test.describe("a wheel and a drag in the office's legend", () => {
  for (const { place, width, height, inTile } of [
    { place: "on the canvas", width: 1200, height: 700, inTile: 1 },
    { place: "outside the tile", width: 700, height: 200, inTile: 0 },
  ]) {
    test(`${place} leave the floor where it is`, async ({ page }) => {
      await page.clock.install({ time: new Date("2026-01-01T00:00:00Z") });
      await openTile(page, { mode: "office", width, height, font: 16 });
      const toggle = page.getByTestId("comm-graph-office-legend-toggle");
      await toggle.click();
      const legend = page.getByTestId("comm-graph-office-legend-card");
      await expect(
        page.getByTestId("tile").getByTestId("comm-graph-office-legend-card"),
      ).toHaveCount(inTile);
      // Past the wait before a camera is kept.
      await page.clock.runFor(2_000);
      const before = await cameraText(page).innerText();
      expect(
        await legend.evaluate(
          (element) => element.scrollHeight - element.clientHeight,
        ),
      ).toBeGreaterThan(1);

      const box = await boxOf(legend);
      await pointAt(page, box);
      await page.mouse.wheel(30, 60);
      await expect
        .poll(() => legend.evaluate((element) => element.scrollTop))
        .toBeGreaterThan(0);
      await page.mouse.down();
      await page.mouse.move(box.x + 4, box.y + 4, { steps: 5 });
      await page.mouse.up();
      await page.clock.runFor(2_000);

      await expect(cameraText(page)).toHaveText(before);
    });
  }
});

const setTileSize = (page: Page, width: number, height: number) =>
  page.getByTestId("tile").evaluate(
    (tile: HTMLElement, to: { width: string; height: string }) => {
      Object.assign(tile.style, to);
    },
    { width: `${String(width)}px`, height: `${String(height)}px` },
  );

test.describe("the More menu of a canvas without room for its buttons", () => {
  const openLow = (page: Page, mode: Tile["mode"]): Promise<void> =>
    openTile(page, { mode, width: 240, height: 195, font: 20 });

  for (const { mode, fit } of [
    { mode: "office", fit: "Fit the office floor" },
    { mode: "graph", fit: "Fit the graph" },
  ] as const) {
    test(`zooms and fits the ${mode}`, async ({ page }) => {
      await openLow(page, mode);
      /** The camera that choosing `name` leaves, which is another one. */
      const choose = async (name: string): Promise<Camera> => {
        const before = await cameraText(page).innerText();
        await page.getByTestId("comm-graph-more").click();
        await page.getByRole("menuitem", { name, exact: true }).click();
        // One that still fades out takes the next press on its button.
        await expect(page.getByRole("menu")).toHaveCount(0);
        return cameraAfter(page, before);
      };

      const near = await choose("Zoom in");
      const nearer = await choose("Zoom in");
      expect(nearer.zoom).toBeGreaterThan(near.zoom);
      expect((await choose("Zoom out")).zoom).toBeLessThan(nearer.zoom);
      await choose(fit);
    });

    test(`stays open in the ${mode} as the room comes, and gives the focus to a button`, async ({
      page,
    }) => {
      await openLow(page, mode);
      const more = page.getByTestId("comm-graph-more");
      await tabTo(page, more);
      await page.keyboard.press("Enter");
      const menuItem = page.getByRole("menuitem", { name: "Zoom in" });
      await expect(menuItem).toBeVisible();

      await setTileSize(page, 800, 600);
      await expect(
        page.getByTestId("tile").locator('[aria-label="zoom in" i]'),
      ).toBeAttached();
      await expect(menuItem).toBeVisible();
      await page.keyboard.press("Escape");

      await expect(more).toHaveCount(0);
      await expect(
        page.getByRole("button", { name: /^zoom in$/i }),
      ).toBeFocused();
    });
  }
});

test.describe("the focus on a zoom button as its room goes and comes", () => {
  for (const mode of ["office", "graph"] as const) {
    test(`goes to More in the ${mode}, and back to the first of them`, async ({
      page,
    }) => {
      await openPage(page, `mode=${mode}&width=600&height=500&font=16`);
      const zoomIn = page.getByRole("button", { name: /^zoom in$/i });
      const zoomOut = page.getByRole("button", { name: /^zoom out$/i });
      const more = page.getByTestId("comm-graph-more");
      await tabTo(page, zoomOut);
      const errors = await windowErrors(page);

      await setTileSize(page, 600, 90);

      await expect(zoomOut).toHaveCount(0);
      await expect(more).toBeFocused();

      await setTileSize(page, 600, 500);

      await expect(more).toHaveCount(0);
      await expect(zoomIn).toBeFocused();
      expect(await errors()).toEqual([]);
    });

    test(`goes to More in the ${mode} without its tooltip, which a Tab to it shows`, async ({
      page,
    }) => {
      await openPage(page, `mode=${mode}&width=600&height=500&font=16`);
      const more = page.getByTestId("comm-graph-more");
      const tooltip = page.getByRole("tooltip").filter({ hasText: "More" });
      await tabTo(page, page.getByRole("button", { name: /^zoom out$/i }));

      await setTileSize(page, 600, 90);
      await expect(more).toBeFocused();
      await nextFrames(page, 10);
      await expect(tooltip).toHaveCount(0);

      await page.keyboard.press("Shift+Tab");
      await expect(more).not.toBeFocused();
      await page.keyboard.press("Tab");
      await expect(more).toBeFocused();
      await expect(tooltip).toHaveText("More");

      await page.keyboard.press("Enter");
      await expect(
        page.getByRole("menuitem", { name: "Zoom in" }),
      ).toBeVisible();
    });
  }

  for (const { limit, spent, other } of [
    { limit: "most", spent: /^zoom in$/i, other: /^zoom out$/i },
    { limit: "least", spent: /^zoom out$/i, other: /^zoom in$/i },
  ]) {
    test(`goes to More in the graph at its ${limit} zoom, and back to the one that still works`, async ({
      page,
    }) => {
      await openPage(page, "mode=graph&width=600&height=500&font=16");
      const atLimit = page.getByRole("button", { name: spent });
      const working = page.getByRole("button", { name: other });
      await tabTo(page, atLimit);
      // More presses than lie between the two limits.
      for (let press = 0; press < 30; press += 1) {
        if (await atLimit.isDisabled()) break;
        await page.keyboard.press("Enter");
      }
      await expect(atLimit).toBeDisabled();
      await working.focus();
      const errors = await windowErrors(page);

      await setTileSize(page, 600, 90);
      await expect(page.getByTestId("comm-graph-more")).toBeFocused();
      await setTileSize(page, 600, 500);

      await expect(atLimit).toBeDisabled();
      await expect(working).toBeFocused();
      expect(await errors()).toEqual([]);
    });
  }
});

test("a time reached by a press on the track is whole in a 244px tile in a wide font", async ({
  page,
}) => {
  await openPage(page, "width=244&font=16&family=mono&bar");
  await expect(page.locator("body")).toHaveCSS("font-family", /Wide Mono/);
  const slider = page.getByRole("slider", { name: "Event timeline" });
  const track = await boxOf(slider);

  await page.mouse.click(
    track.x + track.width * 0.6,
    track.y + track.height / 2,
  );

  await expect(slider).toHaveAttribute(
    "aria-valuetext",
    /^Event \d+, \d\d:\d\d:\d\d$/,
  );
  await expect
    .poll(() =>
      page.getByTestId("comm-graph-transport-cursor-time").evaluate((time) => {
        const words = document.createRange();
        words.selectNodeContents(time);
        const box = words.getBoundingClientRect();
        const line = time.parentElement?.parentElement?.getBoundingClientRect();
        return (
          line !== undefined &&
          box.left >= line.left - 0.5 &&
          box.right <= line.right + 0.5 &&
          box.top >= line.top - 0.5 &&
          box.bottom <= line.bottom + 0.5
        );
      }),
    )
    .toBe(true);
});

test.describe("the notice as the interface font changes", () => {
  // The line holds the words in the interface font, and not in a monospaced one.
  const QUERY = "mode=graph&width=220&height=140";
  const line = (page: Page) => page.locator("[data-comm-graph-notice-line]");
  const button = (page: Page) =>
    page.getByRole("button", { name: NOTICE_TEXT });
  /** The notice's own: Try again has one too. */
  const tooltip = (page: Page) =>
    page.getByRole("tooltip").filter({ hasText: NOTICE_TEXT });
  const useFont = (page: Page, family: string) =>
    page.addStyleTag({
      content: `:root { --traycer-font-ui: ${family} !important; }`,
    });

  /** The words are whole in their line, which shows nothing more of them. */
  async function expectWholeLine(page: Page): Promise<void> {
    await expect
      .poll(() => line(page).evaluate((el) => el.scrollWidth <= el.clientWidth))
      .toBe(true);
    await expect(button(page)).toHaveCount(0);
    await expect(tooltip(page)).toHaveCount(0);
    await expect(page.getByTestId("tile")).toHaveCSS("width", "220px");
  }

  test("is cut while the font is on its way, and whole once it is in", async ({
    page,
  }) => {
    let letTheFontIn = (): void => undefined;
    const held = new Promise<void>((resolve) => {
      letTheFontIn = resolve;
    });
    await page.route("**/*", async (route) => {
      if (route.request().resourceType() === "font") await held;
      await route.continue();
    });
    await page.goto(`${fixture("comm-graph-notice")}?${QUERY}`, {
      waitUntil: "domcontentloaded",
    });
    await useFont(page, '"Figtree Variable", monospace');
    await button(page).hover();
    await expect(tooltip(page)).toHaveText(NOTICE_TEXT);

    letTheFontIn();

    await expectWholeLine(page);
  });

  test("is a button for as long as a wider font cuts it, and leaves the focus on Try again", async ({
    page,
  }) => {
    await openPage(page, QUERY);
    await expectWholeLine(page);
    const wide = await useFont(page, "monospace");
    await button(page).hover();
    await expect(tooltip(page)).toHaveText(NOTICE_TEXT);

    await wide.evaluate((style: Element) => style.remove());

    await expectWholeLine(page);

    await page.mouse.move(900, 600);
    const again = await useFont(page, "monospace");
    await tabTo(page, button(page));
    await expect(tooltip(page)).toHaveText(NOTICE_TEXT);

    await again.evaluate((style: Element) => style.remove());

    await expectWholeLine(page);
    await expect(retryButton(page)).toBeFocused();
  });
});

test.describe("the bar's time where the live button gives up its words", () => {
  test.use({ locale: "en-US", timezoneId: "UTC" });

  test("is whole on the button's line on both sides of the switch, in a wide font", async ({
    page,
  }) => {
    await openPage(page, "width=640&height=384&font=16&family=mono&bar");
    await expect(page.locator("body")).toHaveCSS("font-family", /Wide Mono/);
    await replayByTrack(page);

    expect(await switchFaults(page, 384)).toEqual([]);
  });
});

test.describe("a time twice as wide", () => {
  test.use({ locale: "fr-CA", timezoneId: "UTC" });

  test("is whole and clear of the controls in a 240px tile with 20px text", async ({
    page,
  }) => {
    await openPage(page, "width=240&height=384&font=20&bar");
    await expect(page.locator("html")).toHaveCSS("font-size", "20px");
    await replayByTrack(page);
    await expect(
      page.getByTestId("comm-graph-transport-cursor-time"),
    ).toHaveText(/^\d\d h \d\d min \d\d s$/);

    await expect
      .poll(async () => barFaults(await readBarTexts(page)))
      .toEqual([]);
  });
});

test.describe("a message's heading", () => {
  test.use({ locale: "fr-CA", timezoneId: "UTC" });

  const OPENED = "host-a-7";
  const rowPart = (page: Page, part: string) =>
    panel(page).getByTestId(new RegExp(`-${part}-${OPENED}$`));
  const sender = (page: Page) =>
    panel(page).getByTestId(new RegExp(`-${OPENED}-sender$`));
  const ENDS = `[data-testid$="-${OPENED}-sender"], [data-testid$="-${OPENED}-receiver"]`;
  const line = (page: Page, number: number) =>
    rowPart(page, "body").getByText(
      `Line ${String(number)} of the newest message.`,
      { exact: true },
    );

  /** A tile of the office with the request open in its agent's panel. */
  async function openRequest(
    page: Page,
    size: { readonly width: number; readonly height: number },
  ): Promise<void> {
    await openPage(
      page,
      `width=${String(size.width)}&height=${String(size.height)}&font=20&messages&names=wide-pair`,
    );
    await expect(page.locator("html")).toHaveCSS("font-size", "20px");
    await openPanel(page, "office");
    await rowPart(page, "toggle").focus();
    await page.keyboard.press("Enter");
    await expect(line(page, 12)).toBeAttached();
    await expect(rowPart(page, "row").locator("time")).toHaveText(
      /^\d\d h \d\d min \d\d s$/,
    );
  }

  /** Takes the panel to the widest the tile gives it. */
  async function widen(page: Page): Promise<void> {
    await page.getByTestId("comm-graph-detail-resize-handle").focus();
    // More than the steps from the saved width to the limit.
    for (let press = 0; press < 12; press += 1) {
      await page.keyboard.press("ArrowLeft");
    }
    await expect
      .poll(async () => (await boxOf(panel(page))).width)
      .toBeCloseTo(640, 0);
  }

  /**
   * How many lines `parts` of the heading stand on, all read at once: a resize
   * lets the heading go from the list's top a moment after it wraps.
   */
  async function linesOf(page: Page, parts: string): Promise<number> {
    return rowPart(page, "row").evaluate((row, selector) => {
      const middles = [...row.querySelectorAll(selector)]
        .map((part) => part.getBoundingClientRect())
        .map((box) => box.top + box.height / 2)
        .sort((a, b) => a - b);
      return middles.filter(
        (middle, index) => index === 0 || middle - middles[index - 1] > 6,
      ).length;
    }, parts);
  }

  /** How far below the list's top the sender stands. */
  async function headingBelowTop(page: Page): Promise<number> {
    return sender(page).evaluate((element) => {
      const around = element.closest('[data-testid$="-events"]');
      if (around === null) throw new Error("no list");
      return (
        element.getBoundingClientRect().top - around.getBoundingClientRect().top
      );
    });
  }

  async function expectScrollsAway(page: Page): Promise<void> {
    await expect.poll(() => linesOf(page, ENDS)).toBe(2);
    await scrollToStart(page, list(page));

    await bringIntoView(page, list(page), line(page, 6));

    await expect.poll(() => headingBelowTop(page)).toBeLessThan(0);
    for (const number of [1, 6, 12]) {
      await bringIntoView(page, list(page), line(page, number));
    }
  }

  async function expectStays(page: Page): Promise<void> {
    await expect.poll(() => linesOf(page, `${ENDS}, time`)).toBe(1);
    await scrollToStart(page, list(page));

    // To the middle of the list, below the heading.
    const [at, around] = [await boxOf(line(page, 6)), await boxOf(list(page))];
    await wheelOver(page, list(page), at.y - around.y - around.height / 2);
    await expect.poll(() => isInView(line(page, 6))).toBe(true);

    // The row has begun above the list, and its heading has not.
    const row = await boxOf(rowPart(page, "row"));
    expect(row.y).toBeLessThan((await boxOf(list(page))).y);
    await expect.poll(() => headingBelowTop(page)).toBeGreaterThanOrEqual(0);
    expect(await headingBelowTop(page)).toBeLessThan(30);
  }

  for (const height of [175, 176]) {
    test(`scrolls with its message where its ends have a line each, in a panel ${String(height)}px high beside the canvas`, async ({
      page,
    }) => {
      await openRequest(page, { width: 700, height });
      await expect
        .poll(async () => (await boxOf(panel(page))).width)
        .toBeCloseTo(350, 0);
      expect((await boxOf(panel(page))).height).toBe(height);

      await expectScrollsAway(page);
    });
  }

  test("stays at the top of the list where its ends and time share a line", async ({
    page,
  }) => {
    await openRequest(page, { width: 1400, height: 300 });
    await widen(page);

    await expectStays(page);
  });

  test.describe("as the time changes lines and the heading keeps its size", () => {
    test.use({ locale: "en-US" });

    test("follows its lines through a resize to a narrow tile and back", async ({
      page,
    }) => {
      await openPage(
        page,
        "mode=graph&width=800&height=500&font=20&messages&names=long-pair&bar",
      );
      await expect(page.locator("html")).toHaveCSS("font-size", "20px");
      await page.locator(".react-flow__edge").focus();
      await page.keyboard.press("Enter");
      await rowPart(page, "toggle").focus();
      await page.keyboard.press("Enter");
      await expect(line(page, 12)).toBeAttached();
      await expectStays(page);

      // The list's width beside the canvas, and the panel's column of buttons.
      await setTileSize(page, 423, 195);
      await expect
        .poll(() => linesOf(page, `${ENDS}, time`))
        .toBeGreaterThan(1);
      await scrollToStart(page, list(page));
      await bringIntoView(page, list(page), line(page, 6));
      await expect.poll(() => headingBelowTop(page)).toBeLessThan(0);

      await setTileSize(page, 800, 500);
      await expectStays(page);
    });
  });

  test("stays and scrolls in turn as the tile is resized with the message open", async ({
    page,
  }) => {
    await openRequest(page, { width: 1400, height: 300 });
    await widen(page);
    await expectStays(page);

    await setTileSize(page, 700, 300);
    await expectScrollsAway(page);

    await setTileSize(page, 1400, 300);
    await expectStays(page);
  });
});
