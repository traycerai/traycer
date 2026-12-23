import { expect, test, type Page } from "@playwright/test";
import { settle } from "./support/chat-scroll-oracle";
import { fixture, nextFrames } from "./support/fixtures";

/**
 * A tab reopened over a long chat cold: the tail snapshot and a skeleton that
 * streams in chunks. The reader saved a position inside a turn the list cannot
 * name yet. The rule: restore it exactly, or follow the latest; never sit at
 * the top.
 */

const VIEWPORT = { width: 900, height: 700 };
const TURNS = 400;
const SPLIT_TURN = 200;
const OWNER = `assistant:turn-${String(SPLIT_TURN)}`;
const SAVED_OFFSET = -120;
const SCROLL = '[data-testid="chat-messages-scroll"]';
/** Rows above this offset of the top are "the first message". */
const NEAR_TOP_PX = 200;

interface Seed {
  readonly mode: "free-scrolling";
  readonly anchorMessageId: string;
  readonly anchorRowKey: string;
  readonly anchorIndex: number;
  readonly offset: number;
}

const PART_ANCHOR: Seed = {
  mode: "free-scrolling",
  anchorMessageId: `${OWNER}#message-${String(2 * SPLIT_TURN + 1)}:text-2`,
  anchorRowKey: OWNER,
  anchorIndex: 410,
  offset: SAVED_OFFSET,
};
const OWNER_NEVER_NAMED: Seed = {
  mode: "free-scrolling",
  anchorMessageId: "assistant:no-such-turn#x",
  anchorRowKey: "assistant:no-such-turn",
  anchorIndex: 81,
  offset: -60,
};
/** A turn whose reply is one row of 14 paragraphs, far above the tail the
 *  snapshot keeps hydrated. */
const LONG_ROW = "assistant:turn-202";
const LONG_ROW_ANCHOR: Seed = {
  mode: "free-scrolling",
  anchorMessageId: LONG_ROW,
  anchorRowKey: LONG_ROW,
  anchorIndex: 414,
  offset: -400,
};
const SEGMENT_GONE: Seed = {
  mode: "free-scrolling",
  anchorMessageId: `${OWNER}#gone-seg`,
  anchorRowKey: OWNER,
  anchorIndex: 410,
  offset: SAVED_OFFSET,
};

interface Frame {
  readonly top: number;
  readonly fromEnd: number;
  readonly mode: string | null;
  readonly pending: boolean;
  readonly complete: boolean;
  /** The skeleton names the saved row. */
  readonly named: boolean;
}

declare global {
  interface Window {
    /** Written by `startSampling`. */
    __coldReturnStop?: () => Frame[];
  }
}

/** The mount sequence of a tab reopened in a new renderer session: the page
 *  loads with the tab withheld, the saved position is seeded, then it opens. */
async function coldMount(
  page: Page,
  seed: Seed,
  splitTurn: number,
  skeletonFirst: boolean | "proofSession" | "earlyProofSession",
): Promise<void> {
  await loadWithheld(
    page,
    splitTurn,
    skeletonFirst !== false && skeletonFirst !== "earlyProofSession",
    skeletonFirst === "proofSession" || skeletonFirst === "earlyProofSession",
  );
  await openWithheld(page, seed, "answered");
}

/** The page of a tab reopened in a new renderer session, loaded with the tab
 *  withheld. */
async function loadWithheld(
  page: Page,
  splitTurn: number,
  skeletonFirst: boolean,
  proofSession: boolean,
): Promise<void> {
  await page.setViewportSize(VIEWPORT);
  await page.goto(
    `${fixture("chat-scroll-model")}?line=windowed&mountLater=1` +
      `&turns=${String(TURNS)}&splitTurn=${String(splitTurn)}` +
      `&skeletonChunkMs=300&tailBytes=512${proofSession ? "&proofSession=1" : ""}`,
  );
  await page.waitForFunction(() => "__chatScrollProbe" in window, undefined, {
    polling: "raf",
  });
  await nextFrames(page, 2);
  if (skeletonFirst) await waitForSkeletonComplete(page);
}

/** Seeds the saved position and opens the withheld tab. With `ranges` held,
 *  every range the tab requests from its first commit on waits for
 *  `releaseRanges`. */
