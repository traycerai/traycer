import { expect, test, type Locator, type Page } from "@playwright/test";
import { boxOf, fixture, nextFrames } from "./support/fixtures.ts";
import { expectActionsShown } from "./support/courier-bubble-line.ts";
import { expectAnswersHoldPlaces } from "./support/held-answers.ts";

declare global {
  interface Window {
    __openFind: () => void;
    __receive: (count: number) => void;
    __webhookCalls: string[];
    __openedAt: () => string | null;
  }
}

/** One scene for each way a card or a request is laid out. */
const SCENES = [
  "c-ask",
  "s-addfail",
  "c-url",
  "c-allowed",
  "c-missed",
  "s-offline",
  "l-straight",
  "c-arrives",
  "e-any",
  "long-text",
  "long-field",
] as const;

const MIN_TOUCH_PX = 43.5;
const WEBHOOK_STANDING_LABEL =
  "Allow this bot to set up future webhooks with a key";

/** How tall the area is that a finger can press, the room around it included. */
function fingerHeight(button: Locator): Promise<number> {
  return button.evaluate((element) => {
    const box = element.getBoundingClientRect();
    const x = box.x + box.width / 2;
    const middle = box.y + box.height / 2;
    const reach = (step: number): number => {
      let y = middle;
      while (element.contains(document.elementFromPoint(x, y + step))) {
        y += step;
      }
      return Math.abs(y - middle);
    };
    return reach(-0.5) + reach(0.5);
  });
}

/** The fixture server's made-up key and the fixture webhook's address. */
const KEY = `whk_${"a".repeat(39)}`;
const ADDRESS = "https://hooks.traycer.ai/a7k2m9qx4t";

function open(page: Page, scene: string): Promise<unknown> {
  return page.goto(`${fixture("webhook-chat")}?scene=${scene}`);
}

function line(page: Page, name: string | RegExp): Locator {
  return page.getByTestId("outside-fold").getByRole("button", { name });
}

async function openRequest(page: Page, name: string | RegExp): Promise<void> {
  await line(page, name).click();
  const preview = page
    .getByTestId("outside-activity-cards")
    .getByRole("button", { name });
  await preview.click();
  await expect(preview).toHaveAttribute("aria-expanded", "true");
}

async function showRequests(page: Page, scene: string): Promise<void> {
  switch (scene) {
    case "long-field":
      await openRequest(page, "Alerts");
      await expect(page.getByText("eu-west", { exact: true })).toBeVisible();
      break;
    case "long-text":
      await openRequest(page, "Backups");
      await expect(page.getByText(/disk 0: 2 warnings/)).toBeVisible();
      break;
    case "c-arrives":
      await openRequest(page, "Alerts");
      await expect(
        page.getByText("web-checkout", { exact: true }),
      ).toBeVisible();
      break;
    case "e-any":
      await openRequest(page, "Alerts");
      await expect(
        page.getByText("p95 latency", { exact: true }),
      ).toBeVisible();
      await openRequest(page, "Backups");
      await expect(
        page.getByText("Backup finished with 2 warnings", { exact: true }),
      ).toBeVisible();
      break;
  }
}

/** How far anything in the element reaches past its right edge. */
function pastEdge(column: Locator, excludeSelector: string): Promise<number> {
  return column.evaluate((element, excluded) => {
    const edge = element.getBoundingClientRect().right;
    const reaches = Array.from(element.querySelectorAll("*"), (child) => {
      if (excluded !== "" && child.closest(excluded) !== null) return 0;
      return child.getBoundingClientRect().right - edge;
    });
    // A cell keeps its text's own box in, so the painted words are measured
    // too. Ones a surface clips on purpose are its to cut, and not measured.
    const walk = document.createTreeWalker(element, NodeFilter.SHOW_TEXT);
    const words: number[] = [];
    for (let node = walk.nextNode(); node !== null; node = walk.nextNode()) {
      const held = node.parentElement;
      if (held === null || getComputedStyle(held).overflowX !== "visible")
        continue;
      if (excluded !== "" && held.closest(excluded) !== null) continue;
      const range = document.createRange();
      range.selectNodeContents(node);
      const box = range.getBoundingClientRect();
      if (box.width > 0) words.push(box.right - edge);
    }
    return Math.max(
      excluded === "" ? element.scrollWidth - element.clientWidth : 0,
      ...reaches,
      ...words,
    );
  }, excludeSelector);
}

