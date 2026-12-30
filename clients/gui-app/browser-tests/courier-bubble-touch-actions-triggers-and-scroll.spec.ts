import { expect, test, type Locator } from "@playwright/test";

import { SCROLLER, boxOf } from "./support/courier-bubble-line.ts";
import {
  PHONES,
  type Subject,
  bodyPoint,
  dialogOf,
  expectNoOverlay,
  menuOf,
  openOverlay,
  openTouch,
  openTouchWith,
  scrollTopOf,
  subjectOf,
  tapBubble,
  visibleTranscript,
} from "./support/courier-bubble-touch-actions.ts";
import { nextFrames } from "./support/fixtures.ts";

async function bodyPointWithinVisibleList(
  subject: Subject,
): Promise<{ x: number; y: number }> {
  return subject.bubble.evaluate((bubble, scrollerSelector) => {
    const scroller = document.querySelector(scrollerSelector);
    if (!(scroller instanceof HTMLElement)) throw new Error("scroller missing");
    const scrollerBox = scroller.getBoundingClientRect();
    const endInset = Number.parseFloat(
      getComputedStyle(scroller).getPropertyValue("--transcript-end-inset"),
    );
    const keyboardInset = Number.parseFloat(
      getComputedStyle(document.documentElement).getPropertyValue(
        "--keyboard-inset",
      ),
    );
    const visibleTop = Math.max(0, scrollerBox.top);
    const visibleBottom = Math.min(
      scrollerBox.bottom - (Number.isFinite(endInset) ? endInset : 0),
      window.innerHeight - (Number.isFinite(keyboardInset) ? keyboardInset : 0),
    );
    const walker = document.createTreeWalker(bubble, NodeFilter.SHOW_TEXT);
    let text: Text | null;
    while ((text = walker.nextNode() as Text | null) !== null) {
      if (!text.textContent.trim()) continue;
      if (
        text.parentElement?.closest("a, button, [data-courier-thread-chip]")
      ) {
        continue;
      }
      const range = document.createRange();
      range.selectNodeContents(text);
      for (const rect of range.getClientRects()) {
        const top = Math.max(rect.top, visibleTop);
        const bottom = Math.min(rect.bottom, visibleBottom);
        const left = Math.max(rect.left, scrollerBox.left);
        const right = Math.min(rect.right, scrollerBox.right);
        if (bottom <= top || right <= left) continue;
        const point = { x: (left + right) / 2, y: (top + bottom) / 2 };
        const hit = document.elementFromPoint(point.x, point.y);
        if (hit !== null && bubble.contains(hit)) return point;
      }
    }
    throw new Error("bubble has no tappable text in the visible list band");
  }, SCROLLER);
}

async function hitIsIn(
  locator: Locator,
  x: number,
  y: number,
): Promise<boolean> {
  return locator.evaluate(
    (element, point) =>
      element.contains(document.elementFromPoint(point.x, point.y)),
    { x, y },
  );
}

