import {
  expect,
  test,
  type Browser,
  type JSHandle,
  type Page,
  type TestInfo,
} from "@playwright/test";
import { fixture, nextFrames } from "./support/fixtures";
import { installFrameReader } from "./support/painted-frames";

type View = "focused" | "detailed";
type Delivery = "burst" | "frame";
type Place = "above" | "end";
declare global {
  interface Window {
    readonly __resetTile: {
      start(): void;
      startRunning(): void;
      workerPiece(append: boolean): void;
      indexPiece(): void;
      endSilent(): void;
      hideSilent(): void;
      startSplit(): void;
      acceptSteer(): void;
      publishRunning(revision: 1 | 2 | 3 | 4): void;
      finish(delivery: Delivery): Promise<void>;
      retains(rowId: string): boolean;
      reset(): void;
      reconnect(): void;
      show(value: boolean): void;
      remount(): void;
      mount(instanceId: string | null): void;
      accept(): void;
      beginReply(): void;
      providerKey(): void;
      split(): void;
      delta(index: number): void;
      settle(): void;
      state(): {
        epoch: number;
        through: number;
        count: number;
        snapshotCount: number;
        pages: number[][];
        peak: number;
        held: number;
        rangesHeld: number;
        sentId: string | null;
        log: string[];
        trace: string[][];
        index: (number | boolean)[];
      };
    };
  }
}
interface Drawn {
  id: string;
  text: string;
  y: number;
}
interface Frame {
  listHeight: number;
  mounted: number;
  top: number;
  height: number;
  banner: number;
  width: number;
  index: (number | boolean)[];
  frame: number;
  ms: number;
  epoch: number;
  through: number;
  end: number;
  ph: number;
  ordinals: number[];
  sentId: string | null;
  visible: Drawn[];
}
const rows = 34000;
const scroll = '[data-testid="chat-messages-scroll"]';
async function record(page: Page) {
  await installFrameReader(page);
  return page.evaluateHandle(() => {
    const frames: Frame[] = [];
    function rowText(el: HTMLElement) {
      const text = el.innerText;
      // A partial day's first row can start with a date and a paragraph break.
      const heading = el.querySelector<HTMLElement>(
        ":scope > [data-courier-day-heading]:first-child",
      );
      if (!heading) return text;
      const prefix = heading.innerText + "\n";
      return text.startsWith(prefix)
        ? text.slice(prefix.length).replace(/^\n/, "")
        : text;
    }
    function readRows(n: HTMLElement | null, box: DOMRect | undefined) {
      const visible: Drawn[] = [];
      const ordinals: number[] = [];
      let ph = 0;
      if (n && box)
        for (const el of n.querySelectorAll<HTMLElement>(
          '[data-row-key],[data-testid="chat-transcript-placeholder-row"]',
        )) {
          const rect = el.getBoundingClientRect();
          if (
            rect.bottom <= box.top ||
            rect.top >= box.bottom ||
            rect.height === 0 ||
            !el.checkVisibility({
              opacityProperty: true,
              visibilityProperty: true,
            })
          )
            continue;
          const id = el.dataset.rowKey;
          if (!id) {
            ph++;
            ordinals.push(Number(el.dataset.ordinal));
          } else visible.push({ id, text: rowText(el), y: rect.top - box.top });
        }
      return { visible, ph, ordinals };
    }
    const stop = window.__inEveryFrame((frame) => {
      const n = document.querySelector<HTMLElement>(
        '[data-testid="chat-messages-scroll"]',
      );
      const box = n?.getBoundingClientRect();
      const { visible, ph, ordinals } = readRows(n, box);
      const { epoch, through, sentId, index } = window.__resetTile.state();
      if (frames.at(-1)?.frame === frame) frames.pop();
      const banner = document.querySelector<HTMLElement>(
        '[data-testid="chat-composer-reconnecting"]',
      );
      const notice = banner
        ? banner.getBoundingClientRect().height +
          parseFloat(getComputedStyle(banner).marginBottom)
        : 0;
      frames.push({
        listHeight: n?.scrollHeight ?? 0,
        mounted: n?.querySelectorAll("[data-row-key]").length ?? 0,
        top: box?.top ?? 0,
        height: box?.height ?? 0,
        width: innerWidth,
        banner: notice,
        index,
        frame,
        ms: performance.now(),
        epoch,
        through,
        sentId,
        end: n ? n.scrollHeight - n.clientHeight - n.scrollTop : -1,
        ph,
        visible,
        ordinals,
      });
    });
    return {
      first: () => frames[0],
      finish() {
        stop();
        return frames;
      },
    };
  });
}

