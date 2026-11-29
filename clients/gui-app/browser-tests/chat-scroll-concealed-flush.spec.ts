import { expect, test, type Page } from "@playwright/test";
import {
  expectAtRest,
  expectPositionKept,
  readView,
  settle,
  startTimeline,
  STRICT_BOTTOM_PX,
  transcriptMounted,
  type ChatScrollView,
} from "./support/chat-scroll-oracle";
import { fixture, nextFrames, wheelsDelivered } from "./support/fixtures";

/**
 * A structural move (`flushChatTabViewportHandoff`) reaches a tile whose
 * surface is concealed. The capture behind it has no visibility guard, so a
 * collapsed box (`display:none`: no height, `scrollTop` reset) must not
 * overwrite the position the hide published; a box that kept its geometry
 * (`visibility:hidden`) is the control. The flush runs through the real module
 * the fixture's tile registered with.
 */

type HideKind = "intact" | "collapse";

interface Saved {
  readonly mode: string;
  readonly anchorMessageId: string | null;
  readonly offset: number;
}

async function wheelUp(page: Page, deltaYs: readonly number[]): Promise<void> {
  const box = await page
    .locator('[data-testid="chat-messages-scroll"]')
    .boundingBox();
  if (box === null) throw new Error("no scroll node");
  await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
  await wheelsDelivered(
    page,
    deltaYs.map((deltaY) => ({ deltaX: 0, deltaY })),
    0,
  );
}

/** The reader wheels into the middle of the transcript and rests there. */
async function detach(page: Page): Promise<ChatScrollView> {
  await wheelUp(page, [-1500]);
  const view = await settle(page, 12);
  if (view.mode !== "free-scrolling") {
    throw new Error(`could not detach: mode=${String(view.mode)}`);
  }
  if (view.scrollTop <= 0 || view.fromEnd <= STRICT_BOTTOM_PX) {
    throw new Error(
      `not mid-transcript: scrollTop=${String(view.scrollTop)} fromEnd=${String(view.fromEnd)}`,
    );
  }
  return view;
}

const scrollNodeHeight = (page: Page): Promise<number | null> =>
  page.evaluate(
    () =>
      document.querySelector('[data-testid="chat-messages-scroll"]')
        ?.clientHeight ?? null,
  );

const readSaved = (page: Page): Promise<Saved | null> =>
  page.evaluate(() => window.__chatScrollProbe.saved());

async function flushWhileHidden(page: Page): Promise<void> {
  await page.evaluate(`(async () => {
    const { flushChatTabViewportHandoff } = await import(
      "/src/stores/chats/chat-tab-viewport-handoff.ts"
    );
    flushChatTabViewportHandoff([window.__chatScrollProbe.instanceId()]);
  })()`);
}

const open = async (page: Page): Promise<void> => {
  await page.setViewportSize({ width: 900, height: 700 });
  await page.goto(fixture("chat-scroll-model"));
  await transcriptMounted(page);
};

/** Runs a scenario with a frame timeline, and appends its tail to a failure. */
async function withTimeline(
  page: Page,
  body: () => Promise<void>,
): Promise<void> {
  const stop = await startTimeline(page);
  try {
    await body();
  } catch (error) {
    const lines = (await stop()).split("\n").slice(-60);
    const message = error instanceof Error ? error.message : String(error);
    throw new Error(`${message}\n  TIMELINE\n${lines.join("\n")}`, {
      cause: error,
    });
  }
}

/**
 * Hides `kind`, flushes while concealed, and compares the saved position with
 * what the hide published. The comparison is soft: a wrong save is reported
 * and the scenario still shows the tile, so the position the reader comes back
 * to is judged too.
 */
async function hideFlushed(
  page: Page,
  kind: HideKind,
  before: ChatScrollView,
): Promise<void> {
  await page.evaluate((k) => window.__chatScrollProbe.hide(k), kind);
  await nextFrames(page, 6);
  const hiddenHeight = await scrollNodeHeight(page);
  if (kind === "collapse") {
    expect(hiddenHeight, "a collapse hide leaves no box").toBe(0);
  } else {
    expect(hiddenHeight, "an intact hide keeps its box").toBeGreaterThan(0);
  }
  const hiddenGeometry = await readView(page).catch(() => null);
  const savedBeforeFlush = await readSaved(page);
  expect(savedBeforeFlush, "the hide published a position").not.toBeNull();
  await flushWhileHidden(page);
  await nextFrames(page, 3);
  expect
    .soft(
      await readSaved(page),
      `flush while ${kind}-hidden changed the saved position; view before hide ${JSON.stringify(before)}, while hidden ${JSON.stringify(hiddenGeometry)}`,
    )
    .toEqual(savedBeforeFlush);
}

