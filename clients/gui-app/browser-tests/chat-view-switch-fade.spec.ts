import { expect, test, type Page } from "@playwright/test";
import { fixture, nextFrames } from "./support/fixtures.ts";

test.use({ viewport: { width: 1280, height: 800 }, colorScheme: "light" });

interface PaneDropProbe {
  readonly ready: boolean;
  readonly open: () => void;
  readonly setSkin: (skin: boolean) => void;
}

declare global {
  interface Window {
    __paneDrop?: PaneDropProbe;
  }
}

interface TranscriptSnapshot {
  readonly box: {
    readonly x: number;
    readonly y: number;
    readonly width: number;
    readonly height: number;
  };
  readonly scrollTop: number;
  readonly scrollHeight: number;
  readonly clientHeight: number;
  readonly animationName: string;
  readonly animationDuration: string;
  readonly hasFadeClass: boolean;
}

async function openAtEnd(page: Page): Promise<void> {
  await page.goto(`${fixture("chat-pane-file-drop")}?skin=1`);
  await page.waitForFunction(() => window.__paneDrop?.ready === true);
  await page.evaluate(() => {
    window.__paneDrop?.open();
  });
  await expect(page.getByTestId("chat-transcript-container")).toBeVisible();
  // Wait for LegendList to lay out all rows and settle at the end of the transcript.
  await page.waitForFunction(() => {
    const container = document.querySelector(
      '[data-testid="chat-transcript-container"]',
    );
    if (container === null) return false;
    const scroller = Array.from(
      container.querySelectorAll<HTMLElement>("*"),
    ).find((element) => element.scrollHeight > element.clientHeight + 20);
    return scroller !== undefined && scroller.scrollTop > 0;
  });
  await nextFrames(page, 6);
}

async function readTranscriptSnapshot(page: Page): Promise<TranscriptSnapshot> {
  return page.evaluate(() => {
    const container = document.querySelector<HTMLElement>(
      '[data-testid="chat-transcript-container"]',
    );
    if (container === null) {
      throw new Error("chat-transcript-container missing");
    }
    const scroller = Array.from(
      container.querySelectorAll<HTMLElement>("*"),
    ).find((element) => element.scrollHeight > element.clientHeight + 1);
    const rect = container.getBoundingClientRect();
    const style = getComputedStyle(container);
    return {
      box: {
        x: Math.round(rect.x * 10) / 10,
        y: Math.round(rect.y * 10) / 10,
        width: Math.round(rect.width * 10) / 10,
        height: Math.round(rect.height * 10) / 10,
      },
      scrollTop: scroller?.scrollTop ?? 0,
      scrollHeight: scroller?.scrollHeight ?? 0,
      clientHeight: scroller?.clientHeight ?? 0,
      animationName: style.animationName,
      animationDuration: style.animationDuration,
      hasFadeClass: container.classList.contains("transcript-enter-fade"),
    };
  });
}

