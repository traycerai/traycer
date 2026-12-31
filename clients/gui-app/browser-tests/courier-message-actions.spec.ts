import { expect, test, type Locator, type Page } from "@playwright/test";
import {
  expectFixtureMessageButtonsPosition,
  fixture,
  isHitAtCentre,
  nextFrames,
} from "./support/fixtures.ts";
import { boxOf, groupOf } from "./support/courier-bubble-line.ts";

async function openBeside(page: Page, url: string): Promise<void> {
  await page.goto(`${url}&messageButtons=beside`);
  await expectFixtureMessageButtonsPosition(page, "beside");
}

async function open(page: Page, width: number): Promise<void> {
  await openBeside(
    page,
    `${fixture("courier-bubble-line-room")}?scene=widths&width=${String(width)}`,
  );
  await page.waitForFunction(
    () => window.__courierBubbleLineRoom?.ready === true,
  );

  await expect(page.locator("[data-courier-bubble]").first()).toBeVisible();
}

function message(page: Page, text: string): Locator {
  return groupOf(page, text);
}

async function actionControl(group: Locator): Promise<Locator> {
  const line = group.getByTestId("courier-bubble-line");
  await expect(line).toBeAttached();
  return line;
}

test.describe("message actions at the right", () => {
  test.use({ viewport: { width: 1440, height: 900 } });

  for (const width of [390, 670, 1200]) {
    test(`long bot and own messages keep a 48px far-side gap at ${String(width)}px`, async ({
      page,
    }) => {
      await open(page, width);
      const gaps = await page.evaluate(() => {
        const botGroup = Array.from(
          document.querySelectorAll(".group\\/courier-bubble"),
        ).find((node) => node.textContent.includes("Done as a rule:"));
        const personGroup = Array.from(
          document.querySelectorAll(".group\\/courier-bubble"),
        ).find((node) => node.textContent.startsWith("btw its better"));
        const gap = (group: Element | undefined, bot: boolean): number => {
          if (group === undefined)
            throw new Error("the width scene has no message");
          const bubble = group.querySelector("[data-courier-bubble-box]");
          const column = document.querySelector(".chat-transcript-column");
          if (bubble === null || column === null)
            throw new Error("message bubble or column is missing");
          const bubbleBox = bubble.getBoundingClientRect();
          const columnBox = column.getBoundingClientRect();
          return bot
            ? columnBox.right - 16 - bubbleBox.right
            : bubbleBox.left - columnBox.left - 16;
        };
        const transcript = document.querySelector<HTMLElement>(
          "[data-chat-transcript]",
        );
        if (transcript === null) throw new Error("chat transcript is missing");
        const inset =
          Number.parseFloat(
            getComputedStyle(transcript).getPropertyValue(
              "--courier-dots-inset",
            ),
          ) || 0;
        return {
          bot: gap(botGroup, true),
          person: gap(personGroup, false),
          inset,
        };
      });
      if (width < 1200) expect(gaps.inset).toBeGreaterThan(0);
      expect(
        Math.abs(gaps.bot - 48),
        `at ${String(width)}px, bot far-side gap`,
      ).toBeLessThanOrEqual(1);
      expect(
        Math.abs(gaps.person + gaps.inset - 48),
        `at ${String(width)}px, own far-side room including its inset`,
      ).toBeLessThanOrEqual(1);
    });
  }

  test("the 390px group column keeps its 48px gap around a reply with next steps", async ({
    page,
  }) => {
    await openBeside(
      page,
      `${fixture("courier-bubble-line-room")}?scene=widths&group=1&width=390`,
    );
    await page.waitForFunction(
      () => window.__courierBubbleLineRoom?.ready === true,
    );
    const group = message(page, "Reply to teammate:");
    await expect(group.getByText("Review the changelog")).toBeVisible();
    await expect(
      group.getByRole("button", { name: "Message actions" }),
    ).toBeAttached();
    const gap = await group.evaluate((element) => {
      const bubble = element.querySelector(
        "[data-courier-bubble], [data-courier-bubble-box]",
      );
      const column = document.querySelector(".chat-transcript-column");
      if (bubble === null || column === null) {
        throw new Error(
          `group reply column or bubble is missing: bubble=${String(bubble !== null)}, column=${String(column !== null)}, html=${element.outerHTML.slice(0, 800)}`,
        );
      }
      return (
        column.getBoundingClientRect().right -
        16 -
        bubble.getBoundingClientRect().right
      );
    });
    expect(Math.abs(gap - 48)).toBeLessThanOrEqual(1);
  });

  test("a reply below an exchange line shows its actions by pointer", async ({
    page,
  }) => {
    await openBeside(
      page,
      `${fixture("courier-bubble-line-room")}?scene=reply&width=390`,
    );
    await page.waitForFunction(
      () => window.__courierBubbleLineRoom?.ready === true,
    );
    const own = message(page, "Own reply: ship it.");
    const bubble = own.locator("[data-courier-bubble-box]");
    await bubble.hover();
    const line = own.getByTestId("courier-bubble-line");
    await expect(line).toHaveCSS("opacity", "1");
    const [bubbleBox, lineBox] = await Promise.all([
      boxOf(bubble),
      boxOf(line),
    ]);
    expect(lineBox.left).toBeGreaterThanOrEqual(bubbleBox.right);
    await expect(own.getByTestId("courier-bubble-quote")).toBeVisible();
  });

  test("wide chat shows the bot and own actions in the right side strip without moving rows", async ({
    page,
  }) => {
    await open(page, 1200);
    await page.evaluate(() =>
      window.__courierBubbleLineRoom?.setEditable(true),
    );
    const bot = message(page, "block:w-short-bot");
    const own = message(page, "we will do the prod later");
    const botBubble = bot.locator("[data-courier-bubble-box]");
    await botBubble.scrollIntoViewIfNeeded();
    const beforeBot = await page
      .locator("[data-row-key]")
      .evaluateAll((rows) =>
        rows.map(
          (row) =>
            `${row.getBoundingClientRect().top}:${row.getBoundingClientRect().height}`,
        ),
      );
    await botBubble.hover();
    const botLine = await actionControl(bot);
    await expect
      .poll(() =>
        botLine
          .locator("button")
          .evaluateAll((buttons) =>
            buttons.map((button) => button.getAttribute("aria-label")),
          ),
      )
      .toEqual([
        "Reply",
        "React",
        "Create thread",
        "Message details",
        "Copy text",
      ]);
    const botGeometry = await page.evaluate(() => {
      const line = document.querySelector(
        '[data-block-id="w-short-bot"] [data-testid="courier-bubble-line"]',
      );
      const bubble = document.querySelector(
        '[data-block-id="w-short-bot"] [data-courier-bubble-box]',
      );
      if (!(line instanceof HTMLElement) || !(bubble instanceof HTMLElement))
        throw new Error("expected bot line and bubble");
      const l = line.getBoundingClientRect();
      const b = bubble.getBoundingClientRect();
      return {
        gap: l.left - b.right,
        centreDelta: Math.abs((l.top + l.bottom - b.top - b.bottom) / 2),
      };
    });
    expect(botGeometry.gap).toBeCloseTo(6, 0);
    expect(botGeometry.centreDelta).toBeLessThanOrEqual(2);
    expect(
      await page
        .locator("[data-row-key]")
        .evaluateAll((rows) =>
          rows.map(
            (row) =>
              `${row.getBoundingClientRect().top}:${row.getBoundingClientRect().height}`,
          ),
        ),
    ).toEqual(beforeBot);
    const ownBubble = own.locator("[data-courier-bubble-box]");
    await ownBubble.scrollIntoViewIfNeeded();
    const beforeOwn = await page
      .locator("[data-row-key]")
      .evaluateAll((rows) =>
        rows.map(
          (row) =>
            `${row.getBoundingClientRect().top}:${row.getBoundingClientRect().height}`,
        ),
      );
    await ownBubble.hover();
    const ownLine = await actionControl(own);
    await expect
      .poll(() =>
        ownLine
          .locator("button")
          .evaluateAll((buttons) =>
            buttons.map((button) => button.getAttribute("aria-label")),
          ),
      )
      .toEqual([
        "Reply",
        "Edit",
        "Create thread",
        "Message details",
        "Copy text",
      ]);
    expect(
      await page
        .locator("[data-row-key]")
        .evaluateAll((rows) =>
          rows.map(
            (row) =>
              `${row.getBoundingClientRect().top}:${row.getBoundingClientRect().height}`,
          ),
        ),
    ).toEqual(beforeOwn);
  });

  test("narrow chat puts one Message actions button on each message and opens the same action order", async ({
    page,
  }) => {
    await open(page, 670);
    await page.evaluate(() =>
      window.__courierBubbleLineRoom?.setEditable(true),
    );
    for (const [text, expected] of [
      [
        "block:w-short-bot",
        ["Reply", "React", "Create thread", "Message details", "Copy text"],
      ],
      [
        "we will do the prod later",
        ["Reply", "Edit", "Create thread", "Message details", "Copy text"],
      ],
    ] as const) {
      const group = message(page, text);
      const bubble = group.locator("[data-courier-bubble-box]");
      await bubble.hover();
      const dots = group.getByRole("button", { name: "Message actions" });
      await expect(dots).toBeVisible();
      const dotsBox = await boxOf(dots);
      const bubbleBox = await boxOf(group.locator("[data-courier-bubble-box]"));
      expect(dotsBox.left).toBeGreaterThanOrEqual(bubbleBox.right);
      await dots.click();
      await expect(page.getByRole("menu")).toBeVisible();
      await expect(page.getByRole("menuitem")).toHaveCount(expected.length);
      await expect
        .poll(() =>
          page
            .getByRole("menuitem")
            .evaluateAll((items) =>
              items.map((item) => item.textContent.trim()),
            ),
        )
        .toEqual([...expected]);
      await page.keyboard.press("Escape");
      await expect(dots).toBeFocused();
      if (text === "block:w-short-bot") {
        await dots.click();
        await page.getByRole("menuitem", { name: "Reply" }).click();
        await expect
          .poll(() =>
            page.evaluate(() => window.__courierBubbleLineRoom?.replyText()),
          )
          .toContain("All green.");
      }
    }
  });

  test("a narrow own message stays inset from right-side marks by the dots room", async ({
    page,
  }) => {
    await open(page, 760);
    await page.evaluate(() =>
      window.__courierBubbleLineRoom?.setEditable(true),
    );
    const group = message(page, "btw its better");
    const bubble = group.locator("[data-courier-bubble-box]");
    const transcript = page.locator("[data-chat-transcript]");
    const marks = page.locator('[data-testid="chat-turn-minimap-hit-strip"]');
    await expect(marks).toBeVisible();
    await expect
      .poll(() =>
        transcript.evaluate((element) =>
          Number.parseFloat(
            getComputedStyle(element).getPropertyValue("--courier-dots-inset"),
          ),
        ),
      )
      .toBeGreaterThan(0);
    const inset = await transcript.evaluate((element) =>
      Number.parseFloat(
        getComputedStyle(element).getPropertyValue("--courier-dots-inset"),
      ),
    );
    const beforeHover = await boxOf(bubble);
    await transcript.evaluate((element) =>
      element.style.removeProperty("--courier-dots-inset"),
    );
    await nextFrames(page, 2);
    const withoutInset = await boxOf(bubble);
    await transcript.evaluate(
      (element, value) =>
        element.style.setProperty("--courier-dots-inset", value),
      `${String(inset)}px`,
    );
    await nextFrames(page, 2);
    const withInset = await boxOf(bubble);
    expect(withoutInset.right - withInset.right).toBeCloseTo(inset, 0);
    expect(withInset.right).toBeCloseTo(beforeHover.right, 0);
    await bubble.hover();
    const dots = group.getByRole("button", { name: "Message actions" });
    await expect(dots).toBeVisible();
    const [dotsBox, marksBox, listBox, afterHover] = await Promise.all([
      boxOf(dots),
      boxOf(marks),
      page.getByTestId("chat-messages-scroll").evaluate((element) => {
        const box = element.getBoundingClientRect();
        return { left: box.left, right: box.left + element.clientWidth };
      }),
      boxOf(bubble),
    ]);
    expect(dotsBox.right).toBeLessThanOrEqual(listBox.right);
    expect(dotsBox.right).toBeLessThanOrEqual(marksBox.left);
    expect(afterHover.right).toBeCloseTo(withInset.right, 0);
  });

  test("keyboard navigation opens a narrow action menu and returns focus to the dots", async ({
    page,
  }) => {
    await open(page, 670);
    const group = message(page, "block:w-short-bot");
    const bubble = group.locator("[data-courier-bubble-box]");
    const dots = group.getByRole("button", { name: "Message actions" });
    await bubble.focus();
    await page.keyboard.press("Tab");
    await expect(dots).toBeFocused();
    await page.keyboard.press("Enter");
    const menu = page.getByRole("menu");
    await expect(menu).toBeVisible();
    await page.keyboard.press("ArrowDown");
    await expect(page.getByRole("menuitem", { name: "React" })).toBeFocused();
    await page.keyboard.press("Escape");
    await expect(menu).toBeHidden();
    await expect(dots).toBeFocused();
    await page.keyboard.press("Space");
    await expect(menu).toBeVisible();
    await page.keyboard.press("Escape");
    await expect(dots).toBeFocused();
  });

  test("Tab reaches the real chat dots and Escape returns focus to them", async ({
    page,
  }) => {
    await page.setViewportSize({ width: 820, height: 800 });
    await openBeside(
      page,
      `${fixture("courier-old-chat-eye")}?history=new&long=1&w=760`,
    );
    await expect(page.getByTestId("chat-tile")).toBeVisible();
    await page.waitForFunction(() => window.__eyeProbe?.ready === true);
    const messageBubble = page.locator("[data-courier-bubble-box]").first();
    const rowKey = await messageBubble.evaluate((element) => {
      const key =
        element.closest<HTMLElement>("[data-row-key]")?.dataset.rowKey;
      if (key === undefined) throw new Error("the message has no row key");
      return key;
    });
    const row = page.locator(`[data-row-key="${rowKey}"]`);
    const bubble = row.locator("[data-courier-bubble-box]").first();
    const group = bubble.locator(
      "xpath=ancestor::*[contains(@class, 'group/courier-bubble')][1]",
    );
    const dots = group.getByRole("button", { name: "Message actions" });
    await bubble.focus();
    await page.keyboard.press("Tab");
    await expect(dots).toBeFocused();
    await page.keyboard.press("Enter");
    const menu = page.getByRole("menu");
    await expect(menu).toBeVisible();
    await page.keyboard.press("ArrowDown");
    await page.keyboard.press("ArrowDown");
    await page.keyboard.press("Escape");
    await expect(menu).toBeHidden();
    await expect(dots).toBeFocused();
  });

  test("Reply from a real chat message focuses the composer and adds its quote", async ({
    page,
  }) => {
    await page.setViewportSize({ width: 820, height: 800 });
    await openBeside(
      page,
      `${fixture("courier-old-chat-eye")}?history=new&long=1&w=760`,
    );
    await expect(page.getByTestId("chat-tile")).toBeVisible();
    await page.waitForFunction(() => window.__eyeProbe?.ready === true);
    const bubble = page.locator("[data-courier-bubble-box]").first();
    const rowKey = await bubble.evaluate((element) => {
      const key =
        element.closest<HTMLElement>("[data-row-key]")?.dataset.rowKey;
      if (key === undefined) throw new Error("the message has no row key");
      return key;
    });
    const row = page.locator(`[data-row-key="${rowKey}"]`);
    const rowBubble = row.locator("[data-courier-bubble-box]").first();
    const group = rowBubble.locator(
      "xpath=ancestor::*[contains(@class, 'group/courier-bubble')][1]",
    );
    await rowBubble.hover();
    await group.getByRole("button", { name: "Message actions" }).click();
    await page.getByRole("menuitem", { name: "Reply" }).click();
    await expect(page.getByRole("textbox").last()).toBeFocused();
    await expect(page.getByTestId("courier-reply-bar")).toBeVisible();
  });

  test("a real thread start and its first own message share the right edge in a narrow chat", async ({
    page,
  }) => {
    await page.setViewportSize({ width: 820, height: 800 });
    await openBeside(
      page,
      `${fixture("courier-old-chat-eye")}?history=new&long=1&thread=1&start=person&w=760`,
    );
    await expect(page.getByTestId("chat-tile")).toBeVisible();
    await page.waitForFunction(() => window.__eyeProbe?.ready === true);
    const scroller = page.getByTestId("chat-messages-scroll");
    await scroller.evaluate((element) => {
      element.scrollTop = 0;
    });
    const startRegion = page.getByRole("region", {
      name: "Message this thread starts from",
    });
    const startBubble = startRegion.locator('[data-quotable="true"]');
    const firstOwnText = page.getByText("Now add a tag to it", {
      exact: true,
    });
    const firstOwnRow = firstOwnText.locator(
      "xpath=ancestor::*[@data-row-key][1]",
    );
    const firstOwnBubble = firstOwnRow.locator("[data-courier-bubble-box]");
    await expect(startBubble).toBeVisible();
    await expect(firstOwnBubble).toBeVisible();
    const transcript = page.locator("[data-chat-transcript]");
    const inset = await transcript.evaluate((element) =>
      Number.parseFloat(
        getComputedStyle(element).getPropertyValue("--courier-dots-inset"),
      ),
    );
    expect(inset).toBeGreaterThan(0);
    const startRight = await startBubble.evaluate(
      (element) => element.getBoundingClientRect().right,
    );
    await firstOwnBubble.scrollIntoViewIfNeeded();
    const ownRight = await firstOwnBubble.evaluate(
      (element) => element.getBoundingClientRect().right,
    );
    expect(Math.abs(startRight - ownRight)).toBeLessThanOrEqual(1);
  });

  test("the strip follows the pointer from the message and stays beside the message", async ({
    page,
  }) => {
    for (const width of [1200, 670]) {
      await open(page, width);
      const group = message(page, "block:w-short-bot");
      const bubble = group.locator("[data-courier-bubble-box]");
      await bubble.hover();
      const target =
        width > 700
          ? await actionControl(group)
          : group.getByRole("button", { name: "Message actions" });
      const line = group.getByTestId("courier-bubble-line");
      const bubbleBox = await boxOf(bubble);
      const targetBox = await boxOf(target);
      const steps = 8;
      for (let step = 0; step <= steps; step += 1) {
        const x =
          bubbleBox.right + ((targetBox.left - bubbleBox.right) * step) / steps;
        const y = (bubbleBox.top + bubbleBox.bottom) / 2;
        await page.mouse.move(x, y);
        await expect(target).toBeVisible();
        await expect(line).toHaveCSS("opacity", "1");
      }
    }
  });

  test("the shown strip's empty shell lets pointer hits pass through", async ({
    page,
  }) => {
    await open(page, 1200);
    const group = message(page, "block:w-short-bot");
    await group.locator("[data-courier-bubble-box]").hover();
    const line = await actionControl(group);
    const strip = await boxOf(line);
    const hit = await page.evaluate(
      ({ x, y }) => {
        const target = document.elementFromPoint(x, y);
        if (target === null)
          throw new Error("the strip shell has no hit target");
        return {
          line: target.closest('[data-testid="courier-bubble-line"]') !== null,
          rail: target.closest("[data-courier-capsule-rail]") !== null,
        };
      },
      { x: strip.left + 2, y: (strip.top + strip.bottom) / 2 },
    );
    expect(hit.line).toBe(false);
    expect(hit.rail).toBe(false);
  });

  test("four-corner drags still select message text while the strip is shown", async ({
    page,
  }) => {
    await open(page, 670);
    const bubble = message(page, "block:w-long-bot").locator(
      "[data-courier-bubble-box]",
    );
    const scroller = page.getByTestId("chat-messages-scroll");
    await scroller.evaluate((list) => {
      const target = document.querySelector(
        '[data-block-id="w-long-bot"] [data-courier-bubble-box]',
      );
      if (target === null) throw new Error("long bot message is missing");
      list.scrollBy({
        top:
          target.getBoundingClientRect().top -
          list.getBoundingClientRect().top -
          80,
      });
    });
    await expect
      .poll(() =>
        bubble.evaluate((element) => {
          const list = element.closest<HTMLElement>(
            "[data-testid='chat-messages-scroll']",
          );
          if (list === null) throw new Error("message list is missing");
          return (
            element.getBoundingClientRect().top -
            list.getBoundingClientRect().top
          );
        }),
      )
      .toBeGreaterThanOrEqual(79);
    await bubble.hover({ position: { x: 36, y: 20 } });
    const group = message(page, "block:w-long-bot");
    const line = group.getByTestId("courier-bubble-line");
    await expect(line).toHaveCSS("opacity", "1");
    const points = await bubble.evaluate((element) => {
      const body = element.querySelector("[data-courier-stamp-body]");
      if (body === null) throw new Error("message text is missing");
      const range = document.createRange();
      range.selectNodeContents(body);
      const rects = Array.from(range.getClientRects()).filter(
        (rect) => rect.width > 0 && rect.height > 0,
      );
      rects.sort(
        (left, right) => left.top - right.top || left.left - right.left,
      );
      if (rects.length === 0) throw new Error("message has no text lines");
      const first = rects[0];
      const last = rects[rects.length - 1];
      return [
        { x: first.left + 2, y: (first.top + first.bottom) / 2 },
        { x: first.right - 2, y: (first.top + first.bottom) / 2 },
        { x: last.left + 2, y: (last.top + last.bottom) / 2 },
        { x: last.right - 2, y: (last.top + last.bottom) / 2 },
      ];
    });
    const [topLeft, topRight, bottomLeft, bottomRight] = points;
    for (const [start, end] of [
      [topLeft, bottomRight],
      [topRight, bottomLeft],
      [bottomLeft, topRight],
      [bottomRight, topLeft],
    ]) {
      await page.mouse.move(start.x, start.y);
      await page.mouse.down();
      await page.mouse.move(end.x, end.y, { steps: 6 });
      await page.mouse.up();
      await expect
        .poll(() =>
          page.evaluate(() => window.getSelection()?.toString() ?? ""),
        )
        .not.toBe("");
      await page.evaluate(() => window.getSelection()?.removeAllRanges());
    }
  });

  test("a selection crosses the shown strip and reaches the previous message", async ({
    page,
  }) => {
    await open(page, 670);
    const previous = message(page, "btw its better").locator(
      "[data-courier-bubble-box]",
    );
    const bubble = message(page, "block:w-long-bot").locator(
      "[data-courier-bubble-box]",
    );
    await bubble.scrollIntoViewIfNeeded();
    await bubble.hover();
    const line = message(page, "block:w-long-bot").getByTestId(
      "courier-bubble-line",
    );
    await expect(line).toHaveCSS("opacity", "1");
    const textPoint = async (target: Locator, opening: string) =>
      target.evaluate((element, words) => {
        const walker = document.createTreeWalker(element, NodeFilter.SHOW_TEXT);
        for (
          let node = walker.nextNode();
          node !== null;
          node = walker.nextNode()
        ) {
          if (!(node instanceof Text) || !node.data.includes(words)) continue;
          const range = document.createRange();
          range.selectNodeContents(node);
          const rect = range.getClientRects().item(0);
          if (rect === null) break;
          return {
            x: rect.left + rect.width / 2,
            y: rect.top + rect.height / 2,
          };
        }
        throw new Error(`message text does not contain ${words}`);
      }, opening);
    const start = await textPoint(bubble, "Done as a rule:");
    const end = await previous.evaluate((element) => {
      const body =
        element.querySelector("[data-courier-stamp-body]") ?? element;
      const range = document.createRange();
      range.selectNodeContents(body);
      const rects = Array.from(range.getClientRects()).filter(
        (rect) => rect.width > 0 && rect.height > 0,
      );
      if (rects.length === 0)
        throw new Error("previous message has no text lines");
      const last = rects[rects.length - 1];
      return { x: last.left + last.width / 2, y: last.top + last.height / 2 };
    });
    const strip = await boxOf(line);
    await page.mouse.move(start.x, start.y);
    await page.mouse.down();
    await page.mouse.move(strip.left + 2, (strip.top + strip.bottom) / 2, {
      steps: 6,
    });
    await page.mouse.move(end.x, end.y, { steps: 6 });
    await page.mouse.up();
    const selected = await page.evaluate(
      () => window.getSelection()?.toString() ?? "",
    );
    expect(selected).toContain("Done as a rule:");
    expect(selected).toContain("narrow");
  });

  for (const width of [1280, 760]) {
    test(`a tall message's actions stay in view without covering the eye or newest arrow at ${String(width)}px`, async ({
      page,
    }) => {
      await page.setViewportSize({ width: Math.max(width, 820), height: 300 });
      await openBeside(
        page,
        `${fixture("courier-old-chat-eye")}?history=new&uneven=120&w=${String(width)}`,
      );
      await expect(page.getByTestId("chat-tile")).toBeVisible();
      await page.waitForFunction(() => window.__eyeProbe?.ready === true);
      const scroller = page.getByTestId("chat-messages-scroll");
      await scroller.evaluate((element) => {
        element.scrollTop = 0;
      });
      await expect
        .poll(() =>
          page
            .locator("[data-courier-bubble-box]")
            .evaluateAll((bubbles) =>
              Math.max(
                ...bubbles.map(
                  (bubble) => bubble.getBoundingClientRect().height,
                ),
              ),
            ),
        )
        .toBeGreaterThan(300);
      const tall = page
        .locator("[data-courier-bubble-box]")
        .evaluateAll((bubbles) => {
          if (bubbles.length === 0)
            throw new Error("the fixture has no messages");
          const candidate = bubbles
            .map((bubble, index) => ({
              index,
              height: bubble.getBoundingClientRect().height,
            }))
            .sort((left, right) => right.height - left.height)[0];
          if (candidate.height <= window.innerHeight) {
            throw new Error("the fixture has no message taller than the view");
          }
          return candidate.index;
        });
      const bubble = page.locator("[data-courier-bubble-box]").nth(await tall);
      const group = bubble.locator(
        "xpath=ancestor::*[contains(@class, 'group/courier-bubble')][1]",
      );
      const line = group.getByTestId("courier-bubble-line");
      await bubble.scrollIntoViewIfNeeded();
      await bubble.hover();
      await scroller.evaluate(
        (scroll, bubbleIndex) => {
          const message = document.querySelectorAll<HTMLElement>(
            "[data-courier-bubble-box]",
          )[bubbleIndex];

          const frame = scroll.getBoundingClientRect();
          const box = message.getBoundingClientRect();
          scroll.scrollTop +=
            box.top - frame.top + (box.height - scroll.clientHeight) / 2;
        },
        await tall,
      );
      await expect(line).toBeVisible();
      const eye = page.getByRole("button", { name: "Detailed view" });
      const arrow = page.locator("[data-chat-scroll-pill]");
      await expect(eye).toBeVisible();
      await expect(arrow).toBeVisible();
      const geometry = await group.evaluate((element) => {
        const frame = document.querySelector<HTMLElement>(
          '[data-testid="chat-messages-scroll"]',
        );
        const line = element.querySelector<HTMLElement>(
          '[data-testid="courier-bubble-line"]',
        );
        const eye = document.querySelector<HTMLElement>(
          '[aria-label="Detailed view"]',
        );
        const arrow = document.querySelector<HTMLElement>(
          "[data-chat-scroll-pill]",
        );
        const tall = element.querySelector<HTMLElement>(
          "[data-courier-bubble-box]",
        );
        if (
          frame === null ||
          line === null ||
          eye === null ||
          arrow === null ||
          tall === null
        ) {
          throw new Error(
            "expected the list, tall message, eye, arrow and action strip",
          );
        }
        const box = (target: HTMLElement) => target.getBoundingClientRect();
        return {
          frame: box(frame),
          line: box(line),
          eye: box(eye),
          arrow: box(arrow),
          tall: box(tall),
        };
      });
      expect(geometry.line.left).toBeGreaterThanOrEqual(geometry.tall.right);
      expect(geometry.tall.top).toBeLessThan(geometry.frame.top);
      expect(geometry.tall.bottom).toBeGreaterThan(geometry.frame.bottom);
      expect(geometry.line.top).toBeGreaterThanOrEqual(geometry.frame.top);
      expect(geometry.line.bottom).toBeLessThanOrEqual(geometry.frame.bottom);
      expect(geometry.line.top).toBeGreaterThanOrEqual(geometry.eye.bottom);
      expect(
        geometry.line.bottom <= geometry.arrow.top ||
          geometry.line.top >= geometry.arrow.bottom,
      ).toBe(true);
    });
  }

  test("Copy text from the narrow menu writes the message and shows Copied", async ({
    page,
    context,
  }) => {
    await context.grantPermissions(["clipboard-read", "clipboard-write"]);
    await open(page, 670);
    const bot = message(page, "block:w-short-bot");
    await bot.locator("[data-courier-bubble-box]").hover();
    await bot.getByRole("button", { name: "Message actions" }).click();
    await page.getByRole("menuitem", { name: "Copy text" }).click();
    await expect
      .poll(() => page.evaluate(() => navigator.clipboard.readText()))
      .toBe("All green.");
    await expect(page.getByText("Copied", { exact: true })).toBeVisible();
  });

  test("outside activity opens messages with dots contained by the list at wide and narrow widths", async ({
    page,
  }) => {
    for (const width of [1200, 800]) {
      await page.setViewportSize({ width, height: 900 });
      await openBeside(
        page,
        `${fixture("courier-old-chat-eye")}?history=new&long=1&ahead=20&activity=restored&distance=40&w=${String(width)}`,
      );
      await page.waitForFunction(() => window.__eyeProbe?.ready === true);
      const person = page.getByText("Priya Shah");
      await expect(person).toBeVisible();
      await person.click();
      const eventMessage = page.getByText("event", { exact: true }).last();
      await eventMessage.hover();
      const dots = page
        .getByRole("button", { name: "Message actions" })
        .first();
      await expect(dots).toBeVisible();
      const bounds = await dots.evaluate((button) => {
        const list = button.closest<HTMLElement>("div.rounded-lg.border");
        if (list === null)
          throw new Error("opened activity message has no list card");
        const b = button.getBoundingClientRect();
        const l = list.getBoundingClientRect();
        return {
          buttonRight: b.right,
          listRight: l.right,
          buttonLeft: b.left,
          listLeft: l.left,
        };
      });
      expect(bounds.buttonLeft).toBeGreaterThanOrEqual(bounds.listLeft);
      expect(bounds.buttonRight).toBeLessThanOrEqual(bounds.listRight);
    }
  });

  test("the React submenu can be chosen with keyboard only and sends one reaction", async ({
    page,
  }) => {
    await open(page, 670);
    const bot = message(page, "block:w-short-bot");
    await bot.locator("[data-courier-bubble-box]").focus();
    const dots = bot.getByRole("button", { name: "Message actions" });
    await page.keyboard.press("Tab");
    await expect(dots).toBeFocused();
    await page.keyboard.press("Enter");
    const react = page.getByRole("menuitem", { name: "React" });
    await expect(react).toBeVisible();
    await page.keyboard.press("ArrowDown");
    await expect(react).toBeFocused();
    await page.keyboard.press("ArrowRight");
    await expect(page.getByRole("menu", { name: "React" })).toBeVisible();
    await page.keyboard.press("Enter");
    await expect
      .poll(() =>
        page.evaluate(() => window.__courierBubbleLineRoom?.reactions().length),
      )
      .toBe(1);
    await expect(dots).toBeFocused();
  });

  test("Message details opens as a readable submenu inside the window edge", async ({
    page,
  }) => {
    await open(page, 670);
    await page.evaluate(() => {
      window.__courierBubbleLineRoom?.setEditable(true);
      const tile = document.querySelector<HTMLElement>(
        "[data-testid='chat-tile']",
      );
      if (tile === null) throw new Error("missing chat pane");
      tile.style.marginLeft = "auto";
    });
    const own = message(page, "we will do the prod later");
    await own.locator("[data-courier-bubble-box]").hover();
    const dots = own.getByRole("button", { name: "Message actions" });
    await dots.click();
    const details = page.getByRole("menuitem", { name: "Message details" });
    await details.focus();
    await page.keyboard.press("ArrowRight");
    const card = page.getByTestId("courier-message-details");
    await expect(card).toBeVisible();
    const geometry = await card.evaluate((element) => {
      const box = element.getBoundingClientRect();
      const text = element.querySelector<HTMLElement>(".font-medium");
      if (text === null) throw new Error("message details has no text");
      const color = getComputedStyle(text).color;
      const background = getComputedStyle(element).backgroundColor;
      return { left: box.left, right: box.right, color, background };
    });
    expect(geometry.left).toBeGreaterThanOrEqual(0);
    expect(geometry.right).toBeLessThanOrEqual(1440);
    await expect
      .poll(() =>
        card.evaluate((element) => {
          const text = element.querySelector<HTMLElement>(".font-medium");
          if (text === null) throw new Error("message details has no text");
          const channels = (color: string): readonly number[] => {
            const match = /^rgb\((\d+),\s*(\d+),\s*(\d+)\)$/u.exec(color);
            if (match === null) throw new Error(`unexpected color ${color}`);
            return [Number(match[1]), Number(match[2]), Number(match[3])];
          };
          const luminance = (color: string): number => {
            const linear = channels(color).map((channel) => {
              const value = channel / 255;
              return value <= 0.04045
                ? value / 12.92
                : ((value + 0.055) / 1.055) ** 2.4;
            });
            return (
              0.2126 * (linear[0] ?? 0) +
              0.7152 * (linear[1] ?? 0) +
              0.0722 * (linear[2] ?? 0)
            );
          };
          const textLum = luminance(getComputedStyle(text).color);
          const groundLum = luminance(
            getComputedStyle(element).backgroundColor,
          );
          return (
            (Math.max(textLum, groundLum) + 0.05) /
            (Math.min(textLum, groundLum) + 0.05)
          );
        }),
      )
      .toBeGreaterThanOrEqual(4.5);
    await page.keyboard.press("ArrowLeft");
    await expect(details).toBeFocused();
  });

  for (const scrollbar of ["normal", "floating"] as const) {
    test(`resizing with ${scrollbar} scrollbars switches once across the threshold`, async ({
      page,
    }) => {
      await page.setViewportSize({ width: 1440, height: 900 });
      await openBeside(
        page,
        `${fixture("courier-bubble-line-room")}?scene=widths&width=1400&font=16`,
      );
      await page.waitForFunction(
        () => window.__courierBubbleLineRoom?.ready === true,
      );
      await expect(page.locator("[data-courier-bubble]").first()).toBeVisible();
      const tile = page.getByTestId("chat-tile");
      const modesAt = async (
        widths: readonly number[],
      ): Promise<
        ReadonlyArray<{
          readonly width: number;
          readonly mode: "buttons" | "dots" | "mixed";
          readonly overflows: boolean;
        }>
      > =>
        page.evaluate(
          async (nextWidths) => {
            const tile = document.querySelector<HTMLElement>(
              "[data-testid='chat-tile']",
            );
            const scroller = document.querySelector<HTMLElement>(
              "[data-testid='chat-messages-scroll']",
            );
            if (tile === null || scroller === null)
              throw new Error("missing chat tile or list");
            const frame = (): Promise<void> =>
              new Promise((resolve) => requestAnimationFrame(() => resolve()));
            const readings: Array<{
              width: number;
              mode: "buttons" | "dots" | "mixed";
              overflows: boolean;
            }> = [];
            for (const width of nextWidths) {
              tile.style.setProperty(
                "width",
                `${String(width)}px`,
                "important",
              );
              await frame();
              await frame();
              const lines = [
                ...document.querySelectorAll<HTMLElement>(
                  "[data-testid='courier-bubble-line']",
                ),
              ];
              const dots = lines.map(
                (line) =>
                  line.querySelector("[data-courier-action-dots]") !== null,
              );
              let mode: "buttons" | "dots" | "mixed";
              if (
                dots.length === 0 ||
                dots.some(Boolean) !== dots.every(Boolean)
              ) {
                mode = "mixed";
              } else if (dots[0]) {
                mode = "dots";
              } else {
                mode = "buttons";
              }
              readings.push({
                width,
                mode,
                overflows: scroller.scrollWidth > scroller.clientWidth,
              });
            }
            return readings;
          },
          [...widths],
        );
      const widthsBetween = (
        from: number,
        to: number,
        step: number,
      ): number[] => {
        const direction = Math.sign(to - from);
        const widths: number[] = [];
        for (
          let width = from;
          direction * (to - width) >= 0;
          width += direction * step
        ) {
          widths.push(width);
        }
        if (widths.at(-1) !== to) widths.push(to);
        return widths;
      };
      const switches = (
        readings: ReadonlyArray<{
          readonly width: number;
          readonly mode: "buttons" | "dots" | "mixed";
        }>,
      ): ReadonlyArray<{
        readonly from: "buttons" | "dots";
        readonly to: "buttons" | "dots";
        readonly width: number;
      }> => {
        const changes: Array<{
          from: "buttons" | "dots";
          to: "buttons" | "dots";
          width: number;
        }> = [];
        for (let index = 1; index < readings.length; index += 1) {
          const previous = readings[index - 1];
          const current = readings[index];
          if (previous.mode !== current.mode) {
            if (previous.mode === "mixed" || current.mode === "mixed")
              throw new Error("the chat mixed action layouts");
            changes.push({
              from: previous.mode,
              to: current.mode,
              width: current.width,
            });
          }
        }
        return changes;
      };
      const assertClear = async (
        width: number,
        expected: "buttons" | "dots",
      ): Promise<void> => {
        const reading = (await modesAt([width]))[0];
        expect(reading.mode, `clear-edge layout at ${String(width)}px`).toBe(
          expected,
        );
        expect(
          reading.overflows,
          `horizontal overflow at ${String(width)}px`,
        ).toBe(false);
        const own = message(page, "btw its better");
        await own.locator("[data-courier-bubble-box]").hover();
        const line = own.getByTestId("courier-bubble-line");
        await expect(line).toBeVisible();
        const [lineBox, marksBox, paneBox, scrollBox, scrollMetrics] =
          await Promise.all([
            boxOf(line),
            boxOf(page.locator('[data-testid="chat-turn-minimap-hit-strip"]')),
            boxOf(tile),
            boxOf(page.locator('[data-testid="chat-messages-scroll"]')),
            page
              .locator('[data-testid="chat-messages-scroll"]')
              .evaluate((element) => ({
                clientLeft: element.clientLeft,
                clientWidth: element.clientWidth,
                scrollWidth: element.scrollWidth,
              })),
          ]);
        const visibleListRight =
          scrollBox.left + scrollMetrics.clientLeft + scrollMetrics.clientWidth;
        expect(lineBox.left).toBeGreaterThanOrEqual(paneBox.left);
        expect(lineBox.right).toBeLessThanOrEqual(paneBox.right);
        expect(lineBox.right).toBeLessThanOrEqual(visibleListRight);
        expect(lineBox.right).toBeLessThanOrEqual(marksBox.left);
        expect(scrollMetrics.scrollWidth).toBeLessThanOrEqual(
          scrollMetrics.clientWidth,
        );
      };
      if (scrollbar === "floating") {
        await page.addStyleTag({
          content:
            "*{scrollbar-width:none!important;scrollbar-gutter:auto!important}",
        });
      }
      const down = await modesAt(widthsBetween(1400, 780, 40));
      const up = await modesAt(widthsBetween(780, 1400, 40));
      for (const [label, readings] of [
        ["down", down],
        ["up", up],
      ] as const) {
        expect(
          readings.every((reading) => reading.mode !== "mixed"),
          `${scrollbar} ${label} mixed layout`,
        ).toBe(true);
        expect(
          readings.every((reading) => !reading.overflows),
          `${scrollbar} ${label} overflow`,
        ).toBe(true);
      }
      const downSwitches = switches(down);
      const upSwitches = switches(up);
      expect(downSwitches, `${scrollbar} downward switch count`).toHaveLength(
        1,
      );
      expect(upSwitches, `${scrollbar} upward switch count`).toHaveLength(1);
      const downSwitch = downSwitches[0];
      const upSwitch = upSwitches[0];
      expect(downSwitch.from).toBe("buttons");
      expect(downSwitch.to).toBe("dots");
      expect(upSwitch.from).toBe("dots");
      expect(upSwitch.to).toBe("buttons");
      const low = Math.min(downSwitch.width, upSwitch.width);
      const high = Math.max(downSwitch.width, upSwitch.width);
      const exact = await modesAt(widthsBetween(low, high, 1));
      expect(
        exact.every((reading) => reading.mode !== "mixed"),
        `${scrollbar} one-pixel mixed layout`,
      ).toBe(true);
      expect(
        exact.every((reading) => !reading.overflows),
        `${scrollbar} one-pixel overflow`,
      ).toBe(true);
      expect(
        switches(exact),
        `${scrollbar} one-pixel switch count`,
      ).toHaveLength(1);
      expect(exact[0]?.mode).toBe("dots");
      expect(exact.at(-1)?.mode).toBe("buttons");
      const threshold = exact.find(
        (reading) => reading.mode === "buttons",
      )?.width;
      if (threshold === undefined)
        throw new Error("the button threshold is missing");
      const reversal = await modesAt([threshold, threshold - 1, threshold]);
      expect(reversal.map((reading) => reading.mode)).toEqual([
        "buttons",
        "dots",
        "buttons",
      ]);
      const reversalSwitches = switches(reversal);
      expect(reversalSwitches.map((entry) => entry.width)).toEqual([
        threshold - 1,
        threshold,
      ]);
      const marks = page.locator('[data-testid="chat-turn-minimap-hit-strip"]');
      await expect(marks).toHaveCount(1);
      await page.evaluate(() =>
        window.__courierBubbleLineRoom?.setEditable(true),
      );
      for (const width of [threshold, threshold - 1, 780]) {
        await assertClear(width, width === threshold ? "buttons" : "dots");
      }
    });
  }

  test("the left-side turn marks leave message actions on the right", async ({
    page,
  }) => {
    await page.setViewportSize({ width: 1000, height: 800 });
    await openBeside(
      page,
      `${fixture("courier-turn-minimap")}?long=1&side=left`,
    );
    await expect(page.getByTestId("chat-turn-minimap")).toBeVisible();
    const bubble = page.locator("[data-courier-bubble-box]").last();
    await bubble.hover();
    const line = bubble
      .locator("xpath=ancestor::*[contains(@class, 'group/courier-bubble')][1]")
      .getByTestId("courier-bubble-line");
    await expect(line).toBeAttached();
    const geometry = await line.evaluate((element) => {
      const strip = document.querySelector<HTMLElement>(
        '[data-testid="chat-turn-minimap-hit-strip"]',
      );
      const bubble = element
        .closest<HTMLElement>("[data-courier-bubble-group]")
        ?.querySelector<HTMLElement>("[data-courier-bubble-box]");
      if (strip === null || bubble === undefined || bubble === null)
        throw new Error("left turn marks or message are missing");
      return {
        line: element.getBoundingClientRect(),
        marks: strip.getBoundingClientRect(),
        bubble: bubble.getBoundingClientRect(),
      };
    });
    expect(geometry.line.left).toBeGreaterThanOrEqual(geometry.marks.right);
    expect(geometry.line.left).toBeGreaterThanOrEqual(geometry.bubble.right);
  });

  test("the narrow group minimap remains the pointer target beside its message", async ({
    page,
  }) => {
    await page.setViewportSize({ width: 1280, height: 220 });
    await openBeside(
      page,
      `${fixture("courier-bubble-line-room")}?scene=side&group=1&width=239&react=1`,
    );
    await page.waitForFunction(
      () => window.__courierBubbleLineRoom?.ready === true,
    );
    await page.addStyleTag({ content: "html{font-size:20px!important}" });
    const minimap = page.getByTestId("chat-turn-minimap");
    const hitStrip = page.getByTestId("chat-turn-minimap-hit-strip");
    await expect(minimap).toBeVisible();
    await expect(hitStrip).toBeVisible();
    const group = message(page, "Cap own");
    const bubble = group.locator("[data-courier-bubble-box]");
    const dots = group.getByRole("button", { name: "Message actions" });
    const box = await boxOf(hitStrip);
    const y = (box.top + box.bottom) / 2;
    const list = page.getByTestId("chat-messages-scroll");
    // The dots stop just inside the foot of this tall message. Bring the
    // foot into the strip so the two controls compete at the same height.
    const bottom = box.bottom + 8;
    await list.evaluate(
      (el, delta) => el.scrollBy(0, delta),
      (await boxOf(bubble)).bottom - bottom,
    );
    await expect
      .poll(async () => Math.abs((await boxOf(bubble)).bottom - bottom))
      .toBeLessThanOrEqual(1);
    const own = await boxOf(bubble);
    await page.mouse.move(own.left + 12, y);
    await expect(group.getByTestId("courier-bubble-line")).toHaveCSS(
      "opacity",
      "1",
    );
    await expect(dots).toBeVisible();
    const button = await boxOf(dots);
    expect(await isHitAtCentre(dots)).toBe(true);
    expect(button.top).toBeLessThan(y);
    expect(button.bottom).toBeGreaterThan(y);
    expect(button.right).toBeLessThanOrEqual(box.left);
    const target = await page.evaluate(
      ({ x, y }) => {
        const hit = document.elementFromPoint(x, y);
        if (hit === null)
          throw new Error("the minimap strip has no pointer target");
        return {
          minimap: hit.closest('[data-testid="chat-turn-minimap"]') !== null,
          dots: hit.closest("[data-courier-action-dots]") !== null,
        };
      },
      { x: (box.left + box.right) / 2, y },
    );
    expect(target.minimap).toBe(true);
    expect(target.dots).toBe(false);
  });

  for (const question of ["text", "choice"] as const) {
    test(`an open ${question} question card fits a 340px and 300px chat`, async ({
      page,
    }) => {
      await page.setViewportSize({ width: 1000, height: 768 });
      await openBeside(
        page,
        `${fixture("chat-scroll-model")}?line=windowed&view=bots&question=${question}`,
      );

      await expect(page.getByTestId("chat-messages-scroll")).toBeVisible();
      await page.evaluate(() => window.__chatScrollProbe.askQuestion("q1"));
      const card = page.locator("[data-request-card]");
      await expect(card).toBeVisible();
      for (const width of [340, 300]) {
        await page.locator("#root").evaluate((root, nextWidth) => {
          root instanceof HTMLElement &&
            root.style.setProperty(
              "width",
              `${String(nextWidth)}px`,
              "important",
            );
        }, width);
        const geometry = await card.evaluate((element) => {
          const cardBox = element.getBoundingClientRect();
          const chatBox = document
            .querySelector<HTMLElement>("#root")
            ?.getBoundingClientRect();
          const controls = [
            ...element.querySelectorAll<HTMLElement>(
              "button, input, textarea, [role='textbox']",
            ),
          ].map((control) => control.getBoundingClientRect());
          if (chatBox === undefined) throw new Error("chat root is missing");
          return {
            left: cardBox.left - chatBox.left,
            right: cardBox.right - chatBox.left,
            chatWidth: chatBox.width,
            scrollWidth: element.scrollWidth,
            clientWidth: element.clientWidth,
            controlsInside: controls.every(
              (control) =>
                control.left >= cardBox.left && control.right <= cardBox.right,
            ),
          };
        });
        expect(geometry.left).toBeGreaterThanOrEqual(0);
        expect(geometry.right).toBeLessThanOrEqual(geometry.chatWidth);
        expect(geometry.scrollWidth).toBeLessThanOrEqual(geometry.clientWidth);
        expect(geometry.controlsInside).toBe(true);
        const marks = page.locator(
          '[data-testid="chat-turn-minimap-hit-strip"]',
        );
        await expect(marks).toHaveCount(1);
        const ownGroups = page
          .locator("[data-courier-bubble-group]")
          .filter({ has: card });
        await expect(ownGroups).toHaveCount(1);
        const line = ownGroups.getByTestId("courier-bubble-line");
        const dots = ownGroups.locator("[data-courier-action-dots]");
        await card.hover();
        await expect(line).toHaveCSS("opacity", "1");
        await expect(dots).toBeAttached();
        const marksBox = await boxOf(marks);
        const dotsBox = await boxOf(dots);
        expect(dotsBox.right).toBeLessThanOrEqual(marksBox.left);
        const hit = await dots.evaluate(
          (own, point) =>
            own.contains(document.elementFromPoint(point.x, point.y)),
          {
            x: (dotsBox.left + dotsBox.right) / 2,
            y: (dotsBox.top + dotsBox.bottom) / 2,
          },
        );
        expect(hit).toBe(true);
      }
    });
  }

  test("a wheel over the actions strip still scrolls the transcript without changing the row", async ({
    page,
  }) => {
    await open(page, 1200);
    const bot = message(page, "block:w-long-bot");
    const bubble = bot.locator("[data-courier-bubble-box]");
    await bubble.scrollIntoViewIfNeeded();
    await bubble.hover();
    const line = await actionControl(bot);
    const before = await line.evaluate((element) => {
      const scroller = element.closest<HTMLElement>(
        "[data-testid='chat-messages-scroll']",
      );
      const row = element.closest<HTMLElement>("[data-row-key]");
      if (scroller === null || row === null)
        throw new Error("missing list or row");
      return {
        scrollTop: scroller.scrollTop,
        height: row.getBoundingClientRect().height,
      };
    });
    const strip = await boxOf(line);
    await page.mouse.move(
      (strip.left + strip.right) / 2,
      (strip.top + strip.bottom) / 2,
    );
    await page.mouse.wheel(0, 80);
    await expect
      .poll(() =>
        page
          .getByTestId("chat-messages-scroll")
          .evaluate((element) => element.scrollTop),
      )
      .toBeGreaterThan(before.scrollTop);
    const after = await line.evaluate((element) => {
      const row = element.closest<HTMLElement>("[data-row-key]");
      if (row === null) throw new Error("missing row");
      return row.getBoundingClientRect().height;
    });
    expect(after).toBe(before.height);
  });

  test("Show more and Show less stay clickable beside an expanded own message", async ({
    page,
  }) => {
    await openBeside(
      page,
      `${fixture("courier-bubble-line-room")}?scene=widths&group=1&width=390`,
    );
    await page.waitForFunction(
      () => window.__courierBubbleLineRoom?.ready === true,
    );
    await expect(page.locator("[data-courier-bubble]").first()).toBeVisible();
    await page.evaluate(() =>
      window.__courierBubbleLineRoom?.setEditable(true),
    );
    const own = message(page, "btw its better");
    const bubble = own.locator("[data-courier-bubble-box]");
    await bubble.hover();
    await expect(
      own.getByRole("button", { name: "Message actions" }),
    ).toBeVisible();
    const more = own.getByRole("button", { name: "Show more" });
    await expect(more).toBeVisible();
    const clickAtStableCenter = async (control: Locator): Promise<void> => {
      await control.scrollIntoViewIfNeeded();
      await expect
        .poll(async () => {
          const first = await boxOf(control);
          await nextFrames(page, 1);
          const second = await boxOf(control);
          return (
            Math.abs(first.left - second.left) < 0.5 &&
            Math.abs(first.top - second.top) < 0.5 &&
            Math.abs(first.right - second.right) < 0.5 &&
            Math.abs(first.bottom - second.bottom) < 0.5
          );
        })
        .toBe(true);
      const bounds = await boxOf(control);
      await page.mouse.click(
        (bounds.left + bounds.right) / 2,
        (bounds.top + bounds.bottom) / 2,
      );
    };
    await clickAtStableCenter(more);
    const less = own.getByRole("button", { name: "Show less" });
    await expect(less).toBeVisible();
    await clickAtStableCenter(less);
    await expect(more).toBeVisible();
  });
});
