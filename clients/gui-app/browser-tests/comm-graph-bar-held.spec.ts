import { expect, test, type Page } from "@playwright/test";
import {
  barFaults,
  expectTwoRows,
  readBar,
  splitWidths,
  switchFaults,
  type BarBoxes,
} from "./support/comm-graph-bar.ts";
import {
  boxOf,
  centreOf,
  fixture,
  type Box,
  type Point,
} from "./support/fixtures.ts";

async function openBar(page: Page, query: string): Promise<void> {
  await page.goto(`${fixture("comm-graph-bar-held")}${query}`);
  await expect(track(page)).toBeVisible();
  // The controls beside the track change their width with it.
  await page.evaluate(() => document.fonts.ready);
}

/**
 * Another window of the app, behind `page`: the one a person drags in is in
 * front. On Linux without tracing, a background page can get about one frame a
 * second.
 */
async function openOtherWindow(page: Page, query: string): Promise<Page> {
  const other = await page.context().newPage();
  await openBar(other, query);
  await page.bringToFront();
  return other;
}

const bar = (page: Page) => page.getByTestId("comm-graph-transport");
const track = (page: Page) => page.getByTestId("comm-graph-transport-track");
const marks = (page: Page) =>
  page.getByTestId(/^comm-graph-transport-marker-host-a:/);
const mark = (page: Page, id: number) =>
  page.getByTestId(`comm-graph-transport-marker-host-a:${String(id)}`);
const earlier = (page: Page) =>
  page.getByTestId("comm-graph-transport-earlier");
const later = (page: Page) => page.getByTestId("comm-graph-transport-later");
const speedButton = (page: Page) =>
  page.getByTestId("comm-graph-transport-speed");
const liveButton = (page: Page) =>
  page.getByTestId("comm-graph-transport-follow-live");
const asked = (page: Page) => page.getByLabel("Asked for");

/** Changes the feed without moving the mouse or the focus. */
async function feed(page: Page, change: string): Promise<void> {
  await page.getByRole("button", { name: change }).dispatchEvent("click");
}

/** A point on the track just past the mark of message `id`. */
async function pointOn(page: Page, id: number) {
  const centre = await centreOf(mark(page, id));
  return { x: centre.x + 1, y: centre.y };
}

async function pressOn(page: Page, id: number): Promise<void> {
  const point = await pointOn(page, id);
  await page.mouse.click(point.x, point.y);
  await expect(asked(page)).toHaveText(`message ${String(id)}`);
}

interface MarkPlace {
  readonly id: string | null;
  readonly left: number;
}

async function markPlaces(page: Page): Promise<MarkPlace[]> {
  return marks(page).evaluateAll((elements) =>
    elements.map((element) => ({
      id: element.getAttribute("data-testid"),
      left: element.getBoundingClientRect().left,
    })),
  );
}

/** Narrows or widens the box the bar is in, as dragging a panel does. */
async function resizeBar(page: Page, width: number): Promise<void> {
  await bar(page).evaluate(async (element, pixels) => {
    element.parentElement?.style.setProperty("width", `${String(pixels)}px`);
    // Resize observers run after the first frame's callbacks, before the second's.
    await new Promise((done) =>
      requestAnimationFrame(() => requestAnimationFrame(done)),
    );
  }, width);
}

/** Whether the track lies below the controls. */
async function hasOwnRow(page: Page): Promise<boolean> {
  const slider = await boxOf(track(page));
  const play = await boxOf(page.getByTestId("comm-graph-transport-play"));
  return slider.y >= play.y + play.height;
}

const barBoxes = async (page: Page): Promise<BarBoxes> =>
  (await readBar(page)).boxes;

/** Changes the text size as the settings do, once the page is up. */
async function setTextSize(page: Page, text: number): Promise<void> {
  await page.evaluate((size) => {
    document.documentElement.style.fontSize = `${String(size)}px`;
  }, text);
}

async function heightOf(page: Page): Promise<number> {
  return (await boxOf(bar(page))).height;
}

/** Presses the speed button until it reads `speed`. */
async function playAt(page: Page, speed: number): Promise<void> {
  const button = page.getByTestId("comm-graph-transport-speed");
  const wanted = `Playback speed ${String(speed)}x`;
  for (let press = 0; press < 10; press += 1) {
    if ((await button.getAttribute("aria-label")) === wanted) return;
    await button.click();
  }
  await expect(button).toHaveAccessibleName(wanted);
}

/** Moves the focus along the bar to the live button. */
async function tabToLive(page: Page): Promise<void> {
  // More presses than the bar has stops.
  for (let press = 0; press < 10; press += 1) {
    if (await liveButton(page).evaluate((e) => e === document.activeElement)) {
      return;
    }
    await page.keyboard.press("Tab");
  }
  await expect(liveButton(page)).toBeFocused();
}

async function expectFollowLiveInside(page: Page): Promise<void> {
  const followLive = page.getByRole("button", { name: "Follow live" });
  await expect(followLive).toBeVisible();
  const outer = await boxOf(bar(page));
  const inner = await boxOf(followLive);
  expect(inner.x).toBeGreaterThanOrEqual(outer.x);
  expect(inner.x + inner.width).toBeLessThanOrEqual(outer.x + outer.width);
}

