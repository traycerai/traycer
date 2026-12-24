import { expect, test, type Page, type TestInfo } from "@playwright/test";

import { fixture } from "./support/fixtures.ts";

// An old migrated bot chat, drawn as the real chat tile
// (`src/__tests__/browser/courier-old-chat-eye.tsx`). `?history=` is what the
// chat's host states about its old conversation. While nothing has been sent
// since the update the bots view draws the same classic rows as the Detailed
// view, so the chat offers no switch; her first message folds it and the eye
// comes. Each step keeps a full screenshot in the test's output.

test.use({
  colorScheme: "light",
  deviceScaleFactor: 1,
  viewport: { width: 1280, height: 800 },
});

const OLD_ROW = "Thanks. Summarise what we did.";
const NEW_ROW = "Now add a tag to it";
const CHAT_ID = "chat-old-chat-eye";

async function openOldChat(
  page: Page,
  history: "new" | "unfolded" | "folded" | "none",
  waitFor: string | null,
  extra: string,
): Promise<void> {
  await page.goto(
    `${fixture("courier-old-chat-eye")}?history=${history}${extra}`,
  );
  await expect(page.getByTestId("chat-tile")).toBeVisible();
  await page.waitForFunction(() => window.__eyeProbe?.ready === true);
  if (waitFor !== null) {
    await expect(page.getByText(waitFor, { exact: true })).toBeVisible();
  }
}

async function shot(
  page: Page,
  testInfo: TestInfo,
  name: string,
): Promise<void> {
  await page.screenshot({
    path: testInfo.outputPath(`${name}.png`),
    fullPage: true,
  });
}

/**
 * The row is painted where the person can see it: inside the window and not
 * faded out. `toBeVisible` alone also passes for text that is transparent or
 * scrolled out of the window.
 */
async function expectDrawn(page: Page, text: string): Promise<void> {
  const row = page.getByText(text, { exact: true });
  await expect(row).toBeVisible();
  await expect
    .poll(
      () =>
        row.evaluate((element) => {
          const box = element.getBoundingClientRect();
          let opacity = 1;
          for (
            let node: Element | null = element;
            node !== null;
            node = node.parentElement
          ) {
            opacity *= Number.parseFloat(getComputedStyle(node).opacity);
          }
          return (
            box.height > 0 &&
            box.bottom > 0 &&
            box.top < window.innerHeight &&
            opacity > 0.99
          );
        }),
      { timeout: 5_000 },
    )
    .toBe(true);
}

function eye(page: Page) {
  return page.getByTestId("courier-detailed-view-toggle");
}

/** The pane's top padding in px: the eye keeps no room at the top, so 0. */
function paneTopPadding(page: Page): Promise<number> {
  return page
    .locator("[data-chat-pane]")
    .first()
    .evaluate((pane) => Number.parseFloat(getComputedStyle(pane).paddingTop));
}

test("unfolded opens as the conversation with every old row drawn: no eye, and the pane keeps no top inset for it", async ({
  page,
}, testInfo) => {
  await openOldChat(page, "unfolded", OLD_ROW, "");

  await expect(eye(page)).toHaveCount(0);
  await expectDrawn(page, OLD_ROW);
  await expect.poll(() => paneTopPadding(page)).toBe(0);
  await shot(page, testInfo, "unfolded-default");
});

