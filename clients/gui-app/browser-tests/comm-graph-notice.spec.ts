import { expect, test, type Locator, type Page } from "@playwright/test";
import {
  isCut,
  meet,
  readGraphTile,
  resize,
  setTextSize,
  windowErrors,
  type Edges,
} from "./support/comm-graph-tile.ts";
import { boxOf, fixture, nextFrames, type Box } from "./support/fixtures.ts";

test.use({ locale: "en-US", timezoneId: "UTC" });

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
  await agentA(page, mode).focus();
  await page.keyboard.press("Enter");
  await expect(panel(page)).toBeVisible();
}

async function closePanel(page: Page): Promise<void> {
  await closeButton(page).focus();
  await page.keyboard.press("Enter");
  await expect(panel(page)).toHaveCount(0);
}

/**
 * Moves the pointer over the floor until a character there is under it, which
 * the floor shows by its cursor.
 */
async function pointAtAnAgentOnTheFloor(page: Page): Promise<void> {
  const floor = page.getByRole("img", {
    name: "Office view of the communication graph",
  });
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

const areaOf = (page: Page, mode: Tile["mode"]) =>
  page.getByTestId(
    mode === "office" ? "comm-graph-office-canvas" : "comm-graph-canvas",
  );
const retryButton = (page: Page) =>
  page.getByRole("button", { name: "Try again", exact: true });
const modeButton = (page: Page, mode: Tile["mode"]) =>
  page.getByTestId(`comm-graph-mode-${mode}`);

/** Sets the size of the tile and waits for nothing, as with the timers stopped. */
const setTileSize = (page: Page, width: number, height: number) =>
  page.getByTestId("tile").evaluate(
    (tile: HTMLElement, to: { width: string; height: string }) => {
      Object.assign(tile.style, to);
    },
    { width: `${String(width)}px`, height: `${String(height)}px` },
  );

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

const NOTICE_TEXT = "Messages couldn't be loaded.";

test.describe("the notice and the controls of a canvas", () => {
  type ZoomLie = "row" | "column" | "gone" | "neither";

  /** What of the canvas's controls has its full form. */
  interface Form {
    /** Whether the two view modes show their names. */
    readonly names: boolean;
    /** Whether Try again shows its words. */
    readonly retry: boolean;
    readonly zoom: ZoomLie;
    /** Whether the notice lies on the canvas or above it. */
    readonly notice: "on" | "above" | "across its edge";
    /** Whether its line cuts the notice off, which makes it a button. */
    readonly isNoticeCut: boolean;
  }

  interface Size {
    readonly width: number;
    readonly height: number;
    readonly text: number;
    readonly form: Form;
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
  /** Those that More has where the canvas has no room for them. */
  const IN_MORE = /^(?:zoom|fit|what)/iu;

  function controlsOf(mode: Tile["mode"], form: Form): string[] {
    const controls = CANVAS_CONTROLS[mode];
    return [
      "Try again",
      ...(form.isNoticeCut ? [NOTICE_TEXT] : []),
      ...(form.zoom === "gone"
        ? [...controls.filter((name) => !IN_MORE.test(name)), "More"]
        : controls),
    ].sort();
  }

  function zoomLie(zoomIn: Edges | null, zoomOut: Edges | null): ZoomLie {
    if (zoomIn === null || zoomOut === null) {
      return zoomIn === zoomOut ? "gone" : "neither";
    }
    if (Math.abs(zoomIn.top - zoomOut.top) < 1) return "row";
    return Math.abs(zoomIn.left - zoomOut.left) < 1 ? "column" : "neither";
  }

  /**
   * The form of the controls, which of them are there, and what is wrong with
   * where they and the notice lie: cut off by their container, under something
   * where a person would press, or over one another.
   */
  async function readForm(page: Page) {
    const { controls, notice, tile } = await readGraphTile(page, CONTROLS);
    if (notice === null) throw new Error("no notice");
    const faults: string[] = [];
    if (isCut(notice, tile)) faults.push("notice cut");
    for (const [index, control] of controls.entries()) {
      const { box, name } = control;
      if (isCut(box, control.holder)) faults.push(`${name} cut`);
      if (!control.hitAcross) faults.push(`${name} covered`);
      if (!control.inNotice && meet(box, notice)) {
        faults.push(`${name} over the notice`);
      }
      for (const other of controls.slice(index + 1)) {
        if (meet(box, other.box)) faults.push(`${name} over ${other.name}`);
      }
    }
    const boxNamed = (wanted: string): Edges | null =>
      controls.find(({ name }) => name.toLowerCase() === wanted)?.box ?? null;
    // A button's words take no room where its icon stands alone.
    const hasWords = async (button: Locator): Promise<boolean> =>
      (await boxOf(button.locator(".truncate"))).width > 1;
    const names = [
      await hasWords(modeButton(page, "office")),
      await hasWords(modeButton(page, "graph")),
    ];
    const area = await boxOf(canvas(page));
    const lies = () => {
      if (notice.bottom <= area.y) return "above";
      return notice.top >= area.y ? "on" : "across its edge";
    };
    return {
      names: names[0] === names[1] ? names[0] : "one of the two",
      retry: await hasWords(retryButton(page)),
      zoom: zoomLie(boxNamed("zoom in"), boxNamed("zoom out")),
      notice: lies(),
      isNoticeCut: controls.some(({ name }) => name === NOTICE_TEXT),
      controls: controls.map(({ name }) => name).sort(),
      faults,
    };
  }

  // At a 16px font a canvas is short under 148px, or under 180px where it is
  // narrower than 280px, or under 264px where it is narrower than 208px: Try
  // again is then its icon, and so are the view modes, which in the office are
  // too where it is narrower than 280px. The zoom buttons stand in a row where
  // under 104px are left below the upper controls. They go under 44px, and in a
  // canvas under 144px wide as soon as they would be a row. The notice lies above
  // a canvas that is short, or under 208px wide.
  const SHORT: Form = {
    names: false,
    retry: false,
    zoom: "row",
    notice: "above",
    isNoticeCut: false,
  };
  const FULL: Form = {
    names: true,
    retry: true,
    zoom: "column",
    notice: "on",
    isNoticeCut: false,
  };
  const ICONS: Form = { ...FULL, names: false };
  const OFFICE: ReadonlyArray<Size> = [
    { width: 300, height: 146, text: 16, form: SHORT },
    { width: 300, height: 150, text: 16, form: FULL },
    { width: 279, height: 384, text: 16, form: ICONS },
    { width: 281, height: 384, text: 16, form: FULL },
    { width: 240, height: 182, text: 16, form: ICONS },
    { width: 240, height: 178, text: 16, form: { ...SHORT, zoom: "column" } },
    { width: 240, height: 172, text: 16, form: SHORT },
    { width: 240, height: 116, text: 16, form: SHORT },
    { width: 240, height: 112, text: 16, form: { ...SHORT, zoom: "gone" } },
    // One line in 200px cuts the notice off.
    {
      width: 200,
      height: 262,
      text: 16,
      form: { ...SHORT, zoom: "column", isNoticeCut: true },
    },
    { width: 200, height: 266, text: 16, form: { ...ICONS, notice: "above" } },
    // A split can be this narrow once its window has shrunk.
    {
      width: 144,
      height: 140,
      text: 16,
      form: { ...SHORT, isNoticeCut: true },
    },
    {
      width: 143,
      height: 140,
      text: 16,
      form: { ...SHORT, zoom: "gone", isNoticeCut: true },
    },
    // Too narrow for the notice by the limit in rem alone.
    { width: 240, height: 384, text: 20, form: { ...ICONS, notice: "above" } },
  ];
  const GRAPH: ReadonlyArray<Size> = [
    { width: 279, height: 384, text: 16, form: FULL },
    { width: 240, height: 140, text: 16, form: SHORT },
    { width: 120, height: 384, text: 16, form: { ...FULL, notice: "above" } },
    // Too narrow by the limit in pixels alone.
    { width: 200, height: 384, text: 10, form: { ...FULL, notice: "above" } },
    // The graph's own controls do not shrink with the text.
    { width: 210, height: 384, text: 10, form: FULL },
  ];

  for (const { mode, sizes } of [
    { mode: "office", sizes: OFFICE },
    { mode: "graph", sizes: GRAPH },
  ] as const) {
    test(`take the form that each size of the ${mode} has room for, whole and clear of one another, and Try again takes a press`, async ({
      page,
    }) => {
      await openPage(page, `mode=${mode}&font=16&view=mission-control`);
      const read: Record<string, unknown> = {};
      const wanted: Record<string, unknown> = {};
      for (const { width, height, text, form } of sizes) {
        await setTextSize(page, text);
        await resize(page, { width, height });
        const name = `${String(width)}x${String(height)} with ${String(text)}px text`;
        read[name] = await readForm(page);
        wanted[name] = {
          ...form,
          controls: controlsOf(mode, form),
          faults: [],
        };
      }

      expect(read).toEqual(wanted);

      await retryButton(page).click();
      await expect(page.getByLabel("Retries")).toHaveText("1");
    });
  }

  test("keep the names of their short forms, and show them on hover only there", async ({
    page,
  }) => {
    await page.clock.install({ time: new Date("2026-01-01T00:00:00Z") });
    await openTile(page, { mode: "office", width: 240, height: 240, font: 16 });
    const named = [
      { button: modeButton(page, "office"), name: "Office" },
      { button: modeButton(page, "graph"), name: "Graph" },
      { button: retryButton(page), name: "Try again" },
    ];
    for (const { button, name } of named) {
      await test.step(`${name}, in the short form`, async () => {
        await expect(button).toHaveAccessibleName(name);
        await button.hover();
        // Past the delay a tooltip opens after.
        await page.clock.runFor(1_000);
        await expect(page.getByRole("tooltip")).toHaveText(name);
        // Off the tile in steps: a tooltip holds on through a single jump.
        await page.mouse.move(900, 600, { steps: 5 });
        await expect(page.getByRole("tooltip")).toHaveCount(0);
      });
    }

    await resize(page, { width: 600, height: 500 });
    for (const { button, name } of named) {
      await test.step(`${name}, in the full form`, async () => {
        await expect(button).toHaveAccessibleName(name);
        await button.hover();
        await page.clock.runFor(1_000);
        await expect(page.getByRole("tooltip")).toHaveCount(0);
      });
    }
  });
});

test.describe("a wheel and a drag over a canvas and its notice", () => {
  test("go through the empty part of the row of upper controls to the graph", async ({
    page,
  }) => {
    await openPage(page, "mode=graph&width=600");
    // Level with the view modes, which stand at the row's other end.
    const toggle = await boxOf(modeButton(page, "graph"));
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

  test("a swipe that starts on Try again moves the office's floor and is not the shell's, with the notice above the floor or on it", async ({
    page,
  }) => {
    await openPage(page, "mode=office&width=200");
    // A first swipe on the floor leaves the camera in the person's hands.
    await expect(cameraText(page)).toHaveText("null");
    await pointAt(page, await boxOf(canvas(page)));
    await page.mouse.wheel(30, 0);
    await cameraAfter(page, "null");

    for (const { width, isAbove } of [
      { width: 200, isAbove: true },
      { width: 600, isAbove: false },
    ]) {
      await test.step(`the notice ${isAbove ? "above" : "on"} the floor`, async () => {
        await resize(page, { width, height: 384 });
        const [area, button] = [
          await boxOf(canvas(page)),
          await boxOf(retryButton(page)),
        ];
        expect(button.y + button.height <= area.y).toBe(isAbove);
        const beforeText = await cameraText(page).innerText();
        const before = JSON.parse(beforeText) as Camera;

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
  });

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

  test("on the notice above a panel that covers the office leave the floor where it is", async ({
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
    await page.clock.runFor(1_000);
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

  test("in the office's legend leave the floor where it is, on the canvas and outside the tile", async ({
    page,
  }) => {
    await page.clock.install({ time: new Date("2026-01-01T00:00:00Z") });
    await openTile(page, {
      mode: "office",
      width: 1200,
      height: 700,
      font: 16,
    });
    const toggle = page.getByTestId("comm-graph-office-legend-toggle");
    const legend = page.getByTestId("comm-graph-office-legend-card");
    for (const { width, height, inTile } of [
      { width: 1200, height: 700, inTile: 1 },
      { width: 700, height: 200, inTile: 0 },
    ]) {
      await test.step(
        inTile === 1 ? "on the canvas" : "outside the tile",
        async () => {
          await resize(page, { width, height });
          await toggle.click();
          await expect(
            page
              .getByTestId("tile")
              .getByTestId("comm-graph-office-legend-card"),
          ).toHaveCount(inTile);
          // Past the wait before a camera is kept.
          await page.clock.runFor(1_000);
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
          await page.clock.runFor(1_000);

          await expect(cameraText(page)).toHaveText(before);
          await page.keyboard.press("Escape");
          if (inTile === 1) await toggle.click();
          await expect(legend).toHaveCount(0);
        },
      );
    }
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
const listTitle = (page: Page) =>
  panel(page)
    .locator("[data-comm-graph-list-note]")
    .filter({
      has: page.getByText("Bot a", { exact: true }),
    });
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

test.describe("the detail panel", () => {
  /**
   * Where the panel lies and what its form shows, its list scrolled to the end:
   * the title is in the header or in the list, once, Open and Close stand in a
   * row or a column, and the heading of the open message stays in view over its
   * text or not.
   */
  const readPanel = (page: Page) =>
    panel(page).evaluate((side) => {
      const tile = side.closest('[data-testid="tile"]');
      const rows = side.querySelector('[data-testid$="-events"]');
      const heading = [
        ...side.querySelectorAll('[data-testid^="comm-graph-detail-toggle-"]'),
      ].at(-1);
      const open = side.querySelector(
        '[data-testid="comm-graph-agent-panel-open"]',
      );
      const close = side.querySelector('[aria-label="Close details"]');
      if (!tile || !rows || !heading) throw new Error("no open message");
      if (!open || !close) throw new Error("no Open or Close");
      rows.scrollTop = rows.scrollHeight;
      const [around, box] = [
        tile.getBoundingClientRect(),
        side.getBoundingClientRect(),
      ];
      const titles = [...side.querySelectorAll("svg + span")].filter(
        (name) => name.textContent === "Bot a" && name.checkVisibility(),
      );
      const isInHeader = titles.map(
        (title) => title.closest("header") !== null,
      );
      return {
        lies: Math.abs(box.width - around.width) < 1 ? "covers" : "beside",
        titles: isInHeader.map((is) => (is ? "header" : "list")),
        buttons:
          Math.abs(
            open.getBoundingClientRect().top -
              close.getBoundingClientRect().top,
          ) < 1
            ? "row"
            : "column",
        stays:
          heading.getBoundingClientRect().top >=
          rows.getBoundingClientRect().top - 0.5,
      };
    });

  test("covers a canvas under 35rem or 560px, and has its low form under 8.75rem", async ({
    page,
  }) => {
    await openPage(page, "width=800&height=500&font=16&messages");
    await openPanel(page, "office");
    await newestToggle(page).click();
    await expect(list(page).getByText("Line 12 of")).toBeAttached();
    const read: Record<string, unknown> = {};
    const wanted: Record<string, unknown> = {};
    // Without the bar, a panel that covers the canvas is the tile less the
    // notice's line, 28px, and one beside it is the tile. The newest message's
    // heading stays over its text only beside the canvas, and not in a low panel.
    for (const { width, height, text, lies, title } of [
      { width: 559, height: 500, text: 15, lies: "covers", title: "header" },
      { width: 560, height: 500, text: 15, lies: "beside", title: "header" },
      { width: 559, height: 500, text: 16, lies: "covers", title: "header" },
      { width: 560, height: 500, text: 16, lies: "beside", title: "header" },
      { width: 699, height: 500, text: 20, lies: "covers", title: "header" },
      { width: 700, height: 500, text: 20, lies: "beside", title: "header" },
      { width: 240, height: 167, text: 16, lies: "covers", title: "list" },
      { width: 240, height: 169, text: 16, lies: "covers", title: "header" },
      { width: 800, height: 139, text: 16, lies: "beside", title: "list" },
      { width: 800, height: 141, text: 16, lies: "beside", title: "header" },
    ] as const) {
      await setTextSize(page, text);
      await resize(page, { width, height });
      const name = `${String(width)}x${String(height)} with ${String(text)}px text`;
      read[name] = await readPanel(page);
      wanted[name] = {
        lies,
        titles: [title],
        // One over the other, they leave a low panel's text more of its width.
        buttons: title === "header" ? "row" : "column",
        stays: lies === "beside" && title === "header",
      };
    }

    expect(read).toEqual(wanted);
  });

  test("keeps the reader's row where it was in the list as its form changes, and is read by the wheel in its low form", async ({
    page,
  }) => {
    /** The first row in view, and how far below the list's top it begins. */
    const readersRow = () =>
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
    await openPage(page, "width=240&height=169&font=16&messages");
    await openPanel(page, "office");
    await newestToggle(page).click();
    await expect(list(page).getByText("Line 12 of")).toBeAttached();
    const fitted = await list(page).evaluate((element) => element.scrollTop);
    await wheelOver(page, list(page), -150);
    await expect
      .poll(() => list(page).evaluate((element) => element.scrollTop))
      .toBeLessThan(fitted);
    const before = await readersRow();

    for (const { height, notes } of [
      { height: 167, notes: 1 },
      { height: 169, notes: 0 },
    ]) {
      await setTileSize(page, 240, height);
      await expect(listTitle(page)).toHaveCount(notes);

      const now = await readersRow();
      expect(now.id).toBe(before.id);
      expect(Math.abs(now.offset - before.offset)).toBeLessThanOrEqual(1);
    }

    await setTileSize(page, 240, 167);
    await expect(listTitle(page)).toHaveCount(1);
    await scrollToStart(page, list(page));
    expect(await isInView(listTitle(page).getByText("Bot a"))).toBe(true);
    await scrollToEnd(page, list(page));
    const last = list(page).getByText("Line 12 of the newest message.");
    expect((await linesInView(last)).at(-1)).toBe(true);
  });

  test("in its low form with 20px text, for an agent without activity, can be read to its last line above the bar", async ({
    page,
  }) => {
    await openPage(
      page,
      "mode=office&width=240&height=195&font=20&view=mission-control&bar&first-message-held",
    );
    await openPanel(page, "office");
    const empty = panel(page).getByTestId(/-empty$/);
    expect(
      await empty.evaluate(
        (element) => element.scrollHeight > element.clientHeight,
      ),
      "more text than room for it",
    ).toBe(true);
    await expect(panel(page).getByText("Bot a", { exact: true })).toHaveCount(
      1,
    );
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

  test("covers a bar that leaves no room for its buttons, and takes the focus from it, until the tile is taller again or it closes", async ({
    page,
  }) => {
    const LOW = 130;
    const TALL = 300;
    const play = page.getByRole("button", { name: "Play timeline" });
    await openTile(page, {
      mode: "office",
      width: 240,
      height: TALL,
      font: 16,
    });
    await openPanel(page, "office");
    await play.focus();

    await setTileSize(page, 240, LOW);

    // No control of the bar is left, to press or to reach by Tab.
    await expect(play).toHaveCount(0);
    await expect(closeButton(page)).toBeFocused();
    await expectButtonsClear(page, panel(page).getByTestId(/-empty$/));

    await setTileSize(page, 240, TALL);
    await expect(play).toBeVisible();

    await setTileSize(page, 240, LOW);
    await expect(play).toHaveCount(0);
    await closePanel(page);

    await expect(play).toBeVisible();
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

test.describe("the focus as a panel opens and closes", () => {
  const NODE = {
    of: "a node",
    opener: (page: Page) => agentA(page, "graph"),
  };
  const EDGE = {
    of: "an edge",
    opener: (page: Page) => page.locator(".react-flow__edge"),
  };
  const CHARACTER = {
    of: "an agent",
    opener: (page: Page) => agentA(page, "office"),
  };

  for (const { mode, presses } of [
    {
      mode: "graph",
      presses: [
        { ...NODE, key: "Enter", width: 240 },
        { ...EDGE, key: "Space", width: 240 },
        { ...NODE, key: "Space", width: 600 },
        { ...EDGE, key: "Enter", width: 600 },
      ],
    },
    {
      mode: "office",
      presses: [
        { ...CHARACTER, key: "Enter", width: 240 },
        { ...CHARACTER, key: "Space", width: 600 },
      ],
    },
  ] as const) {
    test(`goes to Close of a covering panel in the ${mode}, stays on what opened one beside the canvas, and returns from Close`, async ({
      page,
    }) => {
      await openTalking(page, { mode, width: 240 });
      for (const { of, opener, key, width } of presses) {
        await test.step(`${key} on ${of} of a ${String(width)}px tile`, async () => {
          await resize(page, { width, height: 400 });
          await tabTo(page, opener(page));
          await page.keyboard.press(key);
          await expect(panel(page)).toBeVisible();
          await expect(
            width === 240 ? closeButton(page) : opener(page),
          ).toBeFocused();

          await tabTo(page, closeButton(page));
          await page.keyboard.press(key);

          await expect(panel(page)).toHaveCount(0);
          await expect(opener(page)).toBeFocused();
        });
      }
    });
  }

  test("goes to Close from what a resize covers with the panel, and stays elsewhere", async ({
    page,
  }) => {
    await openTalking(page, { mode: "office", width: 600 });
    await openPanel(page, "office");
    for (const { on, control, goes } of [
      {
        on: "a zoom button",
        control: page.getByRole("button", { name: /^zoom in$/i }),
        goes: true,
      },
      {
        on: "the panel's handle",
        control: page.getByTestId("comm-graph-detail-resize-handle"),
        goes: true,
      },
      { on: "Try again", control: retryButton(page), goes: false },
      {
        on: "the bar",
        control: page.getByRole("button", { name: "Play timeline" }),
        goes: false,
      },
    ]) {
      await test.step(on, async () => {
        await resize(page, { width: 600, height: 400 });
        await control.focus();

        await resize(page, { width: 300, height: 400 });

        await expectPanel(page, "office", "covers");
        await expect(goes ? closeButton(page) : control).toBeFocused();
      });
    }
  });

  test("goes to the graph's view toggle when what opened the panel is gone", async ({
    page,
  }) => {
    await openTalking(page, { mode: "graph", width: 240 });
    await openPanel(page, "graph");
    await tabTo(
      page,
      page.getByRole("button", { name: "Take Bot a off the canvas" }),
    );
    await page.keyboard.press("Enter");
    await expect(agentA(page, "graph")).toHaveCount(0);
    await expect(panel(page)).toBeVisible();

    await closePanel(page);

    await expect(modeButton(page, "graph")).toBeFocused();
  });

  test("goes to the office's view toggle, not to where the person was as a panel that had gone with its agent came back", async ({
    page,
  }) => {
    await openTile(page, { mode: "office", width: 600, height: 500, font: 16 });
    await openPanel(page, "office");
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

    await expect(modeButton(page, "office")).toBeFocused();
  });

  // The hover card's trigger lies over the character and takes the press, and
  // is gone by the time the panel closes.
  test("goes to the view toggle from a character pressed on the office floor", async ({
    page,
  }) => {
    await openTile(page, { mode: "office", width: 600, height: 500, font: 16 });
    await pointAtAnAgentOnTheFloor(page);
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

  test("goes to Close by a click on a node under a covering panel, with no tooltip", async ({
    page,
  }) => {
    await page.clock.install({ time: new Date("2026-01-01T00:00:00Z") });
    await openTalking(page, { mode: "graph", width: 240 });

    await agentA(page, "graph").click();

    await expect(closeButton(page)).toBeFocused();
    // Past the delay a tooltip opens after.
    await page.clock.runFor(1_000);
    await expect(
      page.getByRole("tooltip", { name: "Close details" }),
    ).toHaveCount(0);
  });
});

test.describe("what a canvas opens outside itself, as a panel comes to cover it", () => {
  const HEIGHT = 500;

  /** A tile wide enough for the panel beside the canvas, with it open. */
  async function openBeside(page: Page, mode: Tile["mode"]): Promise<void> {
    await openTile(page, { mode, width: 700, height: HEIGHT, font: 16 });
    await openPanel(page, mode);
    await expectPanel(page, mode, "beside");
  }

  async function cover(
    page: Page,
    mode: Tile["mode"],
    height: number,
  ): Promise<void> {
    await setTileSize(page, 400, height);
    await expectPanel(page, mode, "covers");
  }

  test("closes the office's menus and legend, for good, and gives the page back", async ({
    page,
  }) => {
    await openBeside(page, "office");
    const body = page.locator("body");
    const menu = page.getByRole("menu");

    // So low, in the second, that the canvas has no room for its buttons.
    for (const { name, button, height } of [
      {
        name: "the view menu",
        button: page.getByTestId("comm-graph-office-view-picker"),
        height: HEIGHT,
      },
      {
        name: "More",
        button: page.getByTestId("comm-graph-more"),
        height: 110,
      },
    ]) {
      await test.step(name, async () => {
        await resize(page, { width: 700, height });
        await button.focus();
        await page.keyboard.press("Enter");
        await expect(menu).toBeVisible();
        await expect(body).toHaveCSS("pointer-events", "none");

        await cover(page, "office", height);

        await expect(menu).toHaveCount(0);
        await expect(closeButton(page)).toBeFocused();
        await expect(body).not.toHaveCSS("pointer-events", "none");
        await page.keyboard.press("Escape");
        await expect(panel(page)).toBeVisible();
        await expect(closeButton(page)).toBeFocused();

        await resize(page, { width: 700, height });
        await expect(menu).toHaveCount(0);
      });
    }

    const legend = page.getByTestId("comm-graph-office-legend-card");
    for (const { width, height, inTile } of [
      { width: 1200, height: 700, inTile: 1 },
      { width: 700, height: 200, inTile: 0 },
    ]) {
      await test.step(
        inTile === 1
          ? "the legend on the canvas"
          : "the legend outside the tile",
        async () => {
          await resize(page, { width, height });
          await page.getByTestId("comm-graph-office-legend-toggle").click();
          await expect(legend).toBeVisible();
          await expect(
            page
              .getByTestId("tile")
              .getByTestId("comm-graph-office-legend-card"),
          ).toHaveCount(inTile);

          await cover(page, "office", height);
          await expect(legend).toHaveCount(0);

          await resize(page, { width, height });
          await expect(legend).toHaveCount(0);
        },
      );
    }
  });

  const START = new Date("2026-01-01T00:00:00Z");
  /**
   * Stops the page's timers, so that a card goes only for being covered, not by
   * the delay after the pointer or the focus has left it.
   */
  const stopTimersAt = (page: Page, minute: number): Promise<void> =>
    page.clock.pauseAt(new Date(START.getTime() + minute * 60_000));

  /** A card that is up, and not on its way out. */
  const openCard = (page: Page) =>
    page.locator('[data-slot="hover-card-content"][data-state="open"]');

  /** The card that is up goes as the panel covers the canvas. */
  async function expectCardCloses(
    page: Page,
    mode: Tile["mode"],
    minute: number,
  ): Promise<void> {
    await expect(openCard(page)).toBeVisible();
    await stopTimersAt(page, minute);

    await cover(page, mode, HEIGHT);

    await expect(openCard(page)).toHaveCount(0);
    // Its way out takes the page's timers.
    await page.clock.resume();
    await expect(page.locator('[data-slot="hover-card-content"]')).toHaveCount(
      0,
    );
  }

  test("closes the card of a node that the pointer rests on, or that has the focus", async ({
    page,
  }) => {
    await page.clock.install({ time: START });
    await openBeside(page, "graph");
    const node = agentA(page, "graph");
    // The focus off the node, so that only the pointer holds its card.
    await tabTo(page, closeButton(page));
    await node.hover();
    await expect(node).not.toBeFocused();
    await expectCardCloses(page, "graph", 1);

    await page.mouse.move(900, 600, { steps: 5 });
    await resize(page, { width: 700, height: HEIGHT });
    await tabTo(page, closeButton(page));
    await tabTo(page, node);
    await expectCardCloses(page, "graph", 2);
    await expect(closeButton(page)).toBeFocused();
  });

  test("closes the card of a character the pointer rests on", async ({
    page,
  }) => {
    await page.clock.install({ time: START });
    await openBeside(page, "office");
    await pointAtAnAgentOnTheFloor(page);

    await expectCardCloses(page, "office", 1);
  });
});

test.describe("a notice cut off at the end of its line", () => {
  test.use({ hasTouch: true });

  const FAILED = NOTICE_TEXT;
  const LOADING = "Loading messages around 00:00";
  const NARROW = { width: 150, height: 240 };

  /** Pressed by no pointer, so that the focus stays where it is. */
  const change = (page: Page, name: string): Promise<void> =>
    page.getByRole("button", { name }).dispatchEvent("click");
  const words = (page: Page, text: string) =>
    page.getByRole("button", { name: text });
  const tooltip = (page: Page) => page.getByRole("tooltip");

  /** A tile whose line cuts off each thing the notice says here. */
  async function openCut(page: Page): Promise<void> {
    await openPage(
      page,
      `width=${String(NARROW.width)}&height=${String(NARROW.height)}&retry-loads`,
    );
    await change(page, "Ask for messages around a time");
  }

  test("is shown whole by a tap and to the keyboard, hidden by a tap elsewhere and by Escape, and is no button where it fits", async ({
    page,
  }) => {
    await openCut(page);
    await expect(
      page.getByRole("status").filter({ hasText: "Try again" }),
    ).toContainText(FAILED);

    await words(page, FAILED).tap();
    await expect(tooltip(page)).toHaveText(FAILED);
    await page.touchscreen.tap(900, 600);
    await expect(tooltip(page)).toHaveCount(0);

    await tabTo(page, words(page, FAILED));
    await expect(tooltip(page)).toHaveText(FAILED);
    // A press does not close what the focus showed. The trigger says so at
    // once, where a closing tooltip stays in the page while it fades.
    await page.keyboard.press("Enter");
    await expect(words(page, FAILED)).not.toHaveAttribute(
      "data-state",
      "closed",
    );
    await page.keyboard.press("Escape");
    await expect(tooltip(page)).toHaveCount(0);
    await page.keyboard.press("Enter");
    await expect(tooltip(page)).toHaveText(FAILED);

    await resize(page, { width: 600, height: 500 });

    await expect(
      page.getByTestId("comm-graph-notice").getByText(FAILED),
    ).toBeVisible();
    await expect(words(page, FAILED)).toHaveCount(0);
  });

  test("keeps the focus as what it says changes, and takes it from Try again as the messages load again", async ({
    page,
  }) => {
    await openCut(page);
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

    await tabTo(page, retryButton(page));
    await page.keyboard.press("Enter");

    await expect(retryButton(page)).toHaveCount(0);
    await expect(words(page, LOADING)).toBeFocused();
  });

  test("gives the focus to Try again or the view toggle, and closes its tooltip, as the tile gets room for the whole of it", async ({
    page,
  }) => {
    await openCut(page);
    for (const { state, text, to, isFocusOnIt } of [
      {
        state: "Fail to load",
        text: FAILED,
        to: retryButton(page),
        isFocusOnIt: true,
      },
      {
        state: "Start loading",
        text: LOADING,
        to: modeButton(page, "office"),
        isFocusOnIt: true,
      },
      // A resting pointer opened the tooltip here.
      {
        state: "Fail to load",
        text: FAILED,
        to: page.locator("body"),
        isFocusOnIt: false,
      },
    ]) {
      await test.step(
        isFocusOnIt ? `the focus on "${text}"` : `the pointer on "${text}"`,
        async () => {
          await change(page, state);
          if (isFocusOnIt) {
            await words(page, text).focus();
          } else {
            await modeButton(page, "office").blur();
            await words(page, text).hover();
          }
          await expect(tooltip(page)).toHaveText(text);

          await resize(page, { width: 600, height: 500 });

          await expect(words(page, text)).toHaveCount(0);
          await expect(to).toBeFocused();
          await expect(tooltip(page)).toHaveCount(0);
          await resize(page, NARROW);
        },
      );
    }
  });

  test("gives the focus to Close or the view toggle when it goes", async ({
    page,
  }) => {
    await openCut(page);
    for (const hasPanel of [true, false]) {
      await test.step(
        hasPanel ? "with a covering panel" : "with no panel",
        async () => {
          if (hasPanel) await openPanel(page, "office");
          await words(page, FAILED).focus();

          await change(page, "Hold the messages");

          await expect(page.getByTestId("comm-graph-notice")).toHaveCount(0);
          await expect(
            hasPanel ? closeButton(page) : modeButton(page, "office"),
          ).toBeFocused();
          if (hasPanel) await closePanel(page);
          await change(page, "Fail to load");
        },
      );
    }
  });
});

test.describe("the panel's handle", () => {
  const handle = (page: Page) =>
    page.getByTestId("comm-graph-detail-resize-handle");
  const panelWidth = async (page: Page): Promise<number> =>
    (await boxOf(panel(page))).width;
  const expectDrawn = (page: Page, width: number) =>
    expect.poll(() => panelWidth(page)).toBeCloseTo(width, 0);
  const HEIGHT = 500;

  /**
   * The widths the handle tells and the one it stands at, the width the panel
   * is drawn at, and how much of its height a pointer misses.
   */
  const readHandle = (page: Page) =>
    panel(page).evaluate((side) => {
      const element = side
        .closest('[data-testid="tile"]')
        ?.querySelector('[data-testid="comm-graph-detail-resize-handle"]');
      if (!element) return null;
      const { bottom, left, top, width } = element.getBoundingClientRect();
      let missed = 0;
      for (let y = top + 1; y < bottom; y += 2) {
        const hit = document.elementFromPoint(left + width / 2, y);
        if (!element.contains(hit)) missed += 1;
      }
      const valueOf = (name: string) => Number(element.getAttribute(name));
      return {
        min: valueOf("aria-valuemin"),
        max: valueOf("aria-valuemax"),
        now: valueOf("aria-valuenow"),
        drawn: Math.round(side.getBoundingClientRect().width),
        missed,
      };
    });

  test("tells the widths the panel can be drawn at, in reach along its whole height, and is not there where that is one", async ({
    page,
  }) => {
    await openPage(page, `width=800&height=${String(HEIGHT)}&font=16&messages`);
    await openPanel(page, "office");
    await expect(list(page).locator("[data-kind]").first()).toBeVisible();
    const read: Record<string, unknown> = {};
    const wanted: Record<string, unknown> = {};
    for (const { width, text, handle } of [
      { width: 800, text: 20, handle: { min: 350, max: 400, now: 384 } },
      { width: 800, text: 16, handle: { min: 280, max: 400, now: 384 } },
      { width: 700, text: 16, handle: { min: 280, max: 350, now: 350 } },
      // Half the tile is the panel's least width, then the panel is over the
      // canvas.
      { width: 560, text: 16, handle: null },
      { width: 540, text: 16, handle: null },
    ]) {
      await setTextSize(page, text);
      await resize(page, { width, height: HEIGHT });
      const name = `${String(width)}px wide with ${String(text)}px text`;
      read[name] = await readHandle(page);
      wanted[name] =
        handle === null ? null : { ...handle, drawn: handle.now, missed: 0 };
    }

    expect(read).toEqual(wanted);
  });

  test("keeps a wider width saved than the tile has room for, until a key or a drag makes the panel narrower", async ({
    page,
  }) => {
    await openPage(page, `width=700&height=${String(HEIGHT)}&font=16`);
    await openPanel(page, "office");
    /** A tile wide enough for any width of the panel shows the one saved. */
    const expectSaved = async (width: number): Promise<void> => {
      await resize(page, { width: 1400, height: HEIGHT });
      await expectDrawn(page, width);
      await resize(page, { width: 700, height: HEIGHT });
    };
    await expectDrawn(page, 350);

    await pointAt(page, await boxOf(handle(page)));
    await page.mouse.down();
    await page.mouse.up();
    await expectSaved(384);

    await handle(page).focus();
    await page.keyboard.press("ArrowLeft");
    await expectDrawn(page, 350);
    await expectSaved(384);

    await page.keyboard.press("ArrowRight");
    await expectDrawn(page, 326);
    await expectSaved(326);
  });

  test("saves the width it was drawn at when taken to its floor, and hands its focus to Close as the tile leaves it nothing to choose", async ({
    page,
  }) => {
    await openPage(page, `width=800&height=${String(HEIGHT)}&font=20`);
    await openPanel(page, "office");
    await handle(page).focus();
    for (let press = 0; press < 4; press += 1) {
      await page.keyboard.press("ArrowRight");
    }
    await expectDrawn(page, 350);

    await page
      .getByRole("button", { name: "Use a 16px font" })
      .dispatchEvent("click");
    await expect(handle(page)).toHaveAttribute("aria-valuemin", "280");
    await expectDrawn(page, 350);

    await expect(handle(page)).toBeFocused();
    await setTileSize(page, 540, HEIGHT);
    await expect(handle(page)).toHaveCount(0);
    await expect(closeButton(page)).toBeFocused();
  });
});

test.describe("a canvas without room for its buttons", () => {
  for (const { mode, fit } of [
    { mode: "office", fit: "Fit the office floor" },
    { mode: "graph", fit: "Fit the graph" },
  ] as const) {
    test(`zooms and fits the ${mode} from its More menu`, async ({ page }) => {
      await openTile(page, { mode, width: 240, height: 195, font: 20 });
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
  }

  const HIGH = { width: 600, height: 500 };
  const LOW = { width: 600, height: 90 };
  const more = (page: Page) => page.getByTestId("comm-graph-more");
  const zoomIn = (page: Page) =>
    page.getByRole("button", { name: /^zoom in$/i });
  const zoomOut = (page: Page) =>
    page.getByRole("button", { name: /^zoom out$/i });

  test("moves the focus between a zoom button and More as its room goes and comes, and keeps an open menu", async ({
    page,
  }) => {
    await openPage(page, "mode=office&width=600&height=500&font=16");
    const tooltip = page.getByRole("tooltip").filter({ hasText: "More" });
    const errors = await windowErrors(page);
    await tabTo(page, zoomOut(page));

    await resize(page, LOW);
    await expect(zoomOut(page)).toHaveCount(0);
    await expect(more(page)).toBeFocused();
    await nextFrames(page, 10);
    await expect(tooltip).toHaveCount(0);
    await resize(page, HIGH);
    await expect(more(page)).toHaveCount(0);
    await expect(zoomIn(page)).toBeFocused();

    // Its tooltip is for a Tab to it.
    await resize(page, LOW);
    await page.keyboard.press("Shift+Tab");
    await expect(more(page)).not.toBeFocused();
    await page.keyboard.press("Tab");
    await expect(more(page)).toBeFocused();
    await expect(tooltip).toHaveText("More");

    await page.keyboard.press("Enter");
    const menuItem = page.getByRole("menuitem", { name: "Zoom in" });
    await expect(menuItem).toBeVisible();
    await setTileSize(page, HIGH.width, HIGH.height);
    await expect(
      page.getByTestId("tile").locator('[aria-label="zoom in" i]'),
    ).toBeAttached();
    await expect(menuItem).toBeVisible();
    await page.keyboard.press("Escape");
    await expect(more(page)).toHaveCount(0);
    await expect(zoomIn(page)).toBeFocused();
    expect(await errors()).toEqual([]);
  });

  test("gives the focus back to the zoom button that still works, in the graph at its most zoom", async ({
    page,
  }) => {
    await openPage(page, "mode=graph&width=600&height=500&font=16");
    await zoomIn(page).focus();
    // More presses than lie between the two limits.
    for (let press = 0; press < 30; press += 1) {
      if (await zoomIn(page).isDisabled()) break;
      await page.keyboard.press("Enter");
    }
    await expect(zoomIn(page)).toBeDisabled();
    await zoomOut(page).focus();
    const errors = await windowErrors(page);

    await resize(page, LOW);
    await expect(more(page)).toBeFocused();
    await resize(page, HIGH);

    await expect(zoomIn(page)).toBeDisabled();
    await expect(zoomOut(page)).toBeFocused();
    expect(await errors()).toEqual([]);
  });
});

test("a notice that a wider interface font cuts is a button for as long as it does, and leaves the focus on Try again", async ({
  page,
}) => {
  const line = page.locator("[data-comm-graph-notice-line]");
  const button = page.getByRole("button", { name: NOTICE_TEXT });
  /** The notice's own: Try again has one too. */
  const tooltip = page.getByRole("tooltip").filter({ hasText: NOTICE_TEXT });
  const drawWider = () =>
    page.addStyleTag({
      content: ":root { --traycer-font-ui: monospace !important; }",
    });
  /** The words are whole in their line, which shows nothing more of them. */
  const expectWholeLine = async (): Promise<void> => {
    await expect
      .poll(() => line.evaluate((el) => el.scrollWidth <= el.clientWidth))
      .toBe(true);
    await expect(button).toHaveCount(0);
    await expect(tooltip).toHaveCount(0);
  };

  // The line holds the words in the interface font, and not in a monospaced one.
  await openPage(page, "mode=graph&width=220&height=140");
  await expectWholeLine();
  const wide = await drawWider();
  await button.hover();
  await expect(tooltip).toHaveText(NOTICE_TEXT);
  await wide.evaluate((style: Element) => style.remove());
  await expectWholeLine();

  await page.mouse.move(900, 600);
  const again = await drawWider();
  await tabTo(page, button);
  await expect(tooltip).toHaveText(NOTICE_TEXT);
  await again.evaluate((style: Element) => style.remove());
  await expectWholeLine();
  await expect(retryButton(page)).toBeFocused();
});

test.describe("a message's heading", () => {
  test.use({ locale: "fr-CA" });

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

  test("stays at the top of the list where its ends and time share a line, and scrolls with its message where its ends have a line each", async ({
    page,
  }) => {
    await openPage(
      page,
      "width=1400&height=300&font=20&messages&names=wide-pair",
    );
    await openPanel(page, "office");
    await rowPart(page, "toggle").focus();
    await page.keyboard.press("Enter");
    await expect(line(page, 12)).toBeAttached();
    await expect(rowPart(page, "row").locator("time")).toHaveText(
      /^\d\d h \d\d min \d\d s$/,
    );
    await widen(page);
    await expectStays(page);

    // The lowest that is not in its low form.
    await setTileSize(page, 700, 175);
    await expectScrollsAway(page);

    await setTileSize(page, 1400, 300);
    await expectStays(page);
  });
});