test.describe("communication graph transport bar over part of a log", () => {
  test.use({ viewport: { width: 1000, height: 600 } });

  test("a press while live near the right edge holds the message under the pointer", async ({
    page,
  }) => {
    await openBar(page, "");
    await expect(asked(page)).toHaveText("live");
    const width = (await boxOf(track(page))).width;
    const point = await pointOn(page, 19);

    await page.mouse.move(point.x, point.y);
    await page.mouse.down();
    await expect(asked(page)).toHaveText("message 19");
    await page.mouse.move(point.x, point.y + 1);

    await expect(asked(page)).toHaveText("message 19");
    expect((await boxOf(track(page))).width).toBe(width);
    await page.mouse.up();
    // The playhead stands on the mark of its message.
    const playhead = await centreOf(
      page.getByTestId("comm-graph-transport-playhead"),
    );
    const { x } = await centreOf(mark(page, 19));
    expect(Math.abs(playhead.x - x)).toBeLessThanOrEqual(1);
  });

  test("a focused control that hides as the bar narrows hands its focus to the slider", async ({
    page,
  }) => {
    await openBar(page, "");
    for (const { name, control, width } of [
      { name: "the earlier mark", control: earlier(page), width: 240 },
      { name: "the later mark", control: later(page), width: 240 },
      { name: "the speed button", control: speedButton(page), width: 110 },
    ]) {
      await test.step(name, async () => {
        await resizeBar(page, 800);
        await control.focus();
        await expect(control).toBeFocused();

        await resizeBar(page, width);

        await expect(control).toBeHidden();
        await expect(track(page)).toBeFocused();
      });
    }
  });

  test("a bar that narrows leaves the focus a person moved from an end mark where it is", async ({
    page,
  }) => {
    await openBar(page, "");
    for (const { to, leave, holder } of [
      {
        to: "to the speed button",
        leave: () => speedButton(page).focus(),
        holder: speedButton(page),
      },
      {
        to: "to the page",
        leave: () => earlier(page).blur(),
        holder: page.locator("body"),
      },
    ]) {
      await test.step(to, async () => {
        await resizeBar(page, 800);
        await earlier(page).focus();
        await leave();

        await resizeBar(page, 240);

        await expect(earlier(page)).toBeHidden();
        await expect(holder).toBeFocused();
      });
    }
  });

  // In English and the app's font, the marks hide in a bar under some 254px and
  // the track has 6rem beside the controls from some 402px.
  test("shows its end marks and puts the track beside the controls where each has room", async ({
    page,
  }) => {
    await openBar(page, "");
    await track(page).focus();
    await page.keyboard.press("Home");
    await expect(asked(page)).toHaveText("first");
    for (const { width, marked, ownRow } of [
      { width: 240, marked: false, ownRow: true },
      { width: 270, marked: true, ownRow: true },
      { width: 390, marked: true, ownRow: true },
      { width: 415, marked: true, ownRow: false },
    ]) {
      await test.step(`${String(width)}px wide`, async () => {
        await resizeBar(page, width);

        await expect(earlier(page)).toBeVisible({ visible: marked });
        await expect(later(page)).toBeVisible({ visible: marked });
        expect(await hasOwnRow(page)).toBe(ownRow);
        if (ownRow) expectTwoRows(await readBar(page));
        await expectFollowLiveInside(page);
      });
    }
  });

  test("Tab goes along a bar of one row from its start to its end", async ({
    page,
  }) => {
    await openBar(page, "");
    expect(await hasOwnRow(page)).toBe(false);
    const parts = ["play", "speed", "earlier", "track", "later", "follow-live"];
    const focused = () =>
      page.evaluate(() => document.activeElement?.getAttribute("data-testid"));

    await page.getByTestId("comm-graph-transport-play").focus();
    const reached = [await focused()];
    for (const _ of parts.slice(1)) {
      await page.keyboard.press("Tab");
      reached.push(await focused());
    }

    expect(reached).toEqual(
      parts.map((part) => `comm-graph-transport-${part}`),
    );
  });

  test("a 240px bar with a 20px font drags along its track, moves by key from there, and keeps its height", async ({
    page,
  }) => {
    await openBar(page, "?width=240&font=20");
    const height = await heightOf(page);
    const speed = page.getByTestId("comm-graph-transport-speed");
    const speedWidth = (await boxOf(speed)).width;
    await playAt(page, 0.5);
    expect((await boxOf(speed)).width).toBe(speedWidth);
    expect(await heightOf(page)).toBe(height);
    expect((await boxOf(track(page))).width).toBeGreaterThan(100);
    const [start, further, back] = [
      await pointOn(page, 13),
      await pointOn(page, 18),
      await pointOn(page, 12),
    ];

    await page.mouse.move(start.x, start.y);
    await page.mouse.down();
    await expect(asked(page)).toHaveText("message 13");
    await page.mouse.move(further.x, further.y);
    await expect(asked(page)).toHaveText("message 18");
    await page.mouse.move(back.x, back.y);
    await expect(asked(page)).toHaveText("message 12");
    await page.mouse.up();

    await expectFollowLiveInside(page);
    expect(await heightOf(page)).toBe(height);
    // The press has given the slider the focus.
    await page.keyboard.press("Home");
    await expect(asked(page)).toHaveText("first");
    await page.keyboard.press("End");
    await expect(asked(page)).toHaveText("live");
    await playAt(page, 1);
    expect(await heightOf(page)).toBe(height);
  });

  test("a 240px bar with a 20px font has an icon for its live button, named on hover and as it has the focus", async ({
    page,
  }) => {
    await openBar(page, "?width=240&font=20");
    const drawn = await readBar(page);
    expect(drawn).toMatchObject({ icon: "whole", words: "none" });
    expectTwoRows(drawn);
    const button = liveButton(page);
    const tooltip = page.getByRole("tooltip");

    await expect(button).toHaveAccessibleName(/ Live$/);
    await button.hover();
    await expect(tooltip).toHaveText("Live");

    await pressOn(page, 15);
    await expect(button).toHaveAccessibleName(/ Follow live$/);
    await expect(tooltip).toHaveCount(0);

    await speedButton(page).focus();
    const element = await button.elementHandle();
    // Focus shows the hover text, and a press closes it.
    for (const { said, then } of [
      { said: "Follow live", then: "live" },
      { said: "Back to replay position", then: "message 15" },
    ]) {
      await test.step(said, async () => {
        await tabToLive(page);
        await expect(tooltip).toHaveText(said);
        await page.keyboard.press("Enter");
        await expect(asked(page)).toHaveText(then);
        expect(
          await page.evaluate(
            (held) => held === document.activeElement,
            element,
          ),
        ).toBe(true);
        await page.keyboard.press("Shift+Tab");
        await expect(tooltip).toHaveCount(0);
      });
    }
  });

  test("a 240px bar with the default font shows the live button's label, with no hover text", async ({
    page,
  }) => {
    await page.clock.install({ time: new Date("2026-01-01T00:00:00Z") });
    await openBar(page, "?width=240");
    expect(await readBar(page)).toMatchObject({ icon: "none", words: "whole" });

    await liveButton(page).hover();
    // Past the delay a tooltip opens after.
    await page.clock.runFor(1_000);

    await expect(page.getByRole("tooltip")).toHaveCount(0);
  });
});

