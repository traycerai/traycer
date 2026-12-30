import { expect, test, type Page } from "@playwright/test";
import { settle } from "./support/chat-scroll-oracle";
import {
  COLD_ROW,
  COLD_UNREAD,
  FIRST_UNSEEN_ROW,
  LONG_CHAT,
  OPEN_NEW_LINE_USE,
  PAST_THE_TAIL,
  PAST_THE_TAIL_UNSEEN,
  PEEK_PX,
  SLACK_PX,
  chip,
  expectChipCountsLoaded,
  expectLandedOnNewLine,
  isRowLoaded,
  loadEarlierReplies,
  open,
  readChip,
  readNewLine,
  unreadDividerRowKey,
} from "./support/chat-open-new-line";
import { fixture } from "./support/fixtures";
import { installFrameReader } from "./support/painted-frames";

test.use(OPEN_NEW_LINE_USE);

test("when the loaded replies fit, loading earlier ones keeps the end until a chip press", async ({
  page,
}) => {
  // Withheld, so what is read before `mountNow` is what the snapshot brought.
  await open(page, `${PAST_THE_TAIL}&mountLater=1`);
  await page.waitForFunction(
    () =>
      "__chatScrollProbe" in window &&
      window.__chatScrollProbe.windowState()?.skeletonComplete === true,
  );
  const atOpen = await page.evaluate((row) => {
    const probe = window.__chatScrollProbe;
    return {
      ordinal: probe.ordinalOf(row),
      spans: probe.hydratedRange()?.spans ?? [],
    };
  }, FIRST_UNSEEN_ROW);
  const ordinal = atOpen.ordinal ?? Number.NaN;
  expect(ordinal).toBeGreaterThanOrEqual(0);
  // The snapshot brought a tail, and it starts below the first new reply.
  expect(atOpen.spans.length).toBeGreaterThan(0);
  for (const span of atOpen.spans) {
    expect(span.fromOrdinal).toBeGreaterThan(ordinal);
  }

  await page.evaluate(() => {
    window.__chatScrollProbe.holdRanges();
    window.__chatScrollProbe.mountNow();
  });
  await expect.poll(() => readNewLine(page)).not.toBeNull();
  expect((await settle(page, 12)).mode).toBe("following-end");
  // Keep the first unread reply out of the loaded page until the press lands.
  await page.waitForFunction(() =>
    window.__chatScrollProbe
      .frameLog()
      .some((entry) => entry.includes("loadRange ")),
  );
  await page.evaluate(() => window.__chatScrollProbe.releaseRangeBatch());
  await expect(chip(page)).toBeVisible();
  const beforePress = await settle(page, 12);
  expect(beforePress.mode).toBe("following-end");
  expect(beforePress.fromEnd).toBeLessThanOrEqual(1);
  expect(await isRowLoaded(page, FIRST_UNSEEN_ROW)).toBe(false);
  // The loaded replies can stand in two runs with a gap between them.
  const [knownRow] = (await readChip(page, PAST_THE_TAIL_UNSEEN)).loadedRows;
  await chip(page).click();

  await expect.poll(() => unreadDividerRowKey(page)).toBe(knownRow);
  await expectLandedOnNewLine(page);
  expect(await unreadDividerRowKey(page)).toBe(knownRow);
  await expect(page.locator("[data-unread-divider]")).toHaveCount(1);
  await page.evaluate(() => window.__chatScrollProbe.releaseRanges());
  await expect.poll(() => isRowLoaded(page, FIRST_UNSEEN_ROW)).toBe(true);

  await page.locator("[data-chat-scroll-pill]").click();
  await expect
    .poll(() => page.evaluate(() => window.__chatScrollProbe.mode()))
    .toBe("following-end");
  await settle(page, 12);
  await expect(chip(page)).toBeVisible();
  await expectChipCountsLoaded(page, PAST_THE_TAIL_UNSEEN);
});

for (const width of [390, 900]) {
  test(`only a chip press lands on New through earlier pages at ${String(width)}px`, async ({
    page,
  }) => {
    await page.setViewportSize({ width, height: width === 390 ? 844 : 700 });
    await open(page, LONG_CHAT);
    await page.waitForFunction(
      () =>
        "__chatScrollProbe" in window &&
        window.__chatScrollProbe.windowState()?.skeletonComplete,
    );
    await page.evaluate(() => {
      window.__chatScrollProbe.holdRanges();
      window.__chatScrollProbe.mountNow();
    });
    expect((await settle(page, 12)).mode).toBe("following-end");
    await chip(page).click();
    await expectLandedOnNewLine(page);
    const target = await loadEarlierReplies(page, 5);
    await chip(page).click();
    await expectLandedOnNewLine(page);
    await expect(
      page.locator(`[data-row-key="${target}"] [data-unread-divider]`),
    ).toHaveCount(1);
    await loadEarlierReplies(page, 1);
  });
}

