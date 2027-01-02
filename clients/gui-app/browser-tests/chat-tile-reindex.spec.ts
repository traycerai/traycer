import { expect, test, type Browser, type Page } from "@playwright/test";
import { fixture, nextFrames } from "./support/fixtures";
import {
  record,
  stop,
  summarize,
  checkStationary,
  type Delivery,
  type Recording,
} from "./support/chat-tile-frames";
type View = "focused" | "detailed";
type Place = "above" | "end";
const rows = 34000;
const scroll = '[data-testid="chat-messages-scroll"]';
// A second interruption must not replace the reader's row with a short
// prefix, even if a cached body still happens to paint in the same place.
async function checkRetainedAnchor(track: Recording) {
  const first = await track.evaluate((recording) => recording.first());
  const { anchor } = summarize([first]);
  expect
    .soft(
      await track.evaluate((_, id) => window.__resetTile.retains(id), anchor),
      anchor,
    )
    .toBe(true);
}
async function open(page: Page, view: View, parameters: string) {
  await page.goto(
    fixture("courier-old-chat-eye") +
      "?held=1&history=new&resetRows=" +
      String(rows) +
      (view === "detailed" ? "&detailed=1" : "") +
      parameters,
  );
  await page.waitForFunction(() => "__resetTile" in window);
  expect(await page.evaluate(() => window.__resetTile.state().count)).toEqual(
    rows,
  );
}
async function ready(page: Page, view: View) {
  const viewport = page.locator(scroll);
  await expect(viewport).toBeVisible();
  await expect(viewport.locator("[data-row-key]").first()).toBeAttached();
  await expect
    .poll(
      async () =>
        (await viewport.locator("[data-courier-row-box]").count()) > 0,
    )
    .toBe(view === "focused");
  await nextFrames(page, 4);
}
async function park(page: Page, place: Place) {
  const viewport = page.locator(scroll);
  if (place === "above") {
    await viewport.evaluate((n) => {
      n.dispatchEvent(
        new WheelEvent("wheel", { deltaY: -2700, bubbles: true }),
      );
      n.scrollBy(0, -2700);
    });
    await expect(viewport).toHaveAttribute(
      "data-scroll-mode",
      "free-scrolling",
    );
  } else
    await expect(viewport).toHaveAttribute("data-scroll-mode", "following-end");
  await page.waitForFunction((selector) => {
    const n = document.querySelector(selector);
    if (!n) return false;
    const box = n.getBoundingClientRect();
    return !Array.from(
      n.querySelectorAll('[data-testid="chat-transcript-placeholder-row"]'),
    ).some((p) => {
      const r = p.getBoundingClientRect();
      return r.bottom > box.top && r.top < box.bottom;
    });
  }, scroll);
  await nextFrames(page, 12);
}
type Reset =
  | "settle"
  | "reset"
  | "reconnect"
  | "accept"
  | "beginReply"
  | "providerKey"
  | "split";
async function interrupt(page: Page, action: Reset) {
  const before = await page.evaluate((op) => {
    const host = window.__resetTile;
    const previous = host.state();
    host[op]();
    return previous.snapshotCount;
  }, action);
  await page.waitForFunction(
    (n) => window.__resetTile.state().snapshotCount > n,
    before,
    { timeout: 9000 },
  );
  await nextFrames(page, 2);
}
async function finish(page: Page, delivery: Delivery) {
  await page.evaluate((stream) => window.__resetTile.finish(stream), delivery);
  await nextFrames(page, 4);
}
const views = ["focused", "detailed"] as const;
for (const view of views) {
  test(`reopening a closed chat keeps the scrolled reading place visible in ${view}`, async ({
    page,
  }, info) => {
    await page.setViewportSize({ width: 960, height: 760 });
    await page.goto(
      fixture("courier-old-chat-eye") +
        "?held=1&history=new&resetRows=900" +
        (view === "detailed" ? "&detailed=1" : ""),
    );
    await page.waitForFunction(() => "__resetTile" in window);
    await page.evaluate(() => window.__resetTile.start());
    await ready(page, view);
    await park(page, "above");
    const track = await record(page);
    await nextFrames(page, 2);
    await page.evaluate(() => window.__resetTile.mount(null));
    await expect(page.locator(scroll)).toHaveCount(0);
    await page.evaluate(() => window.__resetTile.mount(crypto.randomUUID()));
    await ready(page, view);
    const frames = await stop(track, info, "reopen");
    // Exclude only the time with the tab closed. A mounted list hidden by
    // the loading cover has height but no visible rows.
    const open = frames.filter((frame) => frame.height > 0);
    expect(open.length).toBeGreaterThan(2);
    checkStationary(open, "reopen", false);
  });
}

