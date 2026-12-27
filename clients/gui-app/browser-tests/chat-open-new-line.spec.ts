import { expect, test, type Page } from "@playwright/test";
import { settle } from "./support/chat-scroll-oracle";
import { fixture } from "./support/fixtures";
import { installFrameReader } from "./support/painted-frames";

/** A bot opens at its newest reply unless the reader has a saved place.
 * The chip, when pressed, takes the reader to New. */

/** `CHAT_TIMELINE_UNREAD_LINE_PEEK_PX`: the New line lands this far under the
 *  top of the transcript. */
const PEEK_PX = 72;
const SLACK_PX = 2;
/** Five new replies of six paragraphs each: far taller than the transcript. */
const TALL = "exactUnread=1&botSends=8&botSendLines=6&unseenSends=5";
/** Two new one-line replies: both fit on the screen at the end. */
const SHORT = "botSends=3&botSendLines=1&unseenSends=2";
/** 25 new replies under a tail snapshot that holds less than a screen. */
const PAST_THE_TAIL =
  "botSends=30&botSendLines=6&unseenSends=25&tailBytes=3000";
const PAST_THE_TAIL_UNSEEN = { first: 5, last: 29 };
const FIRST_UNSEEN_ROW = "assistant:turn-bot-send-5";
/** The person's message the saved place names, and its top under the view's. */
const SAVED_ROW = "message-20";
const SAVED_OFFSET = 40;

test.use({ viewport: { width: 900, height: 700 } });

async function open(page: Page, query: string): Promise<void> {
  await page.goto(
    `${fixture("chat-scroll-model")}?line=windowed&view=bots&turns=20&${query}`,
  );
}

interface NewLine {
  readonly top: number;
  readonly bottom: number;
  readonly viewHeight: number;
}

/** The New line against the top of the transcript; `null` while either is
 *  not drawn. */
function readNewLine(page: Page): Promise<NewLine | null> {
  return page.evaluate(() => {
    const view = document.querySelector<HTMLElement>(
      '[data-testid="chat-messages-scroll"]',
    );
    const line = view?.querySelector<HTMLElement>("[data-unread-divider]");
    if (!view || !line) return null;
    const viewBox = view.getBoundingClientRect();
    const box = line.getBoundingClientRect();
    return {
      top: box.top - viewBox.top,
      bottom: box.bottom - viewBox.top,
      viewHeight: viewBox.height,
    };
  });
}

async function expectLandedOnNewLine(page: Page): Promise<void> {
  await expect
    .poll(async () => {
      const line = await readNewLine(page);
      return line === null
        ? Number.POSITIVE_INFINITY
        : Math.abs(line.top - PEEK_PX);
    })
    .toBeLessThanOrEqual(SLACK_PX);
  // Still there once the list has stopped measuring.
  const view = await settle(page, 12);
  expect(view.mode).toBe("free-scrolling");
  const line = await readNewLine(page);
  expect(Math.abs((line?.top ?? Number.NaN) - PEEK_PX)).toBeLessThanOrEqual(
    SLACK_PX,
  );
}

function unreadDividerRowKey(page: Page): Promise<string | null> {
  return page.evaluate(
    () =>
      document
        .querySelector("[data-unread-divider]")
        ?.closest("[data-row-key]")
        ?.getAttribute("data-row-key") ?? null,
  );
}

/** Wheels until the New line is in view, clear of the message box, and names
 * its row. */
async function scrollToNewLine(
  page: Page,
  toward: "above" | "below",
): Promise<string | null> {
  await expect
    .poll(
      async () => {
        const line = await readNewLine(page);
        if (
          line !== null &&
          line.top >= 0 &&
          line.bottom <= line.viewHeight / 2
        )
          return true;
        const blind = toward === "below" ? 300 : -300;
        await page.mouse.wheel(
          0,
          line === null ? blind : line.top - line.viewHeight / 4,
        );
        await settle(page, 2);
        return false;
      },
      { intervals: [0], timeout: 15_000 },
    )
    .toBe(true);
  return unreadDividerRowKey(page);
}

function isRowLoaded(page: Page, rowKey: string): Promise<boolean> {
  return page.evaluate((key) => {
    const probe = window.__chatScrollProbe;
    const at = probe.ordinalOf(key);
    if (at === null) throw new Error(`${key} has no place in the chat`);
    return (probe.hydratedRange()?.spans ?? []).some(
      (span) => at >= span.fromOrdinal && at < span.toOrdinal,
    );
  }, rowKey);
}