test("unfolded, then her first message folds it: the eye comes and switches the view both ways", async ({
  page,
}, testInfo) => {
  await openOldChat(page, "unfolded", OLD_ROW, "");
  await expect(eye(page)).toHaveCount(0);

  await page.evaluate(() =>
    window.__eyeProbe?.hostRecordsSend("Now add a tag to it"),
  );
  await expect(page.getByText(NEW_ROW, { exact: true })).toBeVisible();
  await expect(eye(page)).toHaveAttribute("aria-label", "Detailed view");
  await expect.poll(() => paneTopPadding(page)).toBe(0);
  await shot(page, testInfo, "after-send-eye");

  await eye(page).click();
  await expect(eye(page)).toHaveAttribute("aria-label", "Leave detailed view");
  await expectDrawn(page, OLD_ROW);
  await shot(page, testInfo, "after-send-detailed");

  await eye(page).click();
  await expect(eye(page)).toHaveAttribute("aria-label", "Detailed view");
  await expect(page.getByText(NEW_ROW, { exact: true })).toBeVisible();
  await expect
    .poll(() =>
      page.evaluate(() => {
        const container = document.querySelector<HTMLElement>(
          '[data-testid="chat-transcript-container"]',
        );
        if (container === null) return -1;
        return container
          .getAnimations()
          .filter((animation) => animation.playState === "running").length;
      }),
    )
    .toBe(0);
  await shot(page, testInfo, "after-send-back-in-bots-view");
});

test("unfolded kept in Detailed view by the person: the pill is there, and leaving it drops the eye", async ({
  page,
}, testInfo) => {
  await openOldChat(page, "unfolded", OLD_ROW, "");
  await page.evaluate(() => window.__eyeProbe?.chooseView(true));

  await expect(eye(page)).toHaveAttribute("aria-label", "Leave detailed view");
  await expectDrawn(page, OLD_ROW);
  await shot(page, testInfo, "stored-detailed-pill");

  await eye(page).click();

  await expect(eye(page)).toHaveCount(0);
  await expectDrawn(page, OLD_ROW);
  await expect.poll(() => paneTopPadding(page)).toBe(0);
  await shot(page, testInfo, "stored-detailed-left");
});

test("folded: opens as the folded conversation with the eye, and the eye shows the Detailed view", async ({
  page,
}, testInfo) => {
  await openOldChat(page, "folded", NEW_ROW, "");

  await expect(eye(page)).toHaveAttribute("aria-label", "Detailed view");
  await expect(page.getByText("Noted: Now add a tag to it")).toBeVisible();
  await shot(page, testInfo, "folded-default");
  await eye(page).click();
  await expect(eye(page)).toHaveAttribute("aria-label", "Leave detailed view");
  await expectDrawn(page, OLD_ROW);
});

test("folded, in the tile the phone's header is for: the eye floats over the conversation and there is no top inset", async ({
  page,
}, testInfo) => {
  await openOldChat(page, "folded", NEW_ROW, "&header=bot");

  await expect(eye(page)).toHaveCount(1);
  await expect.poll(() => paneTopPadding(page)).toBe(0);
  await shot(page, testInfo, "folded-under-header");
});