// Older Focused history can land on either side of the final close. Hold the
// actual response so neither order depends on the speed of the machine.
const reopenCases = {
  before: "when older history lands before close",
  after: "when older history lands after close",
  changed: "waits when a visible question changed while closed",
  image: "waits for normal positioning with an unsized image loading",
};
for (const [order, title] of Object.entries(reopenCases)) {
  test("Focused reading " + title, async ({ page }, info) => {
    await page.setViewportSize({ width: 960, height: 760 });
    const image = page.locator('img[alt="Held photo"]');
    const photoRow = page.locator("[data-row-key]").filter({ has: image });
    let requested = false;
    if (order === "image") {
      // Keep the real Markdown request pending across the remount.
      await page.route("https://example.invalid/reopen.png", () => {
        requested = true;
      });
    }
    await page.goto(
      fixture("courier-old-chat-eye") +
        "?held=1&history=new&resetRows=900" +
        (order === "image" ? "&pendingImage=1" : ""),
    );
    await page.waitForFunction(() => "__resetTile" in window);
    await page.evaluate(() => {
      window.__resetTile.holdOlderPage();
      window.__resetTile.start();
    });
    await ready(page, "focused");
    await park(page, "above");
    await page.waitForFunction(() => window.__resetTile.olderPageHeld());
    if (order === "image") await expect(photoRow).toBeInViewport();
    const track = await record(page);
    await nextFrames(page, 2);
    await page.evaluate(
      ({ before, scroll }) => {
        const host = window.__resetTile;
        if (!before) return host.mount(null);
        const viewport = document.querySelector<HTMLElement>(scroll);
        if (!viewport) throw new Error("Missing chat viewport");
        // Close on the real list correction, before React moves the row
        // boxes. Forward both scrollTo overloads and their targets unchanged.
        viewport.scrollTo = new Proxy(viewport.scrollTo.bind(viewport), {
          apply(move, node: HTMLElement, args: unknown[]) {
            const old = node.scrollTop;
            Reflect.apply(move, node, args);
            if (node.scrollTop !== old) {
              node.scrollTo = move;
              host.mount(null);
            }
          },
        });
        host.releaseOlderPage();
      },
      { before: order === "before", scroll },
    );
    await expect(page.locator(scroll)).toHaveCount(0);
    await page.evaluate((order) => {
      const host = window.__resetTile;
      if (order !== "before") host.releaseOlderPage();
      if (order === "changed") host.replaceVisibleQuestion(653);
      host.mount(crypto.randomUUID());
    }, order);
    await ready(page, "focused");
    if (order === "changed") {
      await expect(
        page.getByText("Changed question", { exact: true }).first(),
      ).toBeVisible();
    }
    // Observe beyond the ordinary scroll acknowledgements too. A late
    // correction must fail the same first-frame and position assertions.
    await nextFrames(page, 16);
    const frames = await stop(track, info, "reopen");
    const closed = frames.findIndex((frame) => !frame.height);
    expect(closed).toBeGreaterThan(0);
    const reopened = frames.slice(closed).filter((frame) => frame.height > 0);
    expect(reopened.length).toBeGreaterThan(0);
    if (order === "image") {
      await expect(photoRow).toBeInViewport();
      expect(requested).toBe(true);
      await expect(image).toHaveJSProperty("complete", false);
      expect(reopened[0].visible).toHaveLength(0);
      expect(reopened.some((frame) => frame.visible.length > 0)).toBe(true);
    } else if (order === "changed") {
      expect(reopened[0].visible).toHaveLength(0);
      const versions = reopened
        .flatMap((frame) => frame.visible)
        .filter((row) => row.id === "row-653");
      expect(versions.length).toBeGreaterThan(0);
      expect(
        versions.every((row) => row.text.includes("Changed question")),
      ).toBe(true);
    } else
      checkStationary(
        frames.filter((frame) => frame.height > 0),
        "reopen",
        false,
      );
  });
}

test("reopening a closed chat in Focused shows its final replies on the first visible frame", async ({
  page,
}, info) => {
  await page.setViewportSize({ width: 960, height: 760 });
  await page.goto(
    fixture("courier-old-chat-eye") +
      "?held=1&history=new&resetRows=900&detailed=1",
  );
  await page.waitForFunction(() => "__resetTile" in window);
  await page.evaluate(() => window.__resetTile.start());
  await ready(page, "detailed");
  await park(page, "above");
  await page.evaluate(() => window.__resetTile.mount(null));
  await expect(page.locator(scroll)).toHaveCount(0);
  // The saved choice can change in another window while this tile is closed.
  await page.evaluate(() => window.__eyeProbe?.chooseView(false));
  const track = await record(page);
  await page.evaluate(() => window.__resetTile.mount(crypto.randomUUID()));
  await ready(page, "focused");
  await page.waitForFunction(
    () =>
      window.__resetTile
        .state()
        .log.filter((line) => line.startsWith("snapshot ")).length === 2,
  );
  await park(page, "end");
  const frames = await stop(track, info, "focused-reopen");
  const first = frames.findIndex((frame) => frame.visible.length > 0);
  expect(first).toBeGreaterThanOrEqual(0);
  expect(frames[first].visible.map((row) => row.id)).toContain("row-845");
  checkStationary(frames.slice(first), "first Focused replies", false);
});