/** With ranges held, loads the page around one row without moving the view. */
async function loadRowsAround(page: Page, rowKey: string): Promise<void> {
  await page.evaluate((key) => {
    const probe = window.__chatScrollProbe;
    probe.holdOrdinal(probe.ordinalOf(key));
    probe.releaseRanges();
    probe.holdRanges();
    probe.holdOrdinal(null);
  }, rowKey);
  await expect.poll(() => isRowLoaded(page, rowKey)).toBe(true);
  await settle(page, 12);
}

async function goToEnd(page: Page): Promise<void> {
  await page.keyboard.press("End");
  expect((await settle(page, 12)).fromEnd).toBeLessThanOrEqual(1);
}

/** To the end, with the rows far from it unloaded. */
async function leaveForTheEnd(page: Page, unloaded: string): Promise<void> {
  await goToEnd(page);
  await page.evaluate(() => window.__chatScrollProbe.evictCold());
  expect(await isRowLoaded(page, unloaded)).toBe(false);
}

const chip = (page: Page) => page.locator("[data-chat-unread-chip]");

interface Sends {
  readonly first: number;
  readonly last: number;
}

/** What the chip says, the new replies that are loaded, and whether every row
 *  of the conversation is. */
function readChip(page: Page, sends: Sends) {
  return page.evaluate(({ first, last }) => {
    const probe = window.__chatScrollProbe;
    const range = probe.hydratedRange();
    const loaded = (at: number | null): boolean =>
      at !== null &&
      (range?.spans ?? []).some(
        (span) => at >= span.fromOrdinal && at < span.toOrdinal,
      );
    return {
      label: document.querySelector("[data-chat-unread-chip]")?.textContent,
      loadedRows: Array.from(
        { length: last - first + 1 },
        (_unused, offset) =>
          `assistant:turn-bot-send-${String(first + offset)}`,
      ).filter((row) => loaded(probe.ordinalOf(row))),
      everyRow:
        range !== null &&
        Array.from({ length: range.rowCount }, (_unused, at) => at).every(
          loaded,
        ),
    };
  }, sends);
}

/**
 * The chip counts the new replies that are loaded. While any row is not
 * loaded it says there may be more, wherever that row stands: an earlier
 * turn can hold a later send.
 */
async function expectChipCountsLoaded(page: Page, sends: Sends): Promise<void> {
  await expect(async () => {
    const { label, loadedRows, everyRow } = await readChip(page, sends);
    expect(label).toBe(
      `${String(loadedRows.length)}${everyRow ? "" : "+"} new`,
    );
  }).toPass({ timeout: 10_000 });
}

for (const view of ["bots", "detailed"]) {
  test(`${view} recovers two unread replies when the task list still shows the receipt`, async ({
    page,
  }) => {
    // The list stops after send 5. The opening transcript already includes
    // sends 6 and 7, with the first above the viewport.
    await page.goto(
      `${fixture("chat-scroll-model")}?line=windowed&view=${view}&turns=20&exactUnread=1&botSends=8&botSendLines=14&unseenSends=2&listThrough=5`,
    );
    const above = page.locator('[data-chat-unread-chip="above"]');
    await expect(above).toHaveText("2 new");
    await above.click();
    await expectLandedOnNewLine(page);
  });

  test(`${view} opens at the newest reply and follows the end until a chip press`, async ({
    page,
  }) => {
    await page.goto(
      `${fixture("chat-scroll-model")}?line=windowed&view=${view}&turns=20&${TALL}`,
    );
    const above = page.locator('[data-chat-unread-chip="above"]');
    await expect(above).toHaveText("5 new");
    const atEnd = await settle(page, 12);
    expect(atEnd.mode).toBe("following-end");
    expect(atEnd.fromEnd).toBeLessThanOrEqual(1);
    await above.click();
    await expectLandedOnNewLine(page);
    await expect(chip(page)).toHaveCount(0);
  });
}

test("New keeps its place as the inset above the divider changes during the jump", async ({
  page,
}) => {
  await open(page, TALL);
  await expect(chip(page)).toHaveText("5 new");
  // Model a heading changing size as neighbouring replies arrive. Each
  // measurement moves the destination before the jump can validate it.
  const changes = await page.evaluateHandle(() => {
    window.__chatScrollProbe.holdRanges();
    let count = 0;
    Reflect.set(window, "__holdChatJumpSettlement", (view: HTMLElement) => {
      const row = view
        .querySelector("[data-unread-divider]")
        ?.closest<HTMLElement>("[data-row-key]");
      if (!row) throw new Error("Missing unread reply");
      count += 1;
      row.style.paddingTop = `${String(count * 11)}px`;
      if (count === 4)
        Reflect.deleteProperty(window, "__holdChatJumpSettlement");
      return false;
    });
    return () => count;
  });
  await chip(page).click();
  await page.waitForFunction((read) => read() === 4, changes);
  await expectLandedOnNewLine(page);
});