/** Two frames, between which resize observers have run. */
const frames = (page: Page) =>
  page.evaluate(
    () =>
      new Promise<void>((done) => {
        requestAnimationFrame(() => requestAnimationFrame(() => done()));
      }),
  );

/** Holds back the fonts the page asks for from here on, until called. */
async function holdFonts(page: Page): Promise<() => void> {
  let release = (): void => undefined;
  const held = new Promise<void>((resolve) => {
    release = resolve;
  });
  await page.route("**/*", async (route) => {
    if (route.request().resourceType() === "font") await held;
    await route.continue();
  });
  return release;
}

/** Draws the interface in the first of `families` that is there. */
async function drawIn(page: Page, families: string): Promise<void> {
  await page.evaluate((value) => {
    document.documentElement.style.setProperty("--traycer-font-ui", value);
  }, `${families}, sans-serif`);
}

interface BeforeFont {
  readonly query: string;
  /** The font the bar is drawn in until the interface's own is in. */
  readonly fallback: string;
}

/** The bar in its fallback font, the interface's own still on its way. */
async function openBeforeFont(
  page: Page,
  { fallback, query }: BeforeFont,
): Promise<() => Promise<void>> {
  const release = await holdFonts(page);
  await page.goto(`${fixture("comm-graph-bar-held")}${query}`, {
    waitUntil: "domcontentloaded",
  });
  await expect(track(page)).toBeVisible();
  await drawIn(page, `"Figtree Variable", ${fallback}`);
  await frames(page);
  return async () => {
    release();
    await page.evaluate(() => document.fonts.ready);
    await frames(page);
  };
}

/** How wide the bar draws a text of its own. */
const textWidth = (page: Page): Promise<number> =>
  page
    .getByTestId("comm-graph-transport-cursor-time-reserve")
    .evaluate((time) => {
      const range = document.createRange();
      range.selectNodeContents(time);
      return range.getBoundingClientRect().width;
    });

interface TrackLayout {
  readonly track: Box;
  readonly marks: ReadonlyArray<MarkPlace>;
}

/** The track as it is once the bar has measured its texts. */
async function trackLayout(page: Page): Promise<TrackLayout> {
  await frames(page);
  return { track: await boxOf(track(page)), marks: await markPlaces(page) };
}

/**
 * An x on both tracks that means another message in each: midway between the
 * two places of the mark that lies furthest apart in them.
 */
function xBetween(one: TrackLayout, other: TrackLayout): number {
  const left = Math.max(one.track.x, other.track.x);
  const right = Math.min(
    one.track.x + one.track.width,
    other.track.x + other.track.width,
  );
  const [furthest] = one.marks
    .map((mark, index) => ({
      by: Math.abs(mark.left - other.marks[index].left),
      x: (mark.left + other.marks[index].left) / 2,
    }))
    .slice(1, -1)
    .filter(({ x }) => x > left && x < right)
    .sort((a, b) => b.by - a.by);
  expect(furthest.by, "how far a mark moves").toBeGreaterThan(1);
  return furthest.x;
}

/** The bar in the interface's own font. */
interface LoadedBar {
  readonly boxes: BarBoxes;
  readonly height: number;
}

const loadedBar = async (page: Page): Promise<LoadedBar> => ({
  boxes: await barBoxes(page),
  height: await heightOf(page),
});

/**
 * A press at `point` in the fallback font, the interface's let in with the
 * button down: the track, its marks and the controls beside it stay, their
 * texts are whole, and what was asked stays too.
 */
async function expectHeldThroughFont(
  page: Page,
  before: BeforeFont,
  point: Point,
  loaded: LoadedBar,
): Promise<void> {
  const letFontIn = await openBeforeFont(page, before);
  // The longest speed there is.
  await playAt(page, 0.5);
  await page.mouse.move(point.x, point.y);
  await page.mouse.down();
  await expect(asked(page)).not.toHaveText("live");
  const pressed = await asked(page).innerText();
  const marksAtPress = await markPlaces(page);
  const boxesAtPress = await barBoxes(page);
  const textAtPress = await textWidth(page);

  await letFontIn();

  expect(await textWidth(page)).not.toBe(textAtPress);
  expect(await markPlaces(page)).toEqual(marksAtPress);
  expect(await barBoxes(page)).toEqual(boxesAtPress);
  expect(barFaults(await readBar(page))).toEqual([]);
  await page.mouse.move(point.x, point.y + 1);
  await expect(asked(page)).toHaveText(pressed);

  await page.mouse.up();

  await expect(asked(page)).toHaveText(pressed);
  await expect.poll(() => loadedBar(page)).toEqual(loaded);
}