for (const phone of PHONES) {
  test.describe(phone.name, () => {
    test.use({
      viewport: { width: phone.width, height: phone.height },
      hasTouch: true,
      isMobile: true,
      deviceScaleFactor: 1,
    });

    test("holding Enter opens the overlay once and repeats do not trigger Reply", async ({
      page,
    }) => {
      await openTouch(page, "");
      const subject = await subjectOf(page, "Bot one:");
      await subject.bubble.focus();
      expect(
        await page.evaluate(() => window.__courierBubbleLineRoom?.replyText()),
      ).toBeNull();

      await page.keyboard.down("Enter");
      await expect(
        menuOf(page).getByRole("menuitem", { name: "Reply" }),
      ).toBeFocused();
      await page.keyboard.down("Enter");
      await page.keyboard.down("Enter");
      await nextFrames(page, 10);
      await page.keyboard.up("Enter");

      await expect(dialogOf(page)).toHaveCount(1);
      expect(
        await page.evaluate(() => window.__courierBubbleLineRoom?.replyText()),
      ).toBeNull();
    });

    test("Tab on a focused bubble does not open the overlay", async ({
      page,
    }) => {
      await openTouch(page, "");
      const subject = await subjectOf(page, "Bot one:");
      await subject.bubble.focus();

      await page.keyboard.press("Tab");
      await nextFrames(page, 6);

      await expectNoOverlay(page);
    });

    test("the sr-only Message actions button opens the overlay and focuses the first menu row", async ({
      page,
    }) => {
      await openTouch(page, "");
      const subject = await subjectOf(page, "Bot one:");
      const trigger = subject.group.locator("[data-courier-touch-trigger]");
      await expect(trigger).toHaveAccessibleName("Message actions");

      await trigger.focus();
      await page.keyboard.press("Enter");

      await expect(dialogOf(page)).toHaveCount(1);
      await expect(menuOf(page).getByRole("menuitem").first()).toBeFocused();
    });

    test("the person's screen-reader Message actions button opens the overlay", async ({
      page,
    }) => {
      await openTouch(page, "");
      const subject = await subjectOf(page, "Own one:");
      const trigger = subject.group.locator("[data-courier-touch-trigger]");
      await expect(trigger).toHaveAccessibleName("Message actions");
      await trigger.focus();
      await page.keyboard.press("Enter");
      await expect(dialogOf(page)).toHaveCount(1);
      await expect(menuOf(page).getByRole("menuitem").first()).toBeFocused();
    });

    test("rapid reselection keeps one overlay mounted", async ({ page }) => {
      await openTouch(page, "");
      const subject = await subjectOf(page, "Bot one:");
      await page.evaluate(() => {
        const root = document.documentElement;
        root.dataset.focusWasOpen = "false";
        root.dataset.focusClosed = "false";
        const observer = new MutationObserver(() => {
          const open =
            document.querySelector('[data-testid="courier-focus"]') !== null;
          if (open) root.dataset.focusWasOpen = "true";
          else if (root.dataset.focusWasOpen === "true")
            root.dataset.focusClosed = "true";
        });
        observer.observe(document.body, { childList: true, subtree: true });
      });
      await tapBubble(subject);
      await expect(dialogOf(page)).toHaveCount(1);
      await tapBubble(subject);
      await expect
        .poll(() =>
          page.evaluate(
            () => document.documentElement.dataset.focusClosed === "true",
          ),
        )
        .toBe(true);
      await tapBubble(subject);
      await expect(dialogOf(page)).toHaveCount(1);
      await nextFrames(page, 12);
      await expect(dialogOf(page)).toHaveCount(1);
    });

    test("message taps and keys are delegated instead of installed on every bubble", async ({
      page,
    }) => {
      await openTouch(page, "");
      const client = await page.context().newCDPSession(page);
      const bubbles = await page.evaluate(
        () =>
          document.querySelectorAll(
            "[data-courier-bubble], [data-user-message-display] > [tabindex]",
          ).length,
      );
      expect(bubbles).toBeGreaterThan(3);
      const listeners: string[] = [];
      for (let index = 0; index < bubbles; index += 1) {
        const { result } = await client.send("Runtime.evaluate", {
          expression: `document.querySelectorAll('[data-courier-bubble], [data-user-message-display] > [tabindex]')[${String(index)}]`,
        });
        if (result.objectId === undefined) continue;
        const { listeners: attached } = await client.send(
          "DOMDebugger.getEventListeners",
          {
            objectId: result.objectId,
          },
        );
        for (const listener of attached) {
          if (["click", "pointerdown", "keydown"].includes(listener.type)) {
            listeners.push(`${String(index)}:${listener.type}`);
          }
        }
      }
      expect(listeners).toEqual([]);
    });

    test("a person message with no conversation or no text has no bubble tab stop", async ({
      page,
    }) => {
      await openTouchWith(page, "&scope=none&blank=1");
      const frames = page.locator(
        "[data-user-message-display] [data-courier-bubble-box]",
      );
      expect(await frames.count()).toBeGreaterThan(0);
      expect(
        await frames.evaluateAll(
          (elements) =>
            elements.filter((element) => element.hasAttribute("tabindex"))
              .length,
        ),
      ).toBe(0);
    });

    test("composer growth, a shorter viewport, and larger root text keep the overlay available", async ({
      page,
    }) => {
      await openTouch(page, "");
      const subject = await subjectOf(page, "Bot one:");
      await openOverlay(page, subject);
      await page.evaluate(() =>
        window.__courierBubbleLineRoom?.setComposerInset(160),
      );
      await nextFrames(page, 6);
      await expect(menuOf(page)).toBeVisible();
      await page.setViewportSize({ width: 390, height: 600 });
      await nextFrames(page, 6);
      await expect(dialogOf(page)).toHaveCount(1);
      await page.evaluate(() => {
        document.documentElement.style.fontSize = "20px";
      });
      await nextFrames(page, 6);
      await expect(menuOf(page)).toBeVisible();
      await page.evaluate(() => {
        document.documentElement.style.removeProperty("font-size");
        window.__courierBubbleLineRoom?.setComposerInset(0);
      });
    });

    test("short and clipped messages keep every menu row hittable", async ({
      page,
    }) => {
      await openTouch(page, "");
      for (const text of ["Own one:", "Bot twelve line 1"]) {
        const subject = await subjectOf(page, text);
        if (text === "Bot twelve line 1") {
          const view = await visibleTranscript(page);
          const bubble = await boxOf(subject.bubble);
          await page.locator(SCROLLER).evaluate(
            (el, amount) => {
              el.scrollBy({ top: amount });
            },
            bubble.top - view.top + 8,
          );
          await nextFrames(page, 8);
          const clipped = await boxOf(subject.bubble);
          expect(clipped.top < view.top || clipped.bottom > view.bottom).toBe(
            true,
          );
        }
        if (text === "Bot twelve line 1") {
          const point = await bodyPointWithinVisibleList(subject);
          await page.touchscreen.tap(point.x, point.y);
          await expect(dialogOf(page)).toHaveCount(1);
          await expect(menuOf(page)).toBeVisible();
        } else {
          await openOverlay(page, subject);
        }
        for (const row of await menuOf(page).getByRole("menuitem").all()) {
          const box = await boxOf(row);
          expect(
            await hitIsIn(
              row,
              (box.left + box.right) / 2,
              (box.top + box.bottom) / 2,
            ),
          ).toBe(true);
        }
        await page.keyboard.press("Escape");
        await expectNoOverlay(page);
      }
    });

    test("Open thread on a threaded message opens the existing owned chat once", async ({
      page,
    }) => {
      await openTouch(page, "");
      const subject = await subjectOf(page, "Threaded:");
      const threadTabs = () =>
        page.evaluate(() =>
          window.__courierBubbleLineRoom?.threadTabInstanceIds(),
        );
      expect(await threadTabs()).toEqual([]);

      await openOverlay(page, subject);
      await expect(
        menuOf(page).getByRole("menuitem", { name: "Create thread" }),
      ).toHaveCount(0);
      const openThread = menuOf(page).getByRole("menuitem", {
        name: "Open thread",
      });
      await openThread.tap();
      await expectNoOverlay(page);
      await expect.poll(threadTabs).toHaveLength(1);
      const opened = await threadTabs();

      await openOverlay(page, subject);
      await openThread.tap();
      await expectNoOverlay(page);
      expect(await threadTabs()).toEqual(opened);
      expect(
        await page.evaluate(() =>
          window.__courierBubbleLineRoom?.threadDraftAnchors(),
        ),
      ).toEqual([]);
    });

    test("Create thread on an unthreaded message opens a draft for that message", async ({
      page,
    }) => {
      await openTouch(page, "");
      await openOverlay(page, await subjectOf(page, "Bot one:"));
      await expect(
        menuOf(page).getByRole("menuitem", { name: "Open thread" }),
      ).toHaveCount(0);
      await menuOf(page).getByRole("menuitem", { name: "Create thread" }).tap();
      await expectNoOverlay(page);
      await expect
        .poll(() =>
          page.evaluate(() =>
            window.__courierBubbleLineRoom?.threadDraftAnchors(),
          ),
        )
        .toEqual(["bot-one"]);
    });

    test("the menu follows a 40px scroll on the next frame and closes when the bubble scrolls out of view", async ({
      page,
    }) => {
      await openTouch(page, "");
      const subject = await subjectOf(page, "Bot one:");
      await openOverlay(page, subject);
      const before = await boxOf(menuOf(page));

      await page.locator(SCROLLER).evaluate((el) => {
        el.scrollTop += 40;
      });
      await nextFrames(page, 2);

      const after = await boxOf(menuOf(page));
      expect(Math.abs(after.top - (before.top - 40))).toBeLessThanOrEqual(1.5);

      await page.locator(SCROLLER).evaluate((el) => {
        el.scrollTop = el.scrollHeight;
      });

      await expectNoOverlay(page);
    });

    test("reduced motion runs no animation whose keyframes set transform", async ({
      page,
    }) => {
      await page.emulateMedia({ reducedMotion: "reduce" });
      await openTouch(page, "&react=1");
      const subject = await subjectOf(page, "Bot one:");
      await page.evaluate(() => {
        const recorded: Array<ReadonlyArray<string>> = [];
        window.__focusAnimateKeyframes = recorded;
        // Every frame, the overlay's running animations and the properties
        // their keyframes set.
        const watch = (): void => {
          for (const animation of document.getAnimations()) {
            const effect = animation.effect;
            if (!(effect instanceof KeyframeEffect)) continue;
            const target = effect.target;
            if (target === null) continue;
            if (target.closest('[data-testid="courier-focus"]') === null) {
              continue;
            }
            recorded.push(
              effect.getKeyframes().flatMap((frame) => Object.keys(frame)),
            );
          }
          requestAnimationFrame(watch);
        };
        requestAnimationFrame(watch);
      });

      await openOverlay(page, subject);

      const recorded = await page.evaluate(
        () => window.__focusAnimateKeyframes ?? [],
      );
      expect(recorded.length).toBeGreaterThan(0);
      for (const keys of recorded) {
        expect(keys).not.toContain("transform");
      }
    });

    test("Jump to latest keeps its place when the overlay opens", async ({
      page,
    }) => {
      await openTouch(page, "");
      const scroller = page.locator(SCROLLER);
      const bounds = await scroller.boundingBox();
      if (bounds === null) throw new Error("scroller has no bounds");
      await scroller.evaluate((el) => {
        el.scrollTop = el.scrollHeight;
      });
      await nextFrames(page, 4);
      const startTop = await scrollTopOf(page);
      const maxTop = await scroller.evaluate(
        (el) => el.scrollHeight - el.clientHeight,
      );
      expect(startTop).toBe(maxTop);
      const client = await page.context().newCDPSession(page);
      const x = bounds.x + bounds.width / 2;
      const startY = bounds.y + 80;
      await client.send("Input.dispatchTouchEvent", {
        type: "touchStart",
        touchPoints: [{ x, y: startY }],
      });
      for (let step = 1; step <= 8; step += 1) {
        await client.send("Input.dispatchTouchEvent", {
          type: "touchMove",
          touchPoints: [{ x, y: startY + step * 24 }],
        });
      }
      await client.send("Input.dispatchTouchEvent", {
        type: "touchEnd",
        touchPoints: [],
      });
      await expect.poll(() => scrollTopOf(page)).toBeLessThan(startTop);
      const pill = page.locator("[data-chat-scroll-pill]");
      await expect(pill).toBeVisible();
      await expect(pill).not.toHaveAttribute("aria-hidden", "true");
      await pill.evaluate((element) =>
        Promise.all(
          element.getAnimations().map((animation) => animation.finished),
        ),
      );
      expect(
        await pill.evaluate((element) => getComputedStyle(element).opacity),
      ).toBe("1");
      const before = await boxOf(pill);
      const subject = await subjectOf(page, "Bot one:");

      await openOverlay(page, subject);

      expect(await boxOf(pill)).toEqual(before);
    });
  });
}

