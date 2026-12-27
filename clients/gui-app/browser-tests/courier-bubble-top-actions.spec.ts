import { expect, test, type Locator, type Page } from "@playwright/test";
import { fixture, nextFrames } from "./support/fixtures.ts";
import {
  boxOf,
  capsuleOf,
  expectActionsShown,
  groupOf,
} from "./support/courier-bubble-line.ts";

async function openWidths(page: Page, width: number): Promise<void> {
  await page.goto(
    `${fixture("courier-bubble-line-room")}?scene=widths&width=${String(width)}`,
  );
  await page.waitForFunction(
    () => window.__courierBubbleLineRoom?.ready === true,
  );
  await expect(page.locator("[data-courier-bubble]").first()).toBeVisible();
  await nextFrames(page, 8);
}

async function bubbleOf(
  page: Page,
  text: string,
): Promise<{ group: Locator; bubble: Locator; line: Locator }> {
  const group = groupOf(page, text);
  const bubble = group
    .locator("[data-courier-bubble], [data-courier-bubble-box]")
    .first();
  await bubble.scrollIntoViewIfNeeded();
  await expect(bubble).toBeVisible();
  return { group, bubble, line: capsuleOf(group) };
}

async function leaveRoomAboveBubble(bubble: Locator): Promise<void> {
  await bubble.evaluate((element) => {
    const scroller = element.closest('[data-testid="chat-messages-scroll"]');
    if (!(scroller instanceof HTMLElement))
      throw new Error("expected transcript scroller");
    const offset =
      element.getBoundingClientRect().top -
      scroller.getBoundingClientRect().top -
      80;
    scroller.scrollBy({ top: offset });
  });
  await expect
    .poll(() =>
      bubble.evaluate((element) => {
        const scroller = element.closest(
          '[data-testid="chat-messages-scroll"]',
        );
        if (!(scroller instanceof HTMLElement)) return Number.NEGATIVE_INFINITY;
        return (
          element.getBoundingClientRect().top -
          scroller.getBoundingClientRect().top
        );
      }),
    )
    .toBeGreaterThanOrEqual(79);
}