test("folding earlier skills keeps both replies under New still in every paint", async ({
  page,
}) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await open(page, LONG_CHAT + "&mixedSends");
  await page.waitForFunction(
    () =>
      "__chatScrollProbe" in window &&
      window.__chatScrollProbe.windowState()?.skeletonComplete,
  );
  await page.evaluate(() => {
    window.__chatScrollProbe.holdRanges();
    window.__chatScrollProbe.mountNow();
  });
  await chip(page).click();
  await expectLandedOnNewLine(page);
  const skills = page.locator("[data-courier-skill-line]");
  await expect(skills.filter({ hasText: "notes-484" })).toHaveCount(1);
  await installFrameReader(page);
  const recording = await page.evaluateHandle(() => {
    // The first reply loses its divider. The second must not spend a frame
    // below a gap while the list catches up to the first reply's new height.
    const tops = () =>
      [485, 486].map(
        (id) =>
          document
            .querySelector(
              `[data-row-key="assistant:turn-bot-send-${String(id)}"] p`,
            )
            ?.getBoundingClientRect().top ?? NaN,
      );
    const before = tops();
    const frames: number[] = [];
    const stop = window.__inEveryFrame((frame) => {
      frames[frame] = Math.max(
        ...tops().map((y, i) => Math.abs(y - before[i])),
      );
    });
    const probe = window.__chatScrollProbe;
    probe.releaseRanges();
    probe.holdRanges();
    return () => {
      stop();
      return frames.slice(1);
    };
  });
  await expect(skills.filter({ hasText: "5 skills" }).first()).toBeAttached();
  await settle(page, 12);
  const shifts = await recording.evaluate((finish) => finish());
  expect(shifts.length).toBeGreaterThan(1);
  expect(Math.max(...shifts)).toBeLessThanOrEqual(1);
});

for (const view of ["bots", "detailed"]) {
  test(`${view} keeps the newest reply still while an earlier page loads`, async ({
    page,
  }) => {
    await page.setViewportSize({ width: 390, height: 844 });
    const query =
      view === "bots" ? LONG_CHAT : LONG_CHAT.replace("focusedIndex=1&", "");
    await page.goto(
      `${fixture("chat-scroll-model")}?line=windowed&view=${view}&turns=20&${query}`,
    );
    await page.waitForFunction(
      () =>
        "__chatScrollProbe" in window &&
        window.__chatScrollProbe.windowState()?.skeletonComplete,
    );
    // The list mounts inside the recording. Load its face first so the
    // measurement isolates the earlier page from a fallback font reflow.
    await page.evaluate(async () => {
      await document.fonts.load('400 16px "Figtree Variable"');
      await document.fonts.ready;
    });
    await installFrameReader(page);
    const recording = await page.evaluateHandle(() => {
      const probe = window.__chatScrollProbe;
      probe.holdRanges();
      const frames: number[] = [];
      const stop = window.__inEveryFrame((frame) => {
        const text = document.querySelector(
          '[data-row-key="assistant:turn-bot-send-499"] p',
        );
        if (text || frames.length)
          frames[frame] = text?.getBoundingClientRect().top ?? NaN;
      });
      probe.mountNow();
      return () => {
        stop();
        return frames.filter((y) => typeof y === "number");
      };
    });
    const above = page.locator('[data-chat-unread-chip="above"]');
    await expect(above).toHaveText(/^\d+\+ new$/);
    const before = await page.evaluate(() => {
      const probe = window.__chatScrollProbe;
      const first = probe.hydratedRange()?.spans[0]?.fromOrdinal;
      if (first === undefined) throw new Error("Missing loaded replies");
      probe.holdOrdinal(first - 1);
      probe.releaseRanges();
      return first;
    });
    await page.waitForFunction(
      (ordinal) =>
        (window.__chatScrollProbe.hydratedRange()?.spans[0]?.fromOrdinal ??
          Infinity) < ordinal,
      before,
    );
    const atEnd = await settle(page, 12);
    const tops = await recording.evaluate((finish) => finish());
    expect(tops.length).toBeGreaterThan(1);
    expect(Math.max(...tops) - Math.min(...tops)).toBeLessThanOrEqual(1);
    expect(atEnd.mode).toBe("following-end");
    expect(atEnd.fromEnd).toBeLessThanOrEqual(1);
    await expect(above).toBeVisible();
    await page.evaluate(() => window.__chatScrollProbe.holdOrdinal(null));
  });
}