test.describe("a font that arrives while the track is held", () => {
  test.use({ viewport: { width: 1000, height: 600 } });

  // Wider than the interface's font on a Mac, and narrower.
  for (const family of ["system-ui", "Arial"]) {
    test(`leaves the track and the message under the pointer until the release, after ${family}`, async ({
      page,
    }) => {
      const before = { query: "", fallback: family };
      const letFontIn = await openBeforeFont(page, before);
      const fallback = await trackLayout(page);
      const y = (await centreOf(track(page))).y;
      await letFontIn();
      const loaded = await trackLayout(page);
      const bar = await loadedBar(page);
      const point = { x: xBetween(fallback, loaded), y };
      await page.mouse.click(point.x, point.y);
      await expect(asked(page)).not.toHaveText("live");
      const inLoaded = await asked(page).innerText();
      const letFontInAgain = await openBeforeFont(page, before);
      await page.mouse.click(point.x, point.y);
      // The same x means another message in each of the two layouts.
      await expect(asked(page)).not.toHaveText("live");
      await expect(asked(page)).not.toHaveText(inLoaded);
      await letFontInAgain();

      await expectHeldThroughFont(page, before, point, bar);
    });
  }

  // The gaps change at the first widths, and the track's row at the others.
  for (const from of [325, 390]) {
    test(`keeps a bar from ${String(from)}px, whose height the font would change, until the release`, async ({
      page,
    }) => {
      const heights = () =>
        bar(page).evaluate((element, least) => {
          const found: number[] = [];
          for (let width = least; width <= least + 40; width += 1) {
            element.parentElement?.style.setProperty("width", `${width}px`);
            found.push(element.getBoundingClientRect().height);
          }
          return found;
        }, from);
      const letFontIn = await openBeforeFont(page, {
        query: "?font=16",
        fallback: "system-ui",
      });
      const fallback = await heights();
      await letFontIn();
      const loaded = await heights();
      // A width at which the two fonts give the bar different heights.
      const at = fallback.findIndex(
        (height, index) => height !== loaded[index],
      );
      expect(
        at,
        "a width whose height the font changes",
      ).toBeGreaterThanOrEqual(0);
      const query = `?font=16&width=${String(from + at)}`;
      const before = { query, fallback: "system-ui" };
      await openBar(page, query);
      const inOwnFont = await loadedBar(page);
      const letFontInAgain = await openBeforeFont(page, before);
      const fallbackTrack = await boxOf(track(page));
      expect(await heightOf(page)).not.toBe(inOwnFont.height);
      await letFontInAgain();
      const point = {
        x: fallbackTrack.x + fallbackTrack.width * 0.6,
        y: fallbackTrack.y + fallbackTrack.height / 2,
      };

      await expectHeldThroughFont(page, before, point, inOwnFont);
    });
  }
});

test.describe("a much narrower font that arrives while the track is held", () => {
  test.use({ viewport: { width: 1000, height: 600 } });

  /** The bar as it is pressed, and once the narrower font is in. */
  async function narrowWhileHeld(page: Page, width: number) {
    await openBar(page, `?width=${String(width)}&family=mono&adjust=140`);
    const point = await pointOn(page, 16);
    await page.mouse.move(point.x, point.y);
    await page.mouse.down();
    await expect(asked(page)).toHaveText("message 16");
    const marksAtPress = await markPlaces(page);
    const pressed = await readBar(page);
    const textAtPress = await textWidth(page);

    await drawIn(page, '"Figtree Variable"');
    await frames(page);

    expect(await textWidth(page)).toBeLessThan(textAtPress);
    expect(await markPlaces(page)).toEqual(marksAtPress);
    await page.mouse.move(point.x, point.y + 1);
    await expect(asked(page)).toHaveText("message 16");
    const drawn = await readBar(page);
    expect(barFaults(drawn)).toEqual([]);
    return { pressed, drawn };
  }

  test("leaves a bar of one row as it was", async ({ page }) => {
    const { pressed, drawn } = await narrowWhileHeld(page, 800);

    expect(drawn.boxes).toEqual(pressed.boxes);
    await page.mouse.up();
  });

  test("shows the end marks it has room for, and leaves the track in its row", async ({
    page,
  }) => {
    const { pressed, drawn } = await narrowWhileHeld(page, 270);

    expect(pressed.boxes.earlier).toBeNull();
    expect(drawn.boxes.earlier).not.toBeNull();
    expect(drawn.boxes.track).toEqual(pressed.boxes.track);
    expectTwoRows(drawn);
    await page.mouse.up();
  });
});

/** The full time, and what a bar with too little room for it draws. */
const TIMES = [
  {
    locale: "fr-CA",
    full: /^\d\d h \d\d min \d\d s$/,
    compact: /^\d\d:\d\d:\d\d$/,
    minutes: /^\d\d:\d\d$/,
  },
  {
    locale: "da-DK",
    full: /^\d\d\.\d\d\.\d\d$/,
    // Without words in it, it is as short as it gets.
    compact: /^\d\d\.\d\d\.\d\d$/,
    minutes: /^\d\d\.\d\d$/,
  },
];