test.describe("focused message widths and top actions", () => {
  test.use({ viewport: { width: 1280, height: 900 } });

  for (const width of [390, 670, 1200]) {
    test(`long bot and person bubbles keep a 48px far-side gap in a ${String(width)}px pane`, async ({
      page,
    }) => {
      await openWidths(page, width);
      const gaps = await page.evaluate(() => {
        const botGroup = Array.from(
          document.querySelectorAll(".group\\/courier-bubble"),
        ).find((node) => node.textContent.includes("Done as a rule:"));
        const personGroup = Array.from(
          document.querySelectorAll(".group\\/courier-bubble"),
        ).find((node) => node.textContent.startsWith("btw its better"));
        const geometry = (group: Element | undefined, bot: boolean): number => {
          if (group === undefined)
            throw new Error("expected width-scene message");
          const bubble = group.querySelector(
            "[data-courier-bubble], [data-courier-bubble-box]",
          );
          if (bubble === null) throw new Error("expected message bubble");
          const b = bubble.getBoundingClientRect();
          const column = bot
            ? group.querySelector(":scope > div > div.relative")
            : group;
          if (column === null) throw new Error("expected message column");
          const c = column.getBoundingClientRect();
          return bot ? c.right - b.right : b.left - c.left;
        };
        return [geometry(botGroup, true), geometry(personGroup, false)];
      });
      for (const gap of gaps) expect(Math.abs(gap - 48)).toBeLessThanOrEqual(1);
    });
  }

  for (const message of [
    { name: "long bot", text: "block:w-long-bot", bot: true },
    { name: "long person", text: "btw its better", bot: false },
  ]) {
    test(`${message.name} actions sit on the far top corner, clear of the first text line, and draw over the previous row`, async ({
      page,
    }) => {
      await openWidths(page, 670);
      const subject = await bubbleOf(page, message.text);
      await leaveRoomAboveBubble(subject.bubble);
      await subject.bubble.hover({ position: { x: 36, y: 20 } });
      await expectActionsShown(subject.line);
      await nextFrames(page, 4);
      const geometry = await subject.line.evaluate((line, bot) => {
        const bubble = line
          .closest(".group\\/courier-bubble")
          ?.querySelector("[data-courier-bubble], [data-courier-bubble-box]");
        if (bubble === null || bubble === undefined)
          throw new Error("expected bubble");
        const l = line.getBoundingClientRect();
        const b = bubble.getBoundingClientRect();
        const column =
          (bot
            ? line
                .closest(".group\\/courier-bubble")
                ?.querySelector(":scope > div > div.relative")
            : line.closest(".group\\/courier-bubble")) ?? null;
        if (column === null) throw new Error("expected message column");
        const c = column.getBoundingClientRect();
        const button = line.querySelector("button");
        if (button === null) throw new Error("expected action button");
        const key = button.getBoundingClientRect();
        const range = document.createRange();
        range.selectNodeContents(
          bubble.querySelector("[data-courier-stamp-body]") ?? bubble,
        );
        const rects = Array.from(range.getClientRects()).filter(
          (rect) => rect.width > 0 && rect.height > 0,
        );
        const firstTop = Math.min(...rects.map((rect) => rect.top));
        const firstLine = rects.filter(
          (rect) => Math.abs(rect.top - firstTop) < 1,
        );
        const point = document.elementFromPoint(
          (key.left + key.right) / 2,
          key.top + 3,
        );
        const ownStyle = getComputedStyle(line);
        const actions = line.querySelector<HTMLElement>(
          "[data-testid=courier-bubble-actions]",
        );
        if (actions === null) throw new Error("no action keys");
        const actionButton = actions.querySelector<HTMLElement>("button");
        if (actionButton === null) throw new Error("no action button");
        return {
          farGap: bot ? b.right - l.right : l.left - b.left,
          insideColumn: l.left >= c.left - 1 && l.right <= c.right + 1,
          bottomOffset: l.bottom - b.top,
          height: l.height,
          keyHeight: key.height,
          textOverlap: firstLine.some(
            (rect) =>
              l.left < rect.right &&
              rect.left < l.right &&
              l.top < rect.bottom &&
              rect.top < l.bottom,
          ),
          hitPill: point !== null && button.contains(point),
          pointerEvents: ownStyle.pointerEvents,
          actionsPointerEvents: getComputedStyle(actionButton).pointerEvents,
          visibility: ownStyle.visibility,
        };
      }, message.bot);
      const rowState = await subject.line.evaluate((line) => {
        const row = line.closest<HTMLElement>("[data-row-key]");
        if (row === null) throw new Error("expected message row");
        const item =
          row.closest<HTMLElement>("[data-courier-row-box]")?.parentElement ??
          null;
        if (item === null) throw new Error("expected virtual list item");
        const otherPills = Array.from(
          document.querySelectorAll<HTMLElement>(
            '[data-testid="courier-bubble-line"]',
          ),
        ).filter((other) => other.closest("[data-row-key]") !== row);
        return {
          itemZIndex: getComputedStyle(item).zIndex,
          otherPillsHidden: otherPills.every((other) => {
            const style = getComputedStyle(other);
            return style.opacity === "0" && style.pointerEvents === "none";
          }),
        };
      });
      expect(Math.abs(geometry.farGap - 20)).toBeLessThanOrEqual(1);
      expect(geometry.insideColumn).toBe(true);
      expect(Math.abs(geometry.bottomOffset - 13)).toBeLessThanOrEqual(1);
      expect(geometry.height).toBe(32);
      expect(geometry.keyHeight).toBe(24);
      expect(geometry.textOverlap, JSON.stringify(geometry)).toBe(false);
      expect(geometry.hitPill).toBe(true);
      expect(geometry.pointerEvents).toBe("none");
      expect(geometry.actionsPointerEvents).toBe("auto");
      expect(geometry.visibility).toBe("visible");
      expect(rowState.itemZIndex).toBe("1");
      expect(rowState.otherPillsHidden).toBe(true);
      await page.mouse.move(2, 2);
      await expect(subject.line).toHaveCSS("opacity", "0");
      await expect(subject.line).toHaveCSS("pointer-events", "none");
      const itemZIndex = await subject.line.evaluate((line) => {
        const row = line.closest("[data-row-key]");
        const rowBox = row?.closest("[data-courier-row-box]");
        if (!(rowBox instanceof HTMLElement))
          throw new Error("expected row box");
        return getComputedStyle(rowBox.parentElement ?? rowBox).zIndex;
      });
      expect(itemZIndex).toBe("auto");
    });
  }

  test("the first row's pill stays on its edge and Tab reaches it", async ({
    page,
  }) => {
    await openWidths(page, 670);
    await page.evaluate(() =>
      window.__courierBubbleLineRoom?.setTheme("light"),
    );
    const subject = await bubbleOf(page, "Local and staging");
    await page
      .locator('[data-testid="chat-messages-scroll"]')
      .evaluate((el) => el.scrollTo({ top: 0 }));
    await nextFrames(page, 8);
    await page.mouse.move(2, 2);
    await expect(subject.line).toHaveCSS("opacity", "0");
    await subject.bubble.focus();
    await page.keyboard.press("Tab");
    const reply = subject.line.getByRole("button", { name: "Reply" });
    await expect(reply).toBeFocused();
    await expectActionsShown(subject.line);
    const edge = await subject.line.evaluate((line) => {
      const bubble = line
        .closest(".group\\/courier-bubble")
        ?.querySelector("[data-courier-bubble], [data-courier-bubble-box]");
      const transcript = document.querySelector(
        '[data-testid="chat-messages-scroll"]',
      );
      if (bubble === null || bubble === undefined || transcript === null)
        throw new Error("expected first bubble and transcript");
      const pill = line.getBoundingClientRect();
      const message = bubble.getBoundingClientRect();
      const list = transcript.getBoundingClientRect();
      return {
        edgeOffset: pill.bottom - message.top,
        insideTop: pill.top >= list.top,
      };
    });
    expect(Math.abs(edge.edgeOffset - 13)).toBeLessThanOrEqual(1);
    expect(edge.insideTop).toBe(true);
    for (const theme of ["light", "dark"] as const) {
      await page.evaluate(
        (mode) => window.__courierBubbleLineRoom?.setTheme(mode),
        theme,
      );
      await expect(subject.line).toHaveCSS("opacity", "1");
      const background = await subject.line.evaluate(
        (line) => getComputedStyle(line).backgroundColor,
      );
      expect(background).not.toBe("rgba(0, 0, 0, 0)");
    }
  });

  test("four-corner drags select text while the top pill is shown", async ({
    page,
  }) => {
    await openWidths(page, 670);
    const subject = await bubbleOf(page, "block:w-long-bot");
    const scroller = page.locator('[data-testid="chat-messages-scroll"]');
    await scroller.evaluate((list) => {
      const bubble = document.querySelector(
        '[data-block-id="w-long-bot"] [data-courier-bubble]',
      );
      if (bubble === null) throw new Error("expected long bot bubble");
      const listTop = list.getBoundingClientRect().top;
      const bubbleTop = bubble.getBoundingClientRect().top;
      list.scrollBy({ top: bubbleTop - listTop - 80 });
    });
    await nextFrames(page, 8);
    await subject.bubble.hover({ position: { x: 36, y: 20 } });
    await expectActionsShown(subject.line);
    const last = await subject.bubble.evaluate((bubble) => {
      const body = bubble.querySelector("[data-courier-stamp-body]");
      if (body === null) throw new Error("expected bubble text body");
      const range = document.createRange();
      range.selectNodeContents(body);
      const rects = Array.from(range.getClientRects()).filter(
        (rect) => rect.width > 0 && rect.height > 0,
      );
      rects.sort((a, b) => a.top - b.top || a.left - b.left);
      if (rects.length === 0) throw new Error("expected bubble text rects");
      const first = rects[0];
      const final = rects[rects.length - 1];
      return {
        topLeft: { x: first.left + 2, y: (first.top + first.bottom) / 2 },
        topRight: { x: first.right - 2, y: (first.top + first.bottom) / 2 },
        bottomLeft: { x: final.left + 2, y: (final.top + final.bottom) / 2 },
        bottomRight: { x: final.right - 2, y: (final.top + final.bottom) / 2 },
      };
    });
    for (const [start, end] of [
      [last.topLeft, last.bottomRight],
      [last.topRight, last.bottomLeft],
      [last.bottomLeft, last.topRight],
      [last.bottomRight, last.topLeft],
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

  test("selection crosses the pill into the previous message", async ({
    page,
  }) => {
    await openWidths(page, 670);
    const previous = await bubbleOf(page, "btw its better");
    const subject = await bubbleOf(page, "block:w-long-bot");
    await previous.bubble.evaluate((bubble) =>
      bubble.scrollIntoView({ block: "center" }),
    );
    await subject.bubble.hover({ position: { x: 36, y: 20 } });
    await expectActionsShown(subject.line);

    // A range over the whole bubble can end on Show more instead of text.
    const firstLine = (bubble: Locator, opening: string) =>
      bubble.evaluate((element, words) => {
        const walker = document.createTreeWalker(element, NodeFilter.SHOW_TEXT);
        for (
          let node = walker.nextNode();
          node !== null;
          node = walker.nextNode()
        ) {
          if (!(node instanceof Text) || !node.data.includes(words)) continue;
          const range = document.createRange();
          range.selectNodeContents(node);
          const line = range.getClientRects().item(0);
          if (line === null) break;
          return {
            x: line.left + line.width / 2,
            y: line.top + line.height / 2,
          };
        }
        throw new Error(`No text line containing ${words}`);
      }, opening);
    const start = await firstLine(subject.bubble, "Done as a rule:");
    const end = await firstLine(previous.bubble, "btw its better");
    const pill = await boxOf(subject.line);
    expect(start.y).toBeGreaterThan(pill.bottom);
    expect(end.y).toBeLessThan(pill.top);
    await page.mouse.move(start.x, start.y);
    await page.mouse.down();
    await page.mouse.move(
      (pill.left + pill.right) / 2,
      (pill.top + pill.bottom) / 2,
      {
        steps: 8,
      },
    );
    await page.mouse.move(end.x, end.y, { steps: 8 });
    await page.mouse.up();
    const selected = await page.evaluate(
      () => window.getSelection()?.toString() ?? "",
    );
    expect(selected).toContain("gap on both sides");
    expect(selected).toContain("Done as a rule:");
  });

  test("the top pill clears text in the previous message", async ({ page }) => {
    await openWidths(page, 670);
    const previous = await bubbleOf(page, "btw its better");
    const subject = await bubbleOf(page, "block:w-long-bot");
    await leaveRoomAboveBubble(subject.bubble);
    await subject.bubble.hover({ position: { x: 36, y: 20 } });
    await expectActionsShown(subject.line);
    const pillRect = await subject.line.evaluate((line) => {
      const rect = line.getBoundingClientRect();
      return {
        left: rect.left,
        right: rect.right,
        top: rect.top,
        bottom: rect.bottom,
      };
    });
    const previousTextRects = await previous.bubble.evaluate((bubble) => {
      const body = bubble.querySelector("[data-courier-stamp-body]") ?? bubble;
      const range = document.createRange();
      range.selectNodeContents(body);
      return Array.from(range.getClientRects())
        .filter((rect) => rect.width > 0 && rect.height > 0)
        .map((rect) => ({
          left: rect.left,
          right: rect.right,
          top: rect.top,
          bottom: rect.bottom,
        }));
    });
    const overlap = previousTextRects.some(
      (rect) =>
        pillRect.left < rect.right &&
        rect.left < pillRect.right &&
        pillRect.top < rect.bottom &&
        rect.top < pillRect.bottom,
    );
    await expect(previous.bubble).toBeVisible();
    expect(overlap).toBe(false);
  });

  test("the reacted long bot message stays clickable under its shown pill", async ({
    page,
  }) => {
    await openWidths(page, 670);
    const subject = await bubbleOf(page, "block:w-long-bot");
    const reaction = subject.group.getByTestId("courier-person-reaction");
    await expect(reaction).toBeVisible();
    await subject.bubble.hover({ position: { x: 36, y: 20 } });
    await expectActionsShown(subject.line);
    await reaction.click();
    await expect
      .poll(() =>
        page.evaluate(
          () => window.__courierBubbleLineRoom?.reactions().length ?? 0,
        ),
      )
      .toBeGreaterThan(0);
  });

  for (const message of [
    { name: "short bot", text: "All green.", bot: true },
    { name: "short person", text: "ok", bot: false },
  ]) {
    test(`${message.name} pill starts 20px in from its far corner and extends outward`, async ({
      page,
    }) => {
      // Show each message 20 seconds after it was sent so its label stays short.
      await page.clock.setFixedTime(
        new Date(Date.UTC(2026, 5, 10, 12, message.bot ? 1 : 7, 20)),
      );
      await openWidths(page, 390);
      // Edit makes the action bar wide enough to extend past the short reply.
      if (!message.bot) {
        await page.evaluate(() =>
          window.__courierBubbleLineRoom?.setEditable(true),
        );
      }
      const subject = await bubbleOf(page, message.text);
      await subject.bubble.hover({ position: { x: 18, y: 10 } });
      await expectActionsShown(subject.line);
      const geometry = await subject.line.evaluate((line, bot) => {
        const group = line.closest<HTMLElement>(".group\\/courier-bubble");
        const bubble = group?.querySelector<HTMLElement>(
          "[data-courier-bubble], [data-courier-bubble-box]",
        );
        if (group === null || bubble === null || bubble === undefined)
          throw new Error("expected a short message bubble");
        const column = bot
          ? group.querySelector<HTMLElement>(":scope > div > div.relative")
          : group;
        if (column === null) throw new Error("expected message column");
        const p = line.getBoundingClientRect();
        const b = bubble.getBoundingClientRect();
        const c = column.getBoundingClientRect();
        const range = document.createRange();
        range.selectNodeContents(
          bubble.querySelector("[data-courier-stamp-body]") ?? bubble,
        );
        const texts = Array.from(range.getClientRects()).filter(
          (rect) => rect.width > 0 && rect.height > 0,
        );
        return {
          farInset: bot ? b.right - p.left : p.right - b.left,
          outward: bot ? p.right > b.right : p.left < b.left,
          insideColumn: p.left >= c.left - 1 && p.right <= c.right + 1,
          textOverlap: texts.some(
            (rect) =>
              p.left < rect.right &&
              rect.left < p.right &&
              p.top < rect.bottom &&
              rect.top < p.bottom,
          ),
        };
      }, message.bot);
      expect(Math.abs(geometry.farInset - 20)).toBeLessThanOrEqual(1);
      expect(geometry.outward).toBe(true);
      expect(geometry.insideColumn).toBe(true);
      expect(geometry.textOverlap).toBe(false);
      if (!message.bot) {
        const previousReaction = groupOf(
          page,
          "Run this from the app folder",
        ).getByTestId("courier-person-reaction");
        const reactionBox = await previousReaction.boundingBox();
        if (reactionBox === null)
          throw new Error("expected the previous message's reaction chip");
        const pillBox = await subject.line.boundingBox();
        if (pillBox === null) throw new Error("expected person's pill");
        expect(
          pillBox.x < reactionBox.x + reactionBox.width &&
            reactionBox.x < pillBox.x + pillBox.width &&
            pillBox.y < reactionBox.y + reactionBox.height &&
            reactionBox.y < pillBox.y + pillBox.height,
        ).toBe(false);
      }
    });
  }

  test("hovering All green then clicking the reaction above it activates the reaction", async ({
    page,
  }) => {
    await page.goto(
      `${fixture("courier-bubble-line-room")}?scene=capsule&width=720&react=1`,
    );
    await page.waitForFunction(
      () => window.__courierBubbleLineRoom?.ready === true,
    );
    const short = await bubbleOf(page, "All green.");
    const previous = groupOf(
      page,
      "The export now includes reports from former teammates.",
    );
    const reaction = previous.getByTestId("courier-person-reaction");
    await expect(reaction).toBeVisible();
    await short.bubble.hover({ position: { x: 20, y: 10 } });
    await expectActionsShown(short.line);
    const box = await reaction.boundingBox();
    if (box === null) throw new Error("expected previous reaction box");
    const x = box.x + box.width / 2;
    const y = box.y + box.height / 2;
    const targetHit = await page.evaluate(
      ({ px, py }) => {
        const target = document.elementFromPoint(px, py);
        return (
          target instanceof Element &&
          target.closest('[data-testid="courier-person-reaction"]') !== null
        );
      },
      { px: x, py: y },
    );
    expect(targetHit).toBe(true);
    await page.mouse.click(x, y);
    await expect
      .poll(() =>
        page.evaluate(
          () => window.__courierBubbleLineRoom?.reactions().length ?? 0,
        ),
      )
      .toBe(1);
    expect(
      await page.evaluate(() => window.__courierBubbleLineRoom?.replyText()),
    ).toBeNull();
  });

  test("the 390px group column keeps a 48px gap around a reply with next steps", async ({
    page,
  }) => {
    await page.goto(
      `${fixture("courier-bubble-line-room")}?scene=widths&group=1&width=390`,
    );
    await page.waitForFunction(
      () => window.__courierBubbleLineRoom?.ready === true,
    );
    const subject = await bubbleOf(page, "Reply to teammate:");
    await expect(subject.group.getByText("Review the changelog")).toBeVisible();
    const width = await subject.group.evaluate((group) => {
      const bubble = group.querySelector("[data-courier-bubble]");
      const column = group.querySelector(":scope > div > div.relative");
      if (bubble === null || column === null)
        throw new Error("expected group reply column and bubble");
      const b = bubble.getBoundingClientRect();
      const c = column.getBoundingClientRect();
      return c.right - b.right;
    });
    expect(Math.abs(width - 48)).toBeLessThanOrEqual(1);
  });

  test("the person's Show more control remains clickable while their pill shows", async ({
    page,
  }) => {
    await page.goto(
      `${fixture("courier-bubble-line-room")}?scene=side&mention=1`,
    );
    await page.waitForFunction(
      () => window.__courierBubbleLineRoom?.ready === true,
    );
    const subject = await bubbleOf(page, "Mention long:");
    const more = subject.group.getByRole("button", { name: "Show more" });
    await expect(more).toBeVisible();
    await subject.bubble.hover({ position: { x: 36, y: 20 } });
    await expectActionsShown(subject.line);
    const overlap = await subject.line.evaluate((line) => {
      const showMore = Array.from(
        line.closest("[data-row-key]")?.querySelectorAll("button") ?? [],
      ).find((button) => button.textContent.trim() === "Show more");
      if (showMore === undefined) throw new Error("expected Show more");
      const pill = line.getBoundingClientRect();
      const moreRect = showMore.getBoundingClientRect();
      return (
        pill.left < moreRect.right &&
        moreRect.left < pill.right &&
        pill.top < moreRect.bottom &&
        moreRect.top < pill.bottom
      );
    });
    expect(overlap).toBe(false);
    await more.click();
    await expect(
      subject.group.getByRole("button", { name: "Show less" }),
    ).toBeVisible();
  });
});

test.describe("focused widths on touch", () => {
  test.use({
    viewport: { width: 390, height: 844 },
    hasTouch: true,
    isMobile: true,
  });

  test("bot spans its column, person stays at 86%, and actions open only in the touch overlay", async ({
    page,
  }) => {
    await openWidths(page, 390);
    const sizes = await page.evaluate(() => {
      const bot = Array.from(
        document.querySelectorAll("[data-courier-bubble]"),
      ).find((node) => node.textContent.includes("Done as a rule:"));
      const person = Array.from(
        document.querySelectorAll("[data-courier-bubble-box]"),
      ).find((node) => node.textContent.startsWith("btw its better"));
      if (bot === undefined || person === undefined)
        throw new Error("expected message bubbles");
      const botColumn =
        bot
          .closest(".group\\/courier-bubble")
          ?.querySelector(":scope > div > div.relative") ?? null;
      const column = person.closest(".group\\/courier-bubble");
      if (botColumn === null || column === null)
        throw new Error("expected message columns");
      return {
        bot:
          bot.getBoundingClientRect().width /
          botColumn.getBoundingClientRect().width,
        person:
          person.getBoundingClientRect().width /
          column.getBoundingClientRect().width,
      };
    });
    expect(Math.abs(sizes.bot - 1)).toBeLessThanOrEqual(0.01);
    expect(Math.abs(sizes.person - 0.86)).toBeLessThan(0.02);
    const bot = await bubbleOf(page, "block:w-long-bot");
    await bot.bubble.tap();
    await expect(
      page.getByRole("dialog", { name: "Message actions" }),
    ).toBeVisible();
    await expect(bot.line).toHaveCount(0);
  });
});

test.describe("focused widths on tablet touch", () => {
  test.use({
    viewport: { width: 820, height: 1180 },
    hasTouch: true,
    isMobile: true,
  });

  test("a tap opens the touch overlay without a top pill", async ({ page }) => {
    await openWidths(page, 820);
    const subject = await bubbleOf(page, "block:w-long-bot");
    await subject.bubble.tap();
    await expect(
      page.getByRole("dialog", { name: "Message actions" }),
    ).toBeVisible();
    await expect(subject.line).toHaveCount(0);
  });
});