// The divider can move to an earlier page between the first aligned frame
// and the list being ready to anchor the reply.
async function checkChipLanding(page: Page, releaseAfterFrames: number) {
  await page.setViewportSize({ width: 390, height: 844 });
  await open(page, LONG_CHAT);
  await page.waitForFunction(
    () =>
      "__chatScrollProbe" in window &&
      window.__chatScrollProbe.windowState()?.skeletonComplete,
  );
  await page.evaluate(() => {
    window.__chatScrollProbe.holdRanges();
    window.__chatScrollProbe.mountNow();
  });
  await expect(chip(page)).toBeVisible();
  await installFrameReader(page);
  const recording = await page.evaluateHandle(
    ({ peek, releaseAfterFrames }) => {
      const probe = window.__chatScrollProbe;
      const frames: number[] = [];
      const selector = '[data-row-key="assistant:turn-bot-send-485"]';
      let start = -1;
      const stop = window.__inEveryFrame((frame) => {
        const reply = document.querySelector(selector);
        if (start < 0) {
          const view = document.querySelector(
            '[data-testid="chat-messages-scroll"]',
          );
          const line = reply?.querySelector("[data-unread-divider]");
          if (!view || !line) return;
          const y =
            line.getBoundingClientRect().top - view.getBoundingClientRect().top;
          if (Math.abs(y - peek) > 1) return;
          start = frame;
          const release = (remaining: number): void => {
            if (remaining === 0) {
              probe.releaseRanges();
              return;
            }
            requestAnimationFrame(() => release(remaining - 1));
          };
          release(releaseAfterFrames);
        }
        frames[frame - start] =
          reply?.querySelector("p")?.getBoundingClientRect().top ?? NaN;
      });
      return () => {
        stop();
        return frames;
      };
    },
    { peek: PEEK_PX, releaseAfterFrames },
  );
  const before = await page.evaluate(
    () => window.__chatScrollProbe.hydratedRange()?.spans[0]?.fromOrdinal,
  );
  if (before === undefined) throw new Error("Missing loaded replies");
  await chip(page).click();
  await page.waitForFunction(
    (ordinal) =>
      (window.__chatScrollProbe.hydratedRange()?.spans[0]?.fromOrdinal ??
        Infinity) < ordinal,
    before,
  );
  await expect(page.locator('[data-chat-unread-chip="above"]')).toBeVisible();
  await settle(page, 12);
  const tops = await recording.evaluate((finish) => finish());
  expect(tops.length).toBeGreaterThan(1);
  expect(Math.max(...tops) - Math.min(...tops)).toBeLessThanOrEqual(1);
}

for (const delay of [0, 1, 2]) {
  const timing =
    delay === 0 ? "" : ` (${delay} ${delay === 1 ? "frame" : "frames"} later)`;
  test(`a page arriving during the chip jump keeps the landed reply still${timing}`, async ({
    page,
  }) => {
    await checkChipLanding(page, delay);
  });
}

