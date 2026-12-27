import { expect, test, type Locator, type Page } from "@playwright/test";
import {
  boxOf,
  centreOf,
  fixture,
  nextFrames,
  settledLayer,
} from "./support/fixtures.ts";

async function hoverNotices(page: Page) {
  await page.evaluate(() => window.dispatchEvent(new Event("task-notices")));
  const cards = page.locator('[data-sonner-toast][data-mounted="true"]');
  await expect(cards).toHaveCount(3);
  await cards.first().hover();
  // Sonner opens on mouse movement, independently of the expand prop.
  await nextFrames(page, 2);
  await settleNotices(cards.first());
  return cards;
}

async function settleNotices(card: Locator) {
  await card.evaluate(async (front) => {
    const list = front.closest("[data-sonner-toaster]");
    await Promise.allSettled(
      (list?.getAnimations({ subtree: true }) ?? []).map(
        (animation) => animation.finished,
      ),
    );
  });
}

/** A card can move out of the way once. It must keep the same node and
 * cannot follow successive frames of the opening animation. */
async function watchFront(front: Locator) {
  return front.evaluateHandle((node) => {
    const positions: string[] = [];
    let frame = 0;
    function sample() {
      const { x, y } = node.getBoundingClientRect();
      const point = [Math.round(x), Math.round(y)].join(",");
      if (positions.at(-1) !== point) positions.push(point);
      frame = requestAnimationFrame(sample);
    }
    sample();
    return () => {
      cancelAnimationFrame(frame);
      return { connected: node.isConnected, positions };
    };
  });
}