const HIDE_KINDS: readonly HideKind[] = ["collapse", "intact"];

for (const kind of HIDE_KINDS) {
  test(`legacy: detached, hide ${kind}, structural flush while hidden, show -> saved and position kept`, async ({
    page,
  }) => {
    await open(page);
    await withTimeline(page, async () => {
      const before = await detach(page);
      await hideFlushed(page, kind, before);
      await page.evaluate(() => window.__chatScrollProbe.show());
      await expectPositionKept(page, before, "after show");
    });
  });
}

// The hidden box keeps its layout, so the viewport can really move while the
// tile is concealed (a native scroll on a non-zero box, which the browser
// reports as an ordinary scroll event). The flush then has a NEW coordinate to
// capture; a capture that skips every hidden tile would keep the old one.
test("legacy: detached, hide intact, the hidden viewport moves, structural flush -> the new coordinate is saved", async ({
  page,
}) => {
  await open(page);
  await withTimeline(page, async () => {
    const before = await detach(page);
    await page.evaluate(() => window.__chatScrollProbe.hide("intact"));
    await nextFrames(page, 6);
    expect(await scrollNodeHeight(page)).toBeGreaterThan(0);
    const savedBeforeMove = await readSaved(page);
    expect(savedBeforeMove, "the hide published its coordinate").not.toBeNull();

    const target = before.scrollTop >= 800 ? -600 : 600;
    await page.evaluate((delta) => {
      const node = document.querySelector<HTMLElement>(
        '[data-testid="chat-messages-scroll"]',
      );
      if (node === null) throw new Error("no scroll node");
      node.scrollTop += delta;
    }, target);
    await nextFrames(page, 6);
    const moved = await readView(page);
    expect(moved.scrollTop, "the hidden viewport moved").not.toBe(
      before.scrollTop,
    );
    if (moved.reading === null || moved.reading.messageId === null) {
      throw new Error("the moved hidden viewport has no reading row");
    }
    expect(
      await readSaved(page),
      "hidden scroll has not saved the move",
    ).toEqual(savedBeforeMove);

    await flushWhileHidden(page);
    await nextFrames(page, 3);
    const saved = await readSaved(page);
    expect(saved, "the flush captured the moved coordinate").not.toEqual(
      savedBeforeMove,
    );
    // The saved row is not required to be the first row the viewport crosses
    // (the capture's reading line sits below the top edge); its saved offset
    // must be where that row really is in the hidden, laid-out viewport.
    const anchorId = saved?.anchorMessageId ?? null;
    expect(anchorId, "the flush saved a row").not.toBeNull();
    const anchorTop = await page.evaluate(
      (id) => (id === null ? null : window.__chatScrollProbe.rowTop(id)),
      anchorId,
    );
    expect(anchorTop, "the saved row is laid out").not.toBeNull();
    expect(
      Math.abs((anchorTop ?? 0) - (saved?.offset ?? Number.NaN)),
      "the saved offset is the saved row's real top in the moved viewport",
    ).toBeLessThanOrEqual(1);

    await page.evaluate(() => window.__chatScrollProbe.show());
    await expectPositionKept(page, moved, "after show");
  });
});

test("legacy: following, hide collapse, structural flush while hidden, show -> still the tail", async ({
  page,
}) => {
  await open(page);
  await withTimeline(page, async () => {
    const before = await readView(page);
    expect(before.mode).toBe("following-end");
    await hideFlushed(page, "collapse", before);
    await page.evaluate(() => window.__chatScrollProbe.show());
    await expectAtRest(page, { kind: "tail" }, "after show");
  });
});

