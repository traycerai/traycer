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

test("small text reaches beyond the last 64 served bodies", async ({
  page,
}) => {
  await page.setViewportSize({ width: 1440, height: 2160 });
  await page.goto(
    fixture("courier-old-chat-eye") +
      "?shell&history=new&ahead=20&held&activity=inline&capped",
  );
  await page.waitForFunction(() => window.__eyeProbe?.ready);
  await installFrameReader(page);
  const frames = await page.evaluate(async () => {
    const probe = window.__eyeProbe;
    if (!probe) throw new Error("missing chat");
    const samples: { top: number | undefined; gap: boolean }[] = [];
    const visible = (row: Element) =>
      row.checkVisibility({ checkOpacity: true, checkVisibilityCSS: true });
    const stop = window.__inEveryFrame((frame) => {
      let gap = false;
      for (const row of document.querySelectorAll(
        '[data-testid="chat-transcript-placeholder-row"]',
      )) {
        const { top, bottom } = row.getBoundingClientRect();
        if (top < innerHeight && bottom > 0 && visible(row)) gap = true;
      }
      const line = Array.from(
        document.querySelectorAll('[data-testid="outside-fold"]'),
      ).at(-1);
      const top =
        line?.textContent.includes("899") && visible(line)
          ? line.getBoundingClientRect().top
          : undefined;
      samples[frame] = { top, gap };
    });
    probe.answer();
    while (!probe.indexPending()) await new Promise(requestAnimationFrame);
    for (let i = 0; i < 10; i++) await new Promise(requestAnimationFrame);
    probe.finishIndex();
    while (!samples.some(({ top }) => top !== undefined))
      await new Promise(requestAnimationFrame);
    for (let i = 0; i < 12; i++) await new Promise(requestAnimationFrame);
    stop();
    return samples.filter(Boolean);
  });
  await expect(page.getByText("ok", { exact: true }).first()).toBeInViewport();
  await expect(page.getByTestId("outside-fold").last()).toContainText("899");
  const tops = frames.flatMap(({ top }) => (top === undefined ? [] : [top]));
  expect(frames.some(({ gap }) => gap)).toBe(false);
  expect(Math.max(...tops) - Math.min(...tops)).toBeLessThanOrEqual(1);
});

for (const mode of ["saved-plain", "saved-fold"]) {
  test(`restores a short message from the full index in ${mode}`, async ({
    page,
  }) => {
    await page.setViewportSize({ width: 390, height: 844 });
    await page.goto(
      fixture("courier-old-chat-eye") +
        "?shell&held&history=new&ahead=64&leftAt=slot-95&activity=" +
        mode,
    );
    await page.waitForFunction(() => window.__eyeProbe?.ready);
    await page.evaluate(() => window.__eyeProbe?.answer());
    const saved = page.locator('[data-row-key="slot-95"]');
    await expect(saved).toBeInViewport();
    if (mode === "saved-fold")
      await expect(page.getByTestId("outside-fold")).toContainText("899");
    const samples = await page.evaluate(async () => {
      const positions: number[] = [];
      const gaps: number[] = [];
      for (let frame = 0; frame < 12; frame++) {
        await new Promise(requestAnimationFrame);
        const row = document.querySelector('[data-row-key="slot-95"]');
        const list = row?.closest('[data-testid="chat-messages-scroll"]');
        if (!row || !list) throw new Error("Lost saved row");
        const savedTop = row.getBoundingClientRect().top;
        positions.push(savedTop);
        const box = list.getBoundingClientRect();
        for (const gap of list.querySelectorAll(
          '[data-testid="chat-transcript-placeholder-row"]',
        )) {
          const { top, bottom } = gap.getBoundingClientRect();
          if (
            top < box.bottom &&
            bottom > Math.max(box.top, savedTop) &&
            gap.checkVisibility({
              checkOpacity: true,
              checkVisibilityCSS: true,
            })
          )
            gaps.push(frame);
        }
      }
      return { positions, gaps, reads: window.__eyeProbe?.reads };
    });
    expect(samples.gaps, JSON.stringify(samples.reads)).toEqual([]);
    expect(
      Math.max(...samples.positions) - Math.min(...samples.positions),
    ).toBeLessThanOrEqual(1);
  });
}