for (const height of [204, 248]) {
  test.describe(`phone focus in a ${String(height)}px menu viewport`, () => {
    test.use({
      viewport: { width: 740, height },
      hasTouch: true,
      isMobile: true,
      deviceScaleFactor: 1,
    });

    test("keyboard navigation reveals the focused row without moving the transcript", async ({
      page,
    }) => {
      await openTouch(page, "&react=1");
      const subject = await subjectOf(page, "Plain line 1");
      await subject.bubble.focus();
      const transcript = page.locator(SCROLLER);
      const beforeScrollTop = await transcript.evaluate((el) => el.scrollTop);

      await page.keyboard.press("Enter");
      await expect(
        menuOf(page).getByRole("menuitem", { name: "Reply" }),
      ).toBeFocused();
      await page.keyboard.press("End");

      const details = menuOf(page).getByRole("menuitem", {
        name: "Message details",
      });
      await expect(details).toBeFocused();
      expect(await menuOf(page).evaluate((el) => el.scrollTop)).toBeGreaterThan(
        0,
      );
      expect(
        await details.evaluate((row) => {
          const menu = row.closest('[data-testid="courier-focus-menu"]');
          if (menu === null) throw new Error("menu missing");
          const rowBox = row.getBoundingClientRect();
          const menuBox = menu.getBoundingClientRect();
          return (
            rowBox.top >= menuBox.top &&
            rowBox.bottom <= menuBox.bottom &&
            rowBox.left >= menuBox.left &&
            rowBox.right <= menuBox.right
          );
        }),
      ).toBe(true);

      await page.keyboard.press("Home");
      const reply = menuOf(page).getByRole("menuitem", { name: "Reply" });
      await expect(reply).toBeFocused();
      expect(
        await reply.evaluate((row) => {
          const menu = row.closest('[data-testid="courier-focus-menu"]');
          if (menu === null) throw new Error("menu missing");
          const rowBox = row.getBoundingClientRect();
          const menuBox = menu.getBoundingClientRect();
          return (
            rowBox.top >= menuBox.top &&
            rowBox.bottom <= menuBox.bottom &&
            rowBox.left >= menuBox.left &&
            rowBox.right <= menuBox.right
          );
        }),
      ).toBe(true);
      expect(await transcript.evaluate((el) => el.scrollTop)).toBe(
        beforeScrollTop,
      );
    });
  });
}