function rightEdge(element: Locator): Promise<number> {
  return element.evaluate((node) => node.getBoundingClientRect().right);
}

async function pressByKeyboard(page: Page, button: Locator): Promise<void> {
  await button.focus();
  await page.keyboard.press("Enter");
}

async function tapCopyKeyAtBottom(page: Page, width: number): Promise<void> {
  await page.setViewportSize({ width: 800, height: 860 });
  await page.context().grantPermissions(["clipboard-write"]);
  await open(page, "c-missed");
  await page.getByTestId("webhook-scene").evaluate((scene, sceneWidth) => {
    (scene as HTMLElement).style.width = `${sceneWidth}px`;
  }, width);

  const copyKey = page.getByRole("button", { name: "Copy key", exact: true });
  await expect(copyKey).toBeVisible();
  await copyKey.scrollIntoViewIfNeeded();
  await nextFrames(page, 2);
  const bounds = await boxOf(copyKey);
  await page.touchscreen.tap(
    bounds.x + bounds.width / 2,
    bounds.y + bounds.height - 1,
  );

  await expect
    .poll(() => page.evaluate(() => window.__webhookCalls))
    .toEqual(["reveal"]);
  expect(await page.evaluate(() => window.__openedAt())).toBeNull();
}

for (const width of [158, 270]) {
  test.describe(`touching Copy key at ${String(width)}px`, () => {
    test.use({ hasTouch: true });

    test("reveals the key without opening Requests", async ({ page }) => {
      await tapCopyKeyAtBottom(page, width);
    });
  });
}

test("webhook status and copy fields fit in a narrow chat", async ({
  page,
}) => {
  await page.setViewportSize({ width: 800, height: 860 });
  await open(page, "c-missed");
  await page.addStyleTag({
    content: '[data-testid="webhook-scene"] { width: 158px; }',
  });
  const card = page.getByTestId("webhook-card");
  const status = card.getByTestId("webhook-status");
  const resume = card.getByRole("button", { name: "Resume", exact: true });
  await expect(status).toBeVisible();
  await expect(resume).toBeVisible();
  await expect(
    card.getByRole("button", { name: "Copy address" }),
  ).toBeVisible();
  await expect(card.getByRole("button", { name: "Copy key" })).toBeVisible();
  await nextFrames(page, 2);

  const statusBox = await boxOf(status);
  const resumeBox = await boxOf(resume);
  expect(statusBox.width).toBeCloseTo(resumeBox.width, 0);
  expect(statusBox.y + statusBox.height).toBeLessThanOrEqual(resumeBox.y);
  expect(await pastEdge(card, "")).toBeLessThanOrEqual(0.5);
});