test.describe("a narrow bar in a wide font", () => {
  test.use({ viewport: { width: 1000, height: 600 } });

  for (const { locale, full, compact, minutes } of TIMES) {
    test.describe(() => {
      test.use({ locale });

      test(`keeps its controls in one row and its time whole, in ${locale}`, async ({
        page,
      }) => {
        await openBar(page, "?family=mono&adjust=115");
        // 240px is the narrowest a person can drag a tile to.
        for (const { width, font, time, ends } of [
          { width: 240, font: 10, time: full, ends: true },
          { width: 240, font: 16, time: compact, ends: false },
          { width: 240, font: 20, time: minutes, ends: false },
          { width: 150, font: 16, time: null, ends: false },
        ]) {
          await test.step(`${String(width)}px wide with ${String(font)}px text`, async () => {
            await setTextSize(page, font);
            await resizeBar(page, width);
            await track(page).focus();
            await page.keyboard.press("End");
            await expect(asked(page)).toHaveText("live");
            const whileLive = await barBoxes(page);
            await pressOn(page, 16);

            const drawn = await readBar(page);
            expectTwoRows(drawn);
            expect(drawn.boxes).toEqual(whileLive);
            expect(drawn.boxes.earlier !== null).toBe(ends);
            expect(drawn.boxes.later !== null).toBe(ends);
            if (time === null) {
              expect(drawn).toMatchObject({ time: null, icon: "whole" });
            } else {
              expect(drawn.time).toMatch(time);
              expect(barFaults(drawn)).toEqual([]);
            }
            // A screen reader has the whole time in every form, and only that.
            const said = page.getByTestId("comm-graph-transport-cursor-time");
            await expect(said).toHaveText(full);
            const texts = (await bar(page).ariaSnapshot())
              .split("\n")
              .filter((line) => line.startsWith("- text:"));
            expect(texts).toEqual([`- text: ${await said.innerText()}`]);
          });
        }
      });
    });
  }

  test("keeps its time whole on the live button's line on both sides of the width where that gives up its words", async ({
    page,
  }) => {
    await openBar(page, "?width=400&family=mono");
    await pressOn(page, 16);

    expect(await switchFaults(page)).toEqual([]);
  });

  test("takes a press on each control at its start, where the texts have no room in full", async ({
    page,
  }) => {
    await openBar(page, "?width=240&family=mono&adjust=115");
    expect((await readBar(page)).icon).toBe("whole");

    await playAt(page, 2);
    await page.getByRole("button", { name: "Play timeline" }).click();

    await expect(
      page.getByRole("button", { name: "Pause playback" }),
    ).toBeVisible();
  });

  // A font can have a × wider than its digits: it is as wide as a Chinese
  // character in some.
  for (const { name, query, families } of [
    { name: "the app's font", query: "", families: null },
    { name: "a wide font", query: "?family=mono&adjust=105", families: null },
    {
      name: "a font whose × is wide",
      query: "?family=mono&adjust=105",
      families: '"Wide Sign", "Wide Mono"',
    },
  ]) {
    test.describe(() => {
      test.use({ locale: "fr-CA" });

      test(`never has two rows of controls, in ${name}`, async ({ page }) => {
        await openBar(page, query);
        await page.addStyleTag({
          content: `@font-face {
            font-family: "Wide Sign";
            src: local("Menlo"), local("Menlo-Regular"), local("DejaVu Sans Mono"), local("Liberation Mono"), local("Courier New");
            size-adjust: 260%;
            unicode-range: U+D7;
          }`,
        });
        // Fails where none of those fonts is there.
        await page.evaluate(async () => {
          await document.fonts.load('1rem "Wide Sign"', "×");
        });
        if (families !== null) await drawIn(page, families);
        await pressOn(page, 16);

        expect(await splitWidths(page, { from: 100, to: 600 })).toEqual([]);
      });
    });
  }

  test("keeps play, the live button and the track where nothing else has room", async ({
    page,
  }) => {
    await openBar(page, "?width=110&family=mono&adjust=115");

    const drawn = await readBar(page);

    expectTwoRows(drawn);
    expect(drawn.icon).toBe("whole");
    expect(drawn.boxes).toMatchObject({
      speed: null,
      earlier: null,
      later: null,
      clock: null,
    });
  });
});

test.describe("a bar whose controls would leave the track under 6rem beside them", () => {
  test.use({ locale: "fr-CA", viewport: { width: 1000, height: 600 } });

  // At 105% of the font's size, a 400px bar has room for the texts in full only
  // with the smaller gaps between the controls.
  for (const { adjust, sizes } of [
    { adjust: 105, sizes: [{ width: 400, font: 16 }] },
    {
      adjust: 100,
      sizes: [
        { width: 410, font: 16 },
        { width: 430, font: 16 },
        { width: 410, font: 20 },
        { width: 500, font: 20 },
      ],
    },
  ]) {
    test(`gives it a row across the whole of the bar, in a wide font at ${String(adjust)}%`, async ({
      page,
    }) => {
      await openBar(page, `?family=mono&adjust=${String(adjust)}`);
      for (const { width, font } of sizes) {
        await test.step(`${String(width)}px wide with ${String(font)}px text`, async () => {
          await setTextSize(page, font);
          await resizeBar(page, width);
          await expect(earlier(page)).toBeVisible();
          await expect(later(page)).toBeVisible();
          expectTwoRows(await readBar(page));

          for (const id of [16, 12]) await pressOn(page, id);

          expect(barFaults(await readBar(page))).toEqual([]);
        });
      }
    });
  }

  for (const { locale, family } of [
    { locale: "en-US", family: "" },
    { locale: "fr-CA", family: "?family=mono" },
  ]) {
    test.describe(() => {
      test.use({ locale });

      test(`has one row from the width that leaves the track 6rem, in ${locale}`, async ({
        page,
      }) => {
        await openBar(page, family);
        const { inside } = await readBar(page);
        const outer = (await boxOf(bar(page))).width;
        const beside = inside.width - (await boxOf(track(page))).width;
        const from = beside + 6 * 16 + outer - inside.width;

        await resizeBar(page, from + 0.25);
        expect(await hasOwnRow(page)).toBe(false);
        const least = (await boxOf(track(page))).width;
        expect(least).toBeGreaterThanOrEqual(6 * 16);
        expect(least).toBeLessThan(6 * 16 + 0.5);

        await resizeBar(page, from - 0.25);
        expectTwoRows(await readBar(page));
      });
    });
  }

  test("keeps its rows under a held pointer, while the pages land that make both end marks go", async ({
    page,
  }) => {
    await openBar(page, "?width=420");
    const before = await readBar(page);
    expectTwoRows(before);
    const point = await pointOn(page, 16);
    await page.mouse.move(point.x, point.y);
    await page.mouse.down();
    await expect(asked(page)).toHaveText("message 16");

    await feed(page, "Older page lands");
    await feed(page, "Newer page lands");
    await frames(page);

    expect(await barBoxes(page)).toEqual(before.boxes);
    await page.mouse.move(point.x, point.y + 1);
    await expect(asked(page)).toHaveText("message 16");

    await page.mouse.up();
    await expect(marks(page)).toHaveCount(30);
    // The rows of a width are the same without the marks.
    const after = await readBar(page);
    expect(after.boxes).toEqual({
      ...before.boxes,
      earlier: null,
      later: null,
    });
    expectTwoRows(after);
  });
});

test.describe("a bar whose live button has room for its words only without the later mark", () => {
  test.use({ locale: "fr-CA", viewport: { width: 1000, height: 600 } });

  test("shows them while the mark is gone", async ({ page }) => {
    await openBar(page, "?width=320");
    const words = async () => (await readBar(page)).words;
    await expect(later(page)).toBeVisible();
    expect(await words()).toBe("none");

    await feed(page, "Newer page lands");
    await expect(later(page)).toHaveCount(0);
    await expect.poll(words).toBe("whole");

    await feed(page, "Newest rows go");
    await expect(later(page)).toBeVisible();
    await expect.poll(words).toBe("none");
  });
});