// The reader legitimately sits at the very top: the flush must keep row 0 for
// them, so a guard cannot be satisfied by never saving the first row.
test("legacy: at the real top, hide collapse, structural flush while hidden, show and remount -> still the first row", async ({
  page,
}) => {
  await open(page);
  await withTimeline(page, async () => {
    await wheelUp(
      page,
      Array.from({ length: 12 }, () => -3000),
    );
    const before = await settle(page, 12);
    expect(before.scrollTop).toBe(0);
    expect(before.mode).toBe("free-scrolling");
    await hideFlushed(page, "collapse", before);
    await page.evaluate(() => window.__chatScrollProbe.show());
    await expectPositionKept(page, before, "after show");

    const oldNode = await page.evaluateHandle(() =>
      document.querySelector('[data-testid="chat-messages-scroll"]'),
    );
    await page.evaluate(() => {
      const method: unknown = Reflect.get(
        window.__chatScrollProbe,
        "remountMoved",
      );
      if (typeof method !== "function") throw new Error("no remountMoved");
      Reflect.apply(method, window.__chatScrollProbe, []);
    });
    await page.waitForFunction((old) => {
      const current = document.querySelector(
        '[data-testid="chat-messages-scroll"]',
      );
      return (
        old !== null && !old.isConnected && current !== null && current !== old
      );
    }, oldNode);
    await expectPositionKept(page, before, "after remount");
  });
});

// Production's windowed line: a distant span the reader warmed is evicted
// while the tile is concealed, then a structural flush reaches it.
const hydratedOrdinals = (
  page: Page,
  messageId: string,
): Promise<{ readonly ordinal: number | null; readonly covered: boolean }> =>
  page.evaluate((id) => {
    const probe = window.__chatScrollProbe;
    const ordinal = probe.ordinalOf(id);
    const spans = probe.hydratedRange()?.spans ?? [];
    return {
      ordinal,
      covered:
        ordinal !== null &&
        spans.some(
          (span) => span.fromOrdinal <= ordinal && ordinal < span.toOrdinal,
        ),
    };
  }, messageId);

test("windowed: an early span warmed then left, hide collapse, evictCold removes it, structural flush while hidden, show -> saved and position kept", async ({
  page,
}) => {
  await page.setViewportSize({ width: 900, height: 700 });
  await page.goto(`${fixture("chat-scroll-model")}?line=windowed`);
  await page.waitForFunction(
    () =>
      "__chatScrollProbe" in window &&
      window.__chatScrollProbe.line() === "windowed",
    undefined,
    { polling: "raf" },
  );
  await nextFrames(page, 30);
  await settle(page, 12);
  await page.waitForFunction(
    () => window.__chatScrollProbe.pickItems().length > 100,
  );
  await withTimeline(page, async () => {
    // Warm a distant early span through the turn outline, and wait for it.
    const earlyId = await page.evaluate(() => {
      const id = window.__chatScrollProbe.pickItems().at(20);
      if (id === undefined) throw new Error("no pick item 20");
      window.__chatScrollProbe.pick(20);
      return id;
    });
    await page.waitForFunction(
      (id) => {
        const probe = window.__chatScrollProbe;
        const ordinal = probe.ordinalOf(id);
        return (
          ordinal !== null &&
          (probe.hydratedRange()?.spans ?? []).some(
            (span) => span.fromOrdinal <= ordinal && ordinal < span.toOrdinal,
          )
        );
      },
      earlyId,
      { polling: "raf" },
    );

    // Back to the tail, then up into the late middle.
    await page.locator('[aria-label="Scroll to end"]').click();
    await expect
      .poll(async () => (await readView(page)).mode, { timeout: 8_000 })
      .toBe("following-end");
    await settle(page, 12);
    const before = await detach(page);
    const warmed = await hydratedOrdinals(page, earlyId);
    expect(warmed.covered, "the early span is hydrated before the hide").toBe(
      true,
    );

    await page.evaluate(() => window.__chatScrollProbe.hide("collapse"));
    await nextFrames(page, 6);
    expect(await scrollNodeHeight(page)).toBe(0);
    const savedBeforeFlush = await readSaved(page);
    expect(savedBeforeFlush, "the hide published a position").not.toBeNull();

    await page.evaluate(() => window.__chatScrollProbe.evictCold());
    await nextFrames(page, 6);
    const evicted = await hydratedOrdinals(page, earlyId);
    expect(evicted.ordinal, "eviction keeps the row's skeleton identity").toBe(
      warmed.ordinal,
    );
    expect(evicted.covered, "evictCold removed the early span").toBe(false);

    await flushWhileHidden(page);
    await nextFrames(page, 3);
    expect
      .soft(
        await readSaved(page),
        `flush after eviction while collapse-hidden changed the saved position; view before hide ${JSON.stringify(before)}`,
      )
      .toEqual(savedBeforeFlush);

    await page.evaluate(() => window.__chatScrollProbe.show());
    await expectPositionKept(page, before, "after show");
  });
});
