import { test, type Page } from "@playwright/test";
import { expectAtRest } from "./support/chat-scroll-oracle";
import { nextFrames } from "./support/fixtures";
import {
  openStreamFor,
  withTimeline,
  scrollBox,
  TAIL,
  stopStream,
} from "./support/chat-scroll-stream";

declare global {
  interface Window {
    /** Written by `watchModeFlips`. */
    __modeFlipsStop?: () => string[];
  }
}

/** Every change of the controller's mode, one line per flip, per frame. */
async function watchModeFlips(page: Page): Promise<() => Promise<string[]>> {
  await page.evaluate(() => {
    const flips: string[] = [];
    const startedAt = performance.now();
    let running = true;
    let last: string | null = null;
    const tick = (): void => {
      if (!running) return;
      const probe = window.__chatScrollProbe;
      const g = probe.geometry();
      const mode = probe.mode();
      if (g !== null && mode !== last) {
        const fromEnd = g.scrollHeight - g.clientHeight - g.scrollTop;
        flips.push(
          `${(performance.now() - startedAt).toFixed(0)}ms ${String(last)} -> ${String(mode)} (fromEnd=${fromEnd.toFixed(0)}px top=${g.scrollTop.toFixed(0)} h=${String(g.scrollHeight)})`,
        );
        last = mode;
      }
      requestAnimationFrame(tick);
    };
    requestAnimationFrame(tick);
    window.__modeFlipsStop = () => {
      running = false;
      return flips;
    };
  });
  return () => page.evaluate(() => window.__modeFlipsStop?.() ?? []);
}

for (const line of ["legacy", "windowed"] as const) {
  test.describe(line, () => {
    const open = openStreamFor(line);

    // ---- B7: the reader moves TOWARD the end while content grows ----

    type ReaderMotion = "wheel";

    /** ~2s of a trackpad: small steps per frame, notches, a momentum tail. */
    async function wheelDownLikeATrackpad(page: Page): Promise<void> {
      const box = await scrollBox(page);
      await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
      for (let i = 0; i < 40; i += 1) {
        await page.mouse.wheel(0, 40);
        await nextFrames(page, 1);
      }
      for (let i = 0; i < 5; i += 1) {
        await page.mouse.wheel(0, 120);
        await page.waitForTimeout(100);
      }
      for (let delta = 60; delta >= 5; delta -= 5) {
        await page.mouse.wheel(0, delta);
        await nextFrames(page, 2);
      }
    }

    const B7_STREAMS = [
      {
        name: "paragraphs 100ms",
        start: (page: Page) =>
          page.evaluate(() =>
            window.__chatScrollProbe.startParagraphStream(100),
          ),
      },
      {
        name: "plain 16ms",
        start: (page: Page) =>
          page.evaluate(() => window.__chatScrollProbe.startStream(16)),
      },
    ];

    for (const motion of ["wheel"] as const satisfies readonly ReaderMotion[]) {
      for (const stream of B7_STREAMS) {
        for (const afterAppendMs of [null, 0, 16, 50, 100, 200]) {
          const when =
            afterAppendMs === null
              ? ""
              : `, ${String(afterAppendMs)}ms after a send`;
          test(`B7 ${motion} toward the end while ${stream.name} streams${when}: still following`, async ({
            page,
          }, testInfo) => {
            await open(page);
            const stopFlips = await watchModeFlips(page);
            try {
              await withTimeline(page, async () => {
                await stream.start(page);
                await nextFrames(page, 12);
                if (afterAppendMs !== null) {
                  await page.evaluate(() =>
                    window.__chatScrollProbe.appendTurn(),
                  );
                  if (afterAppendMs > 0)
                    await page.waitForTimeout(afterAppendMs);
                }
                await wheelDownLikeATrackpad(page);
                await nextFrames(page, 30);
                await stopStream(page);
                await expectAtRest(
                  page,
                  TAIL,
                  "after the reader stopped and the stream ended",
                );
                await stream.start(page);
                await nextFrames(page, 15);
                await stopStream(page);
                await expectAtRest(page, TAIL, "after a second stream");
              });
            } catch (error) {
              const flips = (await stopFlips()).join("\n");
              const message =
                error instanceof Error ? error.message : String(error);
              throw new Error(`${message}\n  MODE FLIPS\n${flips}`);
            }
            const flips = await stopFlips();
            testInfo.annotations.push({
              type: "mode flips",
              description: flips.join(" | "),
            });
          });
        }
      }
    }
  });
}