for (const viewport of [
  { width: 390, height: 844 },
  { width: 1440, height: 900 },
]) {
  test.describe(`${String(viewport.width)}px`, () => {
    test.use({ viewport });
    const narrow = viewport.width === 390;

    test("task notices leave the message box clear and keyboard dismissal available", async ({
      page,
    }) => {
      await page.goto(
        fixture("chat-send-follow") +
          "?notices&bot=Day%20trip&timestamps=hidden",
      );
      await page.waitForFunction(() => window.__followDriver?.ready);
      await page.evaluate(() => window.__followDriver?.open("idle"));
      const editor = page.locator("[contenteditable=true]").first();
      await editor.fill("Add a coffee stop.");
      const cards = await hoverNotices(page);
      await expect(editor).toBeFocused();
      const box = await boxOf(page.locator("[data-composer-stack]"));
      const front = await boxOf(cards.first());
      expect(front.y + front.height).toBeLessThanOrEqual(box.y);
      if (narrow) {
        expect(front.y).toBeGreaterThanOrEqual(40);
        expect(front.y).toBeLessThan(100);
        const back = await boxOf(cards.nth(1));
        expect(back.y).toBeGreaterThan(front.y);
        expect(back.y).toBeLessThan(front.y + front.height);
      }
      const watching = await watchFront(cards.first());
      const draft = "Add a coffee stop. ".repeat(15);
      await editor.fill(draft);
      await nextFrames(page, 6);
      const grown = await boxOf(page.locator("[data-composer-stack]"));
      expect(grown.height).toBeGreaterThan(box.height);
      const lifted = await boxOf(cards.first());
      expect(lifted.y + lifted.height).toBeLessThanOrEqual(grown.y);
      const movement = await watching.evaluate((finish) => finish());
      expect(movement.connected).toBe(true);
      expect(movement.positions.length).toBeLessThanOrEqual(narrow ? 1 : 2);
      await page.keyboard.press("Alt+t");
      await expect(page.locator("[data-sonner-toaster]")).toBeFocused();
      for (const card of await cards.all()) {
        await page.keyboard.press("Tab");
        await expect(card).toBeFocused();
        await page.keyboard.press("Tab");
        await expect(
          card.getByRole("button", { name: "Close toast" }),
        ).toBeFocused();
        await page.keyboard.press("Tab");
        await expect(
          card.locator("[data-notification-toast-action]"),
        ).toBeFocused();
      }
      await page.keyboard.press("Alt+t");
      await page.keyboard.press("Tab");
      await page.keyboard.press("Tab");
      await page.keyboard.press("Enter");
      await expect(cards).toHaveCount(2);
      await expect(cards.first()).toHaveAttribute("data-front", "true");
      await expect(cards.first()).toContainText("Website / Design");
      await expect(cards.first().locator("[data-content]")).toHaveCSS(
        "opacity",
        "1",
      );
      await expect(editor).toHaveText(draft.trim());
    });

    test("notices leave saved website sessions and its buttons usable", async ({
      page,
    }) => {
      await page.goto(fixture("settings-modal-only") + "?section=browser");
      const manage = page.getByRole("button", { name: "Manage all 3 sites" });
      const cards = await hoverNotices(page);
      const watching = await watchFront(cards.first());
      await manage.click();
      const sheet = page.locator('[data-slot="sheet-content"]');
      const done = sheet.getByRole("button", { name: "Done" });
      await expect(done).toBeVisible();
      await nextFrames(page, 6);
      const movement = await watching.evaluate((finish) => finish());
      expect(movement.connected).toBe(true);
      expect(movement.positions.length).toBeLessThanOrEqual(narrow ? 1 : 2);
      const front = await boxOf(cards.first());
      if (narrow) {
        const search = await boxOf(sheet.getByRole("searchbox"));
        expect(front.y + front.height).toBeLessThanOrEqual(search.y);
      } else {
        expect(front.x + front.width).toBeLessThanOrEqual(
          (await boxOf(sheet)).x,
        );
      }
      await sheet
        .getByRole("button", { name: /Remove all/ })
        .click({ trial: true });
      await done.click();
      await expect(sheet).toBeHidden();
      await expect(manage).toBeFocused();
    });

    test("notices miss the tour's controls and leave the wide building clear", async ({
      page,
    }) => {
      await page.emulateMedia({ reducedMotion: "reduce" });
      await page.goto(fixture("whats-new-tour") + "?over");
      await page.getByRole("button", { name: "Open the tour" }).click();
      const go = page.getByRole("button", { name: "Show me around" });
      await expect(go).toBeVisible();
      const cards = await hoverNotices(page);
      const front = await boxOf(cards.first());
      if (narrow) {
        const leave = await boxOf(page.locator(".whats-new-leave"));
        expect(front.y).toBeGreaterThanOrEqual(leave.y + leave.height);
        expect(front.y + front.height).toBeLessThan(viewport.height / 2);
      } else {
        expect(front.x + front.width).toBeLessThan(viewport.width / 2);
      }
      await go.click();
      await expect(page.locator(".whats-new")).toHaveAttribute(
        "data-step",
        "0",
      );
      await expect(page.getByRole("switch")).toBeVisible();
      await cards.first().hover();
      await nextFrames(page, 3);
      const toggle = await boxOf(page.getByRole("switch"));
      if (narrow)
        expect((await boxOf(cards.first())).y).toBeGreaterThan(
          toggle.y + toggle.height,
        );
      else
        expect((await boxOf(cards.first())).x).toBeGreaterThan(
          viewport.width / 2,
        );
      // On Calls the phone on the ground and the one in the picture
      // both replay the call. Moving above one must not cover the other.
      const next = page.locator(".whats-new-go");
      await next.click();
      await next.click();
      await expect(page.locator(".whats-new")).toHaveAttribute(
        "data-step",
        "1",
      );
      await next.click();
      await cards.first().hover();
      await nextFrames(page, 3);
      const phones = page.locator(
        '.whats-new button[aria-label="Play the call"]',
      );
      await expect(phones).toHaveCount(2);
      for (const phone of await phones.all()) {
        const target = await boxOf(phone);
        for (const card of await cards.all()) {
          const rect = await boxOf(card);
          expect(
            rect.y + rect.height <= target.y ||
              rect.y >= target.y + target.height,
          ).toBe(true);
        }
      }
      await page.keyboard.press("Escape");
      await expect(
        page.getByRole("button", { name: "Open the tour" }),
      ).toBeVisible();
    });
  });
}