test.describe("phone 390 keyboard dismissal", () => {
  test.use({
    viewport: { width: 390, height: 844 },
    hasTouch: true,
    isMobile: true,
    deviceScaleFactor: 1,
  });

  test("a message tap waits for the keyboard to retreat without moving the opened actions", async ({
    page,
  }) => {
    await openTouch(page, "&react=1");
    const subject = await subjectOf(page, "Tail");
    const composer = page.getByTestId("fixture-composer");
    await composer.focus();
    await page.evaluate(() => {
      const root = document.documentElement;
      const field = document.querySelector('[data-testid="fixture-composer"]');
      if (!(field instanceof HTMLTextAreaElement))
        throw new Error("composer missing");
      root.dataset.keyboardFocusout = "false";
      root.dataset.keyboardInsetCleared = "false";
      root.dataset.overlayOpenedBeforeInsetClear = "false";
      const observer = new MutationObserver(() => {
        if (
          document.querySelector('[data-testid="courier-focus"]') !== null &&
          root.dataset.keyboardInsetCleared !== "true"
        ) {
          root.dataset.overlayOpenedBeforeInsetClear = "true";
        }
      });
      observer.observe(document.body, { childList: true, subtree: true });
      field.addEventListener(
        "focusout",
        () => {
          root.dataset.keyboardFocusout = "true";
          requestAnimationFrame(() =>
            requestAnimationFrame(() => {
              root.style.removeProperty("--keyboard-inset");
              root.dataset.keyboardInsetCleared = "true";
            }),
          );
        },
        { once: true },
      );
      root.style.setProperty("--keyboard-inset", "336px");
    });

    expect(
      await page.evaluate(() =>
        getComputedStyle(document.documentElement)
          .getPropertyValue("--keyboard-inset")
          .trim(),
      ),
    ).toBe("336px");
    const scroller = page.locator(SCROLLER);
    await scroller.evaluate((el) => {
      el.scrollTop = el.scrollHeight;
    });
    await nextFrames(page, 4);

    const point = await bodyPointWithinVisibleList(subject);
    const hit = await subject.bubble.evaluate((bubble, target) => {
      const rect = bubble.getBoundingClientRect();
      const element = document.elementFromPoint(target.x, target.y);
      return {
        pointInsideBubbleBox:
          target.x >= rect.left &&
          target.x <= rect.right &&
          target.y >= rect.top &&
          target.y <= rect.bottom,
        hitInsideBubble: element !== null && bubble.contains(element),
      };
    }, point);
    expect(hit.pointInsideBubbleBox).toBe(true);
    expect(hit.hitInsideBubble).toBe(true);
    await page.touchscreen.tap(point.x, point.y);
    await page.waitForFunction(
      () => document.documentElement.dataset.keyboardFocusout === "true",
    );
    const keyboardState = await page.evaluate(() => ({
      inset: getComputedStyle(document.documentElement)
        .getPropertyValue("--keyboard-inset")
        .trim(),
      dialogCount: document.querySelectorAll('[data-testid="courier-focus"]')
        .length,
    }));
    if (keyboardState.inset === "336px") {
      expect(keyboardState.dialogCount).toBe(0);
    }

    await page.waitForFunction(() => {
      const root = document.documentElement;
      return (
        root.dataset.keyboardInsetCleared === "true" &&
        document.querySelector('[data-testid="courier-focus"]') !== null
      );
    });
    await expect(dialogOf(page)).toHaveCount(1);
    expect(
      await page.evaluate(
        () =>
          document.documentElement.dataset.overlayOpenedBeforeInsetClear ===
          "true",
      ),
    ).toBe(false);

    const samples = await subject.bubble.evaluate(async (bubble) => {
      const menu = document.querySelector('[data-testid="courier-focus-menu"]');
      const scroller = document.querySelector(
        '[data-testid="chat-messages-scroll"]',
      );
      if (!(menu instanceof HTMLElement)) throw new Error("menu missing");
      if (!(scroller instanceof HTMLElement))
        throw new Error("scroller missing");
      const read = () => {
        const { top, bottom, left, right, width, height } =
          bubble.getBoundingClientRect();
        return {
          bubble: { top, bottom, left, right, width, height },
          menuTop: menu.getBoundingClientRect().top,
          scrollTop: scroller.scrollTop,
        };
      };
      const initial = read();
      const frames = [];
      for (let frame = 0; frame < 20; frame += 1) {
        await new Promise<void>((resolve) =>
          requestAnimationFrame(() => resolve()),
        );
        frames.push(read());
      }
      return { initial, frames };
    });
    for (const sample of samples.frames) {
      expect(sample.bubble).toEqual(samples.initial.bubble);
      expect(sample.menuTop).toBe(samples.initial.menuTop);
      expect(sample.scrollTop).toBe(samples.initial.scrollTop);
    }
  });

  test("a keyboard selection cancels the pending message tap", async ({
    page,
  }) => {
    await openTouch(page, "&react=1");
    const first = await subjectOf(page, "Tail");
    const second = await subjectOf(page, "Plain line 1");
    const composer = page.getByTestId("fixture-composer");
    await composer.focus();
    await page.evaluate(() =>
      document.documentElement.style.setProperty("--keyboard-inset", "336px"),
    );

    const point = await bodyPointWithinVisibleList(first);
    await page.touchscreen.tap(point.x, point.y);
    await expect(composer).not.toBeFocused();
    expect(
      await page.evaluate(() =>
        getComputedStyle(document.documentElement)
          .getPropertyValue("--keyboard-inset")
          .trim(),
      ),
    ).toBe("336px");
    await expectNoOverlay(page);

    await second.bubble.focus();
    await page.keyboard.press("Enter");
    await expect(dialogOf(page)).toHaveCount(1);
    await expect(
      second.group.locator("[data-courier-touch-trigger]"),
    ).toHaveAttribute("aria-expanded", "true");
    await expect(
      first.group.locator("[data-courier-touch-trigger]"),
    ).toHaveAttribute("aria-expanded", "false");

    // With the keyboard gone, a tap still waiting opens once the chat has
    // held still three frames.
    await page.evaluate(() =>
      document.documentElement.style.removeProperty("--keyboard-inset"),
    );
    await nextFrames(page, 12);

    await expect(dialogOf(page)).toHaveCount(1);
    await expect(
      second.group.locator("[data-courier-touch-trigger]"),
    ).toHaveAttribute("aria-expanded", "true");
    await expect(
      first.group.locator("[data-courier-touch-trigger]"),
    ).toHaveAttribute("aria-expanded", "false");
  });

  test("a tap waiting for the keyboard is dropped when focus returns to the composer", async ({
    page,
  }) => {
    await openTouch(page, "&react=1");
    const subject = await subjectOf(page, "Tail");
    const trigger = subject.group.locator("[data-courier-touch-trigger]");
    const composer = page.getByTestId("fixture-composer");
    await composer.focus();
    await page.evaluate(() => {
      document.documentElement.style.setProperty("--keyboard-inset", "336px");
    });

    const point = await bodyPointWithinVisibleList(subject);
    await page.clock.install();
    await page.touchscreen.tap(point.x, point.y);
    await expect(composer).not.toBeFocused();
    await composer.focus();
    // Past the 600 ms cap.
    await page.clock.runFor(700);
    await expect(dialogOf(page)).toHaveCount(0);
    await expect(trigger).toHaveAttribute("aria-expanded", "false");
  });

  test("a tap waiting for the keyboard opens nothing when its message leaves the list", async ({
    page,
  }) => {
    await openTouch(page, "&react=1");
    const first = await subjectOf(page, "Tail");
    const other = await subjectOf(page, "Plain line 1");
    const firstTrigger = first.group.locator("[data-courier-touch-trigger]");
    await page.getByTestId("fixture-composer").focus();
    await page.evaluate(() =>
      document.documentElement.style.setProperty("--keyboard-inset", "336px"),
    );
    const point = await bodyPointWithinVisibleList(first);
    await page.touchscreen.tap(point.x, point.y);
    await expect(page.getByTestId("fixture-composer")).not.toBeFocused();
    await page.evaluate(() => window.__courierBubbleLineRoom?.unbindScope());
    await page.evaluate(() =>
      document.documentElement.style.removeProperty("--keyboard-inset"),
    );
    await nextFrames(page, 12);
    await expect(dialogOf(page)).toHaveCount(0);
    await page.evaluate(() => window.__courierBubbleLineRoom?.bindScope());
    await expect(firstTrigger).toHaveAttribute("aria-expanded", "false");
    await tapBubble(other);
    await expect(dialogOf(page)).toHaveCount(1);
    await expect(
      other.group.locator("[data-courier-touch-trigger]"),
    ).toHaveAttribute("aria-expanded", "true");
  });
});

