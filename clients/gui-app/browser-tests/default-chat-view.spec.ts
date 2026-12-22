import { expect, test, type Page } from "@playwright/test";

import { fixture, nextFrames } from "./support/fixtures.ts";

const DEFAULT_KEY = "traycer-gui-app:courier-new-bots-view";
const BOT = `${fixture("courier-old-chat-eye")}?history=new`;
const THREAD = `${BOT}&thread=1`;

type View = "focused" | "detailed";
type Chat = "bot" | "thread";

interface OpeningFrame {
  readonly pressed: string | null;
  readonly row: boolean;
  readonly focused: boolean;
  readonly detailed: boolean;
}

declare global {
  interface Window {
    __defaultViewFrames?: OpeningFrame[];
  }
}

async function seedDefault(page: Page, view: View): Promise<void> {
  await page.addInitScript(
    ({ key, detailed }) => {
      localStorage.setItem(
        key,
        JSON.stringify({ state: { detailed }, version: 1 }),
      );
      const frames: OpeningFrame[] = [];
      Reflect.set(window, "__defaultViewFrames", frames);
      const painted = (element: Element | null): boolean => {
        if (element === null) return false;
        for (
          let node: Element | null = element;
          node !== null;
          node = node.parentElement
        ) {
          const style = getComputedStyle(node);
          const box = node.getBoundingClientRect();
          if (
            style.display === "none" ||
            style.visibility === "hidden" ||
            Number(style.opacity) === 0
          )
            return false;
          if (
            style.display !== "contents" &&
            (box.width <= 0 || box.height <= 0)
          )
            return false;
        }
        return true;
      };
      const sample = (): void => {
        const eye = document.querySelector(
          '[data-testid="courier-detailed-view-toggle"]',
        );
        const row = document.querySelector(
          '[data-testid="chat-transcript-container"] p',
        );
        frames.push({
          pressed:
            eye !== null && painted(eye)
              ? eye.getAttribute("aria-pressed")
              : null,
          row: painted(row),
          focused: [
            ...document.querySelectorAll(
              '[data-testid="courier-bubble-stamp"]',
            ),
          ].some(painted),
          detailed: [
            ...document.querySelectorAll(
              '[data-testid="chat-message-timestamp"]',
            ),
          ].some(painted),
        });
      };
      const tick = (): void => {
        const observer = new ResizeObserver(() => {
          observer.disconnect();
          sample();
        });
        observer.observe(document.documentElement);
        requestAnimationFrame(tick);
      };
      requestAnimationFrame(tick);
    },
    { key: DEFAULT_KEY, detailed: view === "detailed" },
  );
}

async function assertOpening(page: Page, view: View): Promise<void> {
  await expect(
    page.getByTestId("chat-transcript-container").locator("p").first(),
  ).toBeVisible();
  await nextFrames(page, 10);
  const frames = await page.evaluate(() => window.__defaultViewFrames ?? []);
  expect(frames.length).toBeGreaterThan(5);
  const expectDetailed = view === "detailed";
  const wrongMarker = expectDetailed ? "focused" : "detailed";
  const rightMarker = expectDetailed ? "detailed" : "focused";
  expect(frames.some((frame) => frame[wrongMarker])).toBe(false);
  const paintedFrames = frames.filter(
    (frame) => frame.row || frame.pressed !== null,
  );
  expect(paintedFrames.length).toBeGreaterThan(0);
  expect(paintedFrames[0]?.pressed).toBe(String(expectDetailed));
  expect(
    paintedFrames.every((frame) => frame.pressed === String(expectDetailed)),
  ).toBe(true);
  expect(frames.slice(-5).every((frame) => frame[rightMarker])).toBe(true);
}

for (const chat of ["bot", "thread"] as const satisfies readonly Chat[]) {
  for (const view of [
    "focused",
    "detailed",
  ] as const satisfies readonly View[]) {
    test(`${chat} opens ${view} with no wrong painted frame on desktop`, async ({
      page,
    }) => {
      await seedDefault(page, view);
      await page.goto(chat === "thread" ? THREAD : BOT, {
        waitUntil: "commit",
      });
      await expect(page.getByTestId("chat-tile")).toBeVisible();
      await assertOpening(page, view);
    });
  }
}

test.describe("phone opening frames", () => {
  test.use({
    viewport: { width: 390, height: 844 },
    isMobile: true,
    hasTouch: true,
  });
  for (const chat of ["bot", "thread"] as const satisfies readonly Chat[]) {
    for (const view of [
      "focused",
      "detailed",
    ] as const satisfies readonly View[]) {
      test(`${chat} opens ${view} with no wrong painted frame on phone`, async ({
        page,
      }) => {
        await seedDefault(page, view);
        await page.goto(chat === "thread" ? THREAD : BOT, {
          waitUntil: "commit",
        });
        await expect(page.getByTestId("chat-tile")).toBeVisible();
        await assertOpening(page, view);
      });
    }
  }
});

test("the General settings control changes an open bot between views", async ({
  page,
}) => {
  await seedDefault(page, "focused");
  await page.goto(`${BOT}&settings=1`, { waitUntil: "commit" });
  const select = page.getByRole("combobox", { name: "Default chat view" });
  await expect(select).toBeVisible();
  const eye = page.getByTestId("courier-detailed-view-toggle");
  await expect(eye).toHaveAttribute("aria-pressed", "false");
  await select.click();
  await page.getByRole("option", { name: "Detailed view" }).click();
  await expect(eye).toHaveAttribute("aria-pressed", "true");
  await select.click();
  await page.getByRole("option", { name: "Focused view" }).click();
  await expect(eye).toHaveAttribute("aria-pressed", "false");
});