const places = ["above", "end"] as const;
for (const view of views) {
  for (const place of places) {
    test.describe(() => registerReindexTests(view, place));
  }
}

function registerReindexTests(view: View, place: Place) {
  test.describe.configure({ mode: "default" });
  let tile: Page | undefined;
  let opened = false;
  let parked = false;
  test.afterAll(async () => {
    await tile?.close();
  });

  async function parkedReindexTile(browser: Browser) {
    if (tile && parked) return tile;
    if (!tile || !opened) {
      await tile?.close();
      const page = await browser.newPage({
        baseURL: test.info().project.use.baseURL,
      });
      tile = page;
      await open(page, view, "");
      await page.evaluate(() => window.__resetTile.start());
      await finish(page, "burst");
      await ready(page, view);
      opened = true;
    }
    await park(tile, place);
    parked = true;
    return tile;
  }

  if (place === "above") {
    test(`tile cold open before reindex ${view}`, async ({ browser }, info) => {
      const page = await browser.newPage({
        baseURL: test.info().project.use.baseURL,
      });
      tile = page;
      await open(page, view, "");
      const cold = await record(page);
      await page.evaluate(() => window.__resetTile.start());
      await finish(page, "burst");
      await ready(page, view);
      const initial = await stop(cold, info, "cold");
      const first = initial.findIndex((f) => f.visible.length > 0);
      expect(first).toBeGreaterThanOrEqual(0);
      checkStationary(initial.slice(first), "cold", false);
      opened = true;
      parked = false;
    });
  } else {
    test(`tile parks at end before reindex ${view}`, async ({ browser }) => {
      const page = await parkedReindexTile(browser);
      await expect(page.locator(scroll)).toHaveAttribute(
        "data-scroll-mode",
        "following-end",
      );
    });
  }

  test(`tile reindex ${view} ${place}`, async ({ browser }, info) => {
    test.setTimeout(150000);
    const page = await parkedReindexTile(browser);
    opened = false;
    parked = false;
    const epochBefore = (await page.evaluate(() => window.__resetTile.state()))
      .epoch;
    const track = await record(page);
    await nextFrames(page, 2);
    for (let i = 0; i < 3; i++) await interrupt(page, "reset");
    await checkRetainedAnchor(track);
    await finish(page, "frame");
    const frames = await stop(track, info, "resets");
    const resetState = await page.evaluate(() => window.__resetTile.state());
    const expectedEpoch = epochBefore + 3;
    expect(resetState.index[3]).toBe(true);
    expect(resetState.epoch).toBe(expectedEpoch);
    expect(resetState.through).toBe(rows);
    expect(
      frames.some((f) => f.through < rows && f.epoch === expectedEpoch),
    ).toBe(true);
    if (place === "above") expect(frames[0].end).toBeGreaterThan(1000);
    checkStationary(frames, "interrupted reindex", false);
    opened = true;
    parked = true;
  });

  test(`tile reconnect gap recovery ${view} ${place}`, async ({
    browser,
  }, info) => {
    test.setTimeout(150000);
    const page = await parkedReindexTile(browser);
    opened = false;
    parked = false;
    const epochBefore = (await page.evaluate(() => window.__resetTile.state()))
      .epoch;
    const reconnect = await record(page);
    await nextFrames(page, 2);
    await interrupt(page, "reconnect");
    const beforeGap = await page.evaluate(
      () => window.__resetTile.state().snapshotCount,
    );
    await finish(page, "burst");
    const state = await page.evaluate(() => window.__resetTile.state());
    expect(state.epoch).toBe(epochBefore);
    expect(state.log).toContain("omitted middle chunk");
    await page.waitForFunction(
      (n) => window.__resetTile.state().snapshotCount > n,
      beforeGap,
      { timeout: 6000 },
    );
    expect(
      (await page.evaluate(() => window.__resetTile.state())).log,
    ).toContain("requested gap recovery");
    await finish(page, "burst");
    const recovered = await page.evaluate(() => window.__resetTile.state());
    expect(recovered.index[3]).toBe(true);
    expect(recovered.through).toBe(rows);
    expect(recovered.held).toBe(0);
    checkStationary(
      await stop(reconnect, info, "reconnect"),
      "same epoch with gap",
      place === "end",
    );
    opened = true;
    parked = true;
  });

  test(`tile remount after reindex ${view} ${place}`, async ({
    browser,
  }, info) => {
    test.setTimeout(150000);
    const page = await parkedReindexTile(browser);
    opened = false;
    parked = false;
    const remount = await record(page);
    await nextFrames(page, 2);
    await page.evaluate(() => window.__resetTile.remount());
    await nextFrames(page, 2);
    await finish(page, "burst");
    await ready(page, view);
    checkStationary(await stop(remount, info, "remount"), "remount", false);
    opened = true;
    parked = true;
  });
}