test.describe("a resize while the track is held", () => {
  test.use({ locale: "fr-CA", viewport: { width: 1000, height: 600 } });

  // One row, two of them with the end marks and without, and one again. With what
  // reaches the bar at each: the older messages, then no longer the newest.
  const STEPS = [
    { width: 600, lands: null },
    { width: 420, lands: "Older page lands" },
    { width: 240, lands: "Newest rows go" },
    { width: 800, lands: "Next message arrives" },
  ];

  /** The bar over the messages from 11 to the newest. */
  async function openAtNewest(page: Page): Promise<void> {
    await openBar(page, "");
    await feed(page, "Newer page lands");
    await expect(marks(page)).toHaveCount(20);
  }

  test("lays the bar out anew, and asks for the message at the pointer's place in it", async ({
    page,
  }) => {
    await openAtNewest(page);
    const boxes = [];
    for (const { width } of STEPS) {
      await resizeBar(page, width);
      boxes.push(await boxOf(track(page)));
    }
    // An x that is on the track at every width.
    const x =
      (Math.max(...boxes.map((box) => box.x)) +
        Math.min(...boxes.map((box) => box.x + box.width))) /
      2;
    // What the bar shows, and asks for at x, at each width without a drag.
    const shown = [];
    for (const { width, lands } of STEPS) {
      await resizeBar(page, width);
      const at = await boxOf(track(page));
      expect(await hasOwnRow(page)).toBe(width < 500);
      await page.mouse.click(x, at.y + at.height / 2);
      await expect(asked(page)).not.toHaveText("live");
      shown.push({
        width,
        lands,
        asked: await asked(page).innerText(),
        boxes: await barBoxes(page),
        marks: await markPlaces(page),
      });
    }
    expect(new Set(shown.map((at) => at.asked)).size).toBeGreaterThan(1);

    expect(shown.map((at) => at.boxes.earlier !== null)).toEqual([
      true,
      true,
      false,
      true,
    ]);

    await openAtNewest(page);
    const start = await boxOf(track(page));
    const y = start.y + start.height / 2;
    await page.mouse.move(x, y);
    await page.mouse.down();
    await expect(asked(page)).toHaveText(shown[STEPS.length - 1].asked);

    for (const [index, at] of shown.entries()) {
      if (at.lands !== null) await feed(page, at.lands);
      await resizeBar(page, at.width);
      expect(await barBoxes(page)).toEqual(at.boxes);
      expect(await markPlaces(page)).toEqual(at.marks);
      // The pointer is captured, so it asks from above or below the track too.
      await page.mouse.move(x, y + (index % 2 === 0 ? 1 : 0));
      await expect(asked(page)).toHaveText(at.asked);
    }

    await page.mouse.up();
    // Messages 1 to 26 of 30.
    await expect(marks(page)).toHaveCount(26);
    await expect(earlier(page)).toHaveCount(0);
    await expect(later(page)).toBeVisible();
  });
});

test.describe("a text size set in another window while the track is held", () => {
  test.use({ viewport: { width: 1000, height: 600 } });

  for (const { locale, width, family, from, to } of [
    { locale: "en-US", width: 800, family: "", from: 16, to: 20 },
    { locale: "en-US", width: 300, family: "", from: 20, to: 16 },
    // With 20px text the track has a row of its own, and with 16px text what the
    // controls beside it leave.
    { locale: "fr-CA", width: 500, family: "&family=mono", from: 16, to: 20 },
  ]) {
    test.describe(() => {
      test.use({ locale });

      test(`lays a ${String(width)}px bar out as ${String(to)}px text does without a drag, from ${String(from)}px in ${locale}`, async ({
        page,
      }) => {
        const query = (font: number) =>
          `?width=${String(width)}&font=${String(font)}${family}`;
        await openBar(page, query(from));
        const before = await trackLayout(page);
        await openBar(page, query(to));
        const after = await trackLayout(page);
        expect(after.track.width).toBeGreaterThanOrEqual(6 * to);
        const x = xBetween(before, after);
        await page.mouse.click(x, (await centreOf(track(page))).y);
        await expect(asked(page)).not.toHaveText("live");
        const askedAfter = await asked(page).innerText();
        const boxesAfter = await barBoxes(page);

        const otherWindow = await openOtherWindow(page, query(from));
        await openBar(page, query(from));
        expect(await trackLayout(page)).toEqual(before);
        const { y } = await centreOf(track(page));
        await page.mouse.move(x, y);
        await page.mouse.down();
        await expect(asked(page)).not.toHaveText("live");
        const pressed = await asked(page).innerText();
        expect(pressed).not.toBe(askedAfter);
        await feed(page, "Next message arrives");
        await feed(otherWindow, `Use a ${String(to)}px font`);

        await expect(page.locator("html")).toHaveCSS(
          "font-size",
          `${String(to)}px`,
        );
        await expect.poll(() => barBoxes(page)).toEqual(boxesAfter);
        expect(barFaults(await readBar(page))).toEqual([]);
        // Still the marks of the messages it was pressed on.
        expect(await markPlaces(page)).toEqual(after.marks);
        await expect(asked(page)).toHaveText(pressed);
        await page.mouse.move(x, y + 1);
        await expect(asked(page)).toHaveText(askedAfter);

        await page.mouse.up();
        await expect(marks(page)).toHaveCount(11);
      });
    });
  }
});