test.describe("the phone drawer's Detailed view row, read from the tile's own session", () => {
  const MENU = "&empty&menu";
  const item = (page: Page, name: string) =>
    page.getByRole("menuitem", { name });

  /** What this device's storage holds: the chat's own choice and the new-bots default. */
  async function stored(page: Page): Promise<{
    readonly chat: "detailed" | "conversation" | null;
    readonly newBotsDetailed: boolean | null;
  }> {
    const raw = await page.evaluate(() => {
      const read = (leaf: string): string | null => {
        const key = Object.keys(localStorage).find((name) =>
          name.endsWith(leaf),
        );
        return key === undefined ? null : localStorage.getItem(key);
      };
      return {
        record: read("courier-detailed-view"),
        defaults: read("courier-new-bots-view"),
      };
    });
    const state = (json: string | null): unknown => {
      if (json === null) return null;
      const parsed: unknown = JSON.parse(json);
      return typeof parsed === "object" && parsed !== null
        ? Reflect.get(parsed, "state")
        : null;
    };
    const chatIn = (record: unknown, field: string): boolean => {
      if (typeof record !== "object" || record === null) return false;
      const ids: unknown = Reflect.get(record, field);
      return (
        typeof ids === "object" && ids !== null && Object.hasOwn(ids, CHAT_ID)
      );
    };
    const record = state(raw.record);
    const defaults = state(raw.defaults);
    let chat: "detailed" | "conversation" | null = null;
    if (chatIn(record, "detailedChatIds")) chat = "detailed";
    if (chatIn(record, "conversationChatIds")) chat = "conversation";
    const detailed: unknown =
      typeof defaults === "object" && defaults !== null
        ? Reflect.get(defaults, "detailed")
        : null;
    return {
      chat,
      newBotsDetailed: typeof detailed === "boolean" ? detailed : null,
    };
  }

  /** Chooses the row from the keyboard, as a person without a pointer does. */
  async function chooseByKeyboard(page: Page, name: string): Promise<void> {
    await item(page, name).focus();
    await page.keyboard.press("Enter");
  }

  test("a new bot with nothing in it offers the Detailed view row: choosing it sets the chat and the default, and once it has a message the row switches only the chat", async ({
    page,
  }, testInfo) => {
    await openOldChat(page, "new", null, MENU);
    await expect(page.getByTestId("chat-tile")).toBeVisible();
    await expect(item(page, "Detailed view")).toBeVisible();
    await expect
      .poll(() => stored(page))
      .toEqual({
        chat: null,
        newBotsDetailed: null,
      });
    await shot(page, testInfo, "menu-empty-bot");

    await chooseByKeyboard(page, "Detailed view");

    await expect(item(page, "Leave detailed view")).toBeVisible();
    await expect
      .poll(() => stored(page))
      .toEqual({
        chat: "detailed",
        newBotsDetailed: true,
      });

    await page.evaluate(() =>
      window.__eyeProbe?.hostRecordsSend("Now add a tag to it"),
    );
    await expect(page.getByText(NEW_ROW, { exact: true })).toBeVisible();
    await chooseByKeyboard(page, "Leave detailed view");

    await expect(item(page, "Detailed view")).toBeVisible();
    await expect
      .poll(() => stored(page))
      .toEqual({
        chat: "conversation",
        newBotsDetailed: true,
      });
  });

  test("a new bot kept in Detailed view still offers the way out", async ({
    page,
  }) => {
    await openOldChat(page, "new", null, MENU);
    await page.evaluate(() => window.__eyeProbe?.chooseView(true));

    await expect(item(page, "Leave detailed view")).toBeVisible();
    await expect(eye(page)).toHaveAttribute(
      "aria-label",
      "Leave detailed view",
    );
  });
});

test("Show reply opens the hidden reply, wherever Detailed view was last left", async ({
  page,
}) => {
  await page.setViewportSize({ width: 770, height: 310 });
  await openOldChat(page, "new", null, "&unsent=1&w=480");
  const note = page.getByTestId("courier-unsent-reply-note");
  const lastLine = page.getByText("Line 40 of the report.");
  const chooseView = (detailed: boolean) =>
    page.evaluate((to) => window.__eyeProbe?.chooseView(to), detailed);

  // Detailed view, left at its top.
  await chooseView(true);
  await expect(lastLine).toBeInViewport();
  await page.mouse.move(300, 60);
  await page.mouse.wheel(0, -5000);
  await expect(page.getByText(/^Point 1 to check/)).toBeInViewport();
  await expect(lastLine).not.toBeInViewport();
  await chooseView(false);

  await note.getByRole("button", { name: "Show reply" }).focus();
  await page.keyboard.press("Enter");

  await expect(note).toHaveCount(0);
  // The reply is read from its top, not from where the chat ends.
  await expect(
    page.getByText("Line 1 of the report.", { exact: true }),
  ).toBeInViewport();
  await expect(lastLine).not.toBeInViewport();
});

test("Show reply finds a short reply above a pane of tool activity, and the eye keeps the place", async ({
  page,
}) => {
  await page.setViewportSize({ width: 770, height: 310 });
  await openOldChat(page, "new", null, "&unsent=tools&w=480");
  const reply = page.getByText("The answer is 42.", { exact: true });

  await page.getByRole("button", { name: "Show reply" }).click();
  await expect(reply).toBeInViewport();

  await eye(page).click();
  await expect(eye(page)).toHaveAttribute("aria-label", "Detailed view");
  await eye(page).click();
  await expect(eye(page)).toHaveAttribute("aria-label", "Leave detailed view");

  await expect(reply).toBeInViewport();
});