for (const view of views) {
  test.describe(() => registerLiveTests(view, "reindex"));
  test.describe(() => registerLiveTests(view, "suffix"));
}

function registerLiveTests(view: View, mode: "reindex" | "suffix") {
  test.describe.configure({ mode: "default" });
  const bridge = mode === "suffix";
  let tile: Page | undefined;
  test.afterAll(async () => {
    await tile?.close();
  });

  // The remount check only reads the parked tile. Charge setup to the
  // first test that needs it, even when running the send test on its own.
  async function parkedTile(browser: Browser) {
    if (tile) return tile;
    const page = await browser.newPage({
      baseURL: test.info().project.use.baseURL,
    });
    tile = page;
    await open(page, view, bridge ? "&suffix=1" : "");
    await page.evaluate(() => window.__resetTile.start());
    await finish(page, "burst");
    await ready(page, view);
    await page.evaluate(() => window.__resetTile.remount());
    await nextFrames(page, 3);
    await finish(page, "burst");
    await ready(page, view);
    await park(page, "end");
    return page;
  }

  test(`tile shows the last reply after remount before ${mode} ${view}`, async ({
    browser,
  }) => {
    const page = await parkedTile(browser);
    await expect(
      page
        .locator(scroll)
        .getByText(`Transcript line ${String(rows - 1)}`, { exact: true }),
    ).toBeInViewport();
  });

  test(`tile send and running reply during ${mode} ${view}`, async ({
    browser,
    isMobile,
  }, info) => {
    test.setTimeout(95000);
    const page = await parkedTile(browser);
    const editor = page.locator('[contenteditable="true"]').first();
    await editor.fill("Reset check");
    const track = await record(page);
    await nextFrames(page, 2);
    if (isMobile)
      await page.getByRole("button", { name: "Send", exact: true }).tap();
    else await editor.press("Enter");
    await page.waitForFunction(
      () => window.__resetTile.state().sentId !== null,
      undefined,
      { timeout: 8000 },
    );
    // The host has heard the send but has not acknowledged it yet.
    await expect(
      page.locator(scroll).getByText("Reset check", { exact: true }),
    ).toBeInViewport();
    await interrupt(page, "accept");
    const firstReply = page
      .locator(scroll)
      .getByText("Running start 1", { exact: true });
    await interrupt(page, "beginReply");
    await expect(firstReply).toBeVisible();
    await expect(firstReply).toBeInViewport();
    await interrupt(page, "providerKey");
    await expect(firstReply).toBeVisible();
    await expect(firstReply).toBeInViewport();
    // A slow draw can batch several deltas. Let the recorder see each
    // step of the split reply before the host sends the next one.
    const waitForReply = (text: string) =>
      page.waitForFunction(
        ({ recording, text }) => {
          const frame = recording.latest();
          return (
            frame?.epoch === 5 &&
            frame.visible.some((row) => row.text.includes(text))
          );
        },
        { recording: track, text },
        { timeout: 9000 },
      );
    await interrupt(page, "split");
    await waitForReply("Running after steer");
    for (const part of [1, 2, 3]) {
      await page.evaluate((i) => window.__resetTile.delta(i), part);
      await waitForReply("Progress " + String(part));
    }
    await interrupt(page, "settle");
    await interrupt(page, "beginReply");
    await interrupt(page, "providerKey");
    const state = await page.evaluate(() => window.__resetTile.state());
    expect(state.index[0]).toBe(8);
    expect(state.index[3]).toBe(bridge);
    if (!bridge) expect(state.through).toBe(1000);
    if (bridge) expect(state.log).not.toContain("resnapshot for suffix");
    expect(
      state.trace.some(
        (ids) =>
          ids.slice(-3).join(",") ===
          "assistant:turn-1:part:0,incoming,assistant:turn-1:part:1",
      ),
    ).toBe(true);
    expect(
      state.trace.some(
        (ids) => ids.slice(-2).join(",") === "assistant:turn-1,incoming",
      ),
    ).toBe(true);
    await finish(page, "frame");
    const frames = await stop(track, info, "send");
    expect
      .soft(
        frames.some(
          (f) =>
            f.index[0] === 8 && f.index[1] === rows + 4 && f.index[3] === true,
        ),
      )
      .toBe(true);
    const result = summarize(frames);
    // A re-key or split changes the row ID. Keep tracking the original
    // text, even as the bubble moves into another row. The oldest message
    // can scroll off the top, but cannot vanish and reappear.
    for (const tag of [
      "Reset check",
      "Running start 1",
      "Incoming steer",
      "Running after steer",
      "Progress 1",
      "Progress 2",
      "Progress 3",
      "Running start 2",
    ]) {
      const counts = frames.map((f) =>
        f.visible.reduce((total, r) => total + r.text.split(tag).length - 1, 0),
      );
      expect.soft(Math.max(...counts), tag).toBe(1);
      const first = counts.indexOf(1);
      expect
        .soft(counts.slice(first, counts.lastIndexOf(1) + 1).includes(0), tag)
        .toBe(false);
    }
    const sent = frames.map(
      (f) => f.visible.filter((r) => r.text.includes("Reset check")).length,
    );
    const continuation = frames.findIndex(
      (f) =>
        f.epoch === 5 &&
        f.visible.some((r) => r.text.includes("Running after steer")),
    );
    const states = [1, 2, 3].map((i) =>
      frames.findIndex(
        (f) =>
          f.epoch === 5 &&
          f.visible.some((r) => r.text.includes("Progress " + String(i))),
      ),
    );
    expect
      .soft(result)
      .toMatchObject({ placeholders: 0, blank: 0, doubled: 0 });
    const submitted = frames.findIndex((f) => f.sentId !== null);
    expect(submitted).toBeGreaterThanOrEqual(0);
    // A press delivers the optimistic bubble before any host acknowledgement.
    expect.soft(sent[submitted]).toBe(1);
    expect
      .soft(
        frames
          .filter((f) => f.epoch === 8)
          .at(-1)
          ?.visible.some((r) => r.text.includes("Running start 2")),
      )
      .toBe(true);
    expect.soft(continuation).toBeGreaterThanOrEqual(0);
    expect.soft(states[0]).toBeGreaterThan(continuation);
    expect.soft(states[1]).toBeGreaterThan(states[0]);
    expect.soft(states[2]).toBeGreaterThan(states[1]);
  });
}

