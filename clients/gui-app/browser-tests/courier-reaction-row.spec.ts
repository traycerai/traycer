import { expect, test, type Locator, type Page } from "@playwright/test";
import { fixture } from "./support/fixtures.ts";
import {
  capsuleOf,
  expectActionsShown,
  groupOf,
} from "./support/courier-bubble-line.ts";

function capsuleUrl(width: number, current: "thumbs-up" | "party"): string {
  const currentParam = current === "party" ? "&current=party" : "";
  return `${fixture("courier-bubble-line-room")}?scene=capsule&react=1&width=${String(width)}${currentParam}`;
}

async function openReactRow(
  page: Page,
  options: {
    readonly width: number;
    readonly text: string;
    readonly index: number;
    readonly current: "thumbs-up" | "party";
  },
): Promise<Locator> {
  await page.goto(capsuleUrl(options.width, options.current));
  await page.waitForFunction(
    () => window.__courierBubbleLineRoom?.ready === true,
  );
  const react = page
    .getByRole("button", { name: "React", exact: true })
    .nth(options.index);
  await page.getByText(options.text).hover();
  await expect(react).toBeVisible();
  const box = await react.boundingBox();
  if (box === null) throw new Error("React has no box");
  await page.mouse.click(box.x + box.width / 2, box.y + box.height / 2);
  await expect(page.getByTestId("courier-reaction-row")).toBeVisible();
  return react;
}

async function rowAndScrollGeometry(page: Page) {
  return page
    .locator('[data-testid="chat-messages-scroll"]')
    .evaluate((list) => {
      const rows: Record<string, string> = {};
      for (const row of list.querySelectorAll("[data-row-key]")) {
        const box = row.getBoundingClientRect();
        rows[row.getAttribute("data-row-key") ?? ""] =
          `${String(box.left)},${String(box.top)},${String(box.width)},${String(box.height)}`;
      }
      return {
        rows,
        scrollTop: list.scrollTop,
        scrollHeight: list.scrollHeight,
      };
    });
}

async function actionPillGeometry(pill: Locator) {
  return pill.evaluate((element) => {
    const group = element.closest("[data-courier-bubble-group]");
    const bubble = group?.querySelector("[data-courier-bubble-box]") ?? null;
    if (bubble === null) throw new Error("the pill's bubble is missing");
    const line = element.getBoundingClientRect();
    const message = bubble.getBoundingClientRect();
    return {
      left: line.left,
      top: line.top,
      right: line.right,
      bottom: line.bottom,
      edgeOffset: line.bottom - message.top,
    };
  });
}