test("resizing across the phone layout keeps Undo focused until the keyboard leaves the notices", async ({
  page,
}) => {
  const resize = async (width: number) => {
    await page.setViewportSize({ width, height: 844 });
    await nextFrames(page, 3);
  };
  await resize(900);
  await page.goto(fixture("chat-send-follow") + "?notices");
  await page.waitForFunction(() => window.__followDriver?.ready);
  await page.evaluate(() => window.__followDriver?.open("idle"));
  const editor = page.locator("[contenteditable=true]").first();
  const draft = "Keep this draft.";
  await editor.fill(draft);
  const list = page.locator("[data-sonner-toaster]");
  const cards = list.locator("[data-sonner-toast]");
  const undo = list.getByRole("button", { name: "Undo" });
  for (const [start, end] of [
    [900, 767],
    [390, 900],
  ] as const) {
    await resize(start);
    await editor.focus();
    await page.evaluate(() => {
      document.title = "Chat";
      window.dispatchEvent(new Event("undo-notice"));
    });
    await expect(undo).toBeVisible();
    await page.keyboard.press("Alt+t");
    for (let i = 0; i < 3; i++) await page.keyboard.press("Tab");
    await expect(undo).toBeFocused();
    const original = await undo.evaluateHandle((node) => node);
    await resize(end);
    expect(
      await original.evaluate((node) => node === document.activeElement),
    ).toBe(true);
    if (end === 767) await resize(390);
    for (const card of await cards.all())
      await expect(card).toBeInViewport({ ratio: 1 });
    await page.keyboard.press("Enter");
    await expect(page).toHaveTitle("Task restored");
    await expect(editor).toHaveText(draft);
    await expect(cards).toHaveCount(1);
    await expect(list).toHaveAttribute(
      "data-y-position",
      end === 900 ? "bottom" : "top",
    );
  }
  for (const key of ["Tab", "Escape"]) {
    await editor.focus();
    await page.keyboard.press("Alt+t");
    await page.keyboard.press("Tab");
    await page.keyboard.press("Tab");
    await expect(
      list.getByRole("button", { name: "Close toast" }),
    ).toBeFocused();
    await resize(390);
    await expect(list).toHaveAttribute("data-y-position", "bottom");
    await page.keyboard.press(key);
    await expect(list).toHaveAttribute("data-y-position", "top");
    await resize(900);
  }
  await cards.first().hover();
  await resize(390);
  await expect(list).toHaveAttribute("data-y-position", "top");
});

test("hover after narrowing keeps the front notice under the pointer", async ({
  page,
}) => {
  await page.setViewportSize({ width: 900, height: 844 });
  await page.goto(fixture("chat-send-follow") + "?notices");
  await page.waitForFunction(() => window.__followDriver?.ready);
  await page.evaluate(() => window.__followDriver?.open("idle"));
  await page.evaluate(() => window.dispatchEvent(new Event("task-notices")));
  const cards = page.locator('[data-sonner-toast][data-mounted="true"]');
  await expect(cards).toHaveCount(3);
  await page.setViewportSize({ width: 500, height: 844 });
  const front = page.locator(
    '[data-y-position="top"][data-sonner-toast][data-mounted="true"][data-front="true"]',
  );
  await expect(front).toBeVisible();
  await settleNotices(front);
  const before = await boxOf(front);
  await page.mouse.move(before.x + 20, before.y + 30);
  await nextFrames(page, 2);
  await settleNotices(front);
  expect((await boxOf(front)).y).toBeCloseTo(before.y, 0);
});

