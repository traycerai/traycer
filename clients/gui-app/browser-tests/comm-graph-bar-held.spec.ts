import { expect, test, type Page } from "@playwright/test";
import { boxOf, centreOf, fixture } from "./support/fixtures.ts";

/** One playback step at the speed the bar starts at. */
const STEP_MS = 700;

async function openBar(page: Page, query: string): Promise<void> {
  await page.goto(`${fixture("comm-graph-bar-held")}${query}`);
  await expect(track(page)).toBeVisible();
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

async function markPlaces(page: Page) {
  return marks(page).evaluateAll((elements) =>
    elements.map((element) => ({
      id: element.getAttribute("data-testid"),
      left: element.getBoundingClientRect().left,
    })),
  );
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

  // The marks go by the bar's content width, 16px under its own: 20rem is a
  // bar of 336px.
  for (const { width, shown } of [
    { width: 335, shown: false },
    { width: 337, shown: true },
  ]) {
    test(`a bar ${String(width)}px wide ${shown ? "shows" : "hides"} both end marks and holds Follow live`, async ({
      page,
    }) => {
      await openBar(page, `?width=${String(width)}`);
      await expect(earlier(page)).toBeVisible({ visible: shown });
      await expect(later(page)).toBeVisible({ visible: shown });

      await track(page).focus();
      await page.keyboard.press("Home");

      await expect(asked(page)).toHaveText("first");
      await expectFollowLiveInside(page);
    });
  }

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

  // A canvas of 120px is what a half-width panel leaves of a 240px pane.
  for (const width of [120, 240]) {
    test(`the notice over a canvas ${String(width)}px wide lies inside it and takes a click`, async ({
      page,
    }) => {
      await openBar(page, `?notice=${String(width)}`);
      const canvas = await boxOf(page.getByTestId("notice-canvas"));
      const retry = page.getByRole("button", { name: "Try again" });

      for (const part of [page.getByTestId("comm-graph-notice"), retry]) {
        const box = await boxOf(part);
        expect(box.x).toBeGreaterThanOrEqual(canvas.x);
        expect(box.y).toBeGreaterThanOrEqual(canvas.y);
        expect(box.x + box.width).toBeLessThanOrEqual(canvas.x + canvas.width);
        expect(box.y + box.height).toBeLessThanOrEqual(
          canvas.y + canvas.height,
        );
      }
      await retry.click();

      await expect(page.getByLabel("Retries")).toHaveText("1");
    });
  }
});
