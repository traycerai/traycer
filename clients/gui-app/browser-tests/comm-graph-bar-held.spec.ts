import { expect, test, type Page } from "@playwright/test";
import { barFaults, readBarTexts } from "./support/comm-graph-bar.ts";
import {
  boxOf,
  centreOf,
  fixture,
  type Box,
  type Point,
} from "./support/fixtures.ts";

/** One playback step at the speed the bar starts at. */
const STEP_MS = 700;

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

/** Whether the track lies below all of the controls. */
async function hasOwnRow(page: Page): Promise<boolean> {
  const slider = await boxOf(track(page));
  const buttons = await bar(page).locator("button:visible").all();
  const bottoms = await Promise.all(
    buttons.map(async (button) => {
      const box = await boxOf(button);
      return box.y + box.height;
    }),
  );
  return slider.y >= Math.max(...bottoms);
}

/** What the bar has inside its padding. */
async function insideOf(page: Page): Promise<Omit<Box, "y" | "height">> {
  return bar(page).evaluate((element) => {
    const { left, width } = element.getBoundingClientRect();
    const style = getComputedStyle(element);
    const start = Number.parseFloat(style.paddingLeft);
    const end = Number.parseFloat(style.paddingRight);
    return { x: left + start, width: width - start - end };
  });
}

/**
 * The controls in one row from one side of the bar to the other, with nothing
 * between them but what is left over, before the later mark, and the track in a
 * row across the whole of the bar.
 */