for (const view of ["bots", "detailed"]) {
  test(`${view} takes the first press straight to reply 50 of 500, outside the loaded tail`, async ({
    page,
  }) => {
    await page.goto(
      `${fixture("chat-scroll-model")}?line=windowed&view=${view}&turns=20&exactUnread=1&botSends=500&botSendLines=3&unseenSends=450&tailBytes=22000${view === "bots" ? "&focusedIndex=1" : ""}`,
    );
    await expect(chip(page)).toHaveText("450 new");
    expect((await settle(page, 12)).mode).toBe("following-end");
    const before = await page.evaluate(() => {
      const probe = window.__chatScrollProbe;
      const at = probe.ordinalOf("assistant:turn-bot-send-50");
      if (at === null) throw new Error("Missing target");
      return {
        at,
        requests: probe.frameLog().length,
        spans: probe.hydratedRange()?.spans ?? [],
      };
    });
    expect(before.spans.length).toBeGreaterThan(0);
    expect(before.spans.every((span) => span.fromOrdinal > before.at)).toBe(
      true,
    );
    // Ensure the cold target mounts before its neighbours. It can
    // carry a day heading for just its first paint.
    await page.evaluate(() =>
      window.__chatScrollProbe.setHydrationLatency(250),
    );
    await installFrameReader(page);
    const recording = await page.evaluateHandle(() => {
      const frames: (number | null)[] = [];
      const stop = window.__inEveryFrame((frame) => {
        const view = document.querySelector(
          '[data-testid="chat-messages-scroll"]',
        );
        const line = view?.querySelector(
          '[data-row-key="assistant:turn-bot-send-50"] [data-unread-divider]',
        );
        const box = view?.getBoundingClientRect();
        const top = line?.getBoundingClientRect().top;
        frames[frame] =
          box && top !== undefined && top >= box.top && top < box.bottom
            ? top - box.top
            : null;
      });
      return () => {
        stop();
        return frames;
      };
    });
    await chip(page).click();
    // Once the preceding reply arrives the jump target can lose its day
    // heading. Measure until that change has actually reached the list.
    await page.waitForFunction(
      (at) =>
        window.__chatScrollProbe
          .hydratedRange()
          ?.spans.some((span) => span.fromOrdinal < at && span.toOrdinal > at),
      before.at,
    );
    await expectLandedOnNewLine(page);
    const frames = await recording.evaluate((finish) => finish());
    const first = frames.findIndex((y) => typeof y === "number");
    expect(first).toBeGreaterThanOrEqual(0);
    expect(frames.length - first).toBeGreaterThan(1);
    expect(
      frames
        .slice(first)
        .every((y) => y !== null && Math.abs(y - PEEK_PX) <= 1),
    ).toBe(true);
    await expect(
      page.locator(
        '[data-row-key="assistant:turn-bot-send-50"] [data-unread-divider]',
      ),
    ).toHaveCount(1);
    const log = await page.evaluate(() => window.__chatScrollProbe.frameLog());
    expect(log.filter((line) => line === "unreadReplies")).toHaveLength(1);
    expect(
      log.slice(before.requests).find((line) => line.includes("loadRange ")),
    ).toContain(`[${String(before.at)},${String(before.at)}]`);
  });
}

test("a press before the count arrives waits for the first unread reply", async ({
  page,
}) => {
  await open(
    page,
    "exactUnread=1&holdUnread=1&focusedIndex=1&botSends=500&botSendLines=3&unseenSends=450&tailBytes=22000",
  );
  await expect(chip(page)).toHaveText(/^\d+\+ new$/);
  await page.waitForFunction(() => window.__unreadProbe.queued() === 1);
  await chip(page).click();
  expect((await settle(page, 12)).fromEnd).toBeLessThanOrEqual(1);
  await expect(chip(page)).toHaveText(/^\d+\+ new$/);
  await page.evaluate(() => window.__unreadProbe.answer(0));
  await expect(
    page.locator(
      '[data-row-key="assistant:turn-bot-send-50"] [data-unread-divider]',
    ),
  ).toHaveCount(1);
  await expectLandedOnNewLine(page);
});

for (const view of ["bots", "detailed"]) {
  test(`one press reaches the first of 450 unseen replies in ${view} when the host cannot count them`, async ({
    page,
  }) => {
    await page.goto(
      `${fixture("chat-scroll-model")}?line=windowed&view=${view}&turns=20&${COLD_UNREAD}&unknownUnread=1`,
    );
    await expect(chip(page)).toHaveText("New");
    await chip(page).click();
    await expectLandedOnNewLine(page);
    expect(await unreadDividerRowKey(page)).toBe(COLD_ROW);
    await expect(chip(page)).toHaveCount(0);
  });
}

test.describe("touch navigation", () => {
  test.use({ hasTouch: true, viewport: { width: 1427, height: 1004 } });
  test("one tap before an unknown count still finds the first reply", async ({
    page,
  }) => {
    await open(page, COLD_UNREAD + "&unknownUnread=1&holdUnread=1");
    await expect(chip(page)).toBeVisible();
    await page.waitForFunction(() => window.__unreadProbe.queued() === 1);
    await chip(page).tap();
    await page.evaluate(() => window.__unreadProbe.answer(0));
    await expectLandedOnNewLine(page);
    expect(await unreadDividerRowKey(page)).toBe(COLD_ROW);
    await expect(chip(page)).toHaveCount(0);
  });
});