const EVENTS = "exactUnread=1&focusedIndex=1&botSends=1&unseenSends=0";

test("New on an event line opens its three arrivals without a reply chip", async ({
  page,
}) => {
  await open(page, EVENTS + "&arrivals=3");
  const header = page.getByTestId("outside-fold");
  const divider = page.getByRole("button", { name: "New", exact: true });
  await expect(header.getByRole("button")).toHaveAttribute(
    "aria-expanded",
    "false",
  );
  await expect(chip(page)).toHaveCount(0);
  await expect(divider).toBeVisible();
  await divider.click();
  await expect(header.getByRole("button")).toHaveAttribute(
    "aria-expanded",
    "true",
  );
  await expect(page.getByTestId("outside-activity-cards")).toBeVisible();
});

test("the event line uses the first indexed arrival before its body loads", async ({
  page,
}) => {
  // Only arrival-0 falls within the opening interval. The bodies in the
  // tail are later, so a mark here must come from the index.
  await open(
    page,
    EVENTS + "&arrivals=100&listThrough=1&tailBytes=3000&mountLater=1",
  );
  await page.waitForFunction(
    () =>
      "__chatScrollProbe" in window &&
      window.__chatScrollProbe.windowState()?.skeletonComplete === true,
  );
  await page.evaluate(() => {
    window.__chatScrollProbe.holdRanges();
    window.__chatScrollProbe.mountNow();
  });
  await expect(
    page.getByRole("button", { name: "New", exact: true }),
  ).toBeVisible();
  expect(await isRowLoaded(page, "arrival-0")).toBe(false);
  await expect(chip(page)).toHaveCount(0);
});

test("the pool event line waits for the serving computer to rule out a personal reply", async ({
  page,
}) => {
  await open(page, EVENTS + "&poolUnread=1&holdUnread=1&arrivals=3");
  await expect(page.getByTestId("outside-fold")).toBeVisible();
  await expect
    .poll(() => page.evaluate(() => window.__unreadProbe.queued()))
    .toBe(1);
  await expect(page.locator("[data-unread-divider]")).toHaveCount(0);
  await page.evaluate(() => window.__unreadProbe.answer(0));
  await expect(
    page.getByRole("button", { name: "New", exact: true }),
  ).toBeVisible();
});

test("Detailed keeps its reply-only divider when an event line would be new", async ({
  page,
}) => {
  await page.goto(
    `${fixture("chat-scroll-model")}?line=windowed&view=detailed&turns=1&${EVENTS}&arrivals=3`,
  );
  await expect(page.getByText("arrival-2", { exact: true })).toBeVisible();
  await settle(page, 12);
  await expect(page.locator("[data-unread-divider]")).toHaveCount(0);
});

test("a personal reply takes precedence over a newer event line", async ({
  page,
}) => {
  await open(
    page,
    "exactUnread=1&focusedIndex=1&botSends=1&unseenSends=1&arrivals=3",
  );
  await expect(page.getByTestId("outside-fold")).toBeVisible();
  await expect
    .poll(() => unreadDividerRowKey(page))
    .toBe("assistant:turn-bot-send-0");
  await expect(page.locator("[data-unread-divider]")).toHaveCount(1);
});

test("a live event line appears without New while following the end", async ({
  page,
}) => {
  await open(page, EVENTS);
  await expect(page.getByTestId("chat-messages-scroll")).toBeVisible();
  expect((await settle(page, 12)).mode).toBe("following-end");
  await page.evaluate(() => window.__unreadProbe.appendArrival());
  await expect(page.getByTestId("outside-fold")).toBeVisible();
  expect((await settle(page, 12)).mode).toBe("following-end");
  await expect(page.locator("[data-unread-divider]")).toHaveCount(0);
});

