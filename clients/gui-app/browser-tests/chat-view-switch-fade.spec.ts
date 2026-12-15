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

  test("hiding mid-fade cancels the running animation immediately and revealing stays opaque", async ({
    page,
  }) => {
    await openAtEnd(page);

    const result = await page.evaluate(
      async (): Promise<{
        readonly playStateBeforeHide: AnimationPlayState;
        readonly playStateAfterHide: AnimationPlayState;
        readonly runningAfterHide: number;
        readonly opacityAfterReveal: string;
        readonly runningAfterReveal: number;
      }> => {
        const previous = document.querySelector<HTMLElement>(
          '[data-testid="chat-transcript-container"]',
        );
        if (previous === null) {
          throw new Error("chat-transcript-container missing before flip");
        }
        const replacement = await new Promise<HTMLElement>(
          (resolve, reject) => {
            const timeout = setTimeout(() => {
              observer.disconnect();
              reject(new Error("timed out waiting for replacement node"));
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
            window.__paneDrop?.setSkin(false);
            check();
          },
        );
        await new Promise<void>((resolve) =>
          requestAnimationFrame(() => resolve()),
        );
        const fade = replacement.getAnimations().at(0);
        if (fade === undefined) {
          throw new Error("expected a running fade animation after flip");
        }
        const playStateBeforeHide = fade.playState;

        // Hide immediately while the fade is running; wait two frames for React
        // to commit surfaceVisible=false (no wall-clock sleep past 150 ms).
        window.__paneDrop?.setPaneHidden(true);
        await new Promise<void>((resolve) =>
          requestAnimationFrame(() => requestAnimationFrame(() => resolve())),
        );
        const playStateAfterHide = fade.playState;
        const runningAfterHide = replacement
          .getAnimations()
          .filter((animation) => animation.playState === "running").length;

        window.__paneDrop?.setPaneHidden(false);
        await new Promise<void>((resolve) =>
          requestAnimationFrame(() => requestAnimationFrame(() => resolve())),
        );
        const opacityAfterReveal = getComputedStyle(replacement).opacity;
        const runningAfterReveal = replacement
          .getAnimations()
          .filter((animation) => animation.playState === "running").length;

        return {
          playStateBeforeHide,
          playStateAfterHide,
          runningAfterHide,
          opacityAfterReveal,
          runningAfterReveal,
        };
      },
    );

    expect(result.playStateBeforeHide).toBe("running");
    expect(result.playStateAfterHide).toBe("idle");
    expect(result.runningAfterHide).toBe(0);
    expect(result.opacityAfterReveal).toBe("1");
    expect(result.runningAfterReveal).toBe(0);
  });

  test("rapid switches while a fade is running skip new fades until the active fade finishes", async ({
    page,
  }) => {
    await openAtEnd(page);

    const result = await page.evaluate(
      async (): Promise<{
        readonly startsAfterFirst: number;
        readonly overlappedSwitches: number;
        readonly startsAfterOverlapped: number;
        readonly overlappedRunningCounts: ReadonlyArray<number>;
        readonly overlappedOpacities: ReadonlyArray<string>;
        readonly startsAfterFinish: number;
        readonly postFinishRunning: number;
      }> => {
        // Every fade a transcript container has played, collected as it plays:
        // a new fade is a new Animation object on a new container.
        const fades = new Set<Animation>();
        const recordFades = (): number => {
          for (const animation of document.getAnimations()) {
            const target =
              animation.effect instanceof KeyframeEffect
                ? animation.effect.target
                : null;
            if (
              target instanceof HTMLElement &&
              target.dataset.testid === "chat-transcript-container"
            ) {
              fades.add(animation);
            }
          }
          return fades.size;
        };
        const isRunning = (animation: Animation): boolean =>
          animation.playState === "running";
        const waitForReplacement = (
          previous: HTMLElement | null,
          nextSkin: boolean,
        ): Promise<HTMLElement> =>
          new Promise<HTMLElement>((resolve, reject) => {
            const timeout = setTimeout(() => {
              observer.disconnect();
              reject(new Error("timed out waiting for replacement node"));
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
            window.__paneDrop?.setSkin(nextSkin);
            check();
          });

        let skin = true;
        let current = document.querySelector<HTMLElement>(
          '[data-testid="chat-transcript-container"]',
        );
        skin = !skin;
        current = await waitForReplacement(current, skin);
        await new Promise<void>((resolve) =>
          requestAnimationFrame(() => resolve()),
        );

        const firstFade = current.getAnimations().at(0);
        if (firstFade === undefined || !isRunning(firstFade)) {
          throw new Error("expected first switch to start a running fade");
        }
        // Slow the active fade so it remains genuinely `running` across all
        // overlapped switches without depending on wall-clock speed.
        firstFade.playbackRate = 0.01;
        const startsAfterFirst = recordFades();

        const overlappedRunningCounts: number[] = [];
        const overlappedOpacities: string[] = [];
        let overlappedSwitches = 0;
        for (let step = 0; step < 5; step += 1) {
          if (!isRunning(firstFade)) {
            throw new Error(
              `first fade stopped running before overlap switch ${String(step)}`,
            );
          }
          overlappedSwitches += 1;
          skin = !skin;
          current = await waitForReplacement(current, skin);
          await new Promise<void>((resolve) =>
            requestAnimationFrame(() => resolve()),
          );
          overlappedRunningCounts.push(
            current
              .getAnimations()
              .filter((animation) => animation.playState === "running").length,
          );
          overlappedOpacities.push(getComputedStyle(current).opacity);
          recordFades();
        }
        const startsAfterOverlapped = fades.size;

        // Finish the first fade explicitly and let its `finished` handler run.
        firstFade.finish();
        await firstFade.finished;
        await Promise.resolve();

        skin = !skin;
        current = await waitForReplacement(current, skin);
        await new Promise<void>((resolve) =>
          requestAnimationFrame(() => resolve()),
        );
        const startsAfterFinish = recordFades();
        const postFinishRunning = current
          .getAnimations()
          .filter((animation) => animation.playState === "running").length;

        return {
          startsAfterFirst,
          overlappedSwitches,
          startsAfterOverlapped,
          overlappedRunningCounts,
          overlappedOpacities,
          startsAfterFinish,
          postFinishRunning,
        };
      },
    );

    expect(result.startsAfterFirst).toBe(1);
    expect(result.overlappedSwitches).toBe(5);
    expect(result.startsAfterOverlapped).toBe(1);
    expect(result.overlappedRunningCounts).toEqual([0, 0, 0, 0, 0]);
    expect(result.overlappedOpacities).toEqual(["1", "1", "1", "1", "1"]);
    expect(result.startsAfterFinish).toBe(2);
    expect(result.postFinishRunning).toBe(1);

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
