import { expect, test, type Page } from "@playwright/test";
import { fixture, nextFrames } from "./support/fixtures.ts";

test.use({ viewport: { width: 1280, height: 800 }, colorScheme: "light" });

interface TranscriptReading {
  readonly box: {
    readonly x: number;
    readonly y: number;
    readonly width: number;
    readonly height: number;
  };
  readonly scrollTop: number;
  readonly scrollHeight: number;
  readonly clientHeight: number;
  readonly bottomGap: number;
  readonly runningAnimations: number;
  readonly opacity: string;
}

async function openAtEnd(page: Page): Promise<void> {
  await page.goto(`${fixture("chat-pane-file-drop")}?skin=1`);
  await page.waitForFunction(() => window.__paneDrop?.ready === true);
  await page.evaluate(() => {
    window.__paneDrop?.open();
  });
  await expect(page.getByTestId("chat-transcript-container")).toBeVisible();
  await page.waitForFunction(() => {
    const scroller = document.querySelector<HTMLElement>(
      '[data-testid="chat-messages-scroll"]',
    );
    return (
      scroller !== null &&
      scroller.scrollHeight > scroller.clientHeight + 20 &&
      scroller.scrollTop > 0
    );
  });
  await nextFrames(page, 6);
}

async function readTranscript(page: Page): Promise<TranscriptReading> {
  return page.evaluate(() => {
    const container = document.querySelector<HTMLElement>(
      '[data-testid="chat-transcript-container"]',
    );
    if (container === null) {
      throw new Error("chat-transcript-container missing");
    }
    const scroller = document.querySelector<HTMLElement>(
      '[data-testid="chat-messages-scroll"]',
    );
    if (scroller === null) {
      throw new Error("chat-messages-scroll missing");
    }
    const rect = container.getBoundingClientRect();
    const style = getComputedStyle(container);
    const runningAnimations = container
      .getAnimations()
      .filter((animation) => animation.playState === "running").length;
    const bottomGap = Math.max(
      0,
      Math.round(
        scroller.scrollHeight - scroller.scrollTop - scroller.clientHeight,
      ),
    );
    return {
      box: {
        x: Math.round(rect.x * 10) / 10,
        y: Math.round(rect.y * 10) / 10,
        width: Math.round(rect.width * 10) / 10,
        height: Math.round(rect.height * 10) / 10,
      },
      scrollTop: Math.round(scroller.scrollTop),
      scrollHeight: scroller.scrollHeight,
      clientHeight: scroller.clientHeight,
      bottomGap,
      runningAnimations,
      opacity: style.opacity,
    };
  });
}

/**
 * Flips the skin, waits for React to replace `chat-transcript-container` with
 * a distinct DOM node, and samples that replacement on its first animation frame.
 */
async function flipAndSampleReplacement(
  page: Page,
  nextSkin: boolean,
): Promise<TranscriptReading> {
  return page.evaluate(async (skin): Promise<TranscriptReading> => {
    const previous = document.querySelector<HTMLElement>(
      '[data-testid="chat-transcript-container"]',
    );
    if (previous === null) {
      throw new Error("chat-transcript-container missing before flip");
    }
    const replacement = await new Promise<HTMLElement>((resolve, reject) => {
      const timeout = setTimeout(() => {
        observer.disconnect();
        reject(new Error("timed out waiting for replacement transcript node"));
      }, 5000);
      const check = (): boolean => {
        const current = document.querySelector<HTMLElement>(
          '[data-testid="chat-transcript-container"]',
        );
        if (current !== null && current !== previous) {
          clearTimeout(timeout);
          observer.disconnect();
          resolve(current);
          return true;
        }
        return false;
      };
      const observer = new MutationObserver(() => {
        check();
      });
      observer.observe(document.body, { childList: true, subtree: true });
      window.__paneDrop?.setSkin(skin);
      check();
    });
    await new Promise<void>((resolve) =>
      requestAnimationFrame(() => resolve()),
    );
    const scroller = document.querySelector<HTMLElement>(
      '[data-testid="chat-messages-scroll"]',
    );
    if (scroller === null) {
      throw new Error("chat-messages-scroll missing after flip");
    }
    const rect = replacement.getBoundingClientRect();
    const style = getComputedStyle(replacement);
    const runningAnimations = replacement
      .getAnimations()
      .filter((animation) => animation.playState === "running").length;
    const bottomGap = Math.max(
      0,
      Math.round(
        scroller.scrollHeight - scroller.scrollTop - scroller.clientHeight,
      ),
    );
    return {
      box: {
        x: Math.round(rect.x * 10) / 10,
        y: Math.round(rect.y * 10) / 10,
        width: Math.round(rect.width * 10) / 10,
        height: Math.round(rect.height * 10) / 10,
      },
      scrollTop: Math.round(scroller.scrollTop),
      scrollHeight: scroller.scrollHeight,
      clientHeight: scroller.clientHeight,
      bottomGap,
      runningAnimations,
      opacity: style.opacity,
    };
  }, nextSkin);
}

