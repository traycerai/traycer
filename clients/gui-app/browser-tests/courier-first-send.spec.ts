import { expect, test, type Page, type TestInfo } from "@playwright/test";

import { fixture, nextFrames } from "./support/fixtures.ts";

interface FirstSendFrameSample {
  readonly present: boolean;
  readonly rowTop: number | null;
  readonly bubbleTop: number | null;
  readonly scrollTop: number;
  readonly scrollHeight: number;
  readonly clientHeight: number;
  readonly courier: boolean;
}

declare global {
  interface Window {
    __firstSendProbe?: {
      readonly streamConnected: () => boolean;
      readonly deliverFirstSnapshot: () => void;
      readonly listBot: () => void;
      readonly replyLines: (lineCount: number) => void;
      readonly appendExchange: () => void;
      readonly startRecording: () => void;
      readonly stopRecording: () => ReadonlyArray<FirstSendFrameSample>;
      readonly sample: () => FirstSendFrameSample;
    };
  }
}

const PROMPT_TEXT = "Check the status of the release branch.";
const POSITION_EPSILON_PX = 0.5;
const BOTTOM_EPSILON_PX = 1;

interface ViewportSpec {
  readonly name: "desktop" | "phone";
  readonly viewport: { readonly width: number; readonly height: number };
  readonly isMobile: boolean;
  readonly hasTouch: boolean;
}

const VIEWPORTS: ReadonlyArray<ViewportSpec> = [
  {
    name: "desktop",
    viewport: { width: 1280, height: 800 },
    isMobile: false,
    hasTouch: false,
  },
  {
    name: "phone",
    viewport: { width: 390, height: 844 },
    isMobile: true,
    hasTouch: true,
  },
];

async function openFixture(
  page: Page,
  order: "record-first" | "chat-first",
  start: "send" | "reopen" | "full",
): Promise<void> {
  await page.goto(
    `${fixture("courier-first-send")}?order=${order}&start=${start}`,
  );
  await expect(page.getByTestId("chat-tile")).toBeVisible();
  await page.waitForFunction(
    () => window.__firstSendProbe?.streamConnected() === true,
  );
}

async function shot(
  page: Page,
  testInfo: TestInfo,
  name: string,
): Promise<void> {
  await page.screenshot({
    path: testInfo.outputPath(`${name}.png`),
    fullPage: true,
  });
}

async function readSample(page: Page): Promise<FirstSendFrameSample> {
  return page.evaluate(() => {
    const probe = window.__firstSendProbe;
    if (probe === undefined) throw new Error("first-send probe missing");
    return probe.sample();
  });
}