async function openWithheld(
  page: Page,
  seed: Seed,
  ranges: "answered" | "held",
): Promise<void> {
  await page.evaluate(
    ({ saved, hold }) => {
      if (hold) window.__chatScrollProbe.holdRanges();
      window.__chatScrollProbe.seedSaved(saved);
      window.__chatScrollProbe.mountNow();
    },
    { saved: seed, hold: ranges === "held" },
  );
}

/** One reading per painted frame from the moment the tab has a scroll node. */
async function startSampling(page: Page): Promise<() => Promise<Frame[]>> {
  await page.evaluate(() => {
    const frames: Frame[] = [];
    let running = true;
    const tick = (): void => {
      if (!running) return;
      const probe = window.__chatScrollProbe;
      const g = probe.geometry();
      const w = probe.windowState();
      if (g !== null && w !== null) {
        frames.push({
          top: g.scrollTop,
          fromEnd: g.scrollHeight - g.clientHeight - g.scrollTop,
          mode: probe.mode(),
          pending: probe.pendingRestore() !== null,
          complete: w.skeletonComplete,
          named: probe.ordinalOf("assistant:turn-200") !== null,
        });
      }
      requestAnimationFrame(tick);
    };
    requestAnimationFrame(tick);
    window.__coldReturnStop = () => {
      running = false;
      return frames;
    };
  });
  return () =>
    page.evaluate(() => {
      const stop = window.__coldReturnStop;
      if (stop === undefined) throw new Error("no sampler");
      return stop();
    });
}

/** The tab is mounted over a skeleton that cannot name the saved row yet: a
 *  change to the fixture that names it at mount fails here, not silently in
 *  the cases below. */
async function expectParkedAtMount(page: Page): Promise<void> {
  await page.waitForFunction(
    () => window.__chatScrollProbe.geometry() !== null,
    undefined,
    { polling: "raf" },
  );
  const state = await page.evaluate((owner) => {
    const probe = window.__chatScrollProbe;
    return {
      pending: probe.pendingRestore() !== null,
      complete: probe.windowState()?.skeletonComplete ?? null,
      ordinal: probe.ordinalOf(owner),
    };
  }, OWNER);
  expect(state.complete, "the skeleton is still streaming at mount").toBe(
    false,
  );
  expect(state.ordinal, "the skeleton has not named the saved row").toBeNull();
  expect(state.pending, "the saved position is waiting at mount").toBe(true);
}

async function waitForSkeletonComplete(page: Page): Promise<void> {
  await page.waitForFunction(
    () => window.__chatScrollProbe.windowState()?.skeletonComplete === true,
    undefined,
    { polling: "raf", timeout: 30_000 },
  );
}

/** Where a list item, by row key (a part included), sits below the top of the
 *  viewport; `null` when it is not drawn. */
function itemTop(page: Page, rowKey: string): Promise<number | null> {
  return page.evaluate(
    ({ selector, key }) => {
      const node = document.querySelector<HTMLElement>(selector);
      const row = node?.querySelector<HTMLElement>(
        `[data-row-key="${CSS.escape(key)}"]`,
      );
      if (node === null || row === null || row === undefined) return null;
      return row.getBoundingClientRect().top - node.getBoundingClientRect().top;
    },
    { selector: SCROLL, key: rowKey },
  );
}

/** Whether the finished skeleton names the saved row. */
function isNamed(page: Page, rowKey: string): Promise<boolean> {
  return page.evaluate(
    (key) => window.__chatScrollProbe.ordinalOf(key) !== null,
    rowKey,
  );
}

/** Frames of a reader waiting on a restore: free-scrolling, within a screenful
 *  of the end. Not the strict edge: a tail row measured after the landing can
 *  push the end away, and nothing follows it while the reader is not
 *  following. A single frame may sit further out while a batch of rows lays
 *  out before the scroll catches up; a reader left away from the end stays
 *  there for many. */
const LAYOUT_TRANSIENT_FRAMES = 2;
function expectParkedAtTail(waiting: readonly Frame[]): void {
  let farRun = 0;
  let longestFarRun = 0;
  for (const f of waiting) {
    expect(f.mode).toBe("free-scrolling");
    farRun = f.fromEnd > VIEWPORT.height ? farRun + 1 : 0;
    longestFarRun = Math.max(longestFarRun, farRun);
  }
  expect(
    longestFarRun,
    "frames in a row further than a screenful from the end",
  ).toBeLessThanOrEqual(LAYOUT_TRANSIENT_FRAMES);
}

function nearTop(frames: readonly Frame[]): Frame[] {
  return frames.filter((f) => f.top < NEAR_TOP_PX);
}