test("switching views before the answer keeps the opening receipt", async ({
  page,
}) => {
  await open(
    page,
    "exactUnread=1&holdUnread=1&botSends=500&botSendLines=3&unseenSends=450&tailBytes=22000",
  );
  await expect(chip(page)).toHaveText(/^\d+\+ new$/);
  await page.waitForFunction(() => window.__unreadProbe.queued() === 1);
  await page.evaluate(() => window.__burstProbe.setView("detailed"));
  expect((await settle(page, 12)).fromEnd).toBeLessThanOrEqual(1);
  await expect(chip(page)).toHaveText(/^\d+\+ new$/);
  await page.evaluate(() => window.__unreadProbe.answer(0));
  await expect(chip(page)).toHaveText("450 new");
  expect((await settle(page, 12)).mode).toBe("following-end");
  await chip(page).click();
  await expectLandedOnNewLine(page);
  await expect(
    page.locator(
      '[data-row-key="assistant:turn-bot-send-50"] [data-unread-divider]',
    ),
  ).toHaveCount(1);
});

for (const view of ["detailed", "bots"]) {
  test(`a split reply keeps its unread count and destination in Detailed from ${view}`, async ({
    page,
  }) => {
    // Two work paragraphs split each Detailed reply. Only the send remains
    // in Focused. Hold the exact count while Detailed counts loaded replies.
    await page.goto(
      `${fixture("chat-scroll-model")}?line=windowed&view=${view}&turns=20&exactUnread=1&holdUnread=1&botSends=500&botWork=2&botSendLines=3&unseenSends=450&tailBytes=22000`,
    );
    await expect(chip(page)).toHaveText(/^\d+\+ new$/);
    await page.waitForFunction(() => window.__unreadProbe.queued() === 1);
    if (view === "bots") {
      await page.evaluate(() => window.__burstProbe.setView("detailed"));
    }
    await expect(
      page.locator('[data-row-key^="assistant:turn-bot-send-499#"]').first(),
    ).toBeAttached();
    await expectChipCountsLoaded(page, { first: 50, last: 499 });
    await page.evaluate(() => window.__unreadProbe.answer(0));
    await expect(chip(page)).toHaveText("450 new");
    await chip(page).click();
    await expectLandedOnNewLine(page);
    await expect(
      page.locator(
        '[data-row-key^="assistant:turn-bot-send-50#"] [data-unread-divider]',
      ),
    ).toHaveCount(1);
  });
}

test("reader motion cancels a press while the first unread row is loading", async ({
  page,
}) => {
  await open(
    page,
    "exactUnread=1&focusedIndex=1&botSends=500&botSendLines=3&unseenSends=450&tailBytes=22000",
  );
  await expect(chip(page)).toHaveText("450 new");
  await settle(page, 12);
  await page.evaluate(() => window.__chatScrollProbe.holdRanges());
  await chip(page).click();
  await page.waitForFunction(() =>
    window.__chatScrollProbe
      .frameLog()
      .some((line) => line.includes("loadRange ") && line.endsWith("[90,90]")),
  );
  await page.keyboard.press("PageUp");
  const reader = await settle(page, 12);
  expect(reader.fromEnd).toBeGreaterThan(1);
  await page.evaluate(() => window.__chatScrollProbe.releaseRanges());
  await page.waitForFunction(() =>
    window.__chatScrollProbe
      .frameLog()
      .some((line) => line.includes("range ") && line.endsWith("[90,91)")),
  );
  const after = await settle(page, 12);
  expect(Math.abs(after.fromEnd - reader.fromEnd)).toBeLessThanOrEqual(1);
  await expect(chip(page)).toHaveText("450 new");
});

test("a partially stale task row cannot hide the second opening reply", async ({
  page,
}) => {
  await open(
    page,
    "exactUnread=1&botSends=8&botSendLines=14&unseenSends=2&listThrough=6",
  );
  await expect(chip(page)).toHaveText("2 new");
});

test("a press before the first list answers survives the corrected count", async ({
  page,
}) => {
  await open(page, COLD_UNREAD + "&holdUnread=1&listThrough=498");
  await page.getByTestId("chat-messages-scroll").waitFor();
  await page.waitForFunction(() => window.__unreadProbe.queued() === 1);
  await expect(chip(page)).toHaveText(/^\d+\+ new$/);
  await settle(page, 12);
  await chip(page).click();
  await page.evaluate(() => window.__unreadProbe.finishList());
  await page.waitForFunction(() => window.__unreadProbe.queued() === 2);
  await page.evaluate(() => window.__unreadProbe.answer(1));
  expect((await settle(page, 12)).fromEnd).toBeLessThanOrEqual(1);
  await page.evaluate(() => window.__unreadProbe.answer(0));
  await expectLandedOnNewLine(page);
  await expect(
    page.locator(
      '[data-row-key="assistant:turn-bot-send-50"] [data-unread-divider]',
    ),
  ).toHaveCount(1);
});