for (const textFingerLiftsFirst of [true, false]) {
  test.describe(`phone 390 two-finger hold release: ${textFingerLiftsFirst ? "text first" : "dim first"}`, () => {
    test.use({
      viewport: { width: 390, height: 844 },
      hasTouch: true,
      isMobile: true,
      deviceScaleFactor: 1,
    });

    test("follow reaches the end after the overlay closes", async ({
      page,
    }) => {
      await openTouch(page, "&react=1");
      const scroller = page.locator(SCROLLER);
      await scroller.evaluate((el) => {
        el.scrollTop = el.scrollHeight;
      });
      await nextFrames(page, 8);
      const subject = await subjectOf(page, "block:running-three");
      const text = await bodyPoint(subject);
      await openOverlay(page, subject);

      const cdp = await page.context().newCDPSession(page);
      const litPoint = { id: 1, x: text.x, y: text.y };
      const dimPoint = { id: 2, x: 10, y: 120 };
      await cdp.send("Input.dispatchTouchEvent", {
        type: "touchStart",
        touchPoints: [litPoint],
      });
      await cdp.send("Input.dispatchTouchEvent", {
        type: "touchStart",
        touchPoints: [litPoint, dimPoint],
      });
      if (textFingerLiftsFirst) {
        await cdp.send("Input.dispatchTouchEvent", {
          type: "touchEnd",
          touchPoints: [litPoint],
        });
        await expect(dialogOf(page)).toHaveCount(1);
        await page.keyboard.press("Escape");
        await cdp.send("Input.dispatchTouchEvent", {
          type: "touchEnd",
          touchPoints: [],
        });
      } else {
        await cdp.send("Input.dispatchTouchEvent", {
          type: "touchEnd",
          touchPoints: [dimPoint],
        });
        await expect(dialogOf(page)).toHaveCount(1);
        await page.keyboard.press("Escape");
        await cdp.send("Input.dispatchTouchEvent", {
          type: "touchEnd",
          touchPoints: [],
        });
      }
      await cdp.detach();

      await expectNoOverlay(page);
      const beforeHeight = await scroller.evaluate((el) => el.scrollHeight);
      await page.evaluate(() => window.__courierBubbleLineRoom?.appendSend());
      await expect
        .poll(() => scroller.evaluate((el) => el.scrollHeight))
        .toBeGreaterThan(beforeHeight);
      await nextFrames(page, 40);
      const gap = await scroller.evaluate(
        (el) => el.scrollHeight - el.scrollTop - el.clientHeight,
      );
      expect(gap).toBeLessThanOrEqual(1);
    });
  });
}

test.describe("a narrow window with a mouse", () => {
  test.use({ viewport: { width: 390, height: 844 } });

  test("a click on a bubble opens the overlay", async ({ page }) => {
    await openTouchWith(page, "");
    expect(
      await page.evaluate(() => matchMedia("(pointer: coarse)").matches),
    ).toBe(false);
    const subject = await subjectOf(page, "Bot one:");

    const point = await bodyPoint(subject);
    await page.mouse.click(point.x, point.y);

    await expect(dialogOf(page)).toHaveCount(1);
    await expect(menuOf(page)).toBeVisible();
  });
});

test.describe("a coarse-primary tablet with mouse input", () => {
  test.use({
    viewport: { width: 820, height: 1180 },
    hasTouch: true,
    isMobile: false,
  });

  test("a mouse click on a bubble opens the overlay", async ({ page }) => {
    await openTouchWith(page, "");
    const subject = await subjectOf(page, "Bot one:");
    const point = await bodyPoint(subject);
    await page.mouse.click(point.x, point.y);
    await expect(dialogOf(page)).toHaveCount(1);
    await expect(menuOf(page)).toBeVisible();
  });
});