for (const view of views) {
  test.describe(() => registerReadingReplyTests(view));
}

function registerReadingReplyTests(view: View) {
  test.describe.configure({ mode: "default" });
  let tile: Page | undefined;
  test.afterAll(async () => {
    await tile?.close();
  });

  // Charge opening and parking to the first test, so that neither test comes
  // near the time budget. The reply test does both when it runs on its own.
  async function readingTile(browser: Browser) {
    if (tile) return tile;
    const page = await browser.newPage({
      baseURL: test.info().project.use.baseURL,
    });
    tile = page;
    await open(page, view, "");
    await page.evaluate(() => window.__resetTile.start());
    await finish(page, "burst");
    await ready(page, view);
    await park(page, "above");
    return page;
  }

  test(`tile parks above before a running reply in ${view}`, async ({
    browser,
  }) => {
    const page = await readingTile(browser);
    await expect(page.locator(scroll)).toHaveAttribute(
      "data-scroll-mode",
      "free-scrolling",
    );
  });

  test(`tile keeps the reading row during a running reply in ${view}`, async ({
    browser,
  }, info) => {
    test.setTimeout(120000);
    const page = await readingTile(browser);
    const track = await record(page);
    await nextFrames(page, 2);
    await interrupt(page, "beginReply");
    await interrupt(page, "providerKey");
    await interrupt(page, "split");
    for (const part of [1, 2, 3]) {
      await page.evaluate((i) => window.__resetTile.delta(i), part);
      await nextFrames(page, 3);
    }
    await checkRetainedAnchor(track);
    await finish(page, "frame");
    const frames = await stop(track, info, "running while reading");
    expect(frames[0].end).toBeGreaterThan(1000);
    checkStationary(frames, "running while reading", false);
  });
}

test("warm Focused chat keeps its visible rows through a bodyless running tail", async ({
  page,
}, info) => {
  await page.goto(
    fixture("courier-old-chat-eye") + "?held=1&history=new&resetRows=94",
  );
  await page.waitForFunction(() => "__resetTile" in window);
  await page.evaluate(() => window.__resetTile.startRunning());
  await ready(page, "focused");
  async function publish(revision: 1 | 2 | 3 | 4) {
    await page.evaluate(
      (rev) => window.__resetTile.publishRunning(rev),
      revision,
    );
    await nextFrames(page, 4);
  }
  // Start with one hydrated span crossing the later bodyless tail cut.
  await publish(1);
  await publish(2);
  await page.evaluate(() => window.__resetTile.remount());
  await ready(page, "focused");
  const editor = page.locator('[contenteditable="true"]').first();
  await editor.fill("Warm follow-up");
  await nextFrames(page, 5);
  const track = await record(page);
  await nextFrames(page, 3);
  // Leave range answers pending through both same-epoch updates.
  await publish(3);
  await publish(4);
  await finish(page, "burst");
  await nextFrames(page, 5);
  const frames = await stop(track, info, "warm");
  expect([...new Set(frames.map((f) => f.index[4]))]).toEqual([2, 3, 4]);
  const replies = ["row-90", "assistant:row-91-turn", "row-92"];
  for (const frame of frames) {
    expect(frame.index.slice(0, 4)).toEqual([0, 94, false, true]);
    expect(
      frame.ordinals,
      "placeholders at revision " + String(frame.index[4]),
    ).toEqual([]);
    expect(frame.visible.map((r) => r.id)).toEqual(
      expect.arrayContaining(replies),
    );
  }
  await expect(editor).toHaveText("Warm follow-up");
});

