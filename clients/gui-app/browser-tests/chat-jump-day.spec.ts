import { expect, test } from "@playwright/test";
import { settle, transcriptMounted } from "./support/chat-scroll-oracle";
import { fixture } from "./support/fixtures";
import { installFrameReader } from "./support/painted-frames";

test("a message jump holds the reply when its day heading moves to an earlier page", async ({
  page,
}) => {
  await page.goto(
    fixture("chat-scroll-model") +
      "?line=windowed&view=bots&turns=20&botSends=500&botSendLines=3&tailBytes=22000&focusedIndex=1",
  );
  await transcriptMounted(page);
  await installFrameReader(page);
  const key = "assistant:turn-bot-send-50";
  const track = await page.evaluateHandle((key) => {
    const probe = window.__chatScrollProbe;
    const ordinal = probe.ordinalOf(key);
    if (ordinal === null) throw new Error("Missing jump target");
    // Deliver the neighbouring page while the jump still owns the view.
    // After settlement the normal reader anchor already holds the reply.
    let resume: (() => void) | null = null;
    Reflect.set(
      window,
      "__holdChatJumpSettlement",
      (_node: HTMLElement, _id: number, settle: () => void) => {
        resume = settle;
        return true;
      },
    );
    const tops: number[] = [];
    const stop = window.__inEveryFrame((frame) => {
      const row = document.querySelector(`[data-row-key="${key}"]`);
      const text = row?.querySelector("p");
      if (text || tops.length)
        tops[frame] = text?.getBoundingClientRect().top ?? NaN;
    });
    probe.holdRanges();
    window.__jumpLandingReview.requestOrdinal(ordinal);
    return {
      requested: () =>
        probe
          .frameLog()
          .some((line) =>
            line.endsWith(`[${String(ordinal)},${String(ordinal)}]`),
          ),
      held: () => resume !== null,
      release() {
        Reflect.deleteProperty(window, "__holdChatJumpSettlement");
        resume?.();
      },
      finish() {
        stop();
        return tops.filter((top) => typeof top === "number");
      },
    };
  }, key);
  await page.waitForFunction((r) => r.requested(), track);
  await page.evaluate(() => {
    window.__chatScrollProbe.releaseRanges();
    window.__chatScrollProbe.holdRanges();
  });
  const heading = page.locator(
    `[data-row-key="${key}"] > span[data-legend-list-anchor-skip]`,
  );
  await expect(heading).toBeInViewport();
  await page.waitForFunction((r) => r.held(), track);
  await page.evaluate(() => window.__chatScrollProbe.releaseRanges());
  await expect(heading).toHaveCount(0);
  await track.evaluate((r) => r.release());
  await page.waitForFunction(
    () => window.__jumpLandingReview.state().reports.length > 0,
  );
  await settle(page, 12);
  const tops = await track.evaluate((r) => r.finish());
  expect(
    await page.evaluate(() =>
      window.__jumpLandingReview.state().reports.map((r) => r.outcome),
    ),
  ).toEqual(["landed"]);
  expect(tops.length).toBeGreaterThan(1);
  expect(Math.max(...tops) - Math.min(...tops)).toBeLessThanOrEqual(1);
});