test("a queued press survives reconnect and ignores the old stream's answer", async ({
  page,
}) => {
  await open(page, COLD_UNREAD + "&holdUnread=1");
  await expect(chip(page)).toHaveText(/^\d+\+ new$/);
  await page.waitForFunction(() => window.__unreadProbe.queued() === 1);
  await settle(page, 12);
  await chip(page).click();
  await page.evaluate(() => window.__unreadProbe.reconnect());
  await page.waitForFunction(() => window.__unreadProbe.queued() === 2);
  // The old stream names reply 51. Only the replacement may navigate.
  await page.evaluate(() => window.__unreadProbe.answer(1));
  expect((await settle(page, 12)).fromEnd).toBeLessThanOrEqual(1);
  await expect(chip(page)).toHaveText(/^\d+\+ new$/);
  await page.evaluate(() => window.__unreadProbe.answer(0));
  await expect(
    page.locator(
      '[data-row-key="assistant:turn-bot-send-50"] [data-unread-divider]',
    ),
  ).toHaveCount(1);
  await expectLandedOnNewLine(page);
  const reads = await page.evaluate(() => window.__chatScrollProbe.frameLog());
  expect(reads.filter((line) => line.endsWith("[91,91]"))).toHaveLength(0);
  expect(reads.filter((line) => line.endsWith("[90,90]"))).toHaveLength(1);
});

for (const when of ["before", "after"]) {
  test(`the first unread row is unavailable ${when} the press`, async ({
    page,
  }) => {
    await open(
      page,
      COLD_UNREAD + "&incompleteRow=" + encodeURIComponent(COLD_ROW),
    );
    await expect(chip(page)).toHaveText("450 new");
    await settle(page, 12);
    const at = await page.evaluate(
      (row) => window.__chatScrollProbe.ordinalOf(row),
      COLD_ROW,
    );
    if (at === null) throw new Error("Missing target");
    if (when === "before") {
      await page.evaluate(
        (ordinal) => window.__chatScrollProbe.holdOrdinal(ordinal),
        at,
      );
      await page.waitForFunction(
        (row) => window.__unreadProbe.unavailable().includes(row),
        COLD_ROW,
      );
      await page.evaluate(() => window.__chatScrollProbe.holdOrdinal(null));
    } else {
      await page.evaluate(() => window.__chatScrollProbe.holdRanges());
    }
    await chip(page).click();
    if (when === "after") {
      await page.waitForFunction(
        (ordinal) => window.__unreadProbe.held().includes(ordinal),
        at,
      );
      await page.evaluate(() => window.__chatScrollProbe.releaseRanges());
      await page.waitForFunction(
        (row) => window.__unreadProbe.unavailable().includes(row),
        COLD_ROW,
      );
    }
    expect((await settle(page, 12)).fromEnd).toBeLessThanOrEqual(1);
    expect(
      await page.evaluate(() => window.__unreadProbe.held()),
    ).not.toContain(at);
  });
}

type FinalChunk = "hold" | "deliver";

async function reindexWhileWaitingForReply(
  page: Page,
  finalChunk: FinalChunk,
): Promise<void> {
  await settle(page, 12);
  await page.evaluate(() => window.__chatScrollProbe.holdRanges());
  await chip(page).click();
  await page.waitForFunction(() => window.__unreadProbe.held().includes(90));
  // Removing the first turn moves the same reply back two positions.
  // Neither the original read nor its replacement has answered yet.
  await page.evaluate((delivery) => {
    if (delivery === "hold") window.__unreadProbe.holdFinalChunk();
    window.__chatScrollProbe.dropTurn(0);
  }, finalChunk);
  if (finalChunk === "hold")
    await page.waitForFunction(() => window.__unreadProbe.pendingFinalChunk());
  await page.waitForFunction(
    (row) => window.__chatScrollProbe.ordinalOf(row) === 88,
    COLD_ROW,
  );
}