test.describe("desktop reaction row", () => {
  test.setTimeout(10_000);
  test.use({
    viewport: { width: 1100, height: 800 },
    isMobile: false,
    hasTouch: false,
    deviceScaleFactor: 1,
  });

  test("flips below React at the list top without moving messages, picks once, and returns focus", async ({
    page,
  }) => {
    await page.goto(capsuleUrl(720, "thumbs-up"));
    const react = page
      .getByRole("button", { name: "React", exact: true })
      .first();
    await expect(react).toBeVisible();
    await page
      .getByText("I traced the missing rows to the nightly export.")
      .hover();
    const actionPill = capsuleOf(groupOf(page, "I traced the missing rows"));
    await expectActionsShown(actionPill);
    const before = await rowAndScrollGeometry(page);
    const beforePill = await actionPillGeometry(actionPill);
    expect(Math.abs(beforePill.edgeOffset - 13)).toBeLessThanOrEqual(1);
    const triggerBox = await react.boundingBox();
    if (triggerBox === null) throw new Error("React has no box");
    await page.mouse.click(
      triggerBox.x + triggerBox.width / 2,
      triggerBox.y + triggerBox.height / 2,
    );
    const row = page.getByTestId("courier-reaction-row");
    await expect(row).toBeVisible();
    await expectActionsShown(
      capsuleOf(groupOf(page, "I traced the missing rows")),
    );
    await row.evaluate(async (element) => {
      await Promise.all(
        element.getAnimations().map((animation) => animation.finished),
      );
      await new Promise<void>((resolve) =>
        requestAnimationFrame(() => resolve()),
      );
    });
    const geometry = await page.evaluate(() => {
      const required = (selector: string): Element => {
        const element = document.querySelector(selector);
        if (element === null) throw new Error(`missing ${selector}`);
        return element;
      };
      const picker = required(
        '[data-testid="courier-reaction-row"]',
      ).getBoundingClientRect();
      const trigger = required(
        "[data-courier-react-trigger]",
      ).getBoundingClientRect();
      const listRect = required(
        '[data-testid="chat-messages-scroll"]',
      ).getBoundingClientRect();
      return {
        picker: {
          left: picker.left,
          right: picker.right,
          top: picker.top,
          bottom: picker.bottom,
        },
        trigger: {
          left: trigger.left,
          right: trigger.right,
          top: trigger.top,
          bottom: trigger.bottom,
        },
        list: {
          left: listRect.left,
          right: listRect.right,
          top: listRect.top,
          bottom: listRect.bottom,
        },
      };
    });
    expect(
      Math.abs(
        (geometry.picker.left + geometry.picker.right) / 2 -
          (geometry.trigger.left + geometry.trigger.right) / 2,
      ),
    ).toBeLessThanOrEqual(2);
    expect(
      Math.abs(geometry.picker.top - geometry.trigger.bottom - 7),
    ).toBeLessThanOrEqual(1);
    expect(geometry.picker.left).toBeGreaterThanOrEqual(geometry.list.left + 8);
    expect(geometry.picker.right).toBeLessThanOrEqual(geometry.list.right - 8);
    const afterOpen = await rowAndScrollGeometry(page);
    expect(afterOpen).toEqual(before);
    expect(await actionPillGeometry(actionPill)).toEqual(beforePill);
    await page.keyboard.press("Escape");
    await expect(row).toHaveCount(0);
    await expect(react).toBeFocused();
    expect(await rowAndScrollGeometry(page)).toEqual(before);
    expect(await actionPillGeometry(actionPill)).toEqual(beforePill);
    await page.keyboard.press("Enter");
    await expect(row).toBeVisible();
    expect(await actionPillGeometry(actionPill)).toEqual(beforePill);
    await row.getByRole("button", { name: "Eyes" }).click();
    await expect(row).toHaveCount(0);
    await expect(react).toBeFocused();
    await expect(page.getByRole("tooltip")).toHaveCount(0);
    expect(
      await page.evaluate(() =>
        window.__courierBubbleLineRoom?.reactions().at(-1),
      ),
    ).toMatchObject({ emoji: "👀" });
  });

  test("the current reaction key removes it and Escape returns focus", async ({
    page,
  }) => {
    await page.goto(capsuleUrl(720, "thumbs-up"));
    await page.waitForFunction(
      () => window.__courierBubbleLineRoom?.ready === true,
    );
    const trigger = page
      .getByRole("button", { name: "React", exact: true })
      .nth(1);
    await page
      .getByText("The export now includes reports from former teammates.")
      .hover();
    const triggerBox = await trigger.boundingBox();
    if (triggerBox === null) throw new Error("React has no box");
    await page.mouse.click(
      triggerBox.x + triggerBox.width / 2,
      triggerBox.y + triggerBox.height / 2,
    );
    const row = page.getByTestId("courier-reaction-row");
    const own = row.getByRole("button", {
      name: "You reacted with thumbs up. Remove",
    });
    await expect(own).toHaveAttribute("aria-pressed", "true");
    await page.keyboard.press("Escape");
    await expect(row).toHaveCount(0);
    await expect(trigger).toBeFocused();
    const triggerBoxAgain = await trigger.boundingBox();
    if (triggerBoxAgain === null) throw new Error("React has no box");
    await page.mouse.click(
      triggerBoxAgain.x + triggerBoxAgain.width / 2,
      triggerBoxAgain.y + triggerBoxAgain.height / 2,
    );
    await page
      .getByTestId("courier-reaction-row")
      .getByRole("button", { name: "You reacted with thumbs up. Remove" })
      .click();
    expect(
      await page.evaluate(() =>
        window.__courierBubbleLineRoom?.reactions().at(-1),
      ),
    ).toMatchObject({ emoji: null });
  });
});