test.describe("a mark's label over the controls", () => {
  test.use({ locale: "fr-CA", viewport: { width: 1000, height: 600 } });

  const label = (page: Page) => page.getByRole("tooltip");

  const playButton = (page: Page) =>
    page.getByTestId("comm-graph-transport-play");
  /** The last control before the bar. */
  const outside = (page: Page) =>
    page.getByRole("button", { name: "Use a 20px font" });

  /** The pointer on a mark below the speed button, with the focus on Play. */
  async function hoverBelowSpeed(page: Page): Promise<void> {
    await page.clock.install({ time: new Date("2026-01-01T00:00:00Z") });
    await openBar(page, "?width=398&family=mono");
    await page.clock.pauseAt(new Date("2026-01-01T00:01:00Z"));
    // Pressed twice: it does not play on.
    await playButton(page).click();
    await playButton(page).click();
    await expect(playButton(page)).toBeFocused();
    const point = await pointOn(page, 12);
    const speed = await boxOf(speedButton(page));
    expect(point.x).toBeGreaterThan(speed.x);
    expect(point.x).toBeLessThan(speed.x + speed.width);
    await page.mouse.move(point.x, point.y);
  }

  for (const { key, from } of [
    { key: "Tab", from: outside },
    { key: "Shift", from: playButton },
  ]) {
    test(`closes as ${key} shows the focus on the play button`, async ({
      page,
    }) => {
      await hoverBelowSpeed(page);
      await from(page).focus();
      await page.clock.runFor(1_000);
      await expect(label(page)).toBeVisible();

      await page.keyboard.press(key);

      const button = playButton(page);
      await expect(button).toBeFocused();
      expect(await button.evaluate((e) => e.matches(":focus-visible"))).toBe(
        true,
      );
      await expect(label(page)).toHaveCount(0);
      // Nor does the pointer open it again, until the focus is elsewhere.
      const point = await pointOn(page, 12);
      await page.mouse.move(point.x, point.y + 1);
      await page.clock.runFor(1_000);
      await expect(label(page)).toHaveCount(0);

      await track(page).focus();
      await page.mouse.move(point.x, point.y);
      await page.clock.runFor(1_000);
      await expect(label(page)).toBeVisible();
    });
  }

  test("does not open once a button shows its focus", async ({ page }) => {
    await hoverBelowSpeed(page);
    await page.clock.runFor(100);

    await page.keyboard.press("Tab");
    await expect(speedButton(page)).toBeFocused();
    await page.clock.runFor(1_000);

    await expect(label(page)).toHaveCount(0);
  });
});

/** The id Chrome gives the mouse as a pointer. */
const MOUSE_POINTER = 1;

/**
 * Draws the interface in `family` and moves the held mouse to `x`, both in the
 * turn in which the page next changes its text size, after the bar has answered
 * that. Has the places of the marks in that turn, before the two and after.
 */
async function fontAndMoveAtNextTextSize(
  page: Page,
  family: string,
  x: number,
) {
  // Observers are called in the order they were made in, and the bar makes its
  // own at the press.
  expect(
    await track(page).evaluate(
      (element, id) => element.hasPointerCapture(id),
      MOUSE_POINTER,
    ),
  ).toBe(true);
  return track(page).evaluateHandle(
    (element, { font, clientX, pointerId }) => {
      const root = document.documentElement;
      const size = root.style.fontSize;
      const places = () =>
        [
          ...element.querySelectorAll(
            '[data-testid^="comm-graph-transport-marker-host-a:"]',
          ),
        ].map((mark) => ({
          id: mark.getAttribute("data-testid"),
          left: mark.getBoundingClientRect().left,
        }));
      const marks = new Promise<{
        readonly before: MarkPlace[];
        readonly after: MarkPlace[];
      }>((done) => {
        const observer = new MutationObserver(() => {
          if (root.style.fontSize === size) return;
          observer.disconnect();
          const before = places();
          root.style.setProperty("--traycer-font-ui", font);
          element.dispatchEvent(
            new PointerEvent("pointermove", {
              bubbles: true,
              pointerId,
              clientX,
            }),
          );
          done({ before, after: places() });
        });
        observer.observe(root, {
          attributes: true,
          attributeFilter: ["style"],
        });
      });
      return { marks };
    },
    { font: `${family}, sans-serif`, clientX: x, pointerId: MOUSE_POINTER },
  );
}

test.describe("a font that arrives after a text size set in another window", () => {
  test.use({ viewport: { width: 1000, height: 600 } });

  const FALLBACK = "system-ui";
  const useTextSize = async (page: Page, otherWindow: Page, size: number) => {
    await feed(otherWindow, `Use a ${String(size)}px font`);
    await expect(page.locator("html")).toHaveCSS(
      "font-size",
      `${String(size)}px`,
    );
    await frames(page);
  };

  test("leaves the held track as the new size laid it out", async ({
    page,
  }) => {
    await openBar(page, "?font=16");
    const loaded = await loadedBar(page);
    const otherWindow = await openOtherWindow(page, "?font=20");
    const letFontIn = await openBeforeFont(page, {
      query: "?font=20",
      fallback: FALLBACK,
    });
    const start = await centreOf(track(page));
    await page.mouse.move(start.x, start.y);
    await page.mouse.down();
    await useTextSize(page, otherWindow, 16);
    const point = await pointOn(page, 14);
    await page.mouse.move(point.x, point.y);
    await expect(asked(page)).toHaveText("message 14");
    const marksBefore = await markPlaces(page);
    const boxesBefore = await barBoxes(page);
    const textBefore = await textWidth(page);

    await letFontIn();

    expect(await textWidth(page)).not.toBe(textBefore);
    expect(await markPlaces(page)).toEqual(marksBefore);
    expect(await barBoxes(page)).toEqual(boxesBefore);
    expect(barFaults(await readBar(page))).toEqual([]);
    await page.mouse.move(point.x, point.y + 1);
    await expect(asked(page)).toHaveText("message 14");

    await page.mouse.up();
    await expect.poll(() => loadedBar(page)).toEqual(loaded);
  });

  test("is measured with, when the size goes back to the first", async ({
    page,
  }) => {
    await openBar(page, "?font=16");
    const loaded = await trackLayout(page);
    const otherWindow = await openOtherWindow(page, "?font=16");
    const letFontIn = await openBeforeFont(page, {
      query: "?font=16",
      fallback: FALLBACK,
    });
    const x = xBetween(await trackLayout(page), loaded);
    const { y } = await centreOf(track(page));
    await page.mouse.move(x, y);
    await page.mouse.down();
    await expect(asked(page)).not.toHaveText("live");
    const pressed = await asked(page).innerText();

    await useTextSize(page, otherWindow, 20);
    await letFontIn();
    await useTextSize(page, otherWindow, 16);

    expect(await trackLayout(page)).toEqual(loaded);
    expect(barFaults(await readBar(page))).toEqual([]);
    await page.mouse.move(x, y + 1);
    await expect(asked(page)).not.toHaveText(pressed);
    await page.mouse.up();
  });

  test("does not change what a move asks for in the very turn of the new size", async ({
    page,
  }) => {
    await openBar(page, "?font=16");
    const loaded = await trackLayout(page);
    await drawIn(page, FALLBACK);
    const inFallback = await trackLayout(page);
    const x = xBetween(loaded, inFallback);
    const { y } = await centreOf(track(page));
    await page.mouse.click(x, y);
    await expect(asked(page)).not.toHaveText("live");
    const askedInFallback = await asked(page).innerText();
    await openBar(page, "?font=16");
    await page.mouse.click(x, y);
    await expect(asked(page)).not.toHaveText("live");
    const askedLoaded = await asked(page).innerText();
    expect(askedLoaded).not.toBe(askedInFallback);

    const otherWindow = await openOtherWindow(page, "?font=20");
    await openBar(page, "?font=20");
    const start = await pointOn(page, 12);
    await page.mouse.move(start.x, start.y);
    await page.mouse.down();
    await expect(asked(page)).toHaveText("message 12");
    expect([askedLoaded, askedInFallback]).not.toContain("message 12");
    const turn = await fontAndMoveAtNextTextSize(page, FALLBACK, x);

    await feed(otherWindow, "Use a 16px font");

    const { before, after } = await turn.evaluate(({ marks }) => marks);
    expect(await asked(page).innerText()).toBe(askedLoaded);
    expect(before).toEqual(loaded.marks);
    expect(after).toEqual(loaded.marks);
    await page.mouse.up();
  });
});

