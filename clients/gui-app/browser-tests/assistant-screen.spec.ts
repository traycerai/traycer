import { expect, test, type Locator, type Page } from "@playwright/test";
import {
  expectEndReachesDriver,
  expectPressable,
  startCall,
} from "./support/call.ts";
import { boxOf, centreOf, fixture } from "./support/fixtures.ts";

declare global {
  interface Window {
    __assistantScreenProbe?: {
      readonly sent: () => ReadonlyArray<{
        readonly chatId: string;
        readonly kind: string;
      }>;
      readonly botChat: {
        readonly epicId: string;
        readonly chatId: string;
        readonly hostId: string;
      };
    };
  }
}

test.use({ viewport: { width: 1440, height: 900 } });

interface Screen {
  /** The bot's chat, in the plane that hosts chats outside their pane. */
  readonly chat: Locator;
  readonly scroller: Locator;
  readonly modal: Locator;
}

async function openScreen(page: Page, query: string): Promise<Screen> {
  await page.goto(`${fixture("assistant-screen")}${query}`);
  const chat = page.getByTestId(
    "stable-tile-surface-record-tracy-bot-instance",
  );
  await expect(chat.getByText("How is release item 16 going?")).toBeAttached();
  return {
    chat,
    scroller: chat.getByTestId("chat-messages-scroll"),
    modal: page.getByTestId("tile-modal"),
  };
}

/** The plan's link, scrolled to the middle of the chat. */
async function planLinkMidChat(screen: Screen): Promise<Locator> {
  const link = screen.chat.getByRole("button", { name: /release plan/ });
  // The transcript draws only rows near the view, and opens at its end.
  await expect(async () => {
    await screen.scroller.evaluate((node) => {
      node.scrollBy(0, -200);
    });
    await expect(link).toBeInViewport({ timeout: 100 });
  }).toPass();
  await link.evaluate((node) => {
    node.scrollIntoView({ block: "center" });
  });
  return link;
}

function scrollTop(screen: Screen): Promise<number> {
  return screen.scroller.evaluate((node) => node.scrollTop);
}

/** Whether what is painted on top at points all over the modal is the modal. */
function modalOnTop(screen: Screen): Promise<boolean> {
  return screen.modal.evaluate((modal) => {
    const box = modal.getBoundingClientRect();
    return [0.1, 0.5, 0.9].every((x) =>
      [0.1, 0.5, 0.9].every((y) =>
        modal.contains(
          document.elementFromPoint(
            box.left + box.width * x,
            box.top + box.height * y,
          ),
        ),
      ),
    );
  });
}

async function topOf(target: Locator): Promise<number> {
  const box = await target.boundingBox();
  if (box === null) throw new Error("no box");
  return box.y;
}

test("an artifact opens over the hosted chat, which keeps its place and draft", async ({
  page,
}) => {
  const screen = await openScreen(page, "");
  const composer = screen.chat.locator('[contenteditable="true"]');
  await composer.click();
  await page.keyboard.type("Hold the rollout");
  const link = await planLinkMidChat(screen);
  expect(await scrollTop(screen)).toBeGreaterThan(0);
  // The reader's place is where the link is on screen: the list goes on
  // measuring its rows after a scroll, which changes the offset under it.
  const before = await topOf(link);
  // The bare address opens nothing over the chat.
  await expect(page.getByRole("dialog")).toHaveCount(0);

  await link.click();
  await expect(
    screen.modal.getByText("Release plan for Tuesday"),
  ).toBeVisible();
  await expect.poll(() => modalOnTop(screen)).toBe(true);

  await screen.modal.getByRole("button", { name: "Close" }).click();
  await expect(screen.modal).toBeHidden();
  await expect(composer).toHaveText("Hold the rollout");
  await expect
    .poll(async () => Math.abs((await topOf(link)) - before))
    .toBeLessThanOrEqual(1);
});

/** Opens the plan from its link, and waits for the tile to draw its body. */
async function openPlan(screen: Screen): Promise<void> {
  const link = await planLinkMidChat(screen);
  await link.click();
  await expect(
    screen.modal.getByText("Release plan for Tuesday"),
  ).toBeVisible();
}