test.describe("transcript view-switch enter fade at 1280", () => {
  test("fades the replacement container once without moving its box or follower scroll position", async ({
    page,
  }) => {
    await openAtEnd(page);

    const firstFrame = await flipAndSampleReplacement(page, false);
    expect(firstFrame.runningAnimations).toBe(1);
    expect(firstFrame.scrollHeight).toBeGreaterThan(firstFrame.clientHeight);
    expect(firstFrame.bottomGap).toBe(0);

    await expect
      .poll(async () => (await readTranscript(page)).runningAnimations, {
        timeout: 2000,
      })
      .toBe(0);

    const afterFade = await readTranscript(page);
    expect(afterFade.runningAnimations).toBe(0);
    expect(afterFade.opacity).toBe("1");
    expect(afterFade.bottomGap).toBe(0);
    expect(afterFade.box).toEqual(firstFrame.box);
    expect(afterFade.scrollTop).toBe(firstFrame.scrollTop);
  });

  test("hiding mid-fade cancels it and revealing stays opaque with no running animation", async ({
    page,
  }) => {
    await openAtEnd(page);

    const firstFrame = await flipAndSampleReplacement(page, false);
    expect(firstFrame.runningAnimations).toBe(1);

    // Hide one frame after the switch, wait past the 150 ms duration, then reveal.
    await page.evaluate(async () => {
      window.__paneDrop?.setPaneHidden(true);
      await new Promise<void>((resolve) => setTimeout(resolve, 240));
      window.__paneDrop?.setPaneHidden(false);
      await new Promise<void>((resolve) =>
        requestAnimationFrame(() => resolve()),
      );
    });

    const revealed = await readTranscript(page);
    expect(revealed.opacity).toBe("1");
    expect(revealed.runningAnimations).toBe(0);
  });

  test("ten quick switches never restart a fade from zero while an earlier fade is running", async ({
    page,
  }) => {
    await openAtEnd(page);

    const startedCount = await page.evaluate(async (): Promise<number> => {
      let fadeStarted = 0;
      let skin = true;
      for (let step = 0; step < 10; step += 1) {
        const previous = document.querySelector<HTMLElement>(
          '[data-testid="chat-transcript-container"]',
        );
        skin = !skin;
        const replacement = await new Promise<HTMLElement>(
          (resolve, reject) => {
            const timeout = setTimeout(() => {
              observer.disconnect();
              reject(new Error(`timed out on quick switch ${String(step)}`));
            }, 5000);
            const check = (): boolean => {
              const current = document.querySelector<HTMLElement>(
                '[data-testid="chat-transcript-container"]',
              );
              if (current !== null && current !== previous) {
                clearTimeout(timeout);
                observer.disconnect();
                resolve(current);
                return true;
              }
              return false;
            };
            const observer = new MutationObserver(() => {
              check();
            });
            observer.observe(document.body, { childList: true, subtree: true });
            window.__paneDrop?.setSkin(skin);
            check();
          },
        );
        await new Promise<void>((resolve) =>
          requestAnimationFrame(() => resolve()),
        );
        const running = replacement
          .getAnimations()
          .filter((animation) => animation.playState === "running").length;
        if (running > 0) {
          fadeStarted += 1;
        }
        await new Promise<void>((resolve) => setTimeout(resolve, 30));
      }
      return fadeStarted;
    });

    // At least the first switch fades, and subsequent switches during a running
    // fade skip starting a new animation from opacity 0.
    expect(startedCount).toBeGreaterThanOrEqual(1);
    expect(startedCount).toBeLessThan(10);

    await expect
      .poll(async () => (await readTranscript(page)).runningAnimations, {
        timeout: 2000,
      })
      .toBe(0);
    const settled = await readTranscript(page);
    expect(settled.opacity).toBe("1");
  });

  test("plays no animation after a flip when prefers-reduced-motion is reduce", async ({
    page,
  }) => {
    await page.emulateMedia({ reducedMotion: "reduce" });
    await openAtEnd(page);

    const firstFrame = await flipAndSampleReplacement(page, false);
    expect(firstFrame.runningAnimations).toBe(0);
    expect(firstFrame.opacity).toBe("1");
  });

  test("plays no animation on a page reload (first open)", async ({ page }) => {
    await openAtEnd(page);

    await page.reload();
    await page.waitForFunction(() => window.__paneDrop?.ready === true);
    const firstFrame = await page.evaluate(
      async (): Promise<{
        readonly runningAnimations: number;
        readonly opacity: string;
      }> => {
        window.__paneDrop?.open();
        await new Promise<void>((resolve) =>
          requestAnimationFrame(() => resolve()),
        );
        const container = document.querySelector<HTMLElement>(
          '[data-testid="chat-transcript-container"]',
        );
        if (container === null) {
          throw new Error("chat-transcript-container missing after reload");
        }
        return {
          runningAnimations: container
            .getAnimations()
            .filter((animation) => animation.playState === "running").length,
          opacity: getComputedStyle(container).opacity,
        };
      },
    );

    expect(firstFrame.runningAnimations).toBe(0);
    expect(firstFrame.opacity).toBe("1");
  });
});