test.describe("transcript view-switch enter fade at 1280", () => {
  test("fades opacity over 0.15s without moving the container box or scrollTop", async ({
    page,
  }) => {
    await openAtEnd(page);

    // Flip the skin and sample on the first animation frame after React commits
    // the remounted transcript, then sample again after 200 ms once the 150 ms
    // fade has ended.
    const { firstFrame, afterFade } = await page.evaluate(
      async (): Promise<{
        readonly firstFrame: TranscriptSnapshot;
        readonly afterFade: TranscriptSnapshot;
      }> => {
        const snapshot = (): TranscriptSnapshot => {
          const container = document.querySelector<HTMLElement>(
            '[data-testid="chat-transcript-container"]',
          );
          if (container === null) {
            throw new Error("chat-transcript-container missing");
          }
          const scroller = Array.from(
            container.querySelectorAll<HTMLElement>("*"),
          ).find((element) => element.scrollHeight > element.clientHeight + 1);
          const rect = container.getBoundingClientRect();
          const style = getComputedStyle(container);
          return {
            box: {
              x: Math.round(rect.x * 10) / 10,
              y: Math.round(rect.y * 10) / 10,
              width: Math.round(rect.width * 10) / 10,
              height: Math.round(rect.height * 10) / 10,
            },
            scrollTop: scroller?.scrollTop ?? 0,
            scrollHeight: scroller?.scrollHeight ?? 0,
            clientHeight: scroller?.clientHeight ?? 0,
            animationName: style.animationName,
            animationDuration: style.animationDuration,
            hasFadeClass: container.classList.contains("transcript-enter-fade"),
          };
        };

        window.__paneDrop?.setSkin(false);
        await new Promise<void>((resolve) =>
          requestAnimationFrame(() => resolve()),
        );
        const first = snapshot();

        await new Promise<void>((resolve) => setTimeout(resolve, 200));
        await new Promise<void>((resolve) =>
          requestAnimationFrame(() => resolve()),
        );
        const after = snapshot();

        return { firstFrame: first, afterFade: after };
      },
    );

    expect(firstFrame.hasFadeClass).toBe(true);
    expect(firstFrame.animationName).toBe("transcript-enter-fade");
    expect(firstFrame.animationDuration).toBe("0.15s");

    expect(afterFade.hasFadeClass).toBe(false);
    expect(afterFade.animationName).toBe("none");

    expect(firstFrame.scrollHeight).toBeGreaterThan(firstFrame.clientHeight);
    expect(firstFrame.box).toEqual(afterFade.box);
    expect(firstFrame.scrollTop).toBe(afterFade.scrollTop);
  });

  test("plays no animation after a flip when prefers-reduced-motion is reduce", async ({
    page,
  }) => {
    await page.emulateMedia({ reducedMotion: "reduce" });
    await openAtEnd(page);

    const firstFrame = await page.evaluate(
      async (): Promise<TranscriptSnapshot> => {
        window.__paneDrop?.setSkin(false);
        await new Promise<void>((resolve) =>
          requestAnimationFrame(() => resolve()),
        );
        const container = document.querySelector<HTMLElement>(
          '[data-testid="chat-transcript-container"]',
        );
        if (container === null) {
          throw new Error("chat-transcript-container missing");
        }
        const rect = container.getBoundingClientRect();
        const style = getComputedStyle(container);
        return {
          box: {
            x: Math.round(rect.x * 10) / 10,
            y: Math.round(rect.y * 10) / 10,
            width: Math.round(rect.width * 10) / 10,
            height: Math.round(rect.height * 10) / 10,
          },
          scrollTop: 0,
          scrollHeight: 0,
          clientHeight: 0,
          animationName: style.animationName,
          animationDuration: style.animationDuration,
          hasFadeClass: container.classList.contains("transcript-enter-fade"),
        };
      },
    );

    expect(firstFrame.hasFadeClass).toBe(false);
    expect(firstFrame.animationName).toBe("none");
  });

  test("plays no animation on a page reload (first open)", async ({ page }) => {
    await openAtEnd(page);

    await page.reload();
    await page.waitForFunction(() => window.__paneDrop?.ready === true);
    const firstFrame = await page.evaluate(
      async (): Promise<TranscriptSnapshot> => {
        window.__paneDrop?.open();
        await new Promise<void>((resolve) =>
          requestAnimationFrame(() => resolve()),
        );
        const container = document.querySelector<HTMLElement>(
          '[data-testid="chat-transcript-container"]',
        );
        if (container === null) {
          throw new Error("chat-transcript-container missing");
        }
        const rect = container.getBoundingClientRect();
        const style = getComputedStyle(container);
        return {
          box: {
            x: Math.round(rect.x * 10) / 10,
            y: Math.round(rect.y * 10) / 10,
            width: Math.round(rect.width * 10) / 10,
            height: Math.round(rect.height * 10) / 10,
          },
          scrollTop: 0,
          scrollHeight: 0,
          clientHeight: 0,
          animationName: style.animationName,
          animationDuration: style.animationDuration,
          hasFadeClass: container.classList.contains("transcript-enter-fade"),
        };
      },
    );

    expect(firstFrame.hasFadeClass).toBe(false);
    expect(firstFrame.animationName).toBe("none");

    const settled = await readTranscriptSnapshot(page);
    expect(settled.hasFadeClass).toBe(false);
    expect(settled.animationName).toBe("none");
  });
});