async function expectTwoRows(page: Page): Promise<void> {
  const inside = await insideOf(page);
  const slider = await boxOf(track(page));
  expect(slider.x).toBeCloseTo(inside.x, 1);
  expect(slider.width).toBeCloseTo(inside.width, 1);
  expect(await hasOwnRow(page)).toBe(true);
  const controls = await Promise.all(
    [
      "play",
      "speed",
      "earlier",
      "later",
      "cursor-time-reserve",
      "follow-live",
    ].map((part) => boxOf(page.getByTestId(`comm-graph-transport-${part}`))),
  );
  const middles = controls.map((box) => box.y + box.height / 2);
  for (const middle of middles) {
    expect(Math.abs(middle - middles[0])).toBeLessThanOrEqual(1);
  }
  const [play, speed, first, last, time, live] = controls;
  const between = (one: Box, next: Box) => next.x - one.x - one.width;
  expect(play.x).toBeCloseTo(inside.x, 1);
  expect(live.x + live.width).toBeCloseTo(inside.x + inside.width, 1);
  expect(between(first, last)).toBeGreaterThan(0);
  for (const gap of [
    between(play, speed),
    between(speed, first),
    between(last, time),
    between(time, live),
  ]) {
    expect(gap).toBeGreaterThanOrEqual(-0.1);
    expect(gap).toBeLessThanOrEqual(play.width / 3 + 0.1);
  }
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

  for (const end of [
    {
      name: "Earlier messages",
      mark: earlier,
      asks: "first",
      lands: "Older page lands",
    },
    {
      name: "Later messages",
      mark: later,
      asks: "live",
      lands: "Newer page lands",
    },
  ]) {
    test(`the ${end.name} mark asks for ${end.asks} and leaves focus on the slider`, async ({
      page,
    }) => {
      await openBar(page, "");
      // A place of its own, so that asking for live is a change.
      await pressOn(page, 15);
      await expect(earlier(page)).toBeVisible();
      await expect(later(page)).toBeVisible();

      await page.getByRole("button", { name: end.name }).focus();
      await page.keyboard.press("Enter");
      await expect(asked(page)).toHaveText(end.asks);
      // The older page lands once, the newer one once: each reaches its end.
      await feed(page, end.lands);

      await expect(end.mark(page)).toHaveCount(0);
      await expect(track(page)).toBeFocused();
    });
  }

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
  });

  for (const end of [
    { name: "Earlier messages", mark: earlier },
    { name: "Later messages", mark: later },
  ]) {
    test(`a focused ${end.name} mark that hides hands its focus to the slider`, async ({
      page,
    }) => {
      await openBar(page, "");
      await end.mark(page).focus();
      await expect(end.mark(page)).toBeFocused();

      await resizeBar(page, 240);

      await expect(end.mark(page)).toBeHidden();
      await expect(track(page)).toBeFocused();
    });
  }

  const speedButton = (page: Page) =>
    page.getByTestId("comm-graph-transport-speed");
  for (const move of [
    {
      to: "the speed button",
      leave: (page: Page) => speedButton(page).focus(),
      holder: speedButton,
    },
    {
      to: "the page",
      leave: (page: Page) => earlier(page).blur(),
      holder: (page: Page) => page.locator("body"),
    },
  ]) {
    test(`a bar that narrows leaves the focus a person moved from an end mark to ${move.to}`, async ({
      page,
    }) => {
      await openBar(page, "");
      await earlier(page).focus();
      await move.leave(page);

      await resizeBar(page, 240);

      await expect(earlier(page)).toBeHidden();
      await expect(move.holder(page)).toBeFocused();
    });
  }

  test("a mouse drag keeps the bar it began on while pages come and go", async ({
    page,
  }) => {
    await openBar(page, "");
    const before = await markPlaces(page);
    const start = await pointOn(page, 16);
    await page.mouse.move(start.x, start.y);
    await page.mouse.down();
    await expect(asked(page)).toHaveText("message 16");
    const next = await pointOn(page, 14);

    await feed(page, "Older page lands");
    await feed(page, "Newest rows go");

    expect(await markPlaces(page)).toEqual(before);
    await page.mouse.move(next.x, next.y);
    await expect(asked(page)).toHaveText("message 14");

    await page.mouse.up();

    await expect(marks(page)).toHaveCount(15);
    await expect(mark(page, 1)).toBeAttached();
    await expect(mark(page, 16)).toHaveCount(0);
  });

  test("an older page moves the playhead with its message", async ({
    page,
  }) => {
    await openBar(page, "");
    await pressOn(page, 15);
    const playhead = page.getByTestId("comm-graph-transport-playhead");
    const offset = async () =>
      (await centreOf(playhead)).x - (await centreOf(mark(page, 15))).x;
    const before = (await centreOf(playhead)).x;
    expect(Math.abs(await offset())).toBeLessThanOrEqual(1);

    await feed(page, "Older page lands");
    await expect(marks(page)).toHaveCount(20);

    expect((await centreOf(playhead)).x - before).toBeGreaterThan(20);
    expect(Math.abs(await offset())).toBeLessThanOrEqual(1);
    await expect(asked(page)).toHaveText("message 15");
  });

  test("play waits at the last held message and goes on when the next arrives", async ({
    page,
  }) => {
    await page.clock.install({ time: new Date("2026-01-01T00:00:00Z") });
    await openBar(page, "");
    await page.clock.pauseAt(new Date("2026-01-01T00:01:00Z"));
    await pressOn(page, 18);
    await page.getByRole("button", { name: "Play timeline" }).click();
    const pause = page.getByRole("button", { name: "Pause playback" });
    await expect(pause).toBeVisible();
    for (const id of [19, 20]) {
      await page.clock.runFor(STEP_MS);
      await expect(asked(page)).toHaveText(`message ${String(id)}`);
    }

    for (let step = 0; step < 5; step += 1) await page.clock.runFor(STEP_MS);
    await expect(asked(page)).toHaveText("message 20");
    await expect(pause).toBeVisible();

    await feed(page, "Next message arrives");
    await expect(mark(page, 21)).toBeAttached();
    await page.clock.runFor(STEP_MS);

    await expect(asked(page)).toHaveText("message 21");
  });

  // Both limits go by the bar's content width, 16px under its own: the marks
  // hide under 18rem, a bar of 304px, and the track always takes a row of its
  // own under 24rem, a bar of 400px. A little above that it has 6rem beside the
  // controls, in English and the app's font.
  for (const { width, marked, ownRow } of [
    { width: 303, marked: false, ownRow: true },
    { width: 305, marked: true, ownRow: true },
    { width: 399, marked: true, ownRow: true },
    { width: 410, marked: true, ownRow: false },
  ]) {
    test(`a bar ${String(width)}px wide ${marked ? "shows" : "hides"} both end marks, with the track ${ownRow ? "below" : "beside"} the controls`, async ({
      page,
    }) => {
      await openBar(page, `?width=${String(width)}`);
      await expect(earlier(page)).toBeVisible({ visible: marked });
      await expect(later(page)).toBeVisible({ visible: marked });
      expect(await hasOwnRow(page)).toBe(ownRow);
      if (marked && ownRow) await expectTwoRows(page);

      await track(page).focus();
      await page.keyboard.press("Home");

      await expect(asked(page)).toHaveText("first");
      await expectFollowLiveInside(page);
    });
  }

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

  for (const { text, query } of [
    { text: "the default", query: "?width=240" },
    { text: "a 20px", query: "?width=240&font=20" },
  ]) {
    test(`a 240px bar with ${text} font drags along its track and keeps its height`, async ({
      page,
    }) => {
      await openBar(page, query);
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
      await playAt(page, 1);
      expect(await heightOf(page)).toBe(height);
    });
  }

  const liveButton = (page: Page) =>
    page.getByTestId("comm-graph-transport-follow-live");
  const liveIcon = (page: Page) => liveButton(page).locator("svg.lucide-radio");
  const liveLabel = (page: Page) =>
    page.getByTestId("comm-graph-transport-live-label");

  test("a 240px bar with a 20px font keeps its controls in one row, with the live button an icon named on hover", async ({
    page,
  }) => {
    await openBar(page, "?width=240&font=20");
    await expect(liveIcon(page)).toBeVisible();
    // Kept for its name alone.
    expect((await boxOf(liveLabel(page))).width).toBeLessThanOrEqual(1);
    const slider = await boxOf(track(page));
    const controls = await bar(page).locator("button:visible").all();
    const centres = await Promise.all(
      controls.map(async (control) => (await centreOf(control)).y),
    );
    expect(centres.length).toBe(3);
    for (const centre of centres) {
      expect(centre).toBeLessThan(slider.y);
      expect(Math.abs(centre - centres[0])).toBeLessThanOrEqual(1);
    }

    await expect(liveButton(page)).toHaveAccessibleName(/ Live$/);
    await liveButton(page).hover();
    await expect(page.getByRole("tooltip")).toHaveText("Live");

    await pressOn(page, 15);
    await expect(liveButton(page)).toHaveAccessibleName(/ Follow live$/);
    await expect(page.getByRole("tooltip")).toHaveCount(0);
    await liveButton(page).hover();
    await expect(page.getByRole("tooltip")).toHaveText("Follow live");
  });

  test("two presses of Enter on the live button go live and back, and each state has its hover text", async ({
    page,
  }) => {
    await openBar(page, "?width=240&font=20");
    await pressOn(page, 15);
    const button = liveButton(page);
    const tooltip = page.getByRole("tooltip");
    for (let press = 0; press < 10; press += 1) {
      if (await button.evaluate((e) => e === document.activeElement)) break;
      await page.keyboard.press("Tab");
    }
    await expect(button).toBeFocused();
    await expect(tooltip).toHaveText("Follow live");
    const element = await button.elementHandle();
    const isStillFocused = () =>
      page.evaluate((held) => held === document.activeElement, element);

    await page.keyboard.press("Enter");
    await expect(asked(page)).toHaveText("live");
    expect(await isStillFocused()).toBe(true);
    await page.keyboard.press("Enter");
    await expect(asked(page)).toHaveText("message 15");
    expect(await isStillFocused()).toBe(true);

    // A press closes the hover text, and focus shows it again.
    for (const { said, then } of [
      { said: "Follow live", then: "live" },
      { said: "Back to replay position", then: "message 15" },
    ]) {
      await page.keyboard.press("Shift+Tab");
      await expect(tooltip).toHaveCount(0);
      await page.keyboard.press("Tab");
      await expect(tooltip).toHaveText(said);
      await page.keyboard.press("Enter");
      await expect(asked(page)).toHaveText(then);
    }
  });

  // 14rem of content, the narrowest that has room for the label.
  test("a 240px bar with the default font shows the live button's label, with no hover text", async ({
    page,
  }) => {
    await page.clock.install({ time: new Date("2026-01-01T00:00:00Z") });
    await openBar(page, "?width=240");
    await expect(liveIcon(page)).toBeHidden();
    expect((await boxOf(liveLabel(page))).width).toBeGreaterThan(1);

    await liveButton(page).hover();
    // Past the delay a tooltip opens after.
    await page.clock.runFor(2_000);

    await expect(page.getByRole("tooltip")).toHaveCount(0);
  });

  test("the narrowest bar holds Follow live and still moves by key", async ({
    page,
  }) => {
    await page.goto(`${fixture("comm-graph-bar-held")}?width=240`);
    await expect(track(page)).toBeAttached();
    // Nothing newer to fetch, so a step back from live has somewhere to go.
    await feed(page, "Newer page lands");
    await expect(marks(page)).toHaveCount(20);
    await track(page).focus();

    await page.keyboard.press("ArrowLeft");
    await expect(asked(page)).toHaveText("message 30");
    await page.keyboard.press("ArrowLeft");
    await expect(asked(page)).toHaveText("message 29");
    await expectFollowLiveInside(page);
    await page.keyboard.press("ArrowRight");
    await expect(asked(page)).toHaveText("message 30");
    await page.keyboard.press("Home");
    await expect(asked(page)).toHaveText("first");
    await expectFollowLiveInside(page);
    await page.keyboard.press("End");
    await expect(asked(page)).toHaveText("live");
  });

  test("End and then a step back before the newer page lands go to the newest message", async ({
    page,
  }) => {
    await openBar(page, "");
    await pressOn(page, 15);
    await track(page).focus();

    await page.keyboard.press("End");
    await expect(asked(page)).toHaveText("live");
    await page.keyboard.press("ArrowLeft");
    await expect(asked(page)).toHaveText("live");
    await feed(page, "Newer page lands");

    await expect(asked(page)).toHaveText("message 30");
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

/** The boxes of the track, and of the controls and the time beside it. */
async function boxesBesideTrack(page: Page) {
  return Promise.all(
    ["track", "speed", "follow-live", "cursor-time"].map((part) =>
      boxOf(page.getByTestId(`comm-graph-transport-${part}`)),
    ),
  );
}

/**
 * A press at `point` in the fallback font, the interface's let in with the
 * button down: the track, its marks and the controls beside it stay, their
 * texts are whole, and what was asked stays too.
 */
async function expectHeldThroughFont(
  page: Page,
  before: BeforeFont,
  point: { readonly x: number; readonly y: number },
  loaded: Box,
): Promise<void> {
  const letFontIn = await openBeforeFont(page, before);
  // The longest speed there is.
  await playAt(page, 0.5);
  await page.mouse.move(point.x, point.y);
  await page.mouse.down();
  await expect(asked(page)).not.toHaveText("live");
  const pressed = await asked(page).innerText();
  const marksAtPress = await markPlaces(page);
  const boxesAtPress = await boxesBesideTrack(page);
  const textAtPress = await textWidth(page);

  await letFontIn();

  expect(await textWidth(page)).not.toBe(textAtPress);
  expect(await markPlaces(page)).toEqual(marksAtPress);
  expect(await boxesBesideTrack(page)).toEqual(boxesAtPress);
  expect(barFaults(await readBarTexts(page))).toEqual([]);
  await page.mouse.move(point.x, point.y + 1);
  await expect(asked(page)).toHaveText(pressed);

  await page.mouse.up();

  await expect(asked(page)).toHaveText(pressed);
  await expect.poll(() => boxOf(track(page))).toEqual(loaded);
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

      await expectHeldThroughFont(page, before, point, loaded.track);
    });
  }

  // The time takes a row of its own at the first widths, the track at the others.
  for (const from of [180, 400]) {
    test(`keeps a bar from ${String(from)}px, whose rows the font would change, until the release`, async ({
      page,
    }) => {
      const heights = () =>
        bar(page).evaluate(async (element, least) => {
          const found: number[] = [];
          for (let width = least; width <= least + 30; width += 1) {
            element.parentElement?.style.setProperty("width", `${width}px`);
            await new Promise((done) =>
              requestAnimationFrame(() => requestAnimationFrame(done)),
            );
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
      // A width at which the two fonts give the bar different rows.
      const at = fallback.findIndex(
        (height, index) => height !== loaded[index],
      );
      expect(at, "a width whose rows the font changes").toBeGreaterThanOrEqual(
        0,
      );
      const query = `?font=16&width=${String(from + at)}`;
      const before = { query, fallback: "system-ui" };
      await openBar(page, query);
      const loadedTrack = await boxOf(track(page));
      const loadedHeight = await heightOf(page);
      const letFontInAgain = await openBeforeFont(page, before);
      const fallbackTrack = await boxOf(track(page));
      expect(await heightOf(page)).not.toBe(loadedHeight);
      await letFontInAgain();
      const point = {
        x: fallbackTrack.x + fallbackTrack.width * 0.6,
        y: fallbackTrack.y + fallbackTrack.height / 2,
      };

      await expectHeldThroughFont(page, before, point, loadedTrack);
    });
  }
});

test.describe("a bar whose controls would leave the track under 6rem beside them", () => {
  test.use({ locale: "fr-CA", viewport: { width: 1000, height: 600 } });

  // 398px is under the 24rem below which the track always has its own row.
  for (const { width, font } of [
    { width: 398, font: 16 },
    { width: 400, font: 16 },
    { width: 410, font: 16 },
    { width: 430, font: 16 },
    { width: 410, font: 20 },
    { width: 500, font: 20 },
  ]) {
    test(`${String(width)}px wide, with ${String(font)}px text in a wide font, gives it a row across the whole of the bar`, async ({
      page,
    }) => {
      await openBar(
        page,
        `?width=${String(width)}&font=${String(font)}&family=mono`,
      );
      await expect(earlier(page)).toBeVisible();
      await expect(later(page)).toBeVisible();
      await expectTwoRows(page);

      for (const id of [16, 12, 19]) await pressOn(page, id);

      expect(barFaults(await readBarTexts(page))).toEqual([]);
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
        const inside = await insideOf(page);
        const outer = (await boxOf(bar(page))).width;
        const beside = inside.width - (await boxOf(track(page))).width;
        const from = beside + 6 * 16 + outer - inside.width;

        await resizeBar(page, from + 0.25);
        expect(await hasOwnRow(page)).toBe(false);
        const least = (await boxOf(track(page))).width;
        expect(least).toBeGreaterThanOrEqual(6 * 16);
        expect(least).toBeLessThan(6 * 16 + 0.5);

        await resizeBar(page, from - 0.25);
        await expectTwoRows(page);
      });
    });
  }

  test("keeps its rows under a held pointer, while the pages land that make both end marks go", async ({
    page,
  }) => {
    await openBar(page, "?width=420");
    expect(await hasOwnRow(page)).toBe(true);
    const point = await pointOn(page, 16);
    await page.mouse.move(point.x, point.y);
    await page.mouse.down();
    await expect(asked(page)).toHaveText("message 16");
    const boxes = await boxesBesideTrack(page);

    await feed(page, "Older page lands");
    await feed(page, "Newer page lands");
    await frames(page);

    expect(await boxesBesideTrack(page)).toEqual(boxes);
    await page.mouse.move(point.x, point.y + 1);
    await expect(asked(page)).toHaveText("message 16");

    await page.mouse.up();
    await expect(marks(page)).toHaveCount(30);
    expect(await hasOwnRow(page)).toBe(false);
  });
});