test("New moves from a closed outside line to its first unread reply on a chip press", async ({
  page,
}) => {
  await open(page, TALL + "&foldFirstUnread=1");
  await expect(chip(page)).toHaveText("5 new");
  const header = page
    .locator("[data-row-key]")
    .filter({ has: page.getByTestId("outside-fold") })
    .first();
  const outsideFold = header.getByTestId("outside-fold");
  await expect(outsideFold).toBeVisible();
  await expect(outsideFold.getByRole("button")).toHaveAttribute(
    "aria-expanded",
    "false",
  );
  await expect(header.locator("[data-unread-divider]")).toBeVisible();
  await chip(page).click();
  await expectLandedOnNewLine(page);
  await expect(outsideFold.getByRole("button")).toHaveAttribute(
    "aria-expanded",
    "true",
  );
  await expect(
    page
      .getByTestId("outside-activity-cards")
      .locator('button[aria-expanded="true"]'),
  ).toHaveCount(1);
  await expect(
    page.locator(
      '[data-row-key="assistant:turn-bot-send-3"] [data-unread-divider]',
    ),
  ).toBeVisible();
  await expect(page.locator("[data-unread-divider]")).toHaveCount(1);
});

test("New stays on an unmarked reply beneath a closed outside line", async ({
  page,
}) => {
  await open(page, TALL + "&foldFirstUnread=plain");
  await expect(chip(page)).toHaveText("5 new");
  await chip(page).click();
  await expectLandedOnNewLine(page);
  expect(await unreadDividerRowKey(page)).toBe("assistant:turn-bot-send-3");
  const outsideHeader = page
    .locator("[data-row-key]")
    .filter({ has: page.getByTestId("outside-fold") });
  await expect(outsideHeader.last().getByRole("button")).toHaveAttribute(
    "aria-expanded",
    "false",
  );
  await expect(outsideHeader.locator("[data-unread-divider]")).toHaveCount(0);
});

test("new replies that fit on one screen leave the view at the end", async ({
  page,
}) => {
  await open(page, SHORT);
  await expect.poll(() => readNewLine(page)).not.toBeNull();

  const view = await settle(page, 12);
  expect(view.mode).toBe("following-end");
  expect(view.fromEnd).toBeLessThanOrEqual(1);
  const line = await readNewLine(page);
  expect(line?.top).toBeGreaterThanOrEqual(0);
  expect(line?.bottom).toBeLessThanOrEqual(line?.viewHeight ?? 0);
  await expect(chip(page)).toHaveCount(0);
});

/** Gives the held answer, and waits until the chat has drawn what it changes. */
async function answerUnread(page: Page): Promise<void> {
  await page.evaluate(() => window.__unreadProbe.answer(0));
  await settle(page, 12);
}

test("after the New line was seen, jumping to the end keeps the chip gone and the line in the chat", async ({
  page,
}) => {
  await open(page, TALL);
  await chip(page).click();
  await expectLandedOnNewLine(page);

  await page.locator("[data-chat-scroll-pill]").click();
  await expect
    .poll(() => page.evaluate(() => window.__chatScrollProbe.mode()))
    .toBe("following-end");
  const atEnd = await settle(page, 12);
  expect(atEnd.fromEnd).toBeLessThanOrEqual(1);
  await expect(chip(page)).toHaveCount(0);

  const line = page.locator("[data-unread-divider]");
  await line.scrollIntoViewIfNeeded();
  await expect(line).toBeInViewport();
});

test("jumping to the end before the New line was seen keeps the chip", async ({
  page,
}) => {
  await open(page, TALL);
  await expect(chip(page)).toHaveText("5 new");
  await page.mouse.wheel(0, -250);
  const reader = await settle(page, 12);
  expect(reader.fromEnd).toBeGreaterThan(1);
  const line = await readNewLine(page);
  expect(line).not.toBeNull();
  expect(line?.bottom).toBeLessThanOrEqual(0);

  await page.locator("[data-chat-scroll-pill]").click();
  await expect
    .poll(() => page.evaluate(() => window.__chatScrollProbe.mode()))
    .toBe("following-end");
  expect((await settle(page, 12)).fromEnd).toBeLessThanOrEqual(1);
  await expect(chip(page)).toHaveText("5 new");
});

test("seeing a split turn's New line keeps the chip gone after its first unread row is evicted", async ({
  page,
}) => {
  await page.goto(
    `${fixture("chat-scroll-model")}?line=windowed&view=detailed&turns=20&exactUnread=1&botSends=50&botWork=40&unseenSends=30`,
  );
  await expect(chip(page)).toHaveText("30 new");
  await chip(page).click();
  await expectLandedOnNewLine(page);

  const unread = page.locator("[data-unread-divider]");
  const rowKey = await unread
    .locator("xpath=ancestor::*[@data-row-key][1]")
    .getAttribute("data-row-key");
  expect(rowKey).not.toBeNull();
  expect(rowKey).not.toBe("assistant:turn-bot-send-20");

  await leaveForTheEnd(page, "assistant:turn-bot-send-20");
  await settle(page, 12);
  await expect(chip(page)).toHaveCount(0);
});