test("a split keeps the day and spacing of the first retained Focused row", async ({
  page,
}, info) => {
  await page.setViewportSize({ width: 1100, height: 701 });
  await page.goto(
    fixture("courier-old-chat-eye") +
      "?held=1&history=new&resetRows=177&suffix=1&splitAtEnd=1",
  );
  await page.waitForFunction(() => "__resetTile" in window);
  await page.evaluate(() => window.__resetTile.startSplit());
  await ready(page, "focused");
  await park(page, "end");
  const box = page.locator(scroll);
  await page.evaluate(() => window.__resetTile.acceptSteer());
  await expect(box.getByText("Incoming steer", { exact: true })).toBeVisible();
  await park(page, "end");
  // Measure even the rows just above the viewport. When one changes
  // height the list can move the end for a frame as history comes back.
  const sizes = () =>
    box.locator("[data-row-key]").evaluateAll((nodes) =>
      nodes
        .map((n) => ({
          key: n.getAttribute("data-row-key"),
          height: n.getBoundingClientRect().height,
          top: n.getBoundingClientRect().top,
        }))
        .sort((a, b) => a.top - b.top),
    );
  const before = await sizes();
  const track = await record(page);
  await nextFrames(page, 3);
  await interrupt(page, "split");
  const held = await sizes();
  expect(await page.evaluate(() => window.__resetTile.state().index)).toEqual([
    1,
    178,
    false,
    true,
    0,
  ]);
  await finish(page, "burst");
  await park(page, "end");
  const after = await sizes();
  const frames = await stop(track, info, "split at the end");
  expect(held.length).toBeLessThan(before.length);
  const first = held[0];
  expect(first.top).toBeLessThan(0);
  const height = (rows: typeof held) =>
    rows.find((r) => r.key === first.key)?.height;
  expect(first.height, first.key ?? "").toBe(height(before));
  expect(height(after)).toBe(first.height);
  const end = frames.map((f) => f.visible.find((r) => r.id === "incoming")?.y);
  expect(end).not.toContain(undefined);
  for (const y of end)
    expect(Math.abs((y ?? 0) - (end[0] ?? 0))).toBeLessThanOrEqual(1);
});