/** The paragraph at the line a restore keeps hold of, 49px down the view. */
function paragraphAtLandingLine(
  page: Page,
): Promise<{ readonly text: string; readonly top: number } | null> {
  return page.evaluate((selector) => {
    const node = document.querySelector<HTMLElement>(selector);
    if (node === null) return null;
    const top = node.getBoundingClientRect().top;
    for (const paragraph of node.querySelectorAll<HTMLElement>("p, li")) {
      const rect = paragraph.getBoundingClientRect();
      if (rect.bottom <= top + 49 || rect.top > top + 149) continue;
      return { text: paragraph.textContent, top: rect.top - top };
    }
    return null;
  }, SCROLL);
}

/** Where the paragraph with this text sits below the top of the viewport;
 *  `null` when it is not drawn. */
function paragraphTop(page: Page, text: string): Promise<number | null> {
  return page.evaluate(
    ({ selector, wanted }) => {
      const node = document.querySelector<HTMLElement>(selector);
      const found = Array.from(
        node?.querySelectorAll<HTMLElement>("p, li") ?? [],
      ).find((paragraph) => paragraph.textContent === wanted);
      return node === null || found === undefined
        ? null
        : found.getBoundingClientRect().top - node.getBoundingClientRect().top;
    },
    { selector: SCROLL, wanted: text },
  );
}

/**
 * The tab unmounts, every row but the last two is evicted while it is gone, and
 * it mounts again. It unmounts at the wider pane, so the position it saves is
 * the one read there, and remounts into one `narrowTo` wide (`null`: the same
 * width). The saved anchor is read in the unmount's commit; whether a restore
 * is waiting and whether `rowKey` is cold are read in the reopen commit's own
 * task, before the host can answer.
 */
function reopenCold(
  page: Page,
  rowKey: string,
  narrowTo: string | null,
): Promise<{
  readonly savedAnchor: string | null;
  readonly waiting: boolean;
  readonly cold: boolean | null;
}> {
  return page.evaluate(
    ({ selector, key, width }) => {
      const probe = window.__chatScrollProbe;
      const range = probe.hydratedRange();
      if (range === null) throw new Error("not on the windowed line");
      const old = document.querySelector(selector);
      probe.setHydrationLatency(300);
      return new Promise<{
        savedAnchor: string | null;
        waiting: boolean;
        cold: boolean | null;
      }>((resolve) => {
        let savedAnchor: string | null = null;
        // Observed in each commit's own task: the narrowing lands before the
        // remount.
        const observer = new MutationObserver(() => {
          const node = document.querySelector(selector);
          if (node === old) return;
          if (node === null) {
            savedAnchor = probe.saved()?.anchorMessageId ?? null;
            if (width !== null) document.body.style.width = width;
            return;
          }
          observer.disconnect();
          resolve({
            savedAnchor,
            waiting: probe.pendingRestore() !== null,
            cold: probe.isPlaceholder(key),
          });
        });
        observer.observe(document.body, { childList: true, subtree: true });
        probe.remountEvicted(range.rowCount - 2);
      });
    },
    { selector: SCROLL, key: rowKey, width: narrowTo },
  );
}