async function finishUnreadIndex(page: Page) {
  await page.evaluate(() => window.__unreadProbe.finishIndex());
  await page.waitForFunction(
    () => window.__chatScrollProbe.windowState()?.skeletonComplete,
  );
}

async function moveFirstUnreadDuringJump(
  page: Page,
  view: string,
  finalChunk: FinalChunk,
): Promise<void> {
  await page.goto(
    `${fixture("chat-scroll-model")}?line=windowed&view=${view}&turns=20&exactUnread=1&botSends=500&botSendLines=3&unseenSends=450&tailBytes=22000${view === "bots" ? "&focusedIndex=1" : ""}`,
  );
  await expect(chip(page)).toHaveText("450 new");
  await reindexWhileWaitingForReply(page, finalChunk);
  await expect(chip(page)).toHaveText("450 new");
  await expect
    .poll(() => page.evaluate(() => window.__unreadProbe.held()))
    .toEqual([88]);
}

for (const view of ["bots", "detailed"]) {
  test(`${view} follows the first unread reply when its ordinal changes during the jump`, async ({
    page,
  }) => {
    await moveFirstUnreadDuringJump(page, view, "hold");
    await page.evaluate(() => window.__chatScrollProbe.releaseRanges());
    // Finish the index as soon as the jump lands. Waiting for every nearby
    // body to load first would hide a return to the old tail during layout.
    await page.waitForFunction(
      ({ peek, slack }) => {
        const view = document.querySelector(
          '[data-testid="chat-messages-scroll"]',
        );
        const line = view?.querySelector("[data-unread-divider]");
        if (!view || !line) return false;
        const top =
          line.getBoundingClientRect().top - view.getBoundingClientRect().top;
        return Math.abs(top - peek) <= slack;
      },
      { peek: PEEK_PX, slack: SLACK_PX },
    );
    await finishUnreadIndex(page);
    await expectLandedOnNewLine(page);
    await expect(
      page.locator(
        '[data-row-key="assistant:turn-bot-send-50"] [data-unread-divider]',
      ),
    ).toHaveCount(1);
    await expect
      .poll(() => page.evaluate(() => window.__unreadProbe.held()))
      .toEqual([]);
  });
}

test("cancelling after the ordinal changes releases the replacement hold", async ({
  page,
}) => {
  await moveFirstUnreadDuringJump(page, "bots", "deliver");
  await page.keyboard.press("PageUp");
  await expect
    .poll(() => page.evaluate(() => window.__unreadProbe.held()))
    .toEqual([]);
  const reader = await settle(page, 12);
  await page.evaluate(() => window.__chatScrollProbe.releaseRanges());
  const after = await settle(page, 12);
  expect(Math.abs(after.fromEnd - reader.fromEnd)).toBeLessThanOrEqual(1);
  await expect(chip(page)).toHaveText("450 new");
});

// Replies 50 through 60 are unread. Every loaded reply is newer than
// the opening receipt, so there is no provisional line during a recount.
async function recountWithoutDivider(
  page: Page,
  view: string,
  finalChunk: FinalChunk,
): Promise<void> {
  await page.goto(
    `${fixture("chat-scroll-model")}?line=windowed&view=${view}&turns=20&exactUnread=1&holdUnread=1&botSends=500&botSendLines=3&unseenSends=450&unreadThrough=60&tailBytes=22000${view === "bots" ? "&focusedIndex=1" : ""}`,
  );
  await page.getByTestId("chat-messages-scroll").waitFor();
  await page.waitForFunction(() => window.__unreadProbe.queued() === 1);
  await page.evaluate(() => window.__unreadProbe.answer(0));
  await expect(chip(page)).toHaveText("11 new");
  await reindexWhileWaitingForReply(page, finalChunk);
  await page.waitForFunction(() => window.__unreadProbe.queued() === 1);
  await expect(chip(page)).toHaveCount(0);
  await expect
    .poll(() => page.evaluate(() => window.__unreadProbe.held()))
    .toEqual([]);
}

// The recount can arrive before the last index chunk. Keep range answers
// held across both paints so a loaded divider cannot supply the count.
async function answerBeforeFinalChunk(page: Page, view: string, offset: 0 | 1) {
  await recountWithoutDivider(page, view, "hold");
  const count = offset === 0 ? "11 new" : "10 new";
  await page.evaluate((n) => window.__unreadProbe.answer(n), offset);
  await expect(chip(page)).toHaveText(count);
  await finishUnreadIndex(page);
  await settle(page, 12);
  await expect.soft(chip(page)).toHaveText(count);
}