for (const indexQuery of ["", "&fullIndex=1"]) {
  test(
    "worker changes keep their neighbours through a partial Focused index" +
      indexQuery,
    async ({ page }, info) => {
      await page.goto(
        fixture("courier-old-chat-eye") +
          "?held=1&history=new&resetRows=20623&workerHistory=1" +
          indexQuery,
      );
      await page.waitForFunction(() => "__resetTile" in window);
      const track = await record(page);
      await page.evaluate(() => window.__resetTile.start());
      await ready(page, "focused");
      await finish(page, "burst");
      await interrupt(page, "beginReply");
      await finish(page, "frame");
      await interrupt(page, "providerKey");
      await page.evaluate(() => window.__resetTile.remount());
      await ready(page, "focused");
      await finish(page, "burst");
      const frames = await stop(track, info, "worker-lines");
      // The opening tail has already filled the screen by the last chunk.
      // Republishing the buffer then reads another page and moves the list
      // just as the first reply arrives.
      if (indexQuery !== "")
        expect(
          await page.evaluate(() => window.__resetTile.state().pages),
        ).toEqual([]);
      const first = frames.findIndex(({ visible }) =>
        visible.some((row) => row.text.includes("Updated")),
      );
      expect(first).toBeGreaterThanOrEqual(0);
      const painted = frames.slice(first);
      expect(
        new Set(
          painted.filter((f) => f.index[3] === false).map((f) => f.epoch),
        ),
      ).toEqual(new Set([1, 2, 3]));
      // Every frame, from the cold tail through both replacement streams:
      // no old change borrowed this reply and the real one stayed below it.
      const misplaced = painted.find(({ visible }) => {
        const ordered = visible.toSorted((a, b) => a.y - b.y);
        const index = ordered.findIndex(
          (row) => row.id === "assistant:row-20559-turn",
        );
        return (
          index < 0 ||
          ordered.at(index + 1)?.id !== "row-20560" ||
          !/^Transcript line 20559.*Updated\s+latest$/s.test(
            ordered[index].text,
          ) ||
          ordered.some(
            (row) => row.text.includes("old-") || row.text.includes("skills"),
          )
        );
      });
      expect(misplaced).toBeUndefined();
    },
  );

  test(
    "worker changes keep their place through a silent reply's empty answer" +
      indexQuery,
    async ({ page }, info) => {
      await page.goto(
        fixture("courier-old-chat-eye") +
          "?held=1&history=new&resetRows=94&silentWorker=1" +
          indexQuery,
      );
      await page.waitForFunction(() => "__resetTile" in window);
      await page.evaluate(() => window.__resetTile.startRunning());
      await ready(page, "focused");
      const track = await record(page);
      await nextFrames(page, 3);
      await page.evaluate(() => window.__resetTile.endSilent());
      await nextFrames(page, 4);
      await page.evaluate(() => window.__resetTile.hideSilent());
      await nextFrames(page, 4);
      const frames = await stop(track, info, "silent-worker");
      for (const { visible } of frames) {
        const rows = visible.toSorted((a, b) => a.y - b.y);
        const prompt = rows.findIndex((r) => r.id === "row-92");
        expect(prompt).toBeGreaterThanOrEqual(0);
        expect(rows.at(prompt + 1)?.text).toMatch(/Updated\s+during/);
      }
    },
  );

  for (const live of [true, false])
    test(
      "worker changes keep their place as a steer grows a second piece before its index entry, live delta " +
        String(live) +
        indexQuery,
      async ({ page }, info) => {
        await page.goto(
          fixture("courier-old-chat-eye") +
            "?held=1&history=new&resetRows=20262&workerSteer=1" +
            indexQuery +
            (live ? "&livePiece=1" : ""),
        );
        await page.waitForFunction(() => "__resetTile" in window);
        await page.evaluate(() => window.__resetTile.workerPiece(false));
        await ready(page, "focused");
        await finish(page, "burst");
        await park(page, "end");
        const track = await record(page);
        await nextFrames(page, 3);
        await page.evaluate(() => window.__resetTile.workerPiece(true));
        await nextFrames(page, 4);
        await page.evaluate(() => window.__resetTile.indexPiece());
        await nextFrames(page, 4);
        const frames = await stop(track, info, "worker-steer");
        expect(
          frames.some((f) => f.index[1] === 20263 && f.index[3] === false),
        ).toBe(true);
        for (const frame of frames) {
          const rows = frame.visible.toSorted((a, b) => a.y - b.y);
          expect(
            rows
              .filter((r) => r.text.includes("Updated"))
              .map((r) => r.text.trim()),
          ).toEqual([
            expect.stringMatching(/Updated\s+latest/),
            expect.stringMatching(/Updated\s+during/),
          ]);
          expect(rows.at(-2)?.id).toBe("row-20261");
          expect(rows.at(-1)?.id).toBe(
            live && frame.index[1] === 20263
              ? "assistant:row-20260-turn:part:1"
              : "worker-skills:row-20261",
          );
        }
      },
    );
}

async function expectNoMoreReads(page: Page, expected: number[][]) {
  // A quiet store can still have a viewport replan due. Require its settled
  // signal past VIEWPORT_SETTLE_MS on the same clock as chat-session-store.
  const deadline = await page.evaluate(() => performance.now() + 100);
  const settled = await page.evaluateHandle<() => boolean>(`
    import("/src/lib/registries/chat-session-registry.ts").then(({ __getChatSessionRegistryForTests }) => {
      const session = __getChatSessionRegistryForTests().peek(
        "epic-old-chat-eye", "chat-old-chat-eye", "host-old-chat-eye",
      );
      const store = session.transcripts?.storeOf("focused") ?? session.store;
      return () => store.getState().transcriptReadsSettled;
    })
  `);
  await page.waitForFunction(
    ({ count, deadline, settled }) =>
      window.__resetTile.state().pages.length !== count ||
      (performance.now() > deadline && settled()),
    { count: expected.length, deadline, settled },
  );
  await settled.dispose();
  await nextFrames(page, 2);
  expect(await page.evaluate(() => window.__resetTile.state().pages)).toEqual(
    expected,
  );
}

test("Focused fills a silent tail on the full index one bounded page at a time and pauses when hidden", async ({
  page,
}) => {
  await page.goto(
    fixture("courier-old-chat-eye") +
      "?held=1&history=new&resetRows=392&fullIndex=1&quietTail=0",
  );
  await page.waitForFunction(() => "__resetTile" in window);
  await page.evaluate(() => window.__resetTile.start());
  await page.waitForFunction(() => window.__resetTile.state().held > 0);
  const state = () => page.evaluate(() => window.__resetTile.state());
  expect((await state()).pages).toEqual([[356, 384]]);
  await page.evaluate(() => window.__resetTile.show(false));
  await nextFrames(page, 3);
  await finish(page, "burst");
  await expectNoMoreReads(page, [[356, 384]]);
  await page.evaluate(() => window.__resetTile.show(true));
  await expect(
    page.locator('[data-row-key="assistant:row-211-turn"]'),
  ).toBeVisible();
  await nextFrames(page, 6);
  const { pages, peak } = await state();
  expect(peak).toBe(1);
  expect(pages.slice(0, 5)).toEqual(
    Array.from({ length: 5 }, (_, i) => [356 - i * 29, 384 - i * 29]),
  );
  expect(pages.length).toBeLessThanOrEqual(8);
  await expectNoMoreReads(page, pages);
});