/** Touches as a touch screen sends them, and what the track hears of them. */
async function fingerOnTrack(page: Page) {
  const seen = await track(page).evaluateHandle((element) => {
    const types: string[] = [];
    for (const type of [
      "pointerdown",
      "pointermove",
      "pointerup",
      "pointercancel",
      "lostpointercapture",
    ]) {
      element.addEventListener(type, (event) => {
        if (event instanceof PointerEvent && event.pointerType === "touch")
          types.push(type);
      });
    }
    return types;
  });
  const devtools = await page.context().newCDPSession(page);
  return {
    events: () => seen.jsonValue(),
    send: async (
      type: "touchStart" | "touchMove" | "touchEnd" | "touchCancel",
      touchPoints: Point[],
    ) => {
      await devtools.send("Input.dispatchTouchEvent", { type, touchPoints });
    },
  };
}

test.describe("a finger alone on the track", () => {
  test.use({ hasTouch: true, viewport: { width: 1000, height: 600 } });

  test("drags along it to the message under it", async ({ page }) => {
    await openBar(page, "?width=300");
    const finger = await fingerOnTrack(page);

    await finger.send("touchStart", [await pointOn(page, 13)]);
    await expect(asked(page)).toHaveText("message 13");
    for (const id of [16, 19, 12]) {
      await finger.send("touchMove", [await pointOn(page, id)]);
      await expect(asked(page)).toHaveText(`message ${String(id)}`);
    }
    await finger.send("touchEnd", []);

    await expect
      .poll(async () => (await finger.events()).slice(-2))
      .toEqual(["pointerup", "lostpointercapture"]);
    expect(await finger.events()).not.toContain("pointercancel");
    await expect(asked(page)).toHaveText("message 12");
  });
});

test.describe("a finger on the track while the mouse holds it", () => {
  test.use({ hasTouch: true, viewport: { width: 1000, height: 600 } });

  test("leaves the drag to the mouse", async ({ page }) => {
    const letFontIn = await openBeforeFont(page, {
      query: "",
      fallback: "system-ui",
    });
    const box = await boxOf(track(page));
    const y = box.y + box.height / 2;
    const x = (fraction: number) => box.x + box.width * fraction;
    // Message 16 of 11 to 20, and 17 of the 11 to 22 held in the end.
    await page.mouse.move(x(0.57), y);
    await page.mouse.down();
    await expect(asked(page)).toHaveText("message 16");
    const marksAtPress = await markPlaces(page);
    const boxesAtPress = await barBoxes(page);
    const textAtPress = await textWidth(page);
    const expectHeld = async () => {
      await expect(asked(page)).toHaveText("message 16");
      expect(await markPlaces(page)).toEqual(marksAtPress);
      expect(await barBoxes(page)).toEqual(boxesAtPress);
    };
    await feed(page, "Next message arrives");
    await feed(page, "Next message arrives");

    const finger = await fingerOnTrack(page);

    for (const { touch, touches, events } of [
      {
        touch: "a tap",
        touches: [
          { type: "touchStart", at: [0.2] },
          { type: "touchEnd", at: [] },
        ],
        events: ["pointerdown", "pointerup", "lostpointercapture"],
      },
      {
        touch: "a touch that moves and is taken away",
        touches: [
          { type: "touchStart", at: [0.2] },
          { type: "touchMove", at: [0.3] },
          { type: "touchCancel", at: [] },
        ],
        events: [
          "pointerdown",
          "pointermove",
          "pointercancel",
          "lostpointercapture",
        ],
      },
    ] as const) {
      await test.step(touch, async () => {
        const before = (await finger.events()).length;
        for (const { type, at } of touches) {
          await finger.send(
            type,
            at.map((fraction) => ({ x: x(fraction), y })),
          );
        }
        await expect
          .poll(async () => (await finger.events()).slice(before))
          .toEqual(events);
        await frames(page);
        await expectHeld();
      });
    }
    await letFontIn();
    expect(await textWidth(page)).not.toBe(textAtPress);
    await expectHeld();
    await page.mouse.move(x(0.57), y + 1);
    await expectHeld();
    await page.mouse.move(x(0.35), y);
    await expect(asked(page)).toHaveText("message 14");

    await page.mouse.up();
    await expect(marks(page)).toHaveCount(12);
  });
});