test("an unread later send keeps its chip when only the read start of its turn was seen", async ({
  page,
}) => {
  const turn = "assistant:turn-bot-send-1";
  // The only unread reply is the second send of turn 1.
  await page.goto(
    `${fixture("chat-scroll-model")}?line=windowed&view=detailed&turns=1&exactUnread=1&holdUnread=1&staggerUnreadTurn=1&unreadThrough=1&botTurnSends=2&botWork=12&botSends=60&unseenSends=59&tailBytes=22000`,
  );
  await expect(page.locator("[data-row-key]").first()).toBeVisible();
  await page.waitForFunction(() => window.__unreadProbe.queued() === 1);
  await page.keyboard.press("Home");
  await settle(page, 12);
  expect(await scrollToNewLine(page, "below")).toBe(turn);
  await expect(
    page.getByText("Update 1.1, line 1.", { exact: true }),
  ).not.toBeInViewport();

  await leaveForTheEnd(page, turn);
  await page.evaluate(() => window.__unreadProbe.answer(0));
  await expect(chip(page)).toHaveText("1 new");
  await chip(page).click();
  await expectLandedOnNewLine(page);
  await expect(
    page.locator("[data-row-key]", {
      has: page.locator("[data-unread-divider]"),
    }),
  ).toContainText("Update 1.1, line 1.");
  await expect(chip(page)).toHaveCount(0);
});

test("reconnect keeps a seen line's chip gone through the pending answer", async ({
  page,
}) => {
  await open(
    page,
    "exactUnread=1&holdUnread=1&focusedIndex=1&botSends=500&botSendLines=3&unseenSends=450&tailBytes=22000",
  );
  await expect(chip(page)).toHaveText(/^\d+\+ new$/);
  await page.waitForFunction(() => window.__unreadProbe.queued() === 1);
  await page.evaluate(() => window.__unreadProbe.answer(0));
  await expect(chip(page)).toHaveText("450 new");
  await chip(page).click();
  await expectLandedOnNewLine(page);
  await expect(chip(page)).toHaveCount(0);

  await leaveForTheEnd(page, "assistant:turn-bot-send-50");
  expect(await isRowLoaded(page, "assistant:turn-bot-send-499")).toBe(true);

  await page.evaluate(() => window.__unreadProbe.reconnect());
  await page.waitForFunction(() => window.__unreadProbe.queued() === 1);
  await expect(chip(page)).toHaveCount(0);
  await answerUnread(page);
  await expect(chip(page)).toHaveCount(0);
});

for (const answered of ["before", "after"]) {
  test(`a line seen before the count arrives stays seen when the count comes ${answered} a view switch`, async ({
    page,
  }) => {
    await open(
      page,
      "exactUnread=1&holdUnread=1&botSends=3&botWork=12&unseenSends=2&tailBytes=220000",
    );
    await expect(page.locator("[data-unread-divider]")).toBeInViewport();
    await page.waitForFunction(() => window.__unreadProbe.queued() === 1);
    if (answered === "before") await answerUnread(page);
    await expect(chip(page)).toHaveCount(0);

    await goToEnd(page);
    await page.evaluate(() => window.__burstProbe.setView("detailed"));
    expect((await settle(page, 12)).fromEnd).toBeLessThanOrEqual(1);
    await expect(chip(page)).toHaveCount(0);
    if (answered === "after") await answerUnread(page);
    await expect(chip(page)).toHaveCount(0);
    expect(await scrollToNewLine(page, "above")).toContain(
      "assistant:turn-bot-send-1#",
    );
  });
}

test("seeing only the work above an unread reply keeps its chip after a view switch", async ({
  page,
}) => {
  await page.goto(
    `${fixture("chat-scroll-model")}?line=windowed&view=detailed&turns=1&exactUnread=1&holdUnread=1&botSends=6&botSendLines=12&botWork=30&unseenSends=5&tailBytes=400000`,
  );
  await expect(chip(page)).toHaveText(/^5\+? new$/);
  await page.keyboard.press("Home");
  await settle(page, 12);
  expect(await scrollToNewLine(page, "below")).toBe(
    "assistant:turn-bot-send-1",
  );
  await expect(
    page.getByText("Update 1, line 1.", { exact: true }),
  ).not.toBeInViewport();

  await goToEnd(page);
  await page.evaluate(() => window.__burstProbe.setView("bots"));
  await settle(page, 12);
  await expect(chip(page)).toHaveText(/^5\+? new$/);
  await answerUnread(page);
  await expect(chip(page)).toHaveText("5 new");
});

