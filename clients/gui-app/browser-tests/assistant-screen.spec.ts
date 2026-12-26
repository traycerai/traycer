import { expect, test, type Locator, type Page } from "@playwright/test";
import { centreOf, fixture } from "./support/fixtures.ts";

declare global {
  interface Window {
    __assistantScreenProbe?: {
      readonly sent: () => ReadonlyArray<{
        readonly chatId: string;
        readonly kind: string;
      }>;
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

/** Whether what is painted on top at points all over `target` is part of it. */
function onTopAllOver(target: Locator): Promise<boolean> {
  return target.evaluate((node) => {
    const box = node.getBoundingClientRect();
    return [0.1, 0.5, 0.9].every((x) =>
      [0.1, 0.5, 0.9].every((y) =>
        node.contains(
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
  await expect.poll(() => onTopAllOver(screen.modal)).toBe(true);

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
    await expect.poll(() => onTopAllOver(screen.modal)).toBe(true);
    await screen.modal.getByRole("button", { name: "Close" }).click();
    await expect(screen.modal).toBeHidden();
    await expect(screen.chat).toBeVisible();
  });
});

/** Whether the live page, or a layer of it, is painted all over its own box. */
function pageOnTop(page: Page): Promise<boolean> {
  return page.locator("webview").evaluate((view) => {
    const box = view.getBoundingClientRect();
    return [0.1, 0.5, 0.9].every((x) =>
      [0.1, 0.5, 0.9].every((y) => {
        const hit = document.elementFromPoint(
          box.left + box.width * x,
          box.top + box.height * y,
        );
        return (
          hit !== null &&
          hit.contains(view) &&
          hit.closest('[data-testid="persistent-browser-guest-host"]') !== null
        );
      }),
    );
  });
}

async function boxOf(
  target: Locator,
): Promise<{ x: number; y: number; width: number; height: number }> {
  const box = await target.boundingBox();
  if (box === null) throw new Error("no box");
  return box;
}

/** Opens the loaded tab from the link in the bot's last reply. */
async function openPage(page: Page, profile: string): Promise<Screen> {
  const screen = await openScreen(page, `?browser=${profile}`);
  await screen.chat.getByRole("button", { name: "rollout guide" }).click();
  await expect(screen.modal).toBeVisible();
  await expect.poll(() => pageOnTop(page)).toBe(true);
  return screen;
}

test("a link's page shows in the modal, and input to it stays there", async ({
  page,
}) => {
  const screen = await openPage(page, "primary");
  const view = page.locator("webview");
  const frame = await boxOf(screen.modal.locator("[data-group-id]"));
  const box = await boxOf(view);
  expect(box.x).toBeGreaterThanOrEqual(frame.x);
  expect(box.y).toBeGreaterThanOrEqual(frame.y);
  expect(box.x + box.width).toBeLessThanOrEqual(frame.x + frame.width);
  expect(box.y + box.height).toBeLessThanOrEqual(frame.y + frame.height);

  const before = await scrollTop(screen);
  const heard = await screen.chat.evaluateHandle((node) => {
    const events: string[] = [];
    for (const type of ["pointerdown", "click", "focusin", "keydown", "wheel"])
      node.addEventListener(type, () => events.push(type), true);
    return events;
  });
  // Chrome gives the empty element no focus of its own, as Electron does.
  await view.evaluate((node) => {
    node.tabIndex = 0;
  });
  const { x, y } = await centreOf(view);
  await page.mouse.click(x, y);
  await page.keyboard.type("status");
  await page.mouse.wheel(0, -600);
  // The wheel is delivered by the next frame.
  await page.evaluate(
    () => new Promise((resolve) => requestAnimationFrame(resolve)),
  );
  await expect(screen.modal).toBeVisible();
  await expect(view).toBeFocused();
  expect(await heard.jsonValue()).toEqual([]);
  expect(await scrollTop(screen)).toBe(before);

  const close = screen.modal.getByRole("button", { name: "Close" });
  await screen.modal.getByRole("textbox", { name: "Browser address" }).click();
  await expect(async () => {
    await page.keyboard.press("Shift+Tab");
    await expect(close).toBeFocused({ timeout: 100 });
  }).toPass({ timeout: 5_000 });
  await page.keyboard.press("Enter");
  await expect(screen.modal).toBeHidden();
});

test("the browser bar's popover draws over the page, and a press in the page closes only it", async ({
  page,
}) => {
  const screen = await openPage(page, "isolated");
  await screen.modal.getByRole("button", { name: /^Saved logins/ }).click();
  const popover = page.locator('[data-slot="popover-content"]');
  await expect(popover).toBeVisible();
  const view = await boxOf(page.locator("webview"));
  await expect
    .poll(async () => {
      const box = await boxOf(popover);
      return popover.evaluate(
        (node, points) =>
          points.every(({ x, y }) =>
            node.contains(document.elementFromPoint(x, y)),
          ),
        [0.5, 0.85].map((at) => ({
          x: box.x + box.width / 2,
          y: box.y + box.height * at,
        })),
      );
    })
    .toBe(true);
  const over = await boxOf(popover);
  expect(over.y + over.height * 0.5).toBeGreaterThan(view.y);

  await page.mouse.click(view.x + view.width / 2, view.y + view.height - 20);
  await expect(popover).toBeHidden();
  await expect(screen.modal).toBeVisible();
});

test("a link to a page that cannot open says so and shows no modal", async ({
  page,
}) => {
  const screen = await openScreen(page, "?browser=primary");
  await screen.chat.getByRole("button", { name: "old guide" }).click();
  await expect(page.getByText("This page can't be opened.")).toBeVisible();
  await expect(page.getByRole("dialog")).toHaveCount(0);
});

test("a worker's browser row shows the page, and Back takes it off screen", async ({
  page,
}) => {
  const screen = await openScreen(page, "?browser=primary");
  await page.getByTestId("courier-workers-chip").click();
  await screen.chat.getByRole("button", { name: "Release checks" }).click();
  const reply = screen.modal.getByText(/The queue is drained/);
  await screen.modal.getByRole("button", { name: "Open browser" }).click();
  await expect.poll(() => pageOnTop(page)).toBe(true);
  await expect(reply).toBeHidden();

  await screen.modal.getByRole("button", { name: "Back" }).click();
  await expect(reply).toBeVisible();
  await expect
    .poll(async () => {
      const box = await boxOf(page.locator("webview"));
      return box.x + box.width;
    })
    .toBeLessThanOrEqual(0);
});

test("in an ordinary task a dialog draws over the page in its pane", async ({
  page,
}) => {
  await openScreen(page, "?browser=primary&task=ordinary");
  await expect.poll(() => pageOnTop(page)).toBe(true);
  const actions = page.getByRole("button", {
    name: "Artifact actions for Release plan",
  });
  await actions.click();
  await page.getByRole("menuitem", { name: "Delete" }).click();
  const dialog = page.getByRole("alertdialog").or(page.getByRole("dialog"));
  await expect.poll(() => onTopAllOver(dialog)).toBe(true);
  const over = await boxOf(dialog);
  const view = await boxOf(page.locator("webview"));
  expect(over.x + over.width).toBeGreaterThan(view.x);
  expect(over.x).toBeLessThan(view.x + view.width);
  expect(over.y + over.height).toBeGreaterThan(view.y);
  expect(over.y).toBeLessThan(view.y + view.height);
});