for (const width of [158, 390, 1280]) {
  test(`dismissed card status and Ask again do not overlap at ${String(width)}px`, async ({
    page,
  }) => {
    await page.setViewportSize({ width, height: 844 });
    await open(page, "dismissed-cards");
    await nextFrames(page, 2);

    for (const testId of [
      "dismissed-webhook",
      "dismissed-connector",
      "dismissed-trigger",
      "dismissed-channel",
    ]) {
      const card = page.getByTestId(testId);
      const status = card.getByText("Dismissed", { exact: true });
      const askAgain = card.getByRole("button", {
        name: "Ask again",
        exact: true,
      });
      await expect(status).toBeAttached();
      await expect(askAgain).toBeVisible();

      const statusText = await status.evaluate((element) => {
        const text = [...element.childNodes].find(
          (node) =>
            node.nodeType === Node.TEXT_NODE &&
            node.textContent?.trim() === "Dismissed",
        );
        if (text === undefined)
          throw new Error("dismissed status text is missing");
        const range = document.createRange();
        range.selectNodeContents(text);
        const rect = range.getBoundingClientRect();
        return {
          left: rect.left,
          right: rect.right,
          top: rect.top,
          bottom: rect.bottom,
        };
      });
      const button = await askAgain.boundingBox();
      if (button === null) throw new Error("Ask again has no drawn box");
      const overlaps =
        statusText.left < button.x + button.width &&
        statusText.right > button.x &&
        statusText.top < button.y + button.height &&
        statusText.bottom > button.y;
      expect.soft(overlaps, `${testId} at ${String(width)}px`).toBe(false);
    }
  });
}