for (const { seenAt, work } of [
  { seenAt: "with", work: 2 },
  { seenAt: "after", work: 8 },
  { seenAt: "before", work: 8 },
]) {
  test(`an unread reply seen ${seenAt} the line over its work keeps the chip gone once the count arrives`, async ({
    page,
  }) => {
    await page.goto(
      `${fixture("chat-scroll-model")}?line=windowed&view=detailed&turns=1&exactUnread=1&holdUnread=1&botSends=3&botSendLines=12&botWork=${String(work)}&unseenSends=2&tailBytes=400000`,
    );
    await expect(chip(page)).toHaveText(/^2\+? new$/);
    const reply = page.getByText("Update 1, line 1.", { exact: true });
    const scrollToReply = (step: number): Promise<void> =>
      expect(async () => {
        await page.mouse.wheel(0, step);
        await settle(page, 2);
        await expect(reply).toBeInViewport({ timeout: 1 });
      }).toPass({ intervals: [0], timeout: 15_000 });
    if (seenAt === "before") {
      await scrollToReply(-300);
      // Read, but the line over its work is still above.
      await goToEnd(page);
      await expect(chip(page)).toHaveText(/^2\+? new$/);
    } else {
      await page.keyboard.press("Home");
      await settle(page, 12);
    }
    expect(
      await scrollToNewLine(page, seenAt === "before" ? "above" : "below"),
    ).toBe("assistant:turn-bot-send-1");
    if (seenAt === "with") await expect(reply).toBeInViewport();
    else await expect(reply).not.toBeInViewport();
    await expect(chip(page)).toHaveCount(0);
    if (seenAt === "after") await scrollToReply(300);

    await goToEnd(page);
    await answerUnread(page);
    await expect(chip(page)).toHaveCount(0);
    expect(await scrollToNewLine(page, "above")).toContain(
      "assistant:turn-bot-send-1#",
    );
  });
}

test("a subagent's reply seen before the count arrives keeps the chip gone", async ({
  page,
}) => {
  await page.goto(
    `${fixture("chat-scroll-model")}?line=windowed&view=detailed&turns=20&exactUnread=1&holdUnread=1&botSends=30&nestedSends=1&unseenSends=25&tailBytes=400000`,
  );
  await expect(chip(page)).toHaveText(/^25\+? new$/);
  expect(await scrollToNewLine(page, "above")).toBe(
    "assistant:turn-bot-send-5",
  );
  await expect(chip(page)).toHaveCount(0);

  await goToEnd(page);
  await answerUnread(page);
  await expect(chip(page)).toHaveCount(0);
});

test("the chip stays gone over the work of an earlier reply when the host cannot tell the count", async ({
  page,
}) => {
  await page.goto(
    `${fixture("chat-scroll-model")}?line=windowed&view=detailed&turns=1&exactUnread=1&holdUnread=1&unknownUnread=1&botSends=60&botWork=8&unseenSends=59&tailBytes=22000&mountLater=1`,
  );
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
  await page.waitForFunction(() => window.__unreadProbe.queued() === 1);
  const later = await scrollToNewLine(page, "above");
  const place = Number(/-(\d+)$/.exec(later ?? "")?.[1]);
  const reply = (at: number) =>
    page.getByText(`Update ${String(at)}, line 1.`, { exact: true });
  await expect(async () => {
    await page.mouse.wheel(0, 200);
    await settle(page, 2);
    await expect(reply(place)).toBeInViewport({ timeout: 1 });
  }).toPass({ intervals: [0], timeout: 15_000 });

  const earlier = `assistant:turn-bot-send-${String(place - 1)}`;
  await loadRowsAround(page, earlier);
  await expect(chip(page)).toBeVisible();
  const first = Number(
    /-(\d+)$/.exec((await scrollToNewLine(page, "above")) ?? "")?.[1],
  );
  expect(first).toBeLessThan(place);
  await expect(chip(page)).toHaveCount(0);
  await page.mouse.wheel(0, 300);
  await settle(page, 12);
  expect((await readNewLine(page))?.bottom ?? 0).toBeLessThanOrEqual(0);
  await expect(reply(first)).not.toBeInViewport();

  await answerUnread(page);
  await expect(chip(page)).toHaveCount(0);
});