test.describe("recount without a loaded unread reply", () => {
  for (const view of ["bots", "detailed"]) {
    test(`${view} keeps the press through a recount`, async ({ page }) => {
      await answerBeforeFinalChunk(page, view, 0);
      await expect
        .poll(() => page.evaluate(() => window.__unreadProbe.held()))
        .toEqual([88]);
      await page.evaluate(() => window.__chatScrollProbe.releaseRanges());
      await expectLandedOnNewLine(page);
      await expect(
        page.locator(`[data-row-key="${COLD_ROW}"] [data-unread-divider]`),
      ).toHaveCount(1);
      await expect
        .poll(() => page.evaluate(() => window.__unreadProbe.held()))
        .toEqual([]);
    });

    test(`${view} a different first reply ends the jump`, async ({ page }) => {
      await answerBeforeFinalChunk(page, view, 1);
      expect(await page.evaluate(() => window.__unreadProbe.held())).toEqual(
        [],
      );
      await page.evaluate(() => window.__chatScrollProbe.releaseRanges());
      expect((await settle(page, 12)).fromEnd).toBeLessThanOrEqual(1);
      await expect(chip(page)).toHaveText("10 new");
    });
  }

  test("reader input cancels the press", async ({ page }) => {
    await recountWithoutDivider(page, "bots", "deliver");
    // Finish rebuilding the list so the reader can scroll a real tail.
    // The independent count request remains held until after the gesture.
    await page.evaluate(() => window.__chatScrollProbe.releaseRanges());
    await page.waitForFunction(
      () => window.__chatScrollProbe.windowState()?.skeletonComplete,
    );
    expect((await settle(page, 12)).fromEnd).toBeLessThanOrEqual(1);
    await page.keyboard.press("PageUp");
    const reader = await settle(page, 12);
    expect(reader.fromEnd).toBeGreaterThan(1);
    await page.evaluate(() => window.__unreadProbe.answer(0));
    await expect(chip(page)).toHaveText("11 new");
    const after = await settle(page, 12);
    expect(Math.abs(after.fromEnd - reader.fromEnd)).toBeLessThanOrEqual(1);
    expect(after.reading?.messageId).toEqual(reader.reading?.messageId);
    expect(await page.evaluate(() => window.__unreadProbe.held())).toEqual([]);
    expect(
      await page.evaluate(() =>
        window.__chatScrollProbe
          .frameLog()
          .some(
            (line) => line.includes("loadRange ") && line.endsWith("[88,88]"),
          ),
      ),
    ).toBe(false);
  });

  test("a definitive zero ends the jump", async ({ page }) => {
    await recountWithoutDivider(page, "detailed", "deliver");
    // No replies remain in the interval. A later reindex must not revive
    // this press even if the original reply becomes unread again.
    await page.evaluate(() => window.__unreadProbe.answer(11));
    await settle(page, 12);
    await expect(chip(page)).toHaveCount(0);
    await page.evaluate(() => window.__chatScrollProbe.dropTurn(1));
    await page.waitForFunction(
      (row) =>
        window.__chatScrollProbe.ordinalOf(row) === 86 &&
        window.__unreadProbe.queued() === 1,
      COLD_ROW,
    );
    await page.evaluate(() => window.__unreadProbe.answer(0));
    await expect(chip(page)).toHaveText("11 new");
    expect(await page.evaluate(() => window.__unreadProbe.held())).toEqual([]);
    await page.evaluate(() => window.__chatScrollProbe.releaseRanges());
    expect((await settle(page, 12)).fromEnd).toBeLessThanOrEqual(1);
  });

  test("loading the row early still waits for confirmation", async ({
    page,
  }) => {
    await recountWithoutDivider(page, "bots", "deliver");
    await page.evaluate(() => {
      window.__chatScrollProbe.holdOrdinal(88);
      window.__chatScrollProbe.releaseRanges();
    });
    await page.waitForFunction(() =>
      window.__chatScrollProbe
        .hydratedRange()
        ?.spans.some((span) => span.fromOrdinal <= 88 && span.toOrdinal > 88),
    );
    expect((await settle(page, 12)).fromEnd).toBeLessThanOrEqual(1);
    await page.evaluate(() => window.__unreadProbe.answer(0));
    await expectLandedOnNewLine(page);
    await page.evaluate(() => window.__chatScrollProbe.holdOrdinal(null));
  });
});