test.describe("a cold return over a saved position the list cannot name yet", () => {
  test("an unavailable saved turn part follows latest after the current index confirms it", async ({
    page,
  }) => {
    test.setTimeout(60_000);
    await page.setViewportSize(VIEWPORT);
    await page.goto(
      `${fixture("chat-scroll-model")}?line=windowed&mountLater=1&turns=${String(TURNS)}&splitTurn=${String(SPLIT_TURN)}&skeletonChunkMs=300&tailBytes=512&incompleteRow=${encodeURIComponent(OWNER)}&proofSession=1`,
    );
    await page.waitForFunction(() => "__chatScrollProbe" in window);
    await waitForSkeletonComplete(page);
    await openWithheld(page, PART_ANCHOR, "held");
    await page.waitForFunction((key) => {
      const probe = window.__chatScrollProbe;
      const ordinal = probe.ordinalOf(key);
      return (
        ordinal !== null &&
        probe.pendingRestore() !== null &&
        probe.frameLog().some((line) => {
          const range = line.match(/ loadRange .* \[(\d+),(\d+)\]$/);
          return (
            range !== null &&
            Number(range[1]) <= ordinal &&
            ordinal <= Number(range[2])
          );
        })
      );
    }, OWNER);
    await page.evaluate(() => window.__chatScrollProbe.releaseRanges());
    await page.waitForFunction(
      () => window.__chatScrollProbe.pendingRestore() === null,
    );
    const view = await settle(page, 20);
    expect(view.mode).toBe("following-end");
    expect(view.fromEnd).toBeLessThanOrEqual(1);
  });
  test("a narrower pane after the landing keeps the block it landed on", async ({
    page,
  }) => {
    await coldMount(page, PART_ANCHOR, SPLIT_TURN, false);
    await waitForSkeletonComplete(page);
    await expect
      .poll(() =>
        page.evaluate(() => window.__chatScrollProbe.pendingRestore() === null),
      )
      .toBe(true);
    await settle(page, 20);
    const landed = await paragraphAtLandingLine(page);
    if (landed === null) throw new Error("no paragraph at the landing line");

    await page.setViewportSize({ width: 600, height: VIEWPORT.height });
    await nextFrames(page, 30);
    await settle(page, 20);

    const after = await paragraphTop(page, landed.text);
    expect(Math.abs((after ?? 9999) - landed.top)).toBeLessThanOrEqual(2);
  });

  test("a part read at another width, cold again at the reopen, keeps the paragraph the reader was reading", async ({
    page,
  }) => {
    await coldMount(page, PART_ANCHOR, SPLIT_TURN, false);
    await waitForSkeletonComplete(page);
    await expect
      .poll(() =>
        page.evaluate(() => window.__chatScrollProbe.pendingRestore() === null),
      )
      .toBe(true);
    await settle(page, 20);
    const landed = await paragraphAtLandingLine(page);
    if (landed === null) throw new Error("no paragraph at the landing line");

    const reopened = await reopenCold(page, OWNER, "600px");
    expect(reopened.waiting, "the saved part is cold at the reopen").toBe(true);

    await expect
      .poll(() =>
        page.evaluate(() => window.__chatScrollProbe.pendingRestore() === null),
      )
      .toBe(true);
    await settle(page, 20);
    const after = await paragraphTop(page, landed.text);
    expect(Math.abs((after ?? 9999) - landed.top)).toBeLessThanOrEqual(2);
  });

  for (const reopen of [
    {
      title:
        "a whole row read at another width, cold again at the reopen, keeps the paragraph the reader was reading",
      narrowTo: "600px",
    },
    {
      title:
        "a whole row cold again at a reopen of the same width keeps the paragraph the reader was reading",
      narrowTo: null,
    },
  ]) {
    test(reopen.title, async ({ page }) => {
      await coldMount(page, LONG_ROW_ANCHOR, SPLIT_TURN, false);
      await waitForSkeletonComplete(page);
      await expect
        .poll(() =>
          page.evaluate(
            () => window.__chatScrollProbe.pendingRestore() === null,
          ),
        )
        .toBe(true);
      await settle(page, 20);
      const landed = await paragraphAtLandingLine(page);
      if (landed === null) throw new Error("no paragraph at the landing line");
      expect(landed.text, "the reader is part way down the row").toMatch(
        /^Reply 405, paragraph ([2-9]|1[0-4])\./,
      );

      const reopened = await reopenCold(page, LONG_ROW, reopen.narrowTo);
      expect(reopened.savedAnchor, "the unmount saved the whole row").toBe(
        LONG_ROW,
      );
      expect(reopened.cold, "the saved row is cold at the reopen").toBe(true);

      await expect
        .poll(() =>
          page.evaluate(
            () => window.__chatScrollProbe.pendingRestore() === null,
          ),
        )
        .toBe(true);
      await settle(page, 20);
      const after = await paragraphTop(page, landed.text);
      expect(Math.abs((after ?? 9999) - landed.top)).toBeLessThanOrEqual(2);
    });
  }

  test("a cold whole row that a complete index removes ends its restore and lets the reader's position save", async ({
    page,
  }) => {
    await loadWithheld(page, SPLIT_TURN, true, false);
    // Held ranges keep the saved row cold until it is gone.
    await openWithheld(page, LONG_ROW_ANCHOR, "held");
    await page.waitForFunction(
      (key) => window.__chatScrollProbe.isPlaceholder(key) === true,
      LONG_ROW,
      { polling: "raf" },
    );
    expect(
      await page.evaluate(
        () => window.__chatScrollProbe.pendingRestore() !== null,
      ),
      "the restore is waiting on the cold row",
    ).toBe(true);

    expect(
      await page.evaluate((key) => {
        const cold = window.__chatScrollProbe.isPlaceholder(key);
        window.__chatScrollProbe.dropTurn(202);
        return cold;
      }, LONG_ROW),
      "the saved row is still cold when its turn is deleted",
    ).toBe(true);
    await page.waitForFunction(
      (key) => {
        const probe = window.__chatScrollProbe;
        return (
          probe.windowState()?.skeletonComplete === true &&
          probe.ordinalOf(key) === null
        );
      },
      LONG_ROW,
      { polling: "raf" },
    );
    await expect
      .poll(() =>
        page.evaluate(() => window.__chatScrollProbe.pendingRestore() === null),
      )
      .toBe(true);
    await page.evaluate(() => window.__chatScrollProbe.releaseRanges());
    await settle(page, 20);

    // The unmount saves the position the reader is left at.
    await page.evaluate(() => window.__chatScrollProbe.remountLater(true));
    await expect
      .poll(() =>
        page.evaluate(
          () => window.__chatScrollProbe.saved()?.anchorMessageId ?? null,
        ),
      )
      .not.toBe(LONG_ROW);
  });

  test("a part of a long turn waits at the tail, then lands exactly", async ({
    page,
  }) => {
    await coldMount(page, PART_ANCHOR, SPLIT_TURN, false);
    const stop = await startSampling(page);
    await expectParkedAtMount(page);
    await waitForSkeletonComplete(page);
    expect(
      await isNamed(page, OWNER),
      "the finished skeleton and the saved row",
    ).toBe(true);
    const view = await settle(page, 20);
    const frames = await stop();

    expect(frames.length).toBeGreaterThan(10);
    expect(nearTop(frames), "no frame sits at the first message").toEqual([]);
    const waiting = frames.filter((f) => f.pending && !f.named);
    expect(waiting.length, "the reader waited").toBeGreaterThan(5);
    expectParkedAtTail(waiting);

    expect(view.mode).toBe("free-scrolling");
    const partTop = await itemTop(page, PART_ANCHOR.anchorMessageId);
    expect(partTop, "the saved part is drawn").not.toBeNull();
    expect(Math.abs((partTop ?? 0) - SAVED_OFFSET)).toBeLessThanOrEqual(1);
  });

  test("a wheel up while it waits retires the restore and the reader stays", async ({
    page,
  }) => {
    await coldMount(page, PART_ANCHOR, SPLIT_TURN, false);
    await expectParkedAtMount(page);
    await nextFrames(page, 10);
    const stop = await startSampling(page);
    await page.mouse.move(450, 300);
    await page.mouse.wheel(0, -500);
    await page.waitForFunction(
      () => window.__chatScrollProbe.pendingRestore() === null,
      undefined,
      { polling: "raf" },
    );
    const moved = await settle(page, 20);
    expect(moved.mode).toBe("free-scrolling");
    expect(moved.fromEnd).toBeGreaterThan(100);
    const before = moved.reading;

    await waitForSkeletonComplete(page);
    expect(
      await isNamed(page, OWNER),
      "the finished skeleton and the saved row",
    ).toBe(true);
    const after = await settle(page, 20);
    const frames = await stop();

    expect(nearTop(frames), "no frame sits at the first message").toEqual([]);
    expect(after.mode).toBe("free-scrolling");
    expect(after.reading?.messageId).toBe(before?.messageId);
    expect(
      Math.abs((after.reading?.offset ?? 0) - (before?.offset ?? 0)),
    ).toBeLessThanOrEqual(2);
    const partTop = await itemTop(page, PART_ANCHOR.anchorMessageId);
    expect(
      partTop === null || Math.abs(partTop - SAVED_OFFSET) > 50,
      "the skeleton finishing does not carry the reader to the saved row",
    ).toBe(true);
  });

  test("an owner the transcript never names waits, then follows the latest", async ({
    page,
  }) => {
    await coldMount(page, OWNER_NEVER_NAMED, SPLIT_TURN, "earlyProofSession");
    const stop = await startSampling(page);
    await expectParkedAtMount(page);
    await waitForSkeletonComplete(page);
    expect(
      await isNamed(page, OWNER_NEVER_NAMED.anchorRowKey),
      "the finished skeleton and the saved row",
    ).toBe(false);
    const view = await settle(page, 20);
    const frames = await stop();

    expect(nearTop(frames), "no frame sits at the first message").toEqual([]);
    const waiting = frames.filter((f) => f.pending && !f.complete);
    expect(waiting.length, "the reader waited").toBeGreaterThan(5);
    expectParkedAtTail(waiting);
    expect(view.mode).toBe("following-end");
    expect(view.fromEnd).toBeLessThanOrEqual(1);
    expect(
      await page.evaluate(() => window.__chatScrollProbe.pendingRestore()),
    ).toBeNull();

    await page.evaluate(() => {
      window.__chatScrollProbe.remountLater(true);
    });
    await nextFrames(page, 10);
    const remounted = await settle(page, 20);
    expect(remounted.mode).toBe("following-end");
    expect(remounted.fromEnd).toBeLessThanOrEqual(1);
    const saved = await page.evaluate(() => window.__chatScrollProbe.saved());
    expect(saved?.anchorMessageId).not.toBe(OWNER_NEVER_NAMED.anchorMessageId);
  });

  test("an owner present without the saved segment follows the latest", async ({
    page,
  }) => {
    await coldMount(page, SEGMENT_GONE, SPLIT_TURN, "earlyProofSession");
    const stop = await startSampling(page);
    await expectParkedAtMount(page);
    await waitForSkeletonComplete(page);
    expect(
      await isNamed(page, OWNER),
      "the finished skeleton and the saved row",
    ).toBe(true);
    const view = await settle(page, 20);
    const frames = await stop();

    expect(nearTop(frames), "no frame sits at the first message").toEqual([]);
    const waiting = frames.filter((f) => f.pending && !f.named);
    expect(waiting.length, "the reader waited").toBeGreaterThan(5);
    expectParkedAtTail(waiting);
    expect(view.mode).toBe("following-end");
    expect(view.fromEnd).toBeLessThanOrEqual(1);
  });

  test("a first-turn owner without a registered session cannot claim destination proof", async ({
    page,
  }) => {
    await page.clock.install();
    const endNavigations: string[] = [];
    page.on("console", (message) => {
      const line = message.text();
      if (line.includes("[transcript] end navigation"))
        endNavigations.push(line);
    });
    const firstTurn = "assistant:turn-0";
    await coldMount(
      page,
      {
        mode: "free-scrolling",
        anchorMessageId: `${firstTurn}#gone-seg`,
        anchorRowKey: firstTurn,
        anchorIndex: 2,
        offset: SAVED_OFFSET,
      },
      0,
      true,
    );
    expect(await isNamed(page, firstTurn)).toBe(true);
    await page.clock.fastForward(65_000);
    const view = await settle(page, 20);
    expect(view.mode).toBe("free-scrolling");
    expect(endNavigations).toHaveLength(0);
    expect(
      await page.evaluate(() => window.__chatScrollProbe.pendingRestore()),
    ).not.toBeNull();
  });

  test("a first-turn owner already named at mount follows the latest, not the top", async ({
    page,
  }) => {
    // Not parked: the skeleton is complete before the tab opens, so the mount
    // lands on the owner row. Turn 0 is the first message of the chat.
    const firstTurn = "assistant:turn-0";
    await coldMount(
      page,
      {
        mode: "free-scrolling",
        anchorMessageId: `${firstTurn}#gone-seg`,
        anchorRowKey: firstTurn,
        anchorIndex: 2,
        offset: SAVED_OFFSET,
      },
      0,
      "proofSession",
    );
    expect(
      await page.evaluate((key) => {
        const witness = Reflect.get(window, "__passiveFixtureWitness") as (
          key: string,
        ) => { registered: boolean; baseline: boolean };
        return witness(key);
      }, firstTurn),
    ).toMatchObject({ registered: true, baseline: true });
    expect(await isNamed(page, firstTurn), "the owner is named at mount").toBe(
      true,
    );
    await page.waitForFunction(
      () => window.__chatScrollProbe.geometry() !== null,
      undefined,
      { polling: "raf" },
    );
    const view = await settle(page, 20);

    expect(view.mode).toBe("following-end");
    expect(view.fromEnd).toBeLessThanOrEqual(1);
    expect(view.scrollTop, "not at the first message").toBeGreaterThan(
      NEAR_TOP_PX,
    );
    expect(
      await page.evaluate(() => window.__chatScrollProbe.pendingRestore()),
    ).toBeNull();
  });
});

