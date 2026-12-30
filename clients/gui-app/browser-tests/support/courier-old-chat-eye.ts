import { expect, type Page, type TestInfo } from "@playwright/test";

import { fixture } from "./fixtures.ts";

// An old migrated bot chat, drawn as the real chat tile
// (`src/__tests__/browser/courier-old-chat-eye.tsx`). `?history=` is what the
// chat's host states about its old conversation. While nothing has been sent
// since the update the bots view draws the same classic rows as the Detailed
// view, so the chat offers no switch; her first message folds it and the eye
// comes. Each step keeps a full screenshot in the test's output.

export const OLD_CHAT_EYE_USE = {
  colorScheme: "light" as const,
  deviceScaleFactor: 1,
  viewport: { width: 1280, height: 800 },
};

export const REASON = "Send a message to switch to Focused view";

export const OLD_ROW = "Thanks. Summarise what we did.";

export const NEW_ROW = "Now add a tag to it";

export const CHAT_ID = "chat-old-chat-eye";

export async function openOldChat(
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

export async function shot(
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
export async function expectDrawn(page: Page, text: string): Promise<void> {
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

export function eye(page: Page) {
  return page.getByTestId("courier-detailed-view-toggle");
}

/** The pane's top padding in px: the eye keeps no room at the top, so 0. */
export function paneTopPadding(page: Page): Promise<number> {
  return page
    .locator("[data-chat-pane]")
    .first()
    .evaluate((pane) => Number.parseFloat(getComputedStyle(pane).paddingTop));
}

export async function watchText(page: Page) {
  const tracker = await page.evaluateHandle(() => {
    const blank: number[] = [];
    const times: number[] = [];
    let frame = 0;
    let next = 0;
    function sample() {
      const pane = document.querySelector(
        '[data-testid="chat-messages-scroll"]',
      );
      const rect = pane?.getBoundingClientRect();
      const text =
        rect &&
        pane &&
        Array.from(document.querySelectorAll("[data-chat-transcript] p")).some(
          (el) => {
            const box = el.getBoundingClientRect();
            return (
              el.textContent &&
              box.bottom > rect.top &&
              box.top < rect.bottom - 165 &&
              el.checkVisibility({
                opacityProperty: true,
                visibilityProperty: true,
              })
            );
          },
        );
      times.push(performance.now());
      if (!text) blank.push(frame);
      frame++;
      next = requestAnimationFrame(sample);
    }
    sample();
    return () => {
      cancelAnimationFrame(next);
      return {
        frame,
        blank,
        durations: blank.map(
          (i) => (times[i + 1] ?? performance.now()) - times[i],
        ),
      };
    };
  });
  return async () => {
    const result = await tracker.evaluate((stop) => stop());
    expect(result.frame).toBeGreaterThan(2);
    expect(result.blank, JSON.stringify(result)).toEqual([]);
  };
}