for (const unloaded of [false, true]) {
  test(`an earlier reply sent at the same time as the seen one brings the chip back when it loads${unloaded ? " after the seen one is unloaded" : ""}`, async ({
    page,
  }) => {
    await open(page, `${LONG_CHAT}&sameSendTime=1`);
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
    // Far enough from the end to be unloaded there.
    if (unloaded) await loadRowsAround(page, "assistant:turn-bot-send-200");
    await chip(page).click();
    await expectLandedOnNewLine(page);
    await expect(chip(page)).toHaveCount(0);
    if (unloaded) {
      const seen = await unreadDividerRowKey(page);
      const place = Number(
        /^assistant:turn-bot-send-(\d+)$/.exec(seen ?? "")?.[1],
      );
      expect(place).toBeGreaterThan(50);
      await leaveForTheEnd(page, `assistant:turn-bot-send-${String(place)}`);
      await expect(chip(page)).toHaveCount(0);
      await loadRowsAround(
        page,
        `assistant:turn-bot-send-${String(place - 1)}`,
      );
    } else await loadEarlierReplies(page, 1);
    await expect(chip(page)).toBeVisible();
  });
}

test("a reply seen before the count arrives stays seen when its row is unloaded", async ({
  page,
}) => {
  const turn = "assistant:turn-bot-send-1";
  await page.goto(
    `${fixture("chat-scroll-model")}?line=windowed&view=detailed&turns=1&exactUnread=1&holdUnread=1&unreadThrough=1&botSends=60&botSendLines=6&unseenSends=59&tailBytes=22000`,
  );
  await expect(page.locator("[data-row-key]").first()).toBeVisible();
  await page.waitForFunction(() => window.__unreadProbe.queued() === 1);
  await page.keyboard.press("Home");
  await settle(page, 12);
  expect(await scrollToNewLine(page, "below")).toBe(turn);

  await leaveForTheEnd(page, turn);
  await answerUnread(page);
  await expect(chip(page)).toHaveCount(0);
});

test("a reply seen in Detailed stays seen under the closed issue Focused draws for it", async ({
  page,
}) => {
  await page.goto(
    `${fixture("chat-scroll-model")}?line=windowed&view=detailed&turns=20&${TALL}&holdUnread=1&foldFirstUnread=1`,
  );
  await expect(chip(page)).toHaveText(/^5\+? new$/);
  expect(await scrollToNewLine(page, "above")).toContain(
    "assistant:turn-bot-send-3",
  );
  await expect(chip(page)).toHaveCount(0);

  await goToEnd(page);
  await page.evaluate(() => window.__burstProbe.setView("bots"));
  await settle(page, 12);
  await expect(chip(page)).toHaveCount(0);
  await expect(
    page.locator('[data-row-key="assistant:turn-bot-send-3"]'),
  ).toHaveCount(0);
  const foldedIssue = page
    .locator("[data-row-key]")
    .filter({ has: page.getByTestId("outside-fold") })
    .first();
  await expect(foldedIssue.getByTestId("outside-fold")).toBeVisible();
  await expect(
    foldedIssue.getByTestId("outside-fold").getByRole("button"),
  ).toHaveAttribute("aria-expanded", "false");
  await answerUnread(page);
  await expect(chip(page)).toHaveCount(0);
});

test("switching views after seeing the New line keeps the chip gone", async ({
  page,
}) => {
  await open(page, `${TALL}&botWork=4`);
  await chip(page).click();
  await expectLandedOnNewLine(page);
  await page.keyboard.press("End");
  expect((await settle(page, 12)).fromEnd).toBeLessThanOrEqual(1);
  const detailedWork = page.getByText("Reply 1, paragraph 1.", {
    exact: false,
  });
  await expect(detailedWork).toHaveCount(0);
  await page.evaluate(() => window.__burstProbe.setView("detailed"));
  expect((await settle(page, 12)).fromEnd).toBeLessThanOrEqual(1);
  await expect(detailedWork.first()).toBeVisible();
  await expect(chip(page)).toHaveCount(0);
});

test("a saved scrolled-up place is kept, with the chip pointing down to the New line", async ({
  page,
}) => {
  await open(page, `${TALL}&mountLater=1`);
  await page.waitForFunction(() => "__chatScrollProbe" in window);
  await page.evaluate(
    ({ row, offset }) => {
      window.__chatScrollProbe.seedSaved({
        mode: "free-scrolling",
        anchorMessageId: row,
        anchorIndex: null,
        offset,
      });
      window.__chatScrollProbe.mountNow();
    },
    { row: SAVED_ROW, offset: SAVED_OFFSET },
  );

  const below = page.locator('[data-chat-unread-chip="below"]');
  await expect(below).toBeVisible();
  await expect(below).toHaveText("5 new");
  const view = await settle(page, 12);
  expect(view.mode).toBe("free-scrolling");
  const rowTop = await page.evaluate(
    (row) => window.__chatScrollProbe.rowTop(row),
    SAVED_ROW,
  );
  expect(Math.abs((rowTop ?? Number.NaN) - SAVED_OFFSET)).toBeLessThanOrEqual(
    SLACK_PX,
  );

  await below.click();

  await expectLandedOnNewLine(page);
  await expect(chip(page)).toHaveCount(0);
});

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