test.describe("a phone reopening over recent text and a cold saved row", () => {
  async function openPhone(
    page: Page,
    seed: Seed,
    incomplete: boolean | "proofSession",
    heightCap: number | null,
  ): Promise<void> {
    await page.setViewportSize({ width: 390, height: 844 });
    const cap = heightCap === null ? "" : `&heightCap=${String(heightCap)}`;
    const suffix = incomplete
      ? `&incompleteRow=${encodeURIComponent(seed.anchorRowKey)}`
      : "";
    const session = incomplete === "proofSession" ? "&proofSession=1" : "";
    await page.goto(
      `${fixture("chat-scroll-model")}?line=windowed&mountLater=1` +
        `&turns=${String(TURNS)}&splitTurn=${String(SPLIT_TURN)}` +
        `&skeletonChunkMs=300&tailBytes=65536&appendSnapshot=none${suffix}${cap}${session}`,
    );
    await page.waitForFunction(() => "__chatScrollProbe" in window);
    await waitForSkeletonComplete(page);
    await openWithheld(page, seed, "held");
    await page.waitForFunction((key) => {
      const probe = window.__chatScrollProbe;
      const ordinal = probe.ordinalOf(key);
      return (
        ordinal !== null &&
        probe
          .frameLog()
          .some(
            (line) =>
              line.includes("loadRange ") &&
              line.endsWith(`[${String(ordinal)},${String(ordinal)}]`),
          )
      );
    }, seed.anchorRowKey);
  }

  async function expectHeldAndCold(page: Page, key: string): Promise<void> {
    await settle(page, 20);
    // An offscreen placeholder has no element. Read the actual spans.
    const waiting = await page.evaluate((row) => {
      const probe = window.__chatScrollProbe;
      const ordinal = probe.ordinalOf(row);
      const range = probe.hydratedRange();
      if (ordinal === null || range === null)
        throw new Error("missing saved ordinal");
      return {
        pending: probe.pendingRestore() !== null,
        loaded: range.spans.some(
          (span) => span.fromOrdinal <= ordinal && ordinal < span.toOrdinal,
        ),
        reading: probe.readingRow()?.placeholder,
      };
    }, key);
    expect(waiting).toEqual({ pending: true, loaded: false, reading: false });
    // The virtual list keeps extra nodes beyond the visible messages.
    const readable = await page.locator(SCROLL).evaluate((scroll) => {
      const box = scroll.getBoundingClientRect();
      return Array.from(scroll.querySelectorAll("p, li")).some((element) => {
        const rect = element.getBoundingClientRect();
        return (
          rect.top >= box.top &&
          rect.bottom <= box.bottom &&
          rect.height > 0 &&
          element.textContent.trim().length > 0
        );
      });
    });
    expect(readable).toBe(true);
  }

  for (const saved of [
    { title: "whole row", seed: LONG_ROW_ANCHOR, cap: null },
    { title: "part of a long turn", seed: PART_ANCHOR, cap: null },
    {
      title: "whole row outside the tail slice",
      seed: LONG_ROW_ANCHOR,
      cap: 20_000,
    },
    { title: "part outside the tail slice", seed: PART_ANCHOR, cap: 20_000 },
  ]) {
    test(`keeps recent text visible across hide and remount until the saved ${saved.title} loads`, async ({
      page,
    }) => {
      await openPhone(page, saved.seed, false, saved.cap);
      if (saved.cap !== null) {
        const view = await settle(page, 20);
        expect(view.scrollHeight).toBeLessThanOrEqual(saved.cap);
      }
      await expectHeldAndCold(page, saved.seed.anchorRowKey);
      const scroll = page.locator(SCROLL);
      await page.evaluate(() => window.__chatScrollProbe.hide("collapse"));
      await expect(scroll).toBeHidden();
      await page.evaluate(() => window.__chatScrollProbe.show());
      await expect(scroll).toBeVisible();
      await expectHeldAndCold(page, saved.seed.anchorRowKey);

      const original = await scroll.elementHandle();
      await page.evaluate(() => window.__chatScrollProbe.remountLater(true));
      await page.waitForFunction((element) => !element.isConnected, original);
      await expect(scroll).toBeVisible();
      await expectHeldAndCold(page, saved.seed.anchorRowKey);
      expect(
        await page.evaluate(() => window.__chatScrollProbe.saved()),
      ).toMatchObject({
        anchorMessageId: saved.seed.anchorMessageId,
        offset: saved.seed.offset,
      });
      // An append can name a new last row before sending its body.
      await page.evaluate(() => window.__chatScrollProbe.appendTurn());
      await page.waitForFunction(() => {
        const range = window.__chatScrollProbe.hydratedRange();
        return (
          range !== null &&
          range.spans.every((span) => span.toOrdinal < range.rowCount)
        );
      });
      await expectHeldAndCold(page, saved.seed.anchorRowKey);
      await page.evaluate(() => window.__chatScrollProbe.releaseRanges());
      await page.waitForFunction(
        () => window.__chatScrollProbe.pendingRestore() === null,
      );
      await settle(page, 20);
      const top = await itemTop(page, saved.seed.anchorMessageId);
      if (top === null) throw new Error("saved row was not drawn");
      expect(Math.abs(top - saved.seed.offset)).toBeLessThanOrEqual(2);
    });
  }

  for (const incomplete of [false, true]) {
    test(`a newer jump gets its own read before the saved ${incomplete ? "unavailable" : "complete"} reply arrives`, async ({
      page,
    }) => {
      await openPhone(
        page,
        LONG_ROW_ANCHOR,
        incomplete ? "proofSession" : false,
        null,
      );
      await expectHeldAndCold(page, LONG_ROW);
      const jump = 500;
      const target = await page.evaluate(
        (ordinal) => window.__jumpLandingReview.requestOrdinal(ordinal),
        jump,
      );
      await page.waitForFunction(
        (ordinal) =>
          window.__chatScrollProbe
            .frameLog()
            .some(
              (line) =>
                line.includes("loadRange ") &&
                line.endsWith(`[${String(ordinal)},${String(ordinal)}]`),
            ),
        jump,
      );
      expect(
        await page.evaluate(() => window.__chatScrollProbe.pendingRestore()),
      ).toBeNull();
      await page.evaluate(() => window.__chatScrollProbe.releaseRanges());
      await page.waitForFunction((key) => {
        const probe = window.__chatScrollProbe;
        const top = probe.rowTop(key);
        return (
          probe.isPlaceholder(key) === false &&
          top !== null &&
          Math.abs(top - 48) <= 2
        );
      }, target);
      const view = await settle(page, 20);
      expect(view.mode).toBe("free-scrolling");
      expect(await itemTop(page, LONG_ROW)).toBeNull();
    });
  }

  test("a reader's wheel cancels the parked fallback before the unavailable reply", async ({
    page,
  }) => {
    await openPhone(page, LONG_ROW_ANCHOR, "proofSession", null);
    await expectHeldAndCold(page, LONG_ROW);
    await page.locator(SCROLL).hover();
    await page.mouse.wheel(0, -500);
    await page.waitForFunction(
      () => window.__chatScrollProbe.pendingRestore() === null,
    );
    const reading = await settle(page, 20);
    expect(reading.mode).toBe("free-scrolling");
    expect(reading.fromEnd).toBeGreaterThan(100);
    expect(reading.reading).not.toBeNull();

    await page.evaluate(() => window.__chatScrollProbe.releaseRanges());
    const after = await settle(page, 20);
    expect(after.mode).toBe("free-scrolling");
    expect(after.reading?.messageId).toBe(reading.reading?.messageId);
    expect(
      Math.abs((after.reading?.offset ?? 0) - (reading.reading?.offset ?? 0)),
    ).toBeLessThanOrEqual(2);
  });

  test("an incomplete saved row ends the restore and follows latest", async ({
    page,
  }) => {
    await openPhone(page, LONG_ROW_ANCHOR, "proofSession", null);
    await expectHeldAndCold(page, LONG_ROW);
    await page.evaluate(() => window.__chatScrollProbe.releaseRanges());
    await page.waitForFunction(
      () => window.__chatScrollProbe.pendingRestore() === null,
    );
    const view = await settle(page, 20);
    expect(view.mode).toBe("following-end");
    expect(view.fromEnd).toBeLessThanOrEqual(1);
    expect(
      await page.evaluate((key) => {
        const probe = window.__chatScrollProbe;
        const ordinal = probe.ordinalOf(key);
        const range = probe.hydratedRange();
        if (ordinal === null || range === null)
          throw new Error("row not indexed");
        return range.spans.some(
          (span) => span.fromOrdinal <= ordinal && ordinal < span.toOrdinal,
        );
      }, LONG_ROW),
    ).toBe(false);
  });
});