test.describe("a bar whose live button has room for its words only without the later mark", () => {
  test.use({ locale: "fr-CA", viewport: { width: 1000, height: 600 } });

  test("shows them while the mark is gone", async ({ page }) => {
    await openBar(page, "?width=320");
    const words = page.getByTestId("comm-graph-transport-live-label");
    const wordsWidth = async () => (await boxOf(words)).width;
    await expect(later(page)).toBeVisible();
    expect(await wordsWidth()).toBeLessThanOrEqual(1);

    await feed(page, "Newer page lands");
    await expect(later(page)).toHaveCount(0);
    await expect.poll(wordsWidth).toBeGreaterThan(16);

    await feed(page, "Newest rows go");
    await expect(later(page)).toBeVisible();
    await expect.poll(wordsWidth).toBeLessThanOrEqual(1);
  });
});

test.describe("a resize while the track is held", () => {
  test.use({ locale: "fr-CA", viewport: { width: 1000, height: 600 } });

  // One row, two of them on both sides of 24rem, and one again.
  const WIDTHS = [600, 420, 240, 800];

  test("lays the bar out anew, and asks for the message at the pointer's place in it", async ({
    page,
  }) => {
    await openBar(page, "");
    const boxes = [];
    for (const width of WIDTHS) {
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
    for (const width of WIDTHS) {
      await resizeBar(page, width);
      const at = await boxOf(track(page));
      expect(await hasOwnRow(page)).toBe(width < 500);
      await page.mouse.click(x, at.y + at.height / 2);
      await expect(asked(page)).not.toHaveText("live");
      shown.push({
        width,
        asked: await asked(page).innerText(),
        track: await boxOf(track(page)),
        marks: await markPlaces(page),
      });
    }
    expect(new Set(shown.map((at) => at.asked)).size).toBeGreaterThan(1);

    await openBar(page, "");
    const start = await boxOf(track(page));
    const y = start.y + start.height / 2;
    await page.mouse.move(x, y);
    await page.mouse.down();
    await expect(asked(page)).toHaveText(shown[WIDTHS.length - 1].asked);

    for (const [index, at] of shown.entries()) {
      await resizeBar(page, at.width);
      expect(await boxOf(track(page))).toEqual(at.track);
      expect(await markPlaces(page)).toEqual(at.marks);
      // The pointer is captured, so it asks from above or below the track too.
      await page.mouse.move(x, y + (index % 2 === 0 ? 1 : 0));
      await expect(asked(page)).toHaveText(at.asked);
    }
    await page.mouse.up();
  });
});

test.describe("a text size set in another window while the track is held", () => {
  test.use({ viewport: { width: 1000, height: 600 } });

  for (const { locale, width, family } of [
    { locale: "en-US", width: 800, family: "" },
    { locale: "en-US", width: 300, family: "" },
    // With 20px text the track has a row of its own, and with 16px text what the
    // controls beside it leave.
    { locale: "fr-CA", width: 500, family: "&family=mono" },
  ]) {
    test.describe(() => {
      test.use({ locale });

      for (const { from, to } of [
        { from: 16, to: 20 },
        { from: 20, to: 16 },
      ]) {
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
          const boxesAfter = await boxesBesideTrack(page);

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
          await expect.poll(() => boxesBesideTrack(page)).toEqual(boxesAfter);
          expect(barFaults(await readBarTexts(page))).toEqual([]);
          // Still the marks of the messages it was pressed on.
          expect(await markPlaces(page)).toEqual(after.marks);
          await expect(asked(page)).toHaveText(pressed);
          await page.mouse.move(x, y + 1);
          await expect(asked(page)).toHaveText(askedAfter);

          await page.mouse.up();
          await expect(marks(page)).toHaveCount(11);
        });
      }
    });
  }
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
    const loadedTrack = await boxOf(track(page));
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
    const boxesBefore = await boxesBesideTrack(page);
    const textBefore = await textWidth(page);

    await letFontIn();

    expect(await textWidth(page)).not.toBe(textBefore);
    expect(await markPlaces(page)).toEqual(marksBefore);
    expect(await boxesBesideTrack(page)).toEqual(boxesBefore);
    expect(barFaults(await readBarTexts(page))).toEqual([]);
    await page.mouse.move(point.x, point.y + 1);
    await expect(asked(page)).toHaveText("message 14");

    await page.mouse.up();
    await expect.poll(() => boxOf(track(page))).toEqual(loadedTrack);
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
    expect(barFaults(await readBarTexts(page))).toEqual([]);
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

  for (const { width, row } of [
    { width: 800, row: "beside the controls" },
    { width: 300, row: "in a row of its own" },
  ]) {
    test(`drags along it to the message under it, ${row}`, async ({ page }) => {
      await openBar(page, `?width=${String(width)}`);
      const finger = await fingerOnTrack(page);

      await finger.send("touchStart", [await pointOn(page, 13)]);
      await expect(asked(page)).toHaveText("message 13");
      for (const id of [14, 16, 19, 17, 12]) {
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
  }
});

test.describe("a finger on the track while the mouse holds it", () => {
  test.use({ hasTouch: true, viewport: { width: 1000, height: 600 } });

  for (const { name, touches, events } of [
    {
      name: "taps",
      touches: [
        { type: "touchStart", at: [0.2] },
        { type: "touchEnd", at: [] },
      ],
      events: ["pointerdown", "pointerup", "lostpointercapture"],
    },
    {
      name: "moves and is taken away",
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
    test(`that ${name} leaves the drag to the mouse`, async ({ page }) => {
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
      const boxesAtPress = await boxesBesideTrack(page);
      const textAtPress = await textWidth(page);
      const expectHeld = async () => {
        await expect(asked(page)).toHaveText("message 16");
        expect(await markPlaces(page)).toEqual(marksAtPress);
        expect(await boxesBesideTrack(page)).toEqual(boxesAtPress);
      };
      await feed(page, "Next message arrives");
      await feed(page, "Next message arrives");

      const finger = await fingerOnTrack(page);
      for (const { type, at } of touches) {
        await finger.send(
          type,
          at.map((fraction) => ({ x: x(fraction), y })),
        );
      }
      await expect.poll(finger.events).toEqual(events);
      await frames(page);

      await expectHeld();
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
  }
});
