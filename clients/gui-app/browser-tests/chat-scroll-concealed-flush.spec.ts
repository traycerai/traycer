import { expect, test, type Page } from "@playwright/test";
import {
  expectAtRest,
  expectPositionKept,
  readView,
  settle,
  startTimeline,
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
  return view;
}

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

    await page.evaluate(() => {
      const method: unknown = Reflect.get(
        window.__chatScrollProbe,
        "remountMoved",
      );
      if (typeof method !== "function") throw new Error("no remountMoved");
      Reflect.apply(method, window.__chatScrollProbe, []);
    });
    await nextFrames(page, 3);
    await expectPositionKept(page, before, "after remount");
  });
});

// Production's windowed line: cold spans are evicted while the tile is
// concealed, then a structural flush reaches it.
for (const latencyMs of [0, 600]) {
  test(`windowed: detached, hide collapse, evictCold${latencyMs > 0 ? ` with ${String(latencyMs)}ms hydration` : ""}, structural flush while hidden, show -> saved and position kept`, async ({
    page,
  }) => {
    await page.setViewportSize({ width: 900, height: 700 });
    await page.goto(`${fixture("chat-scroll-model")}?line=windowed`);
    await transcriptMounted(page);
    await withTimeline(page, async () => {
      const before = await detach(page);
      await page.evaluate(() => window.__chatScrollProbe.hide("collapse"));
      await nextFrames(page, 6);
      const savedBeforeFlush = await readSaved(page);
      expect(savedBeforeFlush, "the hide published a position").not.toBeNull();

      await page.evaluate((ms) => {
        window.__chatScrollProbe.setHydrationLatency(ms);
        window.__chatScrollProbe.evictCold();
      }, latencyMs);
      await nextFrames(page, 6);
      await flushWhileHidden(page);
      await nextFrames(page, 3);
      expect
        .soft(
          await readSaved(page),
          `flush after eviction while collapse-hidden changed the saved position; view before hide ${JSON.stringify(before)}`,
        )
        .toEqual(savedBeforeFlush);

      await page.evaluate(() => {
        window.__chatScrollProbe.setHydrationLatency(0);
        window.__chatScrollProbe.show();
      });
      await expectPositionKept(page, before, "after show");
    });
  });
}