for (const form of [
  { width: 1200, height: 760, touch: false },
  { width: 390, height: 844, touch: true },
]) {
  test.describe(`webhooks in the chat at ${String(form.width)}px`, () => {
    test.use({
      viewport: { width: form.width, height: form.height },
      hasTouch: form.touch,
      colorScheme: "dark",
    });

    for (const scene of SCENES) {
      test(`${scene} fits its column`, async ({ page }, testInfo) => {
        await page.goto(`${fixture("webhook-chat")}?scene=${scene}`);
        const column = page.getByTestId("webhook-scene");
        await expect(
          column.getByText(/^(Alerts|Signups|Backups)$/).first(),
        ).toBeVisible();
        await showRequests(page, scene);
        await nextFrames(page, 2);
        const overflow = await column.evaluate(
          (element) => element.scrollWidth - element.clientWidth,
        );
        expect(overflow).toBeLessThanOrEqual(0);
        if (form.touch) {
          // The status line's words are a link in a line of text.
          const buttons = column.locator(
            "[data-mobile-shell-touch-scope] button:not(:disabled):not([data-testid=webhook-status] *)",
          );
          for (const button of await buttons.all()) {
            expect(
              await fingerHeight(button),
              (await button.textContent()) ?? "button",
            ).toBeGreaterThanOrEqual(MIN_TOUCH_PX);
          }
        }
        const path = testInfo.outputPath(`${scene}-${String(form.width)}.png`);
        await page.screenshot({ path });
        await testInfo.attach(scene, { path, contentType: "image/png" });
      });
    }

    test("the focus stays on the card once Allow is gone", async ({ page }) => {
      await page.goto(`${fixture("webhook-chat")}?scene=c-ask&slow=500`);
      await pressByKeyboard(
        page,
        page.getByRole("button", { name: "Allow", exact: true }),
      );

      await expect(page.getByRole("button", { name: "Adding" })).toBeVisible();
      await expect(
        page.getByRole("region", { name: "Add webhook: Alerts" }),
      ).toBeFocused();
      await expect(
        page.getByRole("region", { name: "Webhook added: Alerts" }),
      ).toBeFocused();
    });

    if (form.touch) {
      test("key copy keeps every button in place while it waits", async ({
        page,
        context,
      }) => {
        await context.grantPermissions(["clipboard-read", "clipboard-write"]);
        await page.goto(`${fixture("webhook-chat")}?scene=c-allowed&slow=2800`);
        const card = page.getByRole("region", {
          name: "Webhook added: Alerts",
        });
        const buttons = (): Promise<
          Array<{ x: number; y: number; width: number; height: number }>
        > =>
          page.locator("button").evaluateAll((items) =>
            items.map((item) => {
              const { x, y, width, height } = item.getBoundingClientRect();
              return { x, y, width, height };
            }),
          );
        const waitForStableButtons = async (): Promise<void> => {
          await expect
            .poll(async () => {
              const before = await buttons();
              await nextFrames(page, 2);
              return JSON.stringify(await buttons()) === JSON.stringify(before);
            })
            .toBe(true);
        };
        const spinner = (button: Locator): Locator =>
          button.locator('[aria-hidden="true"]');

        const rowCopy = page.getByRole("button", { name: "Copy key" });
        const cardStatus = (text: string): Locator =>
          card.getByRole("status").filter({ hasText: text });
        await waitForStableButtons();
        const rowBefore = await buttons();
        await rowCopy.click();
        await expect(cardStatus("Copying key")).toHaveCount(1);
        await expect(spinner(rowCopy)).toBeVisible();
        expect(await buttons()).toEqual(rowBefore);
        await expect(cardStatus("Key copied")).toHaveCount(1);

        await page.getByRole("button", { name: "More for Alerts" }).click();
        await page.getByRole("menuitem", { name: "Key", exact: true }).click();
        const dialog = page.getByTestId("webhook-key-dialog");
        await expect(dialog).toBeVisible();
        await waitForStableButtons();
        const statuses = dialog.getByRole("status");
        const copyStatus = statuses.nth(0);
        const headerStatus = statuses.nth(1);
        const copy = dialog.getByRole("button", { name: "Copy key" });
        await page.clock.install();
        const copyBefore = await buttons();
        await copy.click();
        await expect(copyStatus).toHaveText("Copying key");
        await expect(spinner(copy)).toBeVisible();
        expect(await buttons()).toEqual(copyBefore);
        await page.clock.runFor(2_800);
        await expect(copyStatus).toHaveText("Key copied");
        await waitForStableButtons();

        const copyHeader = dialog.getByRole("button", {
          name: "Copy as header",
        });
        const copyHeaderAction = dialog.locator('[data-copy="key"]').nth(1);
        const headerBefore = await buttons();
        await copyHeaderAction.click();
        await expect(headerStatus).toHaveText("Copying key");
        await expect(spinner(copyHeader)).toBeVisible();
        expect(await buttons()).toEqual(headerBefore);
        await page.clock.runFor(2_800);
        await expect(headerStatus).toHaveText("Key copied");

        await waitForStableButtons();
        const copiedBefore = await buttons();
        await copyHeaderAction.click();
        await expect(headerStatus).toHaveText("Copying key");
        await expect(spinner(copyHeader)).toBeVisible();
        expect(await buttons()).toEqual(copiedBefore);
      });
    }

    test("Copy says what it copied and fills the clipboard", async ({
      page,
      context,
    }) => {
      await context.grantPermissions(["clipboard-read", "clipboard-write"]);
      await open(page, "c-allowed");
      const clipboard = (): Promise<string> =>
        page.evaluate(() => navigator.clipboard.readText());
      const said = (words: string): Locator =>
        page.getByRole("status").filter({ hasText: words });

      await page.getByRole("button", { name: "Copy address" }).click();
      await expect(said("Address copied")).toHaveCount(1);
      await expect.poll(clipboard).toBe(ADDRESS);

      await page.getByRole("button", { name: "Copy key" }).click();
      await expect(said("Key copied")).toHaveCount(1);
      // A comparison, so that a failure does not print the key.
      await expect.poll(async () => (await clipboard()) === KEY).toBe(true);
    });

    for (const { item, title, leave } of [
      { item: "Key", title: "Key for Alerts", leave: "Close" },
      { item: "Remove", title: "Remove Alerts?", leave: "Cancel" },
    ]) {
      test(`closing ${item} from the menu returns the focus to it`, async ({
        page,
      }) => {
        await open(page, "c-allowed");
        const menu = page.getByRole("button", { name: "More for Alerts" });
        await pressByKeyboard(page, menu);
        await pressByKeyboard(
          page,
          page.getByRole("menuitem", { name: item, exact: true }),
        );
        const dialog = page.getByRole("dialog", { name: title });
        await pressByKeyboard(
          page,
          dialog.getByRole("button", { name: leave }),
        );

        await expect(dialog).toBeHidden();
        await expect(menu).toBeFocused();
      });
    }

    test("closing the Key window returns the focus to the Key button", async ({
      page,
    }) => {
      await open(page, "s-nokey");
      const key = page.getByRole("button", { name: "Key", exact: true });
      await pressByKeyboard(page, key);
      const dialog = page.getByRole("dialog", { name: "Key for Alerts" });
      await expect(dialog).toBeVisible();
      await page.keyboard.press("Escape");

      await expect(dialog).toBeHidden();
      await expect(key).toBeFocused();
    });

    test("the focus is on the card after Remove", async ({ page }) => {
      await open(page, "c-allowed");
      await pressByKeyboard(
        page,
        page.getByRole("button", { name: "More for Alerts" }),
      );
      await pressByKeyboard(
        page,
        page.getByRole("menuitem", { name: "Remove" }),
      );
      await pressByKeyboard(
        page,
        page
          .getByRole("dialog", { name: "Remove Alerts?" })
          .getByRole("button", { name: "Remove" }),
      );

      await expect(
        page.getByRole("region", { name: "Webhook removed: Alerts" }),
      ).toBeFocused();
    });

    test("a card with unbroken words stays in its column", async ({ page }) => {
      await open(page, "wide-card");
      const column = page.getByTestId("webhook-scene");
      await expect(column.getByText("i".repeat(200))).toBeVisible();
      await expect(
        column.getByRole("button", { name: "Copy address" }),
      ).toBeVisible();
      await nextFrames(page, 2);

      expect(await pastEdge(column, "")).toBeLessThanOrEqual(0.5);
    });

    for (const position of form.touch ? ["touch"] : ["above", "beside"]) {
      test(`a request with unbroken words stays in its column (${position})`, async ({
        page,
      }) => {
        await open(
          page,
          position === "beside"
            ? "wide-request&messageButtons=beside"
            : "wide-request",
        );
        await openRequest(page, /^n{50}/);
        const column = page.getByTestId("webhook-scene");
        await column.getByRole("button", { name: "Show all" }).click();
        await expect(column.locator("pre")).toBeVisible();
        await nextFrames(page, 2);

        // The preview deliberately truncates its writer. Measure the request
        // itself, including the raw text revealed by Show all.
        const request = column.locator("[data-user-message-display]");
        await request.hover();
        const actions = request.locator("[data-courier-line]");
        const scroller = column.getByTestId("chat-messages-scroll");
        if (form.touch) {
          await expect(actions).toHaveCount(0);
        } else {
          await expect(actions).toBeVisible();
          await expectActionsShown(actions);
          const [requestBox, actionsBox, listBox] = await Promise.all([
            boxOf(request),
            boxOf(actions),
            boxOf(scroller),
          ]);
          if (position === "beside") {
            expect(actionsBox.x).toBeGreaterThanOrEqual(
              requestBox.x + requestBox.width - 0.5,
            );
          } else {
            expect(actionsBox.x).toBeGreaterThanOrEqual(requestBox.x - 0.5);
            expect(actionsBox.x + actionsBox.width).toBeLessThanOrEqual(
              requestBox.x + requestBox.width + 0.5,
            );
          }
          expect(actionsBox.x + actionsBox.width).toBeLessThanOrEqual(
            listBox.x + listBox.width + 0.5,
          );
        }
        expect(await rightEdge(request)).toBeLessThanOrEqual(
          await rightEdge(column),
        );
        expect(
          await pastEdge(
            request,
            position === "beside" ? "[data-courier-capsule-rail]" : "",
          ),
        ).toBeLessThanOrEqual(0.5);
        expect(
          await scroller.evaluate(
            (element) => element.scrollWidth - element.clientWidth,
          ),
        ).toBe(0);
      });
    }

    test("the line and its cards line up with the message column beside the faces", async ({
      page,
    }) => {
      await open(page, "group-request");
      const face = page.getByTestId("person-avatar");
      const bot = page
        .locator("[data-assistant-turn]")
        .filter({ hasText: "Checkout is failing" });
      const header = page.getByTestId("outside-fold");
      const cards = page.getByTestId("outside-activity-cards");
      await header.getByRole("button", { name: "Alerts" }).click();
      await expect(cards.getByText(/Checkout errors above 5%/)).toBeVisible();
      await expect(face).toBeVisible();
      await expect(bot).toBeVisible();
      await nextFrames(page, 2);
      const { x } = await boxOf(face);
      expect((await boxOf(header)).x).toBeCloseTo(x, 0);
      expect((await boxOf(cards)).x).toBeCloseTo(x, 0);
      expect(await rightEdge(cards)).toBeCloseTo(await rightEdge(bot), 0);
      // The phone reserves the end of the line for the scroll button.
      if (!form.touch)
        expect(await rightEdge(header)).toBeCloseTo(await rightEdge(bot), 0);
    });

    test("a long field name leaves the value its share of the row", async ({
      page,
    }) => {
      await open(page, "long-field&history");
      const alerts = line(page, "Alerts");
      await alerts.click();
      const cards = page.getByTestId("outside-activity-cards");
      await cards.getByRole("button", { name: "Show all 4" }).click();
      const activity = page.getByRole("region", { name: "Webhook activity" });
      await expect(activity).toBeVisible();
      if (form.touch) await expect(alerts).toBeHidden();
      else
        expect((await boxOf(activity)).x).toBeGreaterThanOrEqual(
          await rightEdge(cards),
        );
      await activity
        .getByRole("button", { name: /Nightly latency check/ })
        .click();
      const fields = activity.locator("dl");
      await expect(fields.getByText("eu-west")).toBeVisible();
      await nextFrames(page, 2);

      const share = await fields.evaluate((list) => {
        const name = list.querySelector("dt");
        if (name === null) throw new Error("the request drew no field");
        return (
          name.getBoundingClientRect().width /
          list.getBoundingClientRect().width
        );
      });
      expect(share).toBeLessThanOrEqual(0.41);
    });
  });
}