/** A call placed from the bot's chat is running, and the plan covers that chat. */
async function openPlanOnCall(page: Page, query: string): Promise<Screen> {
  const screen = await openScreen(page, query);
  const botChat = await page.evaluate(
    () => window.__assistantScreenProbe?.botChat,
  );
  if (botChat === undefined) throw new Error("no bot chat");
  await startCall(page, "Tracy", botChat);
  await expect(screen.chat.getByTestId("composer-call-bar")).toBeVisible();
  await openPlan(screen);
  return screen;
}

/** The modal's title row holds the call, whole and pressable, beside its title. */
async function expectCallInModal(page: Page, screen: Screen): Promise<void> {
  await expect(page.getByTestId("header-call-control")).toHaveCount(1);
  for (const target of [
    screen.modal.getByTestId("header-call-control"),
    screen.modal.getByTestId("header-call-mute"),
    screen.modal.getByTestId("header-call-end"),
    screen.modal.getByRole("button", { name: "Close" }),
  ]) {
    await expectPressable(page, target);
  }
  const title = screen.modal.getByRole("heading", {
    name: "Release plan",
    exact: true,
  });
  expect((await boxOf(title)).width).toBeGreaterThan(0);
  await expectEndReachesDriver(page);
}

test("the modal over the chat a call was placed from holds the call's control", async ({
  page,
}) => {
  const screen = await openPlanOnCall(page, "");
  await expectCallInModal(page, screen);
});

test("Return in the modal closes it onto the chat's call bar", async ({
  page,
}) => {
  const screen = await openPlanOnCall(page, "");
  await screen.modal.getByTestId("header-call-return").click();
  await expect(screen.modal).toBeHidden();
  await expect(screen.chat.getByTestId("composer-call-bar")).toBeInViewport();
});

test("a call that ends under the modal is said over it, and a press returns", async ({
  page,
}) => {
  const screen = await openPlanOnCall(page, "");
  await page.evaluate(`(async () => {
    const { useVoiceSessionStore } = await import("/src/stores/voice/voice-session-store.ts");
    useVoiceSessionStore.getState().sessionEnded("connection");
  })()`);
  const notice = page.getByRole("button", {
    name: "Call ended: connection lost. Return to the conversation.",
  });
  await expect(notice).toBeVisible();
  await expect(screen.modal).toBeVisible();
  await notice.click();
  await expect(screen.modal).toBeHidden();
  await expect(notice).toBeHidden();
});

test("the task is the chat alone, without the tiles a saved layout holds", async ({
  page,
}) => {
  const screen = await openScreen(page, "?savedSplit=1");
  await expect(screen.chat).toBeVisible();
  await expect(page.locator("[data-epic-surface]")).toBeVisible();
  await expect(page.getByTestId("epic-sidebar")).toHaveCount(0);
  await expect(page.getByRole("tablist")).toHaveCount(0);
  await expect(page.getByRole("button", { name: /new tab/i })).toHaveCount(0);
  await expect(page.getByTestId("spec-tile")).toHaveCount(0);
  await expect(page.getByText("Release plan for Tuesday")).toHaveCount(0);
});

test("the menu button is over the chat and starts with the bot's entries", async ({
  page,
}) => {
  await openScreen(page, "");
  const button = page.locator(
    '[data-chat-corner] button[aria-haspopup="menu"]',
  );
  await expect(button).toBeVisible();
  await expect
    .poll(() =>
      button.evaluate((node) => {
        const box = node.getBoundingClientRect();
        return node.contains(
          document.elementFromPoint(
            box.left + box.width / 2,
            box.top + box.height / 2,
          ),
        );
      }),
    )
    .toBe(true);
  const { x, y } = await centreOf(button);
  await page.mouse.click(x, y);
  const items = page.getByRole("menuitem");
  await expect(items.nth(0)).toHaveText("Edit bot");
  await expect(items.nth(1)).toHaveText("Skills");
});