const LONG_CHAT =
  "focusedIndex=1&botSends=500&botSendLines=3&unseenSends=450&tailBytes=22000&mountLater=1";

/**
 * Hold the reply's actual text, since its day heading and New divider can
 * both leave its row. Every range is answered on its own, after the landing.
 * Once the viewport stops fetching older rows, ask for the preceding ordinal
 * through the store just as a pending jump would, without moving the view.
 */
async function loadEarlierReplies(
  page: Page,
  deliveries: number,
): Promise<string> {
  await installFrameReader(page);
  const recording = await page.evaluateHandle((peek) => {
    const probe = window.__chatScrollProbe;
    const divider = () => document.querySelector("[data-unread-divider]");
    const landed = divider()
      ?.closest("[data-row-key]")
      ?.getAttribute("data-row-key");
    if (!landed)
      throw new Error("Expected the New divider on the landed reply");
    const top = () =>
      document
        .querySelector(`[data-row-key="${landed}"] p`)
        ?.getBoundingClientRect().top;
    const initial = top();
    if (initial === undefined) throw new Error("Missing reply body");
    const view = document.querySelector('[data-testid="chat-messages-scroll"]');
    if (!view) throw new Error("Missing transcript");
    const frames: { drift: number; atEnd: boolean; line: string | null }[] = [];
    const stop = window.__inEveryFrame((frame) => {
      const y = top();
      const line = divider();
      frames[frame] = {
        drift: y === undefined ? Infinity : Math.abs(y - initial),
        atEnd: probe.mode() === "following-end",
        line:
          line &&
          Math.abs(
            line.getBoundingClientRect().top -
              view.getBoundingClientRect().top -
              peek,
          ) <= 2
            ? (line.closest("[data-row-key]")?.getAttribute("data-row-key") ??
              null)
            : null,
      };
    });
    return () => {
      stop();
      return { landed, frames: frames.slice(1) };
    };
  }, PEEK_PX);
  for (let pageIndex = 0; pageIndex < deliveries; pageIndex++) {
    const before = await page.evaluate(() => {
      const probe = window.__chatScrollProbe;
      const first = probe.hydratedRange()?.spans[0]?.fromOrdinal;
      if (first === undefined) throw new Error("Missing loaded replies");
      probe.holdOrdinal(first - 1);
      probe.releaseRanges();
      probe.holdRanges();
      probe.holdOrdinal(null);
      return first;
    });
    await page.waitForFunction(
      (ordinal) =>
        (window.__chatScrollProbe.hydratedRange()?.spans[0]?.fromOrdinal ??
          Infinity) < ordinal,
      before,
    );
    await settle(page, 12);
  }
  const { landed, frames } = await recording.evaluate((finish) => finish());
  expect(frames.length).toBeGreaterThan(1);
  expect(frames.some((frame) => frame.atEnd)).toBe(false);
  expect(
    frames.every((frame) => frame.line === null || frame.line === landed),
  ).toBe(true);
  expect(Math.max(...frames.map((frame) => frame.drift))).toBeLessThanOrEqual(
    1,
  );
  await expect(page.locator('[data-chat-unread-chip="above"]')).toHaveText(
    /^\d+\+ new$/,
  );
  return page.evaluate(() => {
    const probe = window.__chatScrollProbe;
    const ordinal = probe.ordinalOf("assistant:turn-bot-send-0");
    const first = probe.hydratedRange()?.spans[0]?.fromOrdinal;
    if (ordinal === null || first === undefined)
      throw new Error("Missing bot sends");
    return `assistant:turn-bot-send-${String(first - ordinal)}`;
  });
}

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

declare global {
  interface Window {
    readonly __unreadProbe: {
      appendArrival(): void;
      holdFinalChunk(): void;
      pendingFinalChunk(): boolean;
      finishIndex(): void;
      reconnect(): void;
      queued(): number;
      finishList(): void;
      answer(offset: number): void;
      held(): readonly number[];
      unavailable(): readonly string[];
    };
  }
}

const COLD_UNREAD =
  "exactUnread=1&focusedIndex=1&botSends=500&botSendLines=3&unseenSends=450&tailBytes=22000";
const COLD_ROW = "assistant:turn-bot-send-50";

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