test("webhooks stays intact and the actions stack inside a 100px card", async ({
  page,
}) => {
  await page.setViewportSize({ width: 800, height: 860 });
  await open(page, "c-ask");
  const card = page.getByTestId("webhook-card");
  const grant = card.getByRole("button", { name: WEBHOOK_STANDING_LABEL });
  await expect(grant).toBeVisible();
  // The side panels leave a 158px chat and about 100px for the card.
  await card.evaluate((element) => {
    element.style.width = "100px";
  });
  await nextFrames(page, 2);
  const buttons = [
    card.getByRole("button", { name: "Not now", exact: true }),
    grant,
    card.getByRole("button", { name: "Allow", exact: true }),
  ];
  const contentWidth = await card.evaluate((element) => {
    const style = getComputedStyle(element);
    return (
      element.clientWidth -
      Number.parseFloat(style.paddingLeft) -
      Number.parseFloat(style.paddingRight)
    );
  });
  const boxes = await Promise.all(buttons.map((button) => boxOf(button)));
  for (const [index, box] of boxes.entries()) {
    expect(box.width).toBeCloseTo(contentWidth, 0);
    expect(box.x).toBeCloseTo(boxes[0].x, 0);
    if (index > 0)
      expect(box.y).toBeGreaterThanOrEqual(
        boxes[index - 1].y + boxes[index - 1].height,
      );
  }

  const lines = await grant.evaluate((button) => {
    const walker = document.createTreeWalker(button, NodeFilter.SHOW_TEXT);
    for (
      let node = walker.nextNode();
      node !== null;
      node = walker.nextNode()
    ) {
      const word = "webhooks";
      const start = (node.textContent ?? "").indexOf(word);
      if (start < 0) continue;
      const range = document.createRange();
      range.setStart(node, start);
      range.setEnd(node, start + word.length);
      return range.getClientRects().length;
    }
    return 0;
  });
  expect(lines).toBe(1);
  expect(
    await grant.evaluate((button) => button.scrollWidth - button.clientWidth),
  ).toBe(0);
});