test("a worker's chat in the modal takes a message, and its link and Back move within the modal", async ({
  page,
}) => {
  const screen = await openScreen(page, "");
  await page.getByTestId("courier-workers-chip").click();
  await screen.chat.getByRole("button", { name: "Release checks" }).click();
  const reply = screen.modal.getByText(/The queue is drained/);
  await expect(reply).toBeVisible();

  await screen.modal.locator('[contenteditable="true"]').click();
  await page.keyboard.type("Ship it");
  await page.keyboard.press("Enter");
  await expect
    .poll(() =>
      page.evaluate(() => window.__assistantScreenProbe?.sent() ?? []),
    )
    .toContainEqual({ chatId: "release-worker", kind: "send" });

  await screen.modal
    .getByRole("button", { name: /rollback section of the plan/ })
    .click();
  await expect(
    screen.modal.getByText("Release plan for Tuesday"),
  ).toBeVisible();
  await expect(reply).toBeHidden();

  await screen.modal.getByRole("button", { name: "Back" }).click();
  await expect(reply).toBeVisible();

  await screen.modal.getByRole("button", { name: "Close" }).click();
  await expect(screen.modal).toBeHidden();
  await expect(screen.chat).toBeVisible();
});

test("Escape closes the find bar of the modal first, and then the modal", async ({
  page,
}) => {
  const screen = await openScreen(page, "");
  await openPlan(screen);
  await page.keyboard.press("Escape");
  await expect(screen.modal).toBeHidden();

  await openPlan(screen);
  await screen.modal.getByText("Release plan for Tuesday").click();
  const findBar = screen.modal.getByTestId("tile-find-bar");
  await page.keyboard.press("ControlOrMeta+f");
  await expect(findBar).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(findBar).toBeHidden();
  await expect(screen.modal).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(screen.modal).toBeHidden();
});

test("a followed address opens the thing it names, and Close leaves the chat", async ({
  page,
}) => {
  const screen = await openScreen(page, "?follow=plan");
  await expect(
    screen.modal.getByText("Release plan for Tuesday"),
  ).toBeVisible();
  await screen.modal.getByRole("button", { name: "Close" }).click();
  await expect(page.getByRole("dialog")).toHaveCount(0);
  await expect(screen.chat).toBeVisible();
});

test.describe("in a short landscape window with side insets", () => {
  test.use({ viewport: { width: 900, height: 420 } });

  test("the modal stays inside them", async ({ page }) => {
    const screen = await openScreen(page, "");
    // Unequal, as a housing on one side leaves them: a box centred on the
    // whole viewport would reach under the wider one.
    await page.evaluate(() => {
      const root = document.documentElement.style;
      root.setProperty("--safe-area-inset-left", "60px");
      root.setProperty("--safe-area-inset-right", "20px");
    });
    await openPlan(screen);
    await expect
      .poll(async () => {
        const box = await screen.modal.boundingBox();
        return box !== null && box.x >= 60 && box.x + box.width <= 880;
      })
      .toBe(true);
  });
});

test("a changed file opens its diff in the modal", async ({ page }) => {
  const screen = await openScreen(page, "");
  await page.getByRole("button", { name: /^Files changed\./ }).click();
  await screen.chat
    .getByRole("button", { name: "/work/shop/scripts/deploy.sh", exact: true })
    .click();
  await expect(
    screen.modal.getByText("./drain-queue.sh payments"),
  ).toBeVisible();
});

test.describe("on a phone", () => {
  test.use({
    viewport: { width: 390, height: 844 },
    isMobile: true,
    hasTouch: true,
  });

  test("the modal over the chat a call was placed from holds the call's control", async ({
    page,
  }) => {
    const screen = await openPlanOnCall(page, "?phone=1");
    await expectCallInModal(page, screen);
  });

  test("the menu is in the header and an artifact covers the screen", async ({
    page,
  }) => {
    const screen = await openScreen(page, "?phone=1");
    const header = page.getByTestId("app-header");
    await expect(
      header.locator('button[aria-haspopup="menu"]').last(),
    ).toBeVisible();
    await expect(page.getByTestId("mobile-epic-switcher-trigger")).toHaveCount(
      0,
    );
    await openPlan(screen);
    await expect
      .poll(() => screen.modal.boundingBox())
      .toEqual({ x: 0, y: 0, width: 390, height: 844 });
    await expect.poll(() => modalOnTop(screen)).toBe(true);
    await screen.modal.getByRole("button", { name: "Close" }).click();
    await expect(screen.modal).toBeHidden();
    await expect(screen.chat).toBeVisible();
  });
});
