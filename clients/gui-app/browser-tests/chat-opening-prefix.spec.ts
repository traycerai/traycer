import { expect, test } from "@playwright/test";
import { fixture } from "./support/fixtures";
import { installFrameReader } from "./support/painted-frames";

test("the last activity line stays put as the older prefix folds", async ({
  page,
}) => {
  await page.setViewportSize({ width: 1440, height: 933 });
  await page.goto(
    fixture("courier-old-chat-eye") +
      "?shell&history=new&long=1&ahead=64&activity=inline&prefix&held&w=800",
  );
  await page.waitForFunction(() => window.__eyeProbe?.ready);
  // The four rows just above the viewport together exceed their estimates
  // by 30px. Keep their heights independent of text wrapping.
  await page.addStyleTag({
    content:
      '[data-row-key="message-new-extra-2"] { box-sizing: border-box; height: 198px; }',
  });
  await installFrameReader(page);
  const frames = await page.evaluate(async () => {
    const probe = window.__eyeProbe;
    if (!probe) throw new Error("missing chat");
    const samples: { top: number; height: number }[] = [];
    const stop = window.__inEveryFrame((frame) => {
      const row = document.querySelector(
        '[data-row-key^="outside-activity:"][data-row-key*="between"]',
      );
      const list = row?.closest('[data-testid="chat-messages-scroll"]');
      if (
        list &&
        row?.checkVisibility({ checkOpacity: true, checkVisibilityCSS: true })
      ) {
        samples[frame] = {
          top: row.getBoundingClientRect().top,
          height: list.scrollHeight,
        };
      }
    });
    probe.answer();
    let painted = 0;
    while (painted < 12) {
      await new Promise(requestAnimationFrame);
      if (samples.length === 0) continue;
      painted++;
      if (painted === 4) probe.finishIndex();
    }
    stop();
    return samples.filter(Boolean);
  });
  await expect(page.getByTestId("outside-fold").last()).toContainText("598");
  expect(frames[0].height).toBeGreaterThan(frames[frames.length - 1].height);
  const tops = frames.map(({ top }) => top);
  expect(Math.max(...tops) - Math.min(...tops)).toBeLessThanOrEqual(1);
  expect(await page.evaluate(() => window.__eyeProbe?.reads)).toEqual([]);
});
