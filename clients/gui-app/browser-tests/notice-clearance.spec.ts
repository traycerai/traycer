import { expect, test, type Locator, type Page } from "@playwright/test";
import { boxOf, fixture, nextFrames } from "./support/fixtures.ts";

async function hoverNotices(page: Page) {
  await page.evaluate(() => window.dispatchEvent(new Event("task-notices")));
  const cards = page.locator('[data-sonner-toast][data-mounted="true"]');
  await expect(cards).toHaveCount(3);
  await cards.first().hover();
  // Sonner opens on mouse movement, independently of the expand prop.
  await nextFrames(page, 2);
  await cards.first().evaluate(async (front) => {
    const list = front.closest("[data-sonner-toaster]");
    await Promise.allSettled(
      (list?.getAnimations({ subtree: true }) ?? []).map(
        (animation) => animation.finished,
      ),
    );
  });
  return cards;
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