/** The words find is lighting now, or null where none are painted. */
function litWords(page: Page): Promise<string | null> {
  return page.evaluate(() => {
    const active = [...CSS.highlights].find(([name]) =>
      name.startsWith("traycer-find-active"),
    )?.[1];
    const range = active === undefined ? undefined : [...active][0];
    if (!(range instanceof Range)) return null;
    // A range inside a hidden part of the drawing has no box to paint in.
    return range.getBoundingClientRect().width === 0 ? null : range.toString();
  });
}

async function findInTile(page: Page, query: string): Promise<void> {
  await page.evaluate(() => {
    window.__openFind();
  });
  const input = page.locator('input[aria-label="Find in tile"]');
  await expect(input).toBeVisible();
  await input.fill(query);
  // The count label is the search's own answer: the query is debounced.
  await expect(page.getByText(/^\d+ of \d+$/)).toBeVisible();
}

test.describe("a webhook in the chat's own message list", () => {
  test.use({ viewport: { width: 900, height: 700 }, colorScheme: "dark" });

  test("find lights the words Show all leaves in place", async ({ page }) => {
    await open(page, "long-text");
    const column = page.getByTestId("webhook-scene");
    const backups = line(page, "Backups");
    await expect(backups).toHaveAttribute("aria-expanded", "false");
    await expect(column.getByText(/disk 0: 2 warnings/)).toHaveCount(0);
    await findInTile(page, "disk 3: 2 warnings");
    await expect(backups).toHaveAttribute("aria-expanded", "true");
    await expect(
      column
        .getByTestId("outside-activity-cards")
        .getByRole("button", { expanded: true }),
    ).toBeVisible();
    await expect(column.getByText(/disk 0: 2 warnings/)).toBeVisible();
    // The words are lit a while after the count shows.
    await expect.poll(() => litWords(page)).toBe("disk 3: 2 warnings");

    await column.getByRole("button", { name: "Show all" }).click();
    await expect(column.locator("pre")).toBeVisible();
    await nextFrames(page, 2);

    expect(await litWords(page)).toBe("disk 3: 2 warnings");
  });

  test("the Remove window stays while requests push its card off the list", async ({
    page,
  }) => {
    await open(page, "c-remove-out");
    const line = page.getByText("I’ll look into each alert as it arrives.");
    await expect(line).toBeVisible();
    await page.getByRole("button", { name: "More for Alerts" }).click();
    await page.getByRole("menuitem", { name: "Remove" }).click();
    const removing = page.getByRole("dialog", { name: "Remove Alerts?" });
    await expect(removing).toBeVisible();

    await page.evaluate(() => {
      window.__receive(25);
    });
    // The list scrolled down and dropped the assistant row right beside the card.
    await expect(
      page.locator("[data-message-id]", { hasText: "Alert 25 investigated." }),
    ).toHaveCount(1);
    await expect(
      page.locator("[data-message-id]", {
        hasText: "I’ll look into each alert as it arrives.",
      }),
    ).toHaveCount(0);

    await expect(
      removing.getByRole("button", { name: "Remove" }),
    ).toBeVisible();
  });
});

for (const width of [390, 1152]) {
  for (const right of ["may", "may_not"] as const) {
    test(`at ${String(width)} px the answers keep their places once the person ${right === "may" ? "may" : "may not"} add`, async ({
      page,
    }) => {
      await page.setViewportSize({ width, height: 844 });
      await open(page, `c-ask&held=mentions.list&right=${right}`);
      await expectAnswersHoldPlaces({
        page,
        card: page.getByRole("region", { name: /Alerts/ }),
        op: "mentions.list",
        adding: ["Allow", WEBHOOK_STANDING_LABEL],
        mayAdd: right === "may",
      });
    });
  }
}
