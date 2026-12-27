import { expect, test } from "@playwright/test";
import { settle, transcriptMounted } from "./support/chat-scroll-oracle";
import { fixture } from "./support/fixtures";
import { installFrameReader } from "./support/painted-frames";

test("loading the older part of a Slack fold holds the reply below it in every frame", async ({
  page,
}) => {
  await page.setViewportSize({ width: 900, height: 700 });
  await page.goto(
    `${fixture("chat-scroll-model")}?line=windowed&view=bots&turns=20&outsideMessages=50&botSends=8&botSendLines=4&tailBytes=18000&mountLater=1`,
  );
  await page.waitForFunction(
    () =>
      "__chatScrollProbe" in window &&
      window.__chatScrollProbe.windowState()?.skeletonComplete,
  );
  const anchor = "assistant:turn-bot-send-0";
  await page.evaluate((row) => {
    const probe = window.__chatScrollProbe;
    probe.holdRanges();
    probe.seedSaved({
      mode: "free-scrolling",
      anchorMessageId: row,
      anchorIndex: null,
      offset: 150,
    });
    probe.mountNow();
  }, anchor);
  await transcriptMounted(page);
  await settle(page, 12);
  const line = page.getByTestId("outside-fold");
  await expect(line).toHaveText("Slack · #eng");
  await installFrameReader(page);
  const recording = await page.evaluateHandle((key) => {
    const probe = window.__chatScrollProbe;
    const top = () =>
      document
        .querySelector(`[data-row-key="${key}"] p`)
        ?.getBoundingClientRect().top;
    const start = top();
    if (start === undefined || start < 0 || start > innerHeight)
      throw new Error("Expected a visible bot reply");
    const shifts: number[] = [];
    const stop = window.__inEveryFrame((frame) => {
      shifts[frame] = Math.abs((top() ?? Infinity) - start);
    });
    probe.releaseRanges();
    return () => {
      stop();
      return shifts.slice(1);
    };
  }, anchor);
  await expect(line).toHaveText("Slack · #eng · 50 messages");
  expect((await settle(page, 12)).mode).toBe("free-scrolling");
  const shifts = await recording.evaluate((finish) => finish());
  expect(shifts.length).toBeGreaterThan(1);
  expect(Math.max(...shifts)).toBeLessThanOrEqual(1);
});
