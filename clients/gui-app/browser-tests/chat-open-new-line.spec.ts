import { expect, test } from "@playwright/test";
import { settle } from "./support/chat-scroll-oracle";
import {
  LONG_CHAT,
  OPEN_NEW_LINE_USE,
  SAVED_OFFSET,
  SAVED_ROW,
  SHORT,
  SLACK_PX,
  TALL,
  answerUnread,
  chip,
  expectLandedOnNewLine,
  goToEnd,
  isRowLoaded,
  leaveForTheEnd,
  loadEarlierReplies,
  loadRowsAround,
  open,
  readNewLine,
  scrollToNewLine,
  unreadDividerRowKey,
} from "./support/chat-open-new-line";
import { fixture } from "./support/fixtures";

test.use(OPEN_NEW_LINE_USE);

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