test.describe("reaction row keyboard and dismissal", () => {
  test.setTimeout(10_000);
  test.use({
    viewport: { width: 1100, height: 800 },
    isMobile: false,
    hasTouch: false,
    deviceScaleFactor: 1,
  });

  test("React opens the row on its current key and arrows, Home, and End move focus", async ({
    page,
  }) => {
    await page.goto(capsuleUrl(720, "party"));
    await page.waitForFunction(
      () => window.__courierBubbleLineRoom?.ready === true,
    );
    const react = page
      .getByRole("button", { name: "React", exact: true })
      .nth(1);
    await page
      .getByText("The export now includes reports from former teammates.")
      .hover();
    await react.focus();
    await page.keyboard.press("Enter");
    const row = page.getByTestId("courier-reaction-row");
    await expect(
      row.getByRole("button", {
        name: "You reacted with party popper. Remove",
      }),
    ).toBeFocused();
    await page.keyboard.press("ArrowRight");
    await expect(row.getByRole("button", { name: "Heart" })).toBeFocused();
    await page.keyboard.press("Home");
    await expect(row.getByRole("button", { name: "Thumbs up" })).toBeFocused();
    await page.keyboard.press("End");
    await expect(row.getByRole("button", { name: "Smile" })).toBeFocused();
  });

  test("a small pointer scroll closes the row without refocusing an action", async ({
    page,
  }) => {
    await page.setViewportSize({ width: 1100, height: 380 });
    await openReactRow(page, {
      width: 720,
      text: "I traced the missing rows to the nightly export.",
      index: 0,
      current: "thumbs-up",
    });
    const list = page.locator('[data-testid="chat-messages-scroll"]');
    const before = await list.evaluate((element) => ({
      top: element.scrollTop,
      max: element.scrollHeight - element.clientHeight,
    }));
    const target =
      before.top + 8 <= before.max ? before.top + 8 : before.top - 8;
    await list.evaluate((element, next) => element.scrollTo(0, next), target);
    const scrolled = await list.evaluate((element) => element.scrollTop);
    await expect(page.getByTestId("courier-reaction-row")).toHaveCount(0, {
      timeout: 1_500,
    });
    await page.evaluate(
      () =>
        new Promise<void>((resolve) =>
          requestAnimationFrame(() => requestAnimationFrame(() => resolve())),
        ),
    );
    expect(await list.evaluate((element) => element.scrollTop)).toBe(scrolled);
    expect(
      await page.evaluate(
        () =>
          document.activeElement !== null &&
          document.activeElement.closest(
            '[data-testid="courier-bubble-line"]',
          ) !== null,
      ),
    ).toBe(false);
  });

  test("a small keyboard scroll closes the row without changing the final scroll position", async ({
    page,
  }) => {
    await page.setViewportSize({ width: 1100, height: 380 });
    await page.goto(capsuleUrl(720, "thumbs-up"));
    await page.waitForFunction(
      () => window.__courierBubbleLineRoom?.ready === true,
    );
    const react = page
      .getByRole("button", { name: "React", exact: true })
      .first();
    await page
      .getByText("I traced the missing rows to the nightly export.")
      .hover();
    await react.focus();
    await page.keyboard.press("Space");
    await expect(page.getByTestId("courier-reaction-row")).toBeVisible();
    const list = page.locator('[data-testid="chat-messages-scroll"]');
    const before = await list.evaluate((element) => ({
      top: element.scrollTop,
      max: element.scrollHeight - element.clientHeight,
    }));
    const target =
      before.top + 8 <= before.max ? before.top + 8 : before.top - 8;
    await list.evaluate((element, next) => element.scrollTo(0, next), target);
    const scrolled = await list.evaluate((element) => element.scrollTop);
    await expect(page.getByTestId("courier-reaction-row")).toHaveCount(0, {
      timeout: 1_500,
    });
    await page.evaluate(
      () =>
        new Promise<void>((resolve) =>
          requestAnimationFrame(() => requestAnimationFrame(() => resolve())),
        ),
    );
    expect(await list.evaluate((element) => element.scrollTop)).toBe(scrolled);
  });

  test("Escape and a pick return focus to React without moving the list", async ({
    page,
  }) => {
    const react = await openReactRow(page, {
      width: 720,
      text: "I traced the missing rows to the nightly export.",
      index: 0,
      current: "thumbs-up",
    });
    await page.keyboard.press("Escape");
    await expect(react).toBeFocused();
    const afterEscape = await page
      .locator('[data-testid="chat-messages-scroll"]')
      .evaluate((element) => element.scrollTop);
    await react.focus();
    await page.keyboard.press("Enter");
    const row = page.getByTestId("courier-reaction-row");
    await expect(row).toBeVisible();
    const beforePick = await page
      .locator('[data-testid="chat-messages-scroll"]')
      .evaluate((element) => element.scrollTop);
    await row.getByRole("button", { name: "Eyes" }).click();
    await expect(react).toBeFocused();
    expect(beforePick).toBe(afterEscape);
    expect(
      await page
        .locator('[data-testid="chat-messages-scroll"]')
        .evaluate((element) => element.scrollTop),
    ).toBe(beforePick);
  });

  test("Tab and Shift+Tab leave the row in the React button's capsule order", async ({
    page,
  }) => {
    await page.goto(capsuleUrl(720, "thumbs-up"));
    await page.waitForFunction(
      () => window.__courierBubbleLineRoom?.ready === true,
    );
    const group = groupOf(page, "I traced the missing rows");
    const react = group.getByRole("button", { name: "React", exact: true });
    await group.getByText("I traced the missing rows").hover();
    await react.focus();
    await page.keyboard.press("Space");
    const row = page.getByTestId("courier-reaction-row");
    await expect(row).toBeVisible();
    await page.keyboard.press("Tab");
    await expect(row).toHaveCount(0, { timeout: 1_500 });
    await expect(
      group.getByRole("button", { name: "Create thread" }),
    ).toBeFocused({ timeout: 1_500 });

    await react.focus();
    await page.keyboard.press("Space");
    await expect(page.getByTestId("courier-reaction-row")).toBeVisible();
    await page.keyboard.press("Shift+Tab");
    await expect(page.getByTestId("courier-reaction-row")).toHaveCount(0, {
      timeout: 1_500,
    });
    await expect(group.getByRole("button", { name: "Reply" })).toBeFocused({
      timeout: 1_500,
    });
  });

  test("hovering React while the row is open does not leave a tooltip after Escape", async ({
    page,
  }) => {
    const react = await openReactRow(page, {
      width: 720,
      text: "I traced the missing rows to the nightly export.",
      index: 0,
      current: "thumbs-up",
    });
    const box = await react.boundingBox();
    if (box === null) throw new Error("React has no box");
    await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
    await page.waitForTimeout(700);
    await expect(page.getByRole("tooltip")).toHaveCount(0);
    await page.keyboard.press("Escape");
    await expect(react).toBeFocused();
    await expect(page.getByRole("tooltip")).toHaveCount(0);
  });

  test("the capsule stays visible and other capsules stay hidden while the pointer moves through the row", async ({
    page,
  }) => {
    const react = await openReactRow(page, {
      width: 720,
      text: "I traced the missing rows to the nightly export.",
      index: 0,
      current: "thumbs-up",
    });
    const target = groupOf(page, "I traced the missing rows");
    const targetCapsule = capsuleOf(target);
    const other = groupOf(page, "All green.");
    const otherCapsule = capsuleOf(other);
    await expectActionsShown(targetCapsule);
    const reactBox = await react.boundingBox();
    const key = page
      .getByTestId("courier-reaction-row")
      .getByRole("button", { name: "Eyes" });
    const keyBox = await key.boundingBox();
    if (reactBox === null || keyBox === null)
      throw new Error("React or its row key has no box");
    await page.mouse.move(
      reactBox.x + reactBox.width / 2,
      reactBox.y + reactBox.height / 2,
      { steps: 3 },
    );
    await page.mouse.move(
      keyBox.x + keyBox.width / 2,
      keyBox.y + keyBox.height / 2,
      { steps: 8 },
    );
    await expectActionsShown(targetCapsule);
    // The paragraph's center can fall on the timestamp. Aim at the words.
    await other.getByText("All green.").hover({ position: { x: 8, y: 10 } });
    await expect(page.getByTestId("courier-reaction-row")).toBeVisible();
    await expect(otherCapsule).not.toHaveCSS("opacity", "1");

    const hit = await page.evaluate(() => {
      const choice = document.querySelector(
        '[data-courier-reaction-choice="👀"]',
      );
      if (choice === null) throw new Error("Eyes key missing");
      const box = choice.getBoundingClientRect();
      const target = document.elementFromPoint(
        box.left + box.width / 2,
        box.top + box.height / 2,
      );
      return (
        target
          ?.closest("[data-courier-reaction-choice]")
          ?.getAttribute("data-courier-reaction-choice") ?? null
      );
    });
    expect(hit).toBe("👀");
  });

  for (const width of [260, 239]) {
    test(`shrinks and evenly distributes all six keys at 20px text in a ${width}px pane`, async ({
      page,
    }) => {
      await page.addInitScript(() => {
        document.addEventListener(
          "DOMContentLoaded",
          () => {
            document.documentElement.style.fontSize = "20px";
          },
          { once: true },
        );
      });
      await openReactRow(page, {
        width,
        text: "All green.",
        index: 2,
        current: "thumbs-up",
      });
      expect(
        await page.evaluate(
          () => getComputedStyle(document.documentElement).fontSize,
        ),
      ).toBe("20px");
      const row = page.getByTestId("courier-reaction-row");
      await row.evaluate(async (element) => {
        await Promise.all(
          element.getAnimations().map((animation) => animation.finished),
        );
      });
      const list = page.locator('[data-testid="chat-messages-scroll"]');
      const listBox = await list.boundingBox();
      const rowBox = await row.boundingBox();
      if (listBox === null || rowBox === null)
        throw new Error("list or reaction row has no box");
      expect(rowBox.x).toBeGreaterThanOrEqual(listBox.x + 8 - 0.5);
      expect(rowBox.x + rowBox.width).toBeLessThanOrEqual(
        listBox.x + listBox.width - 8 + 0.5,
      );
      const choices = row.getByTestId("courier-reaction-choice");
      await expect(choices).toHaveCount(6);
      const boxes = await choices.evaluateAll((buttons) =>
        buttons.map((button) => {
          const box = button.getBoundingClientRect();
          return {
            left: box.left,
            right: box.right,
            width: box.width,
            top: box.top,
          };
        }),
      );
      const widths = boxes.map((box) => box.width);
      for (const choiceWidth of widths) {
        expect(Math.abs(choiceWidth - (widths[0] ?? 0))).toBeLessThanOrEqual(
          0.5,
        );
      }
      const centersHitKeys = await page.evaluate(() => {
        const keys = Array.from(
          document.querySelectorAll<HTMLElement>(
            "[data-courier-reaction-choice]",
          ),
        );
        return keys.map((key) => {
          const box = key.getBoundingClientRect();
          const hit = document.elementFromPoint(
            box.left + box.width / 2,
            box.top + box.height / 2,
          );
          return (
            hit
              ?.closest("[data-courier-reaction-choice]")
              ?.getAttribute("data-courier-reaction-choice") ?? null
          );
        });
      });
      expect(centersHitKeys).toEqual(["👍", "👀", "✅", "🎉", "❤️", "😄"]);
    });
  }

  test("the reaction row remains visible in light and dark themes", async ({
    page,
  }) => {
    const row = page.getByTestId("courier-reaction-row");
    await openReactRow(page, {
      width: 720,
      text: "I traced the missing rows to the nightly export.",
      index: 0,
      current: "thumbs-up",
    });
    await page.evaluate(() =>
      window.__courierBubbleLineRoom?.setTheme("light"),
    );
    await expect(row).toBeVisible();
    await page.evaluate(() => window.__courierBubbleLineRoom?.setTheme("dark"));
    await expect(row).toBeVisible();
  });

  test("a second activation on React closes the row", async ({ page }) => {
    await page.goto(
      `${fixture("courier-bubble-line-room")}?scene=capsule&react=1&width=720`,
    );
    await page.waitForFunction(
      () => window.__courierBubbleLineRoom?.ready === true,
    );
    const react = page
      .getByRole("button", { name: "React", exact: true })
      .first();
    await page
      .getByText("I traced the missing rows to the nightly export.")
      .hover();
    const box = await react.boundingBox();
    if (box === null) throw new Error("React has no box");
    await page.mouse.click(box.x + box.width / 2, box.y + box.height / 2);
    await expect(page.getByTestId("courier-reaction-row")).toBeVisible();
    const openBox = await react.boundingBox();
    if (openBox === null) throw new Error("React has no box");
    await page.mouse.click(
      openBox.x + openBox.width / 2,
      openBox.y + openBox.height / 2,
    );
    await expect(page.getByTestId("courier-reaction-row")).toHaveCount(0);
  });

  for (const width of [420, 340] as const) {
    test(`keeps the reaction row inside the list at ${width}px pane width`, async ({
      page,
    }) => {
      await page.goto(
        `${fixture("courier-bubble-line-room")}?scene=capsule&react=1&width=${String(width)}`,
      );
      await page.waitForFunction(
        () => window.__courierBubbleLineRoom?.ready === true,
      );
      const react = page
        .getByRole("button", { name: "React", exact: true })
        .first();
      // The actions stand on the bubble's top edge: a reader's wheel brings
      // that edge into view, as the list follows its end until one does.
      const list = page.getByTestId("chat-messages-scroll");
      const listBox = await list.boundingBox();
      if (listBox === null) throw new Error("the list has no box");
      await page.mouse.move(listBox.x + 20, listBox.y + 100);
      await page.mouse.wheel(0, -2000);
      await expect
        .poll(() => list.evaluate((element) => element.scrollTop))
        .toBe(0);
      await page
        .getByText("I traced the missing rows to the nightly export.")
        .hover({ position: { x: 20, y: 10 } });
      const box = await react.boundingBox();
      if (box === null) throw new Error("React has no box");
      await page.mouse.click(box.x + box.width / 2, box.y + box.height / 2);
      const row = page.getByTestId("courier-reaction-row");
      await expect(row).toBeVisible();
      await row.evaluate(async (element) => {
        await Promise.all(
          element.getAnimations().map((animation) => animation.finished),
        );
      });
      const measured = await page.evaluate(() => {
        const element = (selector: string): Element => {
          const found = document.querySelector(selector);
          if (found === null) throw new Error(`missing ${selector}`);
          return found;
        };
        const picker = element(
          '[data-testid="courier-reaction-row"]',
        ).getBoundingClientRect();
        const list = element(
          '[data-testid="chat-messages-scroll"]',
        ).getBoundingClientRect();
        return {
          left: picker.left,
          right: picker.right,
          listLeft: list.left,
          listRight: list.right,
        };
      });
      expect(measured.left).toBeGreaterThanOrEqual(measured.listLeft + 8);
      expect(measured.right).toBeLessThanOrEqual(measured.listRight - 8);
      const group = groupOf(page, "I traced the missing rows");
      const capsule = capsuleOf(group);
      await expectActionsShown(capsule);
      const choices = row.getByTestId("courier-reaction-choice");
      await expect(choices).toHaveCount(6);
      const choiceBoxes = await choices.evaluateAll((buttons) =>
        buttons.map((button) => {
          const box = button.getBoundingClientRect();
          return {
            left: box.left,
            right: box.right,
            top: box.top,
            bottom: box.bottom,
          };
        }),
      );
      expect(
        choiceBoxes.every(
          (box) =>
            box.left >= measured.listLeft + 8 &&
            box.right <= measured.listRight - 8,
        ),
      ).toBe(true);
    });
  }

  test("flips the row below React when the bubble reaches the list top", async ({
    page,
  }) => {
    await page.setViewportSize({ width: 1100, height: 380 });
    await page.goto(
      `${fixture("courier-bubble-line-room")}?scene=capsule&react=1&width=720`,
    );
    await page.waitForFunction(
      () => window.__courierBubbleLineRoom?.ready === true,
    );
    const react = page
      .getByRole("button", { name: "React", exact: true })
      .first();
    await page
      .getByText("I traced the missing rows to the nightly export.")
      .hover();
    await react.evaluate((button) => {
      const list = button.closest('[data-testid="chat-messages-scroll"]');
      const bubble = button
        .closest("[data-courier-bubble-group]")
        ?.querySelector("[data-courier-bubble-box]");
      if (list === null || bubble === null || bubble === undefined)
        throw new Error("message list or bubble not found");
      list.scrollTop +=
        bubble.getBoundingClientRect().top - list.getBoundingClientRect().top;
    });
    const topGap = await react.evaluate((button) => {
      const list = button.closest('[data-testid="chat-messages-scroll"]');
      const bubble = button
        .closest("[data-courier-bubble-group]")
        ?.querySelector("[data-courier-bubble-box]");
      if (list === null || bubble === null || bubble === undefined)
        throw new Error("message list or bubble not found");
      return (
        bubble.getBoundingClientRect().top - list.getBoundingClientRect().top
      );
    });
    expect(Math.abs(topGap)).toBeLessThanOrEqual(1);
    await react.focus();
    await page.keyboard.press("Enter");
    await expect(page.getByTestId("courier-reaction-row")).toHaveAttribute(
      "data-side",
      "bottom",
    );
  });

  test("the row closes when its message scrolls out of view", async ({
    page,
  }) => {
    await page.setViewportSize({ width: 1100, height: 380 });
    await page.goto(
      `${fixture("courier-bubble-line-room")}?scene=capsule&react=1&width=720`,
    );
    await page.waitForFunction(
      () => window.__courierBubbleLineRoom?.ready === true,
    );
    const react = page
      .getByRole("button", { name: "React", exact: true })
      .first();
    await page
      .getByText("I traced the missing rows to the nightly export.")
      .hover();
    const box = await react.boundingBox();
    if (box === null) throw new Error("React has no box");
    await page.mouse.click(box.x + box.width / 2, box.y + box.height / 2);
    await expect(page.getByTestId("courier-reaction-row")).toBeVisible();
    await page
      .locator('[data-testid="chat-messages-scroll"]')
      .evaluate((element) => {
        element.scrollTop = element.scrollHeight;
      });
    await expect(page.getByTestId("courier-reaction-row")).toHaveCount(0);
  });
});
