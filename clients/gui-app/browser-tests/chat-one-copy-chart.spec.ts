import { expect, test } from "@playwright/test";
import { fixture, nextFrames } from "./support/fixtures";
import {
  assertTurnFrame,
  startChatTurnFrames,
  stopChatTurnFrames,
} from "./support/chat-turn-frame-oracle";

declare global {
  interface Window {
    __oneCopy?: {
      readonly ready: boolean;
      open(): void;
      streamSecondCopy(): void;
    };
  }
}

test.use({ viewport: { width: 900, height: 700 }, colorScheme: "light" });

test("the frame oracle rejects a deliberately swapped pair", async ({
  page,
}) => {
  await page.goto(fixture("chat-one-copy-chart"));
  await page.waitForFunction(() => window.__oneCopy?.ready === true);
  await page.evaluate(() => {
    document.body.innerHTML = `<div data-testid="chat-messages-scroll">
      <div class="md-prose">First</div>
      <div class="md-prose">Second</div>
    </div>`;
  });
  await startChatTurnFrames(page);
  await page.evaluate(() => {
    const first = document.querySelector<HTMLElement>(".md-prose:first-child");
    const second = document.querySelector<HTMLElement>(
      ".md-prose:nth-child(2)",
    );
    if (first === null || second === null) throw new Error("pair missing");
    first.before(second);
  });
  await nextFrames(page, 12);
  const frames = await stopChatTurnFrames(page);
  expect(frames.length).toBeGreaterThan(0);
  expect(
    frames
      .map((frame) =>
        assertTurnFrame(frame, [
          { id: "first", text: "First", pictures: 0 },
          { id: "second", text: "Second", pictures: 0 },
        ]),
      )
      .some((problem) => problem?.includes("out of order")),
  ).toBe(true);
});

test("same-path chart messages stay single and keep the picture on its owner", async ({
  page,
}) => {
  await page.goto(fixture("chat-one-copy-chart"));
  await page.waitForFunction(() => window.__oneCopy?.ready === true);
  await page.evaluate(() => window.__oneCopy?.open());
  await expect(
    page.locator(".md-prose").filter({ hasText: "First chart note." }),
  ).toBeVisible();
  await expect(
    page.locator(".md-prose").filter({ hasText: "Second chart note." }),
  ).toBeVisible();
  await startChatTurnFrames(page);
  await page.evaluate(() => window.__oneCopy?.streamSecondCopy());
  await nextFrames(page, 12);
  const frames = await stopChatTurnFrames(page);
  expect(frames.length).toBeGreaterThan(0);
  const failures = frames
    .map((frame) =>
      assertTurnFrame(frame, [
        { id: "chart-first", text: "First chart note.", pictures: 0 },
        {
          id: "chart-second",
          text: "Second chart note while the joined turn is live.",
          pictures: 1,
        },
      ]),
    )
    .filter((failure): failure is string => failure !== null);
  expect(failures, failures[0] ?? "every painted frame matched").toEqual([]);
});