test("Focused opens a shared window at its one reply while the earlier page is held", async ({
  page,
}) => {
  await page.goto(
    fixture("courier-old-chat-eye") +
      "?held=1&history=new&resetRows=393&fullIndex=1&quietTail=1",
  );
  await page.waitForFunction(() => "__resetTile" in window);
  await page.evaluate(() => window.__resetTile.start());
  await ready(page, "focused");
  const reply = page.locator('[data-row-key="assistant:row-392-turn"]');
  await expect(reply).toBeVisible();
  await expect(reply).toBeInViewport();
  const { pages, held } = await page.evaluate(() => window.__resetTile.state());
  expect(held).toBe(1);
  expect(pages).toEqual([[356, 384]]);
});

for (const replies of [1, 18])
  test(
    "Focused on a full index only reads past silent turns while a placeholder is visible, replies " +
      String(replies),
    async ({ page }) => {
      await page.goto(
        fixture("courier-old-chat-eye") +
          "?held=1&history=new&resetRows=392&fullIndex=1&quietTail=" +
          String(replies),
      );
      await page.waitForFunction(() => "__resetTile" in window);
      await page.evaluate(() => window.__resetTile.start());
      await ready(page, "focused");
      if (replies === 1) {
        await nextFrames(page, 4);
        const { pages } = await page.evaluate(() => window.__resetTile.state());
        expect(pages).toEqual([[355, 383]]);
      } else await expectNoMoreReads(page, []);
    },
  );

for (const settled of ["unfolded", "new"] as const) {
  test(`late facts: reading wins over a parked restore when history becomes ${settled}`, async ({
    page,
  }) => {
    await page.goto(
      fixture("courier-old-chat-eye") +
        "?held=1&history=none&parkHistory&resetRows=900&fullIndex=1&leftAt=row-100",
    );
    await page.waitForFunction(() => "__resetTile" in window);
    await page.evaluate(() => window.__resetTile.start());
    await page.waitForFunction(() =>
      window.__resetTile
        .state()
        .pages.some(([from, to]) => from <= 100 && to >= 100),
    );
    // The cold saved row may gate the opening of the Detailed pane. A
    // change to Focused releases it without waiting for the old read.
    const pane = page.locator(scroll);
    await page.evaluate(
      (state) => window.__eyeProbe?.settleHistory(state, false),
      settled,
    );
    await expect(page.getByTestId("chat-history-issue-notice")).toHaveCount(0);
    await expect(pane).toBeVisible();
    await expect(
      pane.getByText("Transcript line 899", { exact: true }),
    ).toBeInViewport();
    await nextFrames(page, 8);
    const before = await pane.evaluateHandle((n) => n);
    // Scroll to a loaded question shared by both views before the held range
    // answers. Real wheel ownership supersedes the saved row.
    await pane.evaluate((node) => {
      const move = node.scrollHeight - node.clientHeight - node.scrollTop - 720;
      node.dispatchEvent(
        new WheelEvent("wheel", { deltaY: move, bubbles: true }),
      );
      node.scrollBy(0, move);
    });
    await expect(pane).toHaveAttribute("data-scroll-mode", "free-scrolling");
    await nextFrames(page, 12);
    const line = await pane.evaluate((node) => {
      const top = node.getBoundingClientRect().top;
      return Array.from(node.querySelectorAll("p")).find((el) => {
        const delta = el.getBoundingClientRect().top - top;
        return (
          delta > 10 &&
          delta < 410 &&
          el.textContent.startsWith("Transcript line ")
        );
      })?.textContent;
    });
    if (!line) throw new Error("expected a visible loaded line");
    const visible = pane.getByText(line, { exact: true });
    await expect(visible).toBeInViewport();
    const y = await visible.evaluate((n) => n.getBoundingClientRect().top);
    await finish(page, "burst");
    await nextFrames(page, 10);
    expect(await before.evaluate((n) => n.isConnected)).toBe(true);
    await expect(visible).toBeInViewport();
    expect(
      Math.abs(
        (await visible.evaluate((n) => n.getBoundingClientRect().top)) - y,
      ),
    ).toBeLessThanOrEqual(2);
    await page.evaluate(() => window.__resetTile.show(false));
    await nextFrames(page, 3);
    await page.evaluate(() => window.__resetTile.show(true));
    await nextFrames(page, 6);
    await expect(visible).toBeInViewport();
    await page.evaluate(() => window.__resetTile.remount());
    await nextFrames(page, 12);
    await expect(visible).toBeInViewport();
    expect(
      Math.abs(
        (await visible.evaluate((n) => n.getBoundingClientRect().top)) - y,
      ),
    ).toBeLessThanOrEqual(2);
  });
}
