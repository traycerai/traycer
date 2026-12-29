import { expect, test, type Locator, type Page } from "@playwright/test";
import { fixture, nextFrames } from "./support/fixtures.ts";
import { boxOf, groupOf } from "./support/courier-bubble-line.ts";

async function open(page: Page, width: number): Promise<void> {
  await page.goto(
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

  test("wide chat shows the bot and own actions in the right side strip without moving rows", async ({
    page,
  }) => {
    await open(page, 1200);
    await page.evaluate(() => window.__courierBubbleLineRoom?.setEditable(true));
    const bot = message(page, "block:w-short-bot");
    const own = message(page, "we will do the prod later");
    const botBubble = bot.locator("[data-courier-bubble-box]");
    await botBubble.scrollIntoViewIfNeeded();
    const beforeBot = await page.locator("[data-row-key]").evaluateAll((rows) =>
      rows.map((row) => `${row.getBoundingClientRect().top}:${row.getBoundingClientRect().height}`),
    );
    await botBubble.hover();
    const botLine = await actionControl(bot);
    await expect
      .poll(() => botLine.locator("button").evaluateAll((buttons) =>
        buttons.map((button) => button.getAttribute("aria-label")),
      ))
      .toEqual(["Reply", "React", "Create thread", "Message details", "Copy text"]);
    const botGeometry = await page.evaluate(() => {
      const line = document.querySelector('[data-block-id="w-short-bot"] [data-testid="courier-bubble-line"]');
      const bubble = document.querySelector('[data-block-id="w-short-bot"] [data-courier-bubble-box]');
      if (!(line instanceof HTMLElement) || !(bubble instanceof HTMLElement)) throw new Error("expected bot line and bubble");
      const l = line.getBoundingClientRect();
      const b = bubble.getBoundingClientRect();
      return { gap: l.left - b.right, centreDelta: Math.abs((l.top + l.bottom - b.top - b.bottom) / 2) };
    });
    expect(botGeometry.gap).toBeCloseTo(6, 0);
    expect(botGeometry.centreDelta).toBeLessThanOrEqual(2);
    expect(
      await page.locator("[data-row-key]").evaluateAll((rows) =>
        rows.map((row) => `${row.getBoundingClientRect().top}:${row.getBoundingClientRect().height}`),
      ),
    ).toEqual(beforeBot);
    const ownBubble = own.locator("[data-courier-bubble-box]");
    await ownBubble.scrollIntoViewIfNeeded();
    const beforeOwn = await page.locator("[data-row-key]").evaluateAll((rows) =>
      rows.map((row) => `${row.getBoundingClientRect().top}:${row.getBoundingClientRect().height}`),
    );
    await ownBubble.hover();
    const ownLine = await actionControl(own);
    await expect
      .poll(() => ownLine.locator("button").evaluateAll((buttons) =>
        buttons.map((button) => button.getAttribute("aria-label")),
      ))
      .toEqual(["Reply", "Edit", "Create thread", "Message details", "Copy text"]);
    expect(
      await page.locator("[data-row-key]").evaluateAll((rows) =>
        rows.map((row) => `${row.getBoundingClientRect().top}:${row.getBoundingClientRect().height}`),
      ),
    ).toEqual(beforeOwn);
  });

  test("narrow chat puts one Message actions button on each message and opens the same action order", async ({
    page,
  }) => {
    await open(page, 670);
    await page.evaluate(() => window.__courierBubbleLineRoom?.setEditable(true));
    for (const [text, expected] of [
      ["block:w-short-bot", ["Reply", "React", "Create thread", "Message details", "Copy text"]],
      ["we will do the prod later", ["Reply", "Edit", "Create thread", "Message details", "Copy text"]],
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
        .poll(() => page.getByRole("menuitem").evaluateAll((items) =>
          items.map((item) => item.textContent.trim()),
        ))
        .toEqual([...expected]);
      await page.keyboard.press("Escape");
      await expect(dots).toBeFocused();
      if (text === "block:w-short-bot") {
        await dots.click();
        await page.getByRole("menuitem", { name: "Reply" }).click();
        await expect
          .poll(() => page.evaluate(() => window.__courierBubbleLineRoom?.replyText()))
          .toContain("All green.");
      }
    }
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
    await page.goto(`${fixture("courier-old-chat-eye")}?history=new&long=1&w=760`);
    await expect(page.getByTestId("chat-tile")).toBeVisible();
    await page.waitForFunction(() => window.__eyeProbe?.ready === true);
    const messageBubble = page.locator("[data-courier-bubble-box]").first();
    const group = messageBubble.locator("xpath=ancestor::*[contains(@class, 'group/courier-bubble')][1]");
    const dots = group.getByRole("button", { name: "Message actions" });
    await messageBubble.focus();
    await page.keyboard.press("Tab");
    await expect(dots).toBeFocused();
    await page.keyboard.press("Enter");
    const menu = page.getByRole("menu");
    await expect(menu).toBeVisible();
    await page.keyboard.press("ArrowDown");
    await page.keyboard.press("ArrowDown");
    await page.keyboard.press("Escape");
    await expect(menu).toBeHidden();
    await expect(dots).toBeFocused({ timeout: 1000 });
  });

  test("Reply from a real chat message focuses the composer and adds its quote", async ({
    page,
  }) => {
    await page.setViewportSize({ width: 820, height: 800 });
    await page.goto(`${fixture("courier-old-chat-eye")}?history=new&long=1&w=760`);
    await expect(page.getByTestId("chat-tile")).toBeVisible();
    await page.waitForFunction(() => window.__eyeProbe?.ready === true);
    const bubble = page.locator("[data-courier-bubble-box]").first();
    const group = bubble.locator("xpath=ancestor::*[contains(@class, 'group/courier-bubble')][1]");
    await bubble.hover();
    await group.getByRole("button", { name: "Message actions" }).click();
    await page.getByRole("menuitem", { name: "Reply" }).click();
    await expect(page.getByRole("textbox").last()).toBeFocused();
    await expect(page.getByTestId("courier-reply-bar")).toBeVisible();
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
      const bubbleBox = await boxOf(bubble);
      const targetBox = await boxOf(target);
      const steps = 8;
      for (let step = 0; step <= steps; step += 1) {
        const x = bubbleBox.right + ((targetBox.left - bubbleBox.right) * step) / steps;
        const y = (bubbleBox.top + bubbleBox.bottom) / 2;
        await page.mouse.move(x, y);
        await expect(target).toBeVisible();
        if (width > 700) await expect(target).toHaveCSS("opacity", "1");
      }
    }
  });

  for (const width of [1280, 760]) {
    test(`a tall message's actions stay in view without covering the eye or newest arrow at ${String(width)}px`, async ({
      page,
    }) => {
      await page.setViewportSize({ width: Math.max(width, 820), height: 300 });
      await page.goto(`${fixture("courier-old-chat-eye")}?history=new&uneven=120&w=${String(width)}`);
      await expect(page.getByTestId("chat-tile")).toBeVisible();
      await page.waitForFunction(() => window.__eyeProbe?.ready === true);
      const scroller = page.getByTestId("chat-messages-scroll");
      await scroller.evaluate((element) => {
        element.scrollTop = 0;
      });
      await expect.poll(() => page.locator("[data-courier-bubble-box]").evaluateAll((bubbles) =>
        Math.max(...bubbles.map((bubble) => bubble.getBoundingClientRect().height)),
      )).toBeGreaterThan(300);
      const tall = page.locator("[data-courier-bubble-box]").evaluateAll((bubbles) => {
        if (bubbles.length === 0) throw new Error("the fixture has no messages");
        const candidate = bubbles
          .map((bubble, index) => ({ index, height: bubble.getBoundingClientRect().height }))
          .sort((left, right) => right.height - left.height)[0];
        if (candidate.height <= window.innerHeight) {
          throw new Error("the fixture has no message taller than the view");
        }
        return candidate.index;
      });
      const bubble = page.locator("[data-courier-bubble-box]").nth(await tall);
      const group = bubble.locator("xpath=ancestor::*[contains(@class, 'group/courier-bubble')][1]");
      const line = group.getByTestId("courier-bubble-line");
      await bubble.scrollIntoViewIfNeeded();
      await bubble.hover();
      await scroller.evaluate((scroll, bubbleIndex) => {
        const message = document.querySelectorAll<HTMLElement>("[data-courier-bubble-box]")[bubbleIndex];

        const frame = scroll.getBoundingClientRect();
        const box = message.getBoundingClientRect();
        scroll.scrollTop += box.top - frame.top + (box.height - scroll.clientHeight) / 2;
      }, await tall);
      await expect(line).toBeVisible();
      const eye = page.getByRole("button", { name: "Detailed view" });
      const arrow = page.locator("[data-chat-scroll-pill]");
      await expect(eye).toBeVisible();
      await expect(arrow).toBeVisible();
      const geometry = await group.evaluate((element) => {
        const frame = document.querySelector<HTMLElement>('[data-testid="chat-messages-scroll"]');
        const line = element.querySelector<HTMLElement>('[data-testid="courier-bubble-line"]');
        const eye = document.querySelector<HTMLElement>('[aria-label="Detailed view"]');
        const arrow = document.querySelector<HTMLElement>('[data-chat-scroll-pill]');
        const tall = element.querySelector<HTMLElement>("[data-courier-bubble-box]");
        if (frame === null || line === null || eye === null || arrow === null || tall === null) {
          throw new Error("expected the list, tall message, eye, arrow and action strip");
        }
        const box = (target: HTMLElement) => target.getBoundingClientRect();
        return { frame: box(frame), line: box(line), eye: box(eye), arrow: box(arrow), tall: box(tall) };
      });
      expect(geometry.tall.top).toBeLessThan(geometry.frame.top);
      expect(geometry.tall.bottom).toBeGreaterThan(geometry.frame.bottom);
      expect(geometry.line.top).toBeGreaterThanOrEqual(geometry.frame.top);
      expect(geometry.line.bottom).toBeLessThanOrEqual(geometry.frame.bottom);
      expect(geometry.line.top).toBeGreaterThanOrEqual(geometry.eye.bottom);
      expect(geometry.line.bottom <= geometry.arrow.top || geometry.line.top >= geometry.arrow.bottom).toBe(true);
    });
  }

  test("Copy text from the narrow menu writes the message and shows Copied", async ({ page, context }) => {
    await context.grantPermissions(["clipboard-read", "clipboard-write"]);
    await open(page, 670);
    const bot = message(page, "block:w-short-bot");
    await bot.locator("[data-courier-bubble-box]").hover();
    await bot.getByRole("button", { name: "Message actions" }).click();
    await page.getByRole("menuitem", { name: "Copy text" }).click();
    await expect.poll(() => page.evaluate(() => navigator.clipboard.readText())).toBe("All green.");
    await expect(page.getByText("Copied", { exact: true })).toBeVisible();
  });

  test("outside activity opens messages with dots contained by the list at wide and narrow widths", async ({ page }) => {
    for (const width of [1200, 800]) {
      await page.setViewportSize({ width, height: 900 });
      await page.goto(`${fixture("courier-old-chat-eye")}?history=new&long=1&ahead=20&activity=restored&distance=40&w=${String(width)}`);
      await page.waitForFunction(() => window.__eyeProbe?.ready === true);
      const person = page.getByText("Priya Shah");
      await expect(person).toBeVisible();
      await person.click();
      const eventMessage = page.getByText("event", { exact: true }).last();
      await eventMessage.hover();
      const dots = page.getByRole("button", { name: "Message actions" }).first();
      await expect(dots).toBeVisible();
      const bounds = await dots.evaluate((button) => {
        const list = button.closest<HTMLElement>("div.rounded-lg.border");
        if (list === null) throw new Error("opened activity message has no list card");
        const b = button.getBoundingClientRect();
        const l = list.getBoundingClientRect();
        return { buttonRight: b.right, listRight: l.right, buttonLeft: b.left, listLeft: l.left };
      });
      expect(bounds.buttonLeft).toBeGreaterThanOrEqual(bounds.listLeft);
      expect(bounds.buttonRight).toBeLessThanOrEqual(bounds.listRight);
    }
  });

  test("the React submenu can be chosen with keyboard only and sends one reaction", async ({ page }) => {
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
      .poll(() => page.evaluate(() => window.__courierBubbleLineRoom?.reactions().length))
      .toBe(1);
    await expect(dots).toBeFocused();
  });

  test("Message details opens as a readable submenu inside the window edge", async ({ page }) => {
    await open(page, 670);
    await page.evaluate(() => {
      window.__courierBubbleLineRoom?.setEditable(true);
      const tile = document.querySelector<HTMLElement>("[data-testid='chat-tile']");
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
    expect(geometry.color).not.toBe(geometry.background);
    await page.keyboard.press("ArrowLeft");
    await expect(details).toBeFocused();
  });

  test("resizing switches the whole chat once between strips and dots, without horizontal overflow", async ({ page }) => {
    await page.setViewportSize({ width: 1440, height: 900 });
    await page.goto(`${fixture("courier-bubble-line-room")}?scene=widths&width=1400&font=16`);
    await page.waitForFunction(() => window.__courierBubbleLineRoom?.ready === true);
    await expect(page.locator("[data-courier-bubble]").first()).toBeVisible();
    const tile = page.getByTestId("chat-tile");
    const modeAt = async (width: number): Promise<"buttons" | "dots" | "mixed"> => {
      await tile.evaluate((element, nextWidth) => {
        element.style.setProperty("width", `${String(nextWidth)}px`, "important");
      }, width);
      await nextFrames(page, 2);
      await page.waitForFunction(() => {
        const lines = [...document.querySelectorAll<HTMLElement>('[data-testid="courier-bubble-line"]')];
        const dots = lines.map((line) => line.querySelector("[data-courier-action-dots]") !== null);
        if (dots.length === 0 || dots.some(Boolean) !== dots.every(Boolean)) return false;
        const scroller = document.querySelector<HTMLElement>('[data-testid="chat-messages-scroll"]');
        return scroller === null || scroller.scrollWidth <= scroller.clientWidth;
      });
      return page.evaluate(() =>
        document.querySelector('[data-testid="courier-bubble-line"] [data-courier-action-dots]') === null
          ? "buttons"
          : "dots",
      );
    };
    for (const scrollbar of ["normal", "floating"] as const) {
      if (scrollbar === "floating") {
        await page.addStyleTag({ content: "*{scrollbar-width:none!important;scrollbar-gutter:auto!important}" });
      }
      const modes: Array<{ width: number; mode: "buttons" | "dots" }> = [];
      for (let width = 1400; width >= 780; width -= 40) {
        const mode = await modeAt(width);
        expect(mode, `${scrollbar} scrollbar at ${String(width)}px`).not.toBe("mixed");
        modes.push({ width, mode: mode as "buttons" | "dots" });
      }
      const transition = modes.findIndex((entry, index) => index > 0 && entry.mode !== modes[index - 1]?.mode);
      expect(transition, `${scrollbar} scrollbar switch`).toBeGreaterThan(0);
      const upper = modes[transition - 1].width;
      const lower = modes[transition].width;
      let buttonsWidth = upper;
      let dotsWidth = lower;
      while (buttonsWidth - dotsWidth > 1) {
        const middle = Math.floor((buttonsWidth + dotsWidth) / 2);
        if ((await modeAt(middle)) === "buttons") buttonsWidth = middle;
        else dotsWidth = middle;
      }
      expect(await modeAt(dotsWidth)).toBe("dots");
      expect(await modeAt(buttonsWidth)).toBe("buttons");
      expect(await modeAt(dotsWidth)).toBe("dots");
      expect(await modeAt(buttonsWidth)).toBe("buttons");
    }
  });

  test("the left-side turn marks leave message actions on the right", async ({ page }) => {
    await page.setViewportSize({ width: 1000, height: 800 });
    await page.goto(`${fixture("courier-turn-minimap")}?long=1&side=left`);
    await expect(page.getByTestId("chat-turn-minimap")).toBeVisible();
    const bubble = page.locator("[data-courier-bubble-box]").last();
    await bubble.hover();
    const line = bubble.locator("xpath=ancestor::*[contains(@class, 'group/courier-bubble')][1]").getByTestId("courier-bubble-line");
    await expect(line).toBeAttached();
    const geometry = await line.evaluate((element) => {
      const strip = document.querySelector<HTMLElement>('[data-testid="chat-turn-minimap-hit-strip"]');
      if (strip === null) throw new Error("left turn marks are missing");
      return { line: element.getBoundingClientRect(), marks: strip.getBoundingClientRect() };
    });
    expect(geometry.line.left).toBeGreaterThanOrEqual(geometry.marks.right);
  });


  for (const question of ["text", "choice"] as const) {
    test(`an open ${question} question card fits a 340px and 300px chat`, async ({ page }) => {
      await page.setViewportSize({ width: 1000, height: 768 });
      await page.goto(`${fixture("chat-scroll-model")}?line=windowed&view=bots&question=${question}`);
      await expect(page.getByTestId("chat-messages-scroll")).toBeVisible();
      await page.evaluate(() => window.__chatScrollProbe.askQuestion("q1"));
      const card = page.locator("[data-request-card]");
      await expect(card).toBeVisible();
      for (const width of [340, 300]) {
        await page.locator("#root").evaluate((root, nextWidth) => {
          root instanceof HTMLElement && root.style.setProperty("width", `${String(nextWidth)}px`, "important");
        }, width);
        const geometry = await card.evaluate((element) => {
          const cardBox = element.getBoundingClientRect();
          const controls = [...element.querySelectorAll<HTMLElement>("button, input, textarea, [role='textbox']")]
            .map((control) => control.getBoundingClientRect());
          return {
            left: cardBox.left,
            right: cardBox.right,
            scrollWidth: element.scrollWidth,
            clientWidth: element.clientWidth,
            controlsInside: controls.every((control) => control.left >= cardBox.left && control.right <= cardBox.right),
          };
        });
        expect(geometry.left).toBeGreaterThanOrEqual(0);
        expect(geometry.right).toBeLessThanOrEqual(1000);
        expect(geometry.scrollWidth).toBeLessThanOrEqual(geometry.clientWidth);
        expect(geometry.controlsInside).toBe(true);
        const marks = page.locator('[data-testid="chat-turn-minimap-hit-strip"]');
        const dots = page.locator("[data-courier-action-dots]").first();
        if ((await marks.count()) > 0 && (await dots.count()) > 0) {
          const marksBox = await boxOf(marks);
          const dotsBox = await boxOf(dots);
          expect(dotsBox.right).toBeLessThanOrEqual(marksBox.left);
        }
      }
    });
  }


  test("a wheel over the actions strip still scrolls the transcript without changing the row", async ({ page }) => {
    await open(page, 1200);
    const bot = message(page, "block:w-long-bot");
    const bubble = bot.locator("[data-courier-bubble-box]");
    await bubble.scrollIntoViewIfNeeded();
    await bubble.hover();
    const line = await actionControl(bot);
    const before = await line.evaluate((element) => {
      const scroller = element.closest<HTMLElement>("[data-testid='chat-messages-scroll']");
      const row = element.closest<HTMLElement>("[data-row-key]");
      if (scroller === null || row === null) throw new Error("missing list or row");
      return { scrollTop: scroller.scrollTop, height: row.getBoundingClientRect().height };
    });
    const strip = await boxOf(line);
    await page.mouse.move((strip.left + strip.right) / 2, (strip.top + strip.bottom) / 2);
    await page.mouse.wheel(0, 80);
    await expect.poll(() => page.getByTestId("chat-messages-scroll").evaluate((element) => element.scrollTop)).toBeGreaterThan(before.scrollTop);
    const after = await line.evaluate((element) => {
      const row = element.closest<HTMLElement>("[data-row-key]");
      if (row === null) throw new Error("missing row");
      return row.getBoundingClientRect().height;
    });
    expect(after).toBe(before.height);
  });

  test("Show more and Show less stay clickable beside an expanded own message", async ({ page }) => {
    await page.goto(`${fixture("courier-bubble-line-room")}?scene=widths&group=1&width=390`);
    await page.waitForFunction(() => window.__courierBubbleLineRoom?.ready === true);
    await expect(page.locator("[data-courier-bubble]").first()).toBeVisible();
    await page.evaluate(() => window.__courierBubbleLineRoom?.setEditable(true));
    const own = message(page, "btw its better");
    const bubble = own.locator("[data-courier-bubble-box]");
    await bubble.hover();
    await expect(own.getByRole("button", { name: "Message actions" })).toBeVisible();
    const more = own.getByRole("button", { name: "Show more" });
    await expect(more).toBeVisible();
    await more.click();
    const less = own.getByRole("button", { name: "Show less" });
    await expect(less).toBeVisible();
    await less.click();
    await expect(more).toBeVisible();
  });

});