for (const vp of VIEWPORTS) {
  test.describe(`${vp.name} (${String(vp.viewport.width)}x${String(vp.viewport.height)})`, () => {
    test.use({
      colorScheme: "light",
      deviceScaleFactor: 1,
      viewport: vp.viewport,
      isMobile: vp.isMobile,
      hasTouch: vp.hasTouch,
    });

    for (const order of ["record-first", "chat-first"] as const) {
      test(`${order}: sent bubble stays fixed at the top from its first visible frame through reply lines`, async ({
        page,
      }, testInfo) => {
        await openFixture(page, order, "send");
        await page.evaluate(() => window.__firstSendProbe?.startRecording());

        await page.evaluate(() =>
          window.__firstSendProbe?.deliverFirstSnapshot(),
        );
        await expect(
          page.getByText(PROMPT_TEXT, { exact: true }),
        ).toBeVisible();
        await nextFrames(page, 6);
        await shot(page, testInfo, "01-first-snapshot");

        let step = 2;
        if (order === "chat-first") {
          await page.evaluate(() => window.__firstSendProbe?.listBot());
          await expect
            .poll(async () => (await readSample(page)).courier)
            .toBe(true);
          await nextFrames(page, 6);
          await shot(page, testInfo, `0${String(step)}-listed`);
          step += 1;
        }

        for (const lineCount of [1, 2, 3]) {
          await page.evaluate(
            (n) => window.__firstSendProbe?.replyLines(n),
            lineCount,
          );
          await expect(
            page.getByText(`Reply line ${String(lineCount)}`),
          ).toBeVisible();
          await nextFrames(page, 6);
          await shot(
            page,
            testInfo,
            `0${String(step)}-reply-${String(lineCount)}`,
          );
          step += 1;
        }

        const frames = await page.evaluate(() => {
          const probe = window.__firstSendProbe;
          if (probe === undefined) throw new Error("first-send probe missing");
          return probe.stopRecording();
        });

        await testInfo.attach("frames.json", {
          body: JSON.stringify(frames, null, 2),
          contentType: "application/json",
        });

        const presentFrames = frames.filter(
          (
            frame,
          ): frame is FirstSendFrameSample & {
            readonly rowTop: number;
            readonly bubbleTop: number;
          } =>
            frame.present && frame.rowTop !== null && frame.bubbleTop !== null,
        );
        expect(presentFrames.length).toBeGreaterThan(0);

        const firstFrame = presentFrames[0];
        if (firstFrame === undefined) {
          throw new Error("no present frames recorded");
        }
        expect(firstFrame.bubbleTop).toBeLessThan(firstFrame.clientHeight / 3);

        for (const frame of presentFrames) {
          expect(
            Math.abs(frame.rowTop - firstFrame.rowTop),
          ).toBeLessThanOrEqual(POSITION_EPSILON_PX);
        }

        if (order === "record-first") {
          for (const frame of presentFrames) {
            expect(
              Math.abs(frame.bubbleTop - firstFrame.bubbleTop),
            ).toBeLessThanOrEqual(POSITION_EPSILON_PX);
          }
        } else {
          // In chat-first, switching from the regular transcript ("YOU · time")
          // to the bots view ("Today" day separator) changes the chrome inside
          // the first row while keeping rowTop fixed; once in the bots view,
          // bubbleTop stays constant through every reply line.
          const courierFrames = presentFrames.filter((frame) => frame.courier);
          expect(courierFrames.length).toBeGreaterThan(0);
          const firstCourierFrame = courierFrames[0];
          if (firstCourierFrame === undefined) {
            throw new Error("no courier frames recorded");
          }
          expect(firstCourierFrame.bubbleTop).toBeLessThan(
            firstCourierFrame.clientHeight / 3,
          );
          for (const frame of courierFrames) {
            expect(
              Math.abs(frame.bubbleTop - firstCourierFrame.bubbleTop),
            ).toBeLessThanOrEqual(POSITION_EPSILON_PX);
          }
        }

        const lastFrame = frames[frames.length - 1];
        expect(lastFrame?.courier).toBe(true);
      });
    }

    test("reopen: sent bubble sits at the same top as a fresh send", async ({
      page,
    }, testInfo) => {
      await openFixture(page, "record-first", "send");
      await page.evaluate(() =>
        window.__firstSendProbe?.deliverFirstSnapshot(),
      );
      await expect(page.getByText(PROMPT_TEXT, { exact: true })).toBeVisible();
      await nextFrames(page, 6);
      const fresh = await readSample(page);
      expect(fresh.present).toBe(true);
      if (fresh.bubbleTop === null) {
        throw new Error("fresh send bubbleTop missing");
      }

      await openFixture(page, "record-first", "reopen");
      await expect(page.getByText(PROMPT_TEXT, { exact: true })).toBeVisible();
      await expect(
        page.getByText("Release branch is clean.", { exact: true }),
      ).toBeVisible();
      await nextFrames(page, 6);
      await shot(page, testInfo, "reopen");

      const reopened = await readSample(page);
      expect(reopened.present).toBe(true);
      if (reopened.bubbleTop === null) {
        throw new Error("reopen bubbleTop missing");
      }
      expect(reopened.bubbleTop).toBeLessThan(reopened.clientHeight / 3);
      expect(
        Math.abs(reopened.bubbleTop - fresh.bubbleTop),
      ).toBeLessThanOrEqual(POSITION_EPSILON_PX);
    });

    test("full pane: starts at the bottom and follows an appended exchange", async ({
      page,
    }, testInfo) => {
      await openFixture(page, "record-first", "full");
      await expect(
        page.getByText("Answer 18: item 18 is ready.", { exact: true }),
      ).toBeVisible();
      await nextFrames(page, 8);
      await shot(page, testInfo, "01-full-initial");

      await expect
        .poll(async () => {
          const s = await readSample(page);
          return (
            s.scrollHeight > s.clientHeight &&
            Math.abs(s.scrollTop - (s.scrollHeight - s.clientHeight)) <=
              BOTTOM_EPSILON_PX
          );
        })
        .toBe(true);

      const before = await readSample(page);
      await page.evaluate(() => window.__firstSendProbe?.appendExchange());
      await expect(
        page.getByText("Answer 19: item 19 is ready.", { exact: true }),
      ).toBeVisible();
      await nextFrames(page, 8);
      await shot(page, testInfo, "02-full-appended");

      await expect
        .poll(async () => {
          const s = await readSample(page);
          return (
            s.scrollHeight > before.scrollHeight &&
            Math.abs(s.scrollTop - (s.scrollHeight - s.clientHeight)) <=
              BOTTOM_EPSILON_PX
          );
        })
        .toBe(true);
    });
  });
}