test("a sliding notice passes a press through to New bot", async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 590 });
  await page.goto(
    fixture("connector-settings-dialog") +
      "?scene=noBots&environment=Studio&notices",
  );
  await page
    .locator('li[data-connector="sentry"]')
    .getByRole("button", { name: "Add a bot" })
    .click();
  const menu = await settledLayer(
    page,
    page.getByRole("menu", { name: "Add Sentry to a bot" }),
  );
  const item = menu.getByRole("menuitem", { name: "New bot" });
  const { x, y } = await centreOf(item);
  // Freeze the real entrance transition where the action crosses the menu.
  await page.evaluate(
    () =>
      new Promise<void>((resolve) => {
        function pause(event: TransitionEvent) {
          const card = event.target;
          if (
            event.propertyName !== "transform" ||
            !(card instanceof HTMLElement) ||
            !card.matches('[data-sonner-toast][data-front="true"]')
          )
            return;
          const slide = card
            .getAnimations()
            .find(
              (a) =>
                a instanceof CSSTransition &&
                a.transitionProperty === "transform",
            );
          if (!slide?.effect) return;
          document.removeEventListener("transitionrun", pause);
          slide.pause();
          slide.currentTime = Number(slide.effect.getTiming().duration) / 2;
          resolve();
        }
        document.addEventListener("transitionrun", pause);
        window.dispatchEvent(new Event("task-notices"));
      }),
  );
  const front = page.locator('[data-sonner-toast][data-front="true"]');
  const button = await boxOf(front.locator("[data-notification-toast-action]"));
  expect(x).toBeGreaterThan(button.x);
  expect(x).toBeLessThan(button.x + button.width);
  expect(y).toBeGreaterThan(button.y);
  expect(y).toBeLessThan(button.y + button.height);
  await page.mouse.click(x, y);
  await expect(
    page.getByRole("dialog", { name: "New bot: choose a task" }),
  ).toBeVisible();
});

test("stack moves and exits pass through presses while the keyboard can still dismiss a notice", async ({
  page,
}) => {
  await page.setViewportSize({ width: 1280, height: 800 });
  await page.goto(fixture("chat-send-follow") + "?notices");
  await page.waitForFunction(() => window.__followDriver?.ready);
  await page.evaluate(() => window.__followDriver?.open("idle"));
  await page.evaluate(() => window.dispatchEvent(new Event("task-notices")));
  const cards = page.locator('[data-sonner-toast][data-mounted="true"]');
  await expect(cards).toHaveCount(3);
  await settleNotices(cards.first());
  const movement = await page.evaluateHandle(() => {
    const states = new Set<string>();
    document.addEventListener("transitionrun", (event) => {
      const card = event.target;
      if (
        event.propertyName !== "transform" ||
        !(card instanceof HTMLElement) ||
        !card.matches("[data-sonner-toast]")
      )
        return;
      const button = card.querySelector("[data-notification-toast-action]");
      if (!button) return;
      states.add(
        (card.dataset.removed === "true" ? "exit" : "move") +
          " " +
          getComputedStyle(button).pointerEvents,
      );
    });
    return () => Array.from(states).sort();
  });
  await page.keyboard.press("Alt+t");
  await page.keyboard.press("Tab");
  await page.keyboard.press("Tab");
  await page.keyboard.press("Enter");
  await expect(cards).toHaveCount(2);
  await settleNotices(cards.first());
  expect(await movement.evaluate((read) => read())).toEqual([
    "exit none",
    "move none",
  ]);
  await cards.first().locator("[data-notification-toast-action]").click();
  await expect(cards).toHaveCount(1);
});

test("phone notices clear the chat title row and the composer", async ({
  page,
}) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto(fixture("chat-send-follow") + "?notices&title-row");
  await page.waitForFunction(() => window.__followDriver?.ready);
  await page.evaluate(() => window.__followDriver?.open("idle"));
  await page
    .locator("[contenteditable=true]")
    .first()
    .fill("Add a coffee stop.");
  const cards = await hoverNotices(page);
  const title = await boxOf(page.getByTestId("mobile-current-tile-bar"));
  const newest = await boxOf(cards.first());
  expect(newest.y).toBeGreaterThanOrEqual(title.y + title.height);
  expect(newest.y + newest.height).toBeLessThanOrEqual(
    (await boxOf(page.locator("[data-composer-stack]"))).y,
  );
});

test("phone notices clear New task in the menu", async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto(fixture("phone-drawer") + "?history=1&host=1&notices=1");
  const create = page.getByTestId("mobile-nav-new-task");
  await expect(create).toBeVisible();
  const cards = await hoverNotices(page);
  const button = await boxOf(create);
  expect((await boxOf(cards.first())).y).toBeGreaterThanOrEqual(
    button.y + button.height,
  );
});