type Recording = JSHandle<{ first(): Frame; finish(): Frame[] }>;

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
async function stop(track: Recording, info: TestInfo, name: string) {
  const frames = await track.evaluate((recording) => recording.finish());
  await track.dispose();
  await info.attach(name, {
    body: JSON.stringify(frames),
    contentType: "application/json",
  });
  expect(frames.length).toBeGreaterThan(2);
  return frames;
}
function summarize(frames: Frame[]) {
  const first = frames[0];
  const anchor = first.visible
    .toSorted((a, b) => a.y - b.y)
    .find((r) => r.y >= 0);
  if (!anchor) throw new Error("No visible row on the control frame");
  const ys = frames.map((f) => f.visible.find((r) => r.id === anchor.id)?.y);
  const original = first.visible.filter((r) => r.y >= 0);
  const missing = frames.filter((f) =>
    original.some((row) => !f.visible.some((r) => r.id === row.id)),
  ).length;
  const changed = frames.filter((f) =>
    original.some((row) =>
      f.visible.some((r) => r.id === row.id && r.text !== row.text),
    ),
  ).length;
  return {
    frames: frames.length,
    initialEnd: first.end,
    anchor: anchor.id,
    placeholders: frames.filter((f) => f.ph > 0).length,
    maxPh: Math.max(...frames.map((f) => f.ph)),
    blank: frames.filter((f) => !f.visible.some((r) => r.text.trim())).length,
    doubled: frames.filter(
      (f) => new Set(f.visible.map((r) => r.id)).size !== f.visible.length,
    ).length,
    missing,
    changed,
    drift: Math.max(...ys.map((y) => Math.abs((y ?? anchor.y) - anchor.y))),
  };
}
function checkStationary(
  frames: Frame[],
  label: string,
  followingReconnect: boolean,
) {
  const result = summarize(frames);

  expect.soft(result, label).toMatchObject({
    placeholders: 0,
    blank: 0,
    doubled: 0,
    missing: 0,
    changed: 0,
  });
  // When following the end, the composer takes room for the reconnect
  // notice. Only discount the measured height while its inset changes.
  // The scroll padding tracks that change one paint later.
  const original = frames[0].visible.filter((r) => r.y >= 0);
  const drift = frames.map((f, i) => {
    const offsets = original.map((row) => {
      const current = f.visible.find((r) => r.id === row.id);
      return current ? current.y - row.y : Number.POSITIVE_INFINITY;
    });
    const movement = (inset: number) =>
      Math.max(...offsets.map((offset) => Math.abs(offset + inset)));
    if (!followingReconnect) return movement(0);
    const previous = frames[i - 1]?.banner ?? 0;
    return Math.min(movement(previous), movement(f.banner));
  });
  expect.soft(Math.max(...drift), label).toBeLessThanOrEqual(1);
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
for (const view of views)
  for (const place of places) {
    test(`tile reindex ${view} ${place}`, async ({ page }, info) => {
      test.setTimeout(150000);
      await open(page, view, "");
      const cold = await record(page);
      await page.evaluate(() => window.__resetTile.start());
      await finish(page, "burst");
      await ready(page, view);
      const initial = await stop(cold, info, "cold");
      const first = initial.findIndex((f) => f.visible.length > 0);
      expect(first).toBeGreaterThanOrEqual(0);
      const coldFrames = initial.slice(first);
      checkStationary(coldFrames, "cold", false);
      await park(page, place);
      const track = await record(page);
      await nextFrames(page, 2);
      for (let i = 0; i < 3; i++) await interrupt(page, "reset");
      await checkRetainedAnchor(track);
      await finish(page, "frame");
      const frames = await stop(track, info, "resets");
      const resetState = await page.evaluate(() => window.__resetTile.state());
      expect(resetState.index[3]).toBe(true);
      expect(resetState.epoch).toBe(4);
      expect(resetState.through).toBe(rows);
      expect(frames.some((f) => f.through < rows && f.epoch === 4)).toBe(true);
      if (place === "above") expect(frames[0].end).toBeGreaterThan(1000);
      checkStationary(frames, "interrupted reindex", false);
      const reconnect = await record(page);
      await nextFrames(page, 2);
      await interrupt(page, "reconnect");
      const beforeGap = await page.evaluate(
        () => window.__resetTile.state().snapshotCount,
      );
      await finish(page, "burst");
      const state = await page.evaluate(() => window.__resetTile.state());
      expect(state.epoch).toBe(4);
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

      const remount = await record(page);
      await nextFrames(page, 2);
      await page.evaluate(() => window.__resetTile.remount());
      await nextFrames(page, 2);
      await finish(page, "burst");
      await ready(page, view);
      checkStationary(await stop(remount, info, "remount"), "remount", false);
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
    await interrupt(page, "split");
    for (const part of [1, 2, 3]) {
      await page.evaluate((i) => window.__resetTile.delta(i), part);
      await nextFrames(page, 3);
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
    const {
      frames: sampleCount,
      placeholders,
      maxPh,
      blank,
      doubled,
    } = summarize(frames);
    const result = { frames: sampleCount, placeholders, maxPh, blank, doubled };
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
    expect.soft(sent).toContain(1);
    expect.soft(Math.max(...sent)).toBe(1);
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
  test(`tile keeps the reading row during a running reply in ${view}`, async ({
    page,
  }, info) => {
    test.setTimeout(120000);
    await open(page, view, "");
    await page.evaluate(() => window.__resetTile.start());
    await finish(page, "burst");
    await ready(page, view);
    await park(page, "above");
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
          "?held=1&history=new&resetRows=40623&workerHistory=1" +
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
          (row) => row.id === "assistant:row-40559-turn",
        );
        return (
          index < 0 ||
          ordered.at(index + 1)?.id !== "row-40560" ||
          !/^Transcript line 40559.*Updated\s+latest$/s.test(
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
