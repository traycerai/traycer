import fs from "node:fs/promises";
import path from "node:path";
import {
  expect,
  test,
  type Browser,
  type Locator,
  type Page,
  type TestInfo,
} from "@playwright/test";

import { centreOf, fixture, nextFrames } from "./support/fixtures.ts";

// A reply's quote takes the reader to the message it answers (fixture
// `src/__tests__/browser/courier-quote-jump.tsx`: the real list, bubbles and
// strips over thirty-two exchanges, the tile's jump parked in the real store
// and resolved by the tile's own resolvers). Early in the chat the bot sends
// three messages in one turn; late in the chat the person's reply quotes the
// MIDDLE one by its id, and the bot's reply quotes an early person message.
// Pressing the strip, or Enter with it focused, brings that message into view
// and flashes it, not the turn's first message; the reader then stays where
// they landed, and the strip keeps its size on hover and focus. Scroll
// position, a flash and real input, so a real browser.

declare global {
  interface Window {
    __quoteJumpProbe?: {
      readonly ready: true;
      readonly jumps: () => ReadonlyArray<{
        readonly kind: string;
        readonly messageId?: string;
        readonly blockId?: string;
      }>;
      readonly landings: () => ReadonlyArray<string>;
      readonly requestJump: (target: {
        readonly kind: string;
        readonly messageId?: string;
        readonly blockId?: string;
        readonly snippet?: string;
        readonly at?: number;
      }) => void;
      readonly requestGlideJump: (target: {
        readonly kind: string;
        readonly messageId?: string;
        readonly blockId?: string;
      }) => void;
      readonly setPanelAnimations: (enabled: boolean) => void;
      readonly appendMessage: (text: string) => void;
      readonly growLastMessage: (extraText: string) => void;
      readonly switchView: (courier: boolean) => void;
      readonly issuedRequests: () => ReadonlyArray<{
        readonly requestId: number;
        readonly messageId: string | null;
        readonly blockId: string | null;
        readonly glide: "conversation" | "detailed" | undefined;
      }>;
      readonly outcomes: () => ReadonlyArray<{
        readonly requestId: number;
        readonly outcome: string;
      }>;
      readonly setPaneVisible: (visible: boolean) => void;
      readonly jumpToEnd: () => void;
    };
    __highlightReplayCapture?: {
      readonly rewindsPerOverlay: ReadonlyArray<ReadonlyArray<number | null>>;
      readonly playStates: () => ReadonlyArray<AnimationPlayState>;
    };
    __glideSampleDone?: Promise<ScrollSampleResult>;
    __glideActionTriggered?: Promise<string | null>;
  }
}

interface ScrollSample {
  readonly frame: number;
  readonly t: number;
  readonly scrollTop: number;
  readonly scrollerHeight: number;
  readonly highlighted: boolean;
  readonly targetHeight: number | null;
  readonly targetTop: number | null;
}

interface TargetMeasurement {
  readonly highlighted: boolean;
  readonly height: number | null;
  readonly top: number | null;
  readonly centreDelta: number | null;
}

interface ScrollSampleResult {
  readonly viewport: number;
  readonly startScrollTop: number;
  readonly endScrollTop: number;
  readonly initialTargetHeight: number | null;
  readonly finalTargetHeight: number | null;
  readonly finalCardCentreDelta: number | null;
  readonly atScrollEdge: boolean;
  readonly motionStartIndex: number;
  readonly requestIssuedAtFrame: number | null;
  readonly motion: ReadonlyArray<number>;
  readonly distinct: ReadonlyArray<number>;
  readonly targetTops: ReadonlyArray<number>;
  readonly samples: ReadonlyArray<ScrollSample>;
  readonly midGlideTriggeredAtFrame: number | null;
  readonly midGlideTriggeredAtScrollTop: number | null;
  readonly midGlideStep2AtFrame: number | null;
  readonly midGlideTriggerError: string | null;
}

const SCROLLER = '[data-testid="chat-messages-scroll"]';
const STRIP = '[data-testid="courier-bubble-quote"]';
/** A strip's name reads what it shows, then where it goes. */
const STRIP_NAME = /,\s*go to message$/u;
/** The person's strip quotes the middle of the bot's three sends in `message-5`. */
const PERSON_STRIP_TEXT = "Release helper";
const BOT_TURN_ROW = "message-5";
const MIDDLE_SEND_ID = "send-2-b";
const FIRST_SEND_ID = "send-2-a";
const MIDDLE_TEXT = /^Answer 2b:/u;
/** The bot's strip quotes person question 3 (row `message-6`). */
const BOT_STRIP_TEXT = "You";
const PERSON_QUESTION_ROW = "message-6";
const PERSON_QUESTION_TEXT = /^Question 3:/u;
/** `?glide=1` targets: near (~1.5 viewports up) and retarget (~2.2 viewports up). */
const NEAR_ROW = "message-52";
const NEAR_STRIP_SNIPPET = "Question 26:";
const FAR_STRIP_SNIPPET = "Answer 2b:";
const RETARGET_ROW = "message-46";
const RETARGET_STRIP_SNIPPET = "Question 23:";
const SHOTS_DIR = process.env.QUOTE_GLIDE_SHOTS_DIR ?? "";
const SHOTS_PREFIX = "after-";
/**
 * The flash's class, as `COURIER_NAVIGATION_HIGHLIGHT_CLASSNAME` spells it
 * (`chat-navigation-highlight.tsx`, which this project's specs cannot import).
 */
const FLASH_CLASSES = ["courier-navigation-highlight"];
const SETTLE_FRAMES = 40;
/** About a second of frames, the reader's wait before judging where they are. */
const HOLD_FRAMES = 60;

async function openGlideFixture(page: Page, extraQuery: string): Promise<void> {
  await page.goto(`${fixture("courier-quote-jump")}?glide=1${extraQuery}`);
  await page.waitForFunction(() => window.__quoteJumpProbe?.ready === true);
  await expect(page.locator(SCROLLER)).toBeVisible();
  await expect(page.locator(STRIP)).toHaveCount(4);
  await nextFrames(page, 4);
}

interface VisibleGlideTargets {
  readonly firstMessageId: string;
  readonly secondMessageId: string;
  readonly startScrollTop: number;
}

async function prepareVisibleGlideTargets(
  page: Page,
): Promise<VisibleGlideTargets> {
  await page.locator(SCROLLER).evaluate((node) => {
    if (!(node instanceof HTMLElement)) throw new Error("no scroller");
    node.scrollTop = Math.max(0, node.scrollHeight - node.clientHeight - 900);
  });
  await nextFrames(page, 10);
  return page
    .locator(SCROLLER)
    .evaluate((node) => {
      if (!(node instanceof HTMLElement)) throw new Error("no scroller");
      const scrollerTop = node.getBoundingClientRect().top;
      const candidates = Array.from(
        node.querySelectorAll<HTMLElement>("[data-message-id]"),
      )
        .map((row) => ({
          messageId: row.dataset.messageId,
          top: row.getBoundingClientRect().top - scrollerTop,
        }))
        .filter(
          (row): row is { messageId: string; top: number } =>
            row.messageId !== undefined && row.top >= 400 && row.top <= 700,
        )
        .sort((left, right) => left.top - right.top);
      const first = candidates.at(0);
      const second = candidates.at(-1);
      if (first === undefined || second === undefined) {
        throw new Error(
          "expected two visible message rows at distinct offsets",
        );
      }
      if (second.top - first.top < 150) {
        throw new Error(
          "expected two visible message rows at distinct offsets",
        );
      }
      return {
        firstMessageId: first.messageId,
        secondMessageId: second.messageId,
        startScrollTop: node.scrollTop,
      };
    })
    .then(async (targets) => {
      await expect(rowOf(page, targets.firstMessageId)).toHaveCount(1);
      await expect(rowOf(page, targets.secondMessageId)).toHaveCount(1);
      return targets;
    });
}

function expectMonotonicMotion(
  values: ReadonlyArray<number>,
  start: number,
  end: number,
): void {
  const direction = Math.sign(end - start);
  expect(direction).not.toBe(0);
  for (let index = 1; index < values.length; index += 1) {
    expect(
      (values[index] - values[index - 1]) * direction,
    ).toBeGreaterThanOrEqual(-0.5);
  }
  for (const value of values) {
    expect((value - end) * direction).toBeLessThanOrEqual(1);
  }
}

function stripContaining(page: Page, snippet: string): Locator {
  return page.locator(STRIP).filter({ hasText: snippet }).first();
}

function dedupeMotion(values: ReadonlyArray<number>): ReadonlyArray<number> {
  const result: number[] = [];
  for (const value of values) {
    const prev = result.at(-1);
    if (prev === undefined || Math.abs(value - prev) > 0.5) {
      result.push(value);
    }
  }
  return result;
}

function longestMovingFrameRun(values: ReadonlyArray<number>): number {
  let currentRun = 0;
  let longestRun = 0;
  for (let index = 1; index < values.length; index += 1) {
    currentRun =
      Math.abs(values[index] - values[index - 1]) > 0.5 ? currentRun + 1 : 0;
    longestRun = Math.max(longestRun, currentRun);
  }
  return longestRun;
}

/**
 * Starts sampling `scrollTop` every animation frame before issuing a request,
 * stopping once `targetSelector` carries the navigation highlight and scroll
 * position has held steady for at least 600 ms (or reaches its timeout).
 */
async function startScrollSampler(
  page: Page,
  options: {
    readonly targetSelector: string;
    readonly startTargetSelector?: string;
    readonly requestMessageId?: string;
    readonly timeoutMs?: number;
    readonly midGlideMode:
      | "none"
      | "retarget"
      | "append-and-grow"
      | "switch-view"
      | "hide-and-show-pane";
    readonly retargetMessageId: string | null;
  },
): Promise<void> {
  await page.evaluate(
    ({
      scrollerSelector,
      targetSelector,
      startTargetSelector,
      requestMessageId,
      midGlideMode,
      retargetMessageId,
      timeoutMs,
    }) => {
      const scroller = document.querySelector(scrollerSelector);
      if (!(scroller instanceof HTMLElement)) throw new Error("no scroller");
      const startScrollTop = scroller.scrollTop;
      const startTime = performance.now();
      const viewport = scroller.clientHeight;
      const issuedRequestCount =
        window.__quoteJumpProbe?.issuedRequests().length ?? 0;
      const readTargetAt = (selector: string): TargetMeasurement => {
        const node = document.querySelector(selector);
        if (!(node instanceof HTMLElement)) {
          return {
            highlighted: false,
            height: null,
            top: null,
            centreDelta: null,
          };
        }
        const rect = node.getBoundingClientRect();
        const scrollerRect = scroller.getBoundingClientRect();
        const top = rect.top - scrollerRect.top;
        const centreDelta = Math.abs(
          top + rect.height / 2 - scrollerRect.height / 2,
        );
        return {
          highlighted:
            node.getAttribute("data-navigation-highlighted") === "true",
          height: rect.height,
          top,
          centreDelta,
        };
      };
      const beforeTarget = readTargetAt(targetSelector);
      const glideStartTarget = readTargetAt(
        startTargetSelector ?? targetSelector,
      );
      let initialTargetHeight = beforeTarget.height;
      const samples: ScrollSample[] = [
        {
          frame: 0,
          t: startTime,
          scrollTop: startScrollTop,
          scrollerHeight: scroller.clientHeight,
          highlighted: beforeTarget.highlighted,
          targetHeight: beforeTarget.height,
          targetTop: beforeTarget.top,
        },
      ];
      let frame = 0;
      let stableSince: number | null = null;
      let prevScrollTop = startScrollTop;
      let consecutiveMovingFrames = 0;
      let midGlideTriggeredAtFrame: number | null = null;
      let midGlideTriggeredAtScrollTop: number | null = null;
      let midGlideStep2AtFrame: number | null = null;
      let midGlideTriggerError: string | null = null;
      let requestIssuedAtFrame: number | null = null;
      let resolveActionTriggered: ((error: string | null) => void) | null =
        null;
      window.__glideActionTriggered = new Promise<string | null>((resolve) => {
        resolveActionTriggered = resolve;
      });

      const triggerFirstMidGlideStep = (scrollTop: number): void => {
        midGlideTriggeredAtFrame = frame;
        midGlideTriggeredAtScrollTop = scrollTop;
        if (midGlideMode === "retarget" && retargetMessageId !== null) {
          window.__quoteJumpProbe?.requestGlideJump({
            kind: "message",
            messageId: retargetMessageId,
          });
          return;
        }
        if (midGlideMode === "append-and-grow") {
          window.__quoteJumpProbe?.appendMessage(
            "Streaming reply line 1: a fresh bot message arrives at the tail while the reader is gliding up to the quoted question.\n\nStreaming reply line 2: more paragraphs expand the bottom of the transcript.",
          );
          return;
        }
        if (midGlideMode === "switch-view") {
          window.__quoteJumpProbe?.switchView(false);
          return;
        }
        if (midGlideMode === "hide-and-show-pane") {
          window.__quoteJumpProbe?.setPaneVisible(false);
          return;
        }
      };

      const maybeTriggerSecondMidGlideStep = (firstStepFrame: number): void => {
        if (midGlideMode === "append-and-grow" && frame >= firstStepFrame + 2) {
          midGlideStep2AtFrame = frame;
          window.__quoteJumpProbe?.growLastMessage(
            "Streaming reply line 3: the reply keeps growing mid-flight with additional lines so the bottom height grows again.",
          );
          return;
        }
        // Shown again by the frame that sampled the pane hidden. Shown from
        // outside the page, it can be back before the next frame, and then no
        // sample holds the hidden pane.
        if (
          midGlideMode === "hide-and-show-pane" &&
          scroller.clientHeight === 0
        ) {
          midGlideStep2AtFrame = frame;
          window.__quoteJumpProbe?.setPaneVisible(true);
        }
      };

      const maybeTriggerMidGlide = (scrollTop: number): void => {
        if (midGlideMode === "none") return;
        if (midGlideTriggeredAtFrame === null && consecutiveMovingFrames > 0) {
          const travel = (glideStartTarget.top ?? 48) - 48;
          const remaining = startScrollTop + travel - scrollTop;
          if (travel <= 0 || remaining < travel * 0.3) {
            midGlideTriggerError =
              "glide reached its first moving frame within 30% of the landing distance";
            resolveActionTriggered?.(midGlideTriggerError);
          } else {
            triggerFirstMidGlideStep(scrollTop);
            resolveActionTriggered?.(null);
            return;
          }
        }
        if (
          midGlideTriggeredAtFrame === null ||
          midGlideStep2AtFrame !== null
        ) {
          return;
        }
        maybeTriggerSecondMidGlideStep(midGlideTriggeredAtFrame);
      };

      const buildResult = (
        endScrollTop: number,
        finalTargetHeight: number | null,
        finalCardCentreDelta: number | null,
      ): ScrollSampleResult => {
        const firstMoveIdx = samples.findIndex(
          (s) => Math.abs(s.scrollTop - startScrollTop) > 0.5,
        );
        let lastMoveIdx = -1;
        for (let i = samples.length - 1; i >= 0; i -= 1) {
          if (Math.abs(samples[i].scrollTop - endScrollTop) > 0.5) {
            lastMoveIdx = i;
            break;
          }
        }
        const motionStartIndex =
          firstMoveIdx === -1 ? 0 : Math.max(0, firstMoveIdx - 1);
        const motion =
          firstMoveIdx === -1
            ? [startScrollTop]
            : samples
                .slice(
                  motionStartIndex,
                  Math.min(
                    samples.length - 1,
                    (lastMoveIdx === -1 ? firstMoveIdx : lastMoveIdx) + 1,
                  ) + 1,
                )
                .map((s) => s.scrollTop);
        const distinct: number[] = [];
        for (const value of motion) {
          const prev = distinct.at(-1);
          if (prev === undefined || Math.abs(value - prev) > 0.5) {
            distinct.push(value);
          }
        }
        const targetTops: number[] = [];
        for (const sample of samples) {
          if (sample.targetTop !== null) {
            targetTops.push(sample.targetTop);
          }
        }
        const atScrollEdge =
          endScrollTop <= 1 ||
          scroller.scrollHeight - endScrollTop - scroller.clientHeight <= 1;
        return {
          viewport,
          startScrollTop,
          endScrollTop,
          initialTargetHeight,
          finalTargetHeight,
          finalCardCentreDelta,
          atScrollEdge,
          motionStartIndex,
          requestIssuedAtFrame,
          motion,
          distinct,
          targetTops,
          samples,
          midGlideTriggeredAtFrame,
          midGlideTriggeredAtScrollTop,
          midGlideStep2AtFrame,
          midGlideTriggerError,
        };
      };

      const updateRequestIssuedFrame = (): void => {
        if (
          requestIssuedAtFrame === null &&
          (window.__quoteJumpProbe?.issuedRequests().length ?? 0) >
            issuedRequestCount
        ) {
          requestIssuedAtFrame = frame;
        }
      };

      const updateTargetHeight = (target: TargetMeasurement): void => {
        if (initialTargetHeight === null && target.height !== null) {
          initialTargetHeight = target.height;
        }
      };

      const updateStableSince = (
        target: TargetMeasurement,
        scrollTop: number,
        now: number,
      ): boolean => {
        const actionStopped =
          midGlideMode === "switch-view" && midGlideTriggeredAtFrame !== null;
        const canHold = target.highlighted || actionStopped;
        if (canHold && Math.abs(scrollTop - prevScrollTop) <= 0.5) {
          stableSince = stableSince ?? now;
        } else {
          stableSince = null;
        }
        return canHold && stableSince !== null && now - stableSince >= 600;
      };

      window.__glideSampleDone = new Promise<ScrollSampleResult>((resolve) => {
        const tick = (): void => {
          frame += 1;
          const now = performance.now();
          const scrollTop = scroller.scrollTop;
          updateRequestIssuedFrame();
          const target = readTargetAt(targetSelector);
          updateTargetHeight(target);
          samples.push({
            frame,
            t: now,
            scrollTop,
            scrollerHeight: scroller.clientHeight,
            highlighted: target.highlighted,
            targetHeight: target.height,
            targetTop: target.top,
          });
          if (Math.abs(scrollTop - prevScrollTop) <= 0.5) {
            consecutiveMovingFrames = 0;
          } else {
            consecutiveMovingFrames += 1;
          }
          const settled = updateStableSince(target, scrollTop, now);
          maybeTriggerMidGlide(scrollTop);
          prevScrollTop = scrollTop;

          if (settled || now - startTime >= timeoutMs) {
            resolve(buildResult(scrollTop, target.height, target.centreDelta));
            return;
          }
          requestAnimationFrame(tick);
        };
        requestAnimationFrame(tick);
        if (requestMessageId !== undefined) {
          window.__quoteJumpProbe?.requestGlideJump({
            kind: "message",
            messageId: requestMessageId,
          });
        }
      });
    },
    {
      scrollerSelector: SCROLLER,
      targetSelector: options.targetSelector,
      startTargetSelector: options.startTargetSelector,
      requestMessageId: options.requestMessageId,
      timeoutMs: options.timeoutMs ?? 6_000,
      midGlideMode: options.midGlideMode,
      retargetMessageId: options.retargetMessageId,
    },
  );
}

/**
 * Installs the frame watcher before requesting the glide in the same page
 * task, then waits for movement on two consecutive animation frames.
 */
async function requestGlideAndWaitForStart(
  page: Page,
  messageId: string,
): Promise<void> {
  await page.evaluate(
    ({ selector, targetMessageId }) =>
      new Promise<void>((resolve, reject) => {
        const node = document.querySelector(selector);
        if (!(node instanceof HTMLElement)) {
          reject(new Error("no scroller"));
          return;
        }
        const startedAt = performance.now();
        let prev = node.scrollTop;
        let consecutive = 0;
        const tick = (): void => {
          const cur = node.scrollTop;
          if (Math.abs(cur - prev) > 0.5) {
            consecutive += 1;
            if (consecutive >= 2) {
              resolve();
              return;
            }
          } else {
            consecutive = 0;
          }
          prev = cur;
          if (performance.now() - startedAt >= 4_000) {
            reject(new Error("timed out waiting for glide to start"));
            return;
          }
          requestAnimationFrame(tick);
        };
        requestAnimationFrame(tick);
        window.__quoteJumpProbe?.requestGlideJump({
          kind: "message",
          messageId: targetMessageId,
        });
      }),
    { selector: SCROLLER, targetMessageId: messageId },
  );
}

function assertMonotonicTargetTops(tops: ReadonlyArray<number>): void {
  expect(tops.length).toBeGreaterThan(0);
  const finalTargetTop = tops[tops.length - 1];
  for (let i = 1; i < tops.length; i += 1) {
    expect(tops[i]).toBeGreaterThanOrEqual(tops[i - 1] - 0.5);
  }
  for (const top of tops) {
    expect(top).toBeLessThanOrEqual(finalTargetTop + 1);
  }
}

function countUnmountedMoveFrames(
  samples: ReadonlyArray<ScrollSample>,
): number {
  let count = 0;
  for (let i = 1; i < samples.length; i += 1) {
    if (
      samples[i].targetTop === null &&
      Math.abs(samples[i].scrollTop - samples[i - 1].scrollTop) > 0.5
    ) {
      count += 1;
    }
  }
  return count;
}

async function assertFarOneDestination(
  page: Page,
  target: Locator,
  result: ScrollSampleResult,
): Promise<void> {
  assertMonotonicTargetTops(result.targetTops);
  expect(countUnmountedMoveFrames(result.samples)).toBeLessThanOrEqual(1);
  expect(
    result.atScrollEdge ||
      (result.finalCardCentreDelta !== null &&
        result.finalCardCentreDelta <= 2),
  ).toBe(true);
  await expect(target).toHaveAttribute("data-navigation-highlighted", "true");
  let lastMovingFrame = 0;
  for (let index = 1; index < result.samples.length; index += 1) {
    if (
      Math.abs(
        result.samples[index].scrollTop - result.samples[index - 1].scrollTop,
      ) > 0.5
    ) {
      lastMovingFrame = index;
    }
  }
  const hold = result.samples.slice(lastMovingFrame + 1);
  expect(hold.length).toBeGreaterThan(1);
  expect(hold[hold.length - 1].t - hold[0].t).toBeGreaterThanOrEqual(600);
  for (const sample of hold) {
    expect(
      Math.abs(sample.scrollTop - result.endScrollTop),
    ).toBeLessThanOrEqual(0.5);
  }
  expect(
    Math.abs((await scrollTopOf(page)) - result.endScrollTop),
  ).toBeLessThanOrEqual(1);
}

async function waitForScrollSettled(
  page: Page,
  holdMs: number,
): Promise<number> {
  return page.evaluate(
    ({ selector, hold }) =>
      new Promise<number>((resolve, reject) => {
        const node = document.querySelector(selector);
        if (!(node instanceof HTMLElement)) throw new Error("no scroller");
        const startedAt = performance.now();
        let prev = node.scrollTop;
        let stableSince: number | null = startedAt;
        const tick = (): void => {
          const now = performance.now();
          const cur = node.scrollTop;
          if (Math.abs(cur - prev) <= 0.5) {
            stableSince = stableSince ?? now;
          } else {
            stableSince = null;
          }
          prev = cur;
          if (stableSince !== null && now - stableSince >= hold) {
            resolve(cur);
            return;
          }
          if (now - startedAt >= 4_000) {
            reject(
              new Error(
                `Scroll did not settle within 4000 ms; last scrollTop was ${String(cur)}`,
              ),
            );
            return;
          }
          requestAnimationFrame(tick);
        };
        requestAnimationFrame(tick);
      }),
    { selector: SCROLLER, hold: holdMs },
  );
}

async function finishScrollSampler(
  page: Page,
  testInfo: TestInfo,
  label: string,
): Promise<ScrollSampleResult> {
  const result = await page.evaluate(async () => {
    const pending = window.__glideSampleDone;
    if (pending === undefined) throw new Error("sampler was not started");
    return pending;
  });
  await testInfo.attach(label, {
    body: JSON.stringify(result, null, 2),
    contentType: "application/json",
  });
  return result;
}

interface GlideCaptureOptions {
  readonly viewport: { readonly width: number; readonly height: number };
  readonly kind: "near" | "far";
  readonly stripSnippet: string;
  readonly touch: boolean;
}

async function recordGlideVideo(
  browser: Browser,
  options: GlideCaptureOptions,
): Promise<void> {
  const videoTempDir = path.join(SHOTS_DIR, `.tmp-video-${options.kind}`);
  await fs.mkdir(videoTempDir, { recursive: true });
  const size = {
    width: options.viewport.width,
    height: options.viewport.height,
  };
  const context = await browser.newContext({
    viewport: size,
    deviceScaleFactor: 1,
    recordVideo: { dir: videoTempDir, size },
  });
  try {
    const shotPage = await context.newPage();
    const video = shotPage.video();
    await openGlideFixture(shotPage, "");
    await shotPage.waitForTimeout(300);
    await stripContaining(shotPage, options.stripSnippet).click();
    await shotPage.waitForTimeout(1_200);
    await shotPage.close();
    if (video !== null) {
      await video.saveAs(
        path.join(SHOTS_DIR, `${SHOTS_PREFIX}${options.kind}.webm`),
      );
    }
  } finally {
    await context.close();
    await fs.rm(videoTempDir, { recursive: true, force: true });
  }
}

async function captureGlideStills(
  browser: Browser,
  options: GlideCaptureOptions,
): Promise<void> {
  const context = await browser.newContext({
    viewport: {
      width: options.viewport.width,
      height: options.viewport.height,
    },
    deviceScaleFactor: 1,
  });
  try {
    const shotPage = await context.newPage();
    await openGlideFixture(shotPage, "");
    const strip = stripContaining(shotPage, options.stripSnippet);
    await shotPage.screenshot({
      path: path.join(SHOTS_DIR, `${SHOTS_PREFIX}${options.kind}-00.png`),
    });
    await strip.click();
    for (let i = 1; i <= 9; i += 1) {
      await shotPage.waitForTimeout(50);
      await shotPage.screenshot({
        path: path.join(
          SHOTS_DIR,
          `${SHOTS_PREFIX}${options.kind}-${String(i).padStart(2, "0")}.png`,
        ),
      });
    }
  } finally {
    await context.close();
  }
}

/**
 * Captures a video and a ~50 ms screenshot sequence for visual inspection ONLY
 * when `QUOTE_GLIDE_SHOTS_DIR` is set in the environment. Each runs in its own
 * fresh browser context so no saved reading position carries over and neither
 * distorts the other or the rAF timing assertions.
 */
async function captureGlideShotsIfRequested(
  browser: Browser,
  options: GlideCaptureOptions,
): Promise<void> {
  if (SHOTS_DIR === "" || options.touch) return;
  await fs.mkdir(SHOTS_DIR, { recursive: true });
  await recordGlideVideo(browser, options);
  await captureGlideStills(browser, options);
}

async function openFixture(page: Page): Promise<void> {
  await page.goto(fixture("courier-quote-jump"));
  await page.waitForFunction(() => window.__quoteJumpProbe?.ready === true);
  await expect(page.locator(SCROLLER)).toBeVisible();
  await expect(page.locator(STRIP)).toHaveCount(2);
  await nextFrames(page, 4);
}

/** The strip that names `author` as the writer of the message it quotes. */
function stripOf(page: Page, author: string): Locator {
  return page
    .locator(STRIP)
    .filter({ has: page.locator(`b:text-is("${author}")`) });
}

/** One send's own bubble within a turn that holds several. */
function blockOf(page: Page, blockId: string): Locator {
  return page.locator(`[data-block-id="${blockId}"]`);
}

function rowOf(page: Page, messageId: string): Locator {
  return page.locator(`${SCROLLER} [data-message-id="${messageId}"]`);
}

async function topOf(target: Locator): Promise<number> {
  const box = await target.boundingBox();
  if (box === null) throw new Error("the element has no layout box");
  return box.y;
}

async function distanceFromEnd(page: Page): Promise<number> {
  return page.evaluate((selector) => {
    const node = document.querySelector(selector);
    if (!(node instanceof HTMLElement)) throw new Error("no scroller");
    return node.scrollHeight - node.scrollTop - node.clientHeight;
  }, SCROLLER);
}

/** Whether the row is wholly inside the list's own frame. */
async function inView(page: Page, row: Locator): Promise<boolean> {
  const frame = await page.locator(SCROLLER).boundingBox();
  const box = await row.boundingBox();
  if (frame === null || box === null) return false;
  return (
    box.y >= frame.y - 1 && box.y + box.height <= frame.y + frame.height + 1
  );
}

async function press(
  page: Page,
  strip: Locator,
  touch: boolean,
): Promise<void> {
  if (touch) {
    const at = await centreOf(strip);
    await page.touchscreen.tap(at.x, at.y);
    await expect(page.getByTestId("courier-focus")).toHaveCount(0);
  } else {
    await strip.click();
  }
}

/**
 * The row is flashed in the product's own classes, then, once the list has
 * settled, held where it landed: its top does not move over about a second,
 * and the list is not taken back to its end.
 */
async function expectLandedAndHeld(page: Page, row: Locator): Promise<void> {
  await expect(row).toHaveAttribute("data-navigation-highlighted", "true");
  for (const name of FLASH_CLASSES) {
    await expect(row).toHaveClass(
      new RegExp(`(^|\\s)${escapeRegExp(name)}(\\s|$)`, "u"),
    );
  }
  await expect.poll(() => inView(page, row)).toBe(true);
  await nextFrames(page, SETTLE_FRAMES);
  const landedTop = await topOf(row);
  const landedDistance = await distanceFromEnd(page);
  expect(landedDistance).toBeGreaterThan(400);

  await nextFrames(page, HOLD_FRAMES);

  expect(Math.abs((await topOf(row)) - landedTop)).toBeLessThanOrEqual(1);
  expect(await distanceFromEnd(page)).toBeGreaterThan(400);
  expect(await inView(page, row)).toBe(true);
}

async function scrollTopOf(page: Page): Promise<number> {
  return page.evaluate((selector) => {
    const node = document.querySelector(selector);
    if (!(node instanceof HTMLElement)) throw new Error("no scroller");
    return node.scrollTop;
  }, SCROLLER);
}

/**
 * A keyboard jump hands focus to the bubble it landed on, so the next Tab
 * goes to that bubble's own Reply, not to the top of the conversation (on a
 * phone, Enter on the bubble opens its actions with Reply focused), and the
 * list does not move under the reader.
 */
async function expectFocusLandedOn(
  page: Page,
  root: Locator,
  touch: boolean,
): Promise<void> {
  const bubble = root.locator('[tabindex="-1"], [tabindex="0"]').first();
  await expect(bubble).toBeFocused();
  const before = await scrollTopOf(page);

  await page.keyboard.press(touch ? "Enter" : "Tab");
  await nextFrames(page, 10);

  if (touch) {
    // On a phone its actions open in the focus menu over the list: Reply is first.
    await expect(
      page
        .getByTestId("courier-focus-menu")
        .getByRole("menuitem", { name: "Reply" }),
    ).toBeFocused();
    expect(Math.abs((await scrollTopOf(page)) - before)).toBeLessThanOrEqual(1);
    return;
  }
  const onItsReply = await bubble.evaluate((node, selector) => {
    const scroller = node.closest(selector);
    if (scroller === null) throw new Error("no scroller");
    const replies = [...scroller.querySelectorAll("button")].filter(
      (button) =>
        button.getAttribute("aria-label") === "Reply" ||
        button.textContent.trim() === "Reply",
    );
    const next = replies.find(
      (button) =>
        (node.compareDocumentPosition(button) &
          Node.DOCUMENT_POSITION_FOLLOWING) !==
        0,
    );
    return next !== undefined && next === document.activeElement;
  }, SCROLLER);
  expect(onItsReply).toBe(true);
  expect(Math.abs((await scrollTopOf(page)) - before)).toBeLessThanOrEqual(1);
}

function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\/]/gu, "\\$&");
}

const LAYOUTS = [
  { name: "desktop", width: 1280, height: 800, touch: false },
  { name: "phone 390", width: 390, height: 844, touch: true },
] as const;

for (const layout of LAYOUTS) {
  test.describe(layout.name, () => {
    test.use({
      viewport: { width: layout.width, height: layout.height },
      isMobile: layout.touch,
      hasTouch: layout.touch,
      deviceScaleFactor: 1,
    });

    test("both strips are buttons that say where they go", async ({ page }) => {
      await openFixture(page);

      const person = stripOf(page, PERSON_STRIP_TEXT);
      const bot = stripOf(page, BOT_STRIP_TEXT);

      await expect(page.getByRole("button", { name: STRIP_NAME })).toHaveCount(
        2,
      );
      await expect(person).toHaveAccessibleName(
        /^Release helper\s*:\s*Answer 2b:.*,\s*go to message$/u,
      );
      await expect(bot).toHaveAccessibleName(
        /^You\s*:\s*Question 3:.*,\s*go to message$/u,
      );
      await expect(person).toContainText(/^Release helper: Answer 2b:/u);
      await expect(bot).toContainText(/^You: Question 3:/u);
    });

    test("pressing the person's strip brings the middle of the bot's three sends into view, flashed, and leaves the reader there", async ({
      page,
    }) => {
      await openFixture(page);
      // The quoted turn is far above the reader, not on screen.
      await expect(rowOf(page, BOT_TURN_ROW)).toHaveCount(0);

      await press(page, stripOf(page, PERSON_STRIP_TEXT), layout.touch);

      await expect(page.getByText(MIDDLE_TEXT).first()).toBeVisible();
      const targetBlock = blockOf(page, MIDDLE_SEND_ID);
      await expect(targetBlock).toHaveAttribute(
        "data-navigation-highlighted",
        "true",
      );
      const overlayLayers = await targetBlock.evaluate((node) => {
        const host = getComputedStyle(node);
        const before = getComputedStyle(node, "::before");
        const after = getComputedStyle(node, "::after");
        return {
          isolation: host.isolation,
          beforeZIndex: before.zIndex,
          beforeBg: before.backgroundColor,
          afterBg: after.backgroundColor,
          afterShadow: after.boxShadow,
        };
      });
      expect(overlayLayers.isolation).toBe("isolate");
      expect(overlayLayers.beforeZIndex).toBe("-1");
      expect(overlayLayers.beforeBg).not.toBe("rgba(0, 0, 0, 0)");
      expect(overlayLayers.afterBg).toBe("rgba(0, 0, 0, 0)");
      expect(overlayLayers.afterShadow).not.toBe("none");
      await expectLandedAndHeld(page, targetBlock);
      // The highlight hugs the bubble itself and keeps the message text at
      // full opacity instead of dimming it.
      const [blockBox, bubbleBox] = await Promise.all([
        targetBlock.boundingBox(),
        targetBlock.locator("[data-courier-bubble-box]").boundingBox(),
      ]);
      if (blockBox === null || bubbleBox === null) {
        throw new Error(
          "expected layout boxes for highlighted block and bubble",
        );
      }
      expect(Math.abs(blockBox.width - bubbleBox.width)).toBeLessThanOrEqual(1);
      expect(
        Math.abs(blockBox.x + blockBox.width - (bubbleBox.x + bubbleBox.width)),
      ).toBeLessThanOrEqual(1);
      expect(
        await targetBlock.evaluate((node) => getComputedStyle(node).opacity),
      ).toBe("1");
      // Not the first message of the turn it is in.
      await expect(blockOf(page, FIRST_SEND_ID)).not.toHaveAttribute(
        "data-navigation-highlighted",
        "true",
      );
      const jumps = await page.evaluate(() => window.__quoteJumpProbe?.jumps());
      expect(jumps).toEqual([{ kind: "block", blockId: MIDDLE_SEND_ID }]);
      expect(
        await page.evaluate(() => window.__quoteJumpProbe?.landings()),
      ).toEqual([BOT_TURN_ROW]);
    });

    test("pressing the bot's strip brings the person's message it answers into view, flashed, and leaves the reader there", async ({
      page,
    }) => {
      await openFixture(page);
      await expect(rowOf(page, PERSON_QUESTION_ROW)).toHaveCount(0);

      await press(page, stripOf(page, BOT_STRIP_TEXT), layout.touch);

      await expect(page.getByText(PERSON_QUESTION_TEXT).first()).toBeVisible();
      const personRow = rowOf(page, PERSON_QUESTION_ROW);
      await expect(personRow).toHaveAttribute(
        "data-navigation-highlighted",
        "true",
      );
      const personSurfaceLayers = await personRow
        .locator('[data-courier-highlight-surface="person"]')
        .evaluate((node) => ({
          beforeContent: getComputedStyle(node, "::before").content,
          afterShadow: getComputedStyle(node, "::after").boxShadow,
        }));
      expect(personSurfaceLayers.beforeContent).toBe("none");
      expect(personSurfaceLayers.afterShadow).not.toBe("none");
      await expectLandedAndHeld(page, personRow);
      const jumps = await page.evaluate(() => window.__quoteJumpProbe?.jumps());
      expect(jumps).toEqual([
        { kind: "message", messageId: PERSON_QUESTION_ROW },
      ]);
    });

    test("Enter on a focused strip does the same, and focus lands on the middle send", async ({
      page,
    }) => {
      await openFixture(page);
      const strip = stripOf(page, PERSON_STRIP_TEXT);
      await strip.focus();
      await expect(strip).toBeFocused();

      await page.keyboard.press("Enter");

      await expectLandedAndHeld(page, blockOf(page, MIDDLE_SEND_ID));
      await expectFocusLandedOn(
        page,
        blockOf(page, MIDDLE_SEND_ID),
        layout.touch,
      );
    });

    test("Enter on the bot's focused strip lands on the person's message, and focus with it", async ({
      page,
    }) => {
      await openFixture(page);
      const strip = stripOf(page, BOT_STRIP_TEXT);
      await strip.focus();
      await expect(strip).toBeFocused();

      await page.keyboard.press("Enter");

      await expectLandedAndHeld(page, rowOf(page, PERSON_QUESTION_ROW));
      await expectFocusLandedOn(
        page,
        rowOf(page, PERSON_QUESTION_ROW),
        layout.touch,
      );
    });

    test("a strip keeps the same size at rest, on hover and with focus", async ({
      page,
    }, testInfo) => {
      await openFixture(page);
      for (const author of [PERSON_STRIP_TEXT, BOT_STRIP_TEXT]) {
        const strip = stripOf(page, author);
        const rest = await strip.boundingBox();
        if (rest === null) throw new Error("the strip has no layout box");

        if (!layout.touch) {
          await strip.hover();
          await nextFrames(page, 20);
          expect(await strip.boundingBox()).toEqual(rest);
        }

        await strip.focus();
        await expect(strip).toBeFocused();
        await nextFrames(page, 20);
        const focused = await strip.boundingBox();
        if (focused === null) throw new Error("the strip has no layout box");
        expect(focused.width).toBe(rest.width);
        expect(focused.height).toBe(rest.height);
        expect(focused.x).toBe(rest.x);
        if (layout.touch) {
          // On a phone a bubble with focus in it opens its action line, which
          // grows the list under a reader at its end: the strip moves up by
          // that much, and does not change size. Recorded, not asserted.
          testInfo.annotations.push({
            type: `${author} strip moved on focus`,
            description: `${String(focused.y - rest.y)}px`,
          });
        } else {
          expect(focused.y).toBe(rest.y);
        }
        await strip.blur();
        await nextFrames(page, 10);
      }
    });

    test("pressing a near quote glides smoothly in one direction without overshoot or row height shift", async ({
      page,
      browser,
    }, testInfo) => {
      await openGlideFixture(page, "");
      const targetRow = rowOf(page, NEAR_ROW);
      const strip = stripContaining(page, NEAR_STRIP_SNIPPET);

      await startScrollSampler(page, {
        targetSelector: `${SCROLLER} [data-message-id="${NEAR_ROW}"]`,
        midGlideMode: "none",
        retargetMessageId: null,
      });
      await press(page, strip, layout.touch);
      const result = await finishScrollSampler(
        page,
        testInfo,
        `near-glide-${layout.name}`,
      );

      // Truly a near jump: moved upward within 3 viewport heights.
      const travel = result.startScrollTop - result.endScrollTop;
      expect(travel).toBeGreaterThan(result.viewport * 0.5);
      expect(travel).toBeLessThanOrEqual(result.viewport * 3);
      // More than 3 frames of motion (at least 5 distinct scroll positions).
      expect(result.distinct.length).toBeGreaterThan(4);
      // Scrolling UP to an older message moves the target DOWN on screen:
      // monotonic (only increasing) and never overshooting the final top.
      expect(result.targetTops.length).toBeGreaterThan(0);
      const finalTargetTop = result.targetTops[result.targetTops.length - 1];
      for (let i = 1; i < result.targetTops.length; i += 1) {
        expect(result.targetTops[i]).toBeGreaterThanOrEqual(
          result.targetTops[i - 1] - 0.5,
        );
      }
      for (const top of result.targetTops) {
        expect(top).toBeLessThanOrEqual(finalTargetTop + 1);
      }

      await expect(targetRow).toHaveAttribute(
        "data-navigation-highlighted",
        "true",
      );
      expect(await inView(page, targetRow)).toBe(true);
      expect(result.initialTargetHeight).not.toBeNull();
      expect(result.finalTargetHeight).not.toBeNull();
      expect(
        Math.abs(
          (result.finalTargetHeight ?? 0) - (result.initialTargetHeight ?? 0),
        ),
      ).toBeLessThanOrEqual(1);

      await captureGlideShotsIfRequested(browser, {
        viewport: { width: layout.width, height: layout.height },
        kind: "near",
        stripSnippet: NEAR_STRIP_SNIPPET,
        touch: layout.touch,
      });
    });

    if (!layout.touch) {
      test("a laid-out on-screen message starts gliding without an instant step", async ({
        page,
      }, testInfo) => {
        await page.clock.install({ time: new Date("2026-01-01T00:00:00Z") });
        await openGlideFixture(page, "");
        const targets = await prepareVisibleGlideTargets(page);
        const targetRow = rowOf(page, targets.secondMessageId);
        const pauseAt = await page.evaluate(() => Date.now() + 10_000);
        await page.clock.pauseAt(new Date(pauseAt));
        await startScrollSampler(page, {
          targetSelector: `${SCROLLER} [data-message-id="${targets.secondMessageId}"]`,
          requestMessageId: targets.secondMessageId,
          midGlideMode: "none",
          retargetMessageId: null,
        });
        // Advance requestAnimationFrame at the browser clock's fixed cadence,
        // with wall-clock synchronization paused before the request, so runner
        // load cannot turn a normal first frame into a late sample.
        await page.clock.runFor(1_000);
        await page.clock.resume();
        const result = await finishScrollSampler(
          page,
          testInfo,
          "near-ready-no-instant-step",
        );

        const travel = result.endScrollTop - targets.startScrollTop;
        expect(travel).toBeGreaterThanOrEqual(300);
        expect(result.motion.length).toBeGreaterThan(1);
        expect(Math.abs(result.motion[1] - result.motion[0])).toBeLessThan(
          travel * 0.25,
        );
        expectMonotonicMotion(
          result.motion,
          result.startScrollTop,
          result.endScrollTop,
        );
        expect(result.distinct.length).toBeGreaterThan(4);
        await expect(targetRow).toHaveAttribute(
          "data-navigation-highlighted",
          "true",
        );
      });
    }

    for (const entry of [
      {
        label: "Question 23",
        snippet: RETARGET_STRIP_SNIPPET,
        rowId: RETARGET_ROW,
      },
      {
        label: "Question 26",
        snippet: NEAR_STRIP_SNIPPET,
        rowId: NEAR_ROW,
      },
    ]) {
      test(`Enter on a focused unmounted near quote (${entry.label}) lands focus on the answered bubble`, async ({
        page,
      }) => {
        await openGlideFixture(page, "");
        const targetRow = rowOf(page, entry.rowId);
        await expect(targetRow).toHaveCount(0);
        const strip = stripContaining(page, entry.snippet);
        await strip.focus();
        await expect(strip).toBeFocused();

        await page.keyboard.press("Enter");

        await expect(targetRow).toHaveAttribute(
          "data-navigation-highlighted",
          "true",
        );
        await waitForScrollSettled(page, 600);
        const bubble = targetRow.locator("[data-courier-bubble-box]").first();
        await expect(bubble).toBeFocused();

        if (layout.touch) {
          await expectFocusLandedOn(page, targetRow, true);
          return;
        }
        const before = await scrollTopOf(page);
        await page.keyboard.press("Tab");
        await nextFrames(page, 10);
        const stayedInRow = await targetRow.evaluate((row) =>
          row.contains(document.activeElement),
        );
        expect(stayedInRow).toBe(true);
        expect(
          Math.abs((await scrollTopOf(page)) - before),
        ).toBeLessThanOrEqual(4);
      });
    }

    test("pressing a warm tall quoted card glides monotonically to its centre and holds", async ({
      page,
    }, testInfo) => {
      await openGlideFixture(page, "&tallCard=75");
      const targetBlock = blockOf(page, MIDDLE_SEND_ID);
      const strip = stripContaining(page, FAR_STRIP_SNIPPET);

      // First visit warms row/card measurements.
      await press(page, strip, layout.touch);
      await expect(targetBlock).toHaveAttribute(
        "data-navigation-highlighted",
        "true",
      );
      await waitForScrollSettled(page, 600);

      // Return to the tail before the measured warm press.
      await page.evaluate(() => {
        window.__quoteJumpProbe?.jumpToEnd();
      });
      await expect.poll(() => distanceFromEnd(page)).toBeLessThanOrEqual(2);
      await expect(strip).toBeVisible();
      await nextFrames(page, 4);

      await startScrollSampler(page, {
        targetSelector: `[data-block-id="${MIDDLE_SEND_ID}"]`,
        midGlideMode: "none",
        retargetMessageId: null,
      });
      await press(page, strip, layout.touch);
      const result = await finishScrollSampler(
        page,
        testInfo,
        `far-tall-warm-${layout.name}`,
      );

      expect(result.distinct.length).toBeGreaterThan(4);
      await assertFarOneDestination(page, targetBlock, result);
    });

    test("a cold far quote with a capped slice lands without a glide", async ({
      page,
    }, testInfo) => {
      const pageErrors: string[] = [];
      page.on("pageerror", (error) => pageErrors.push(error.message));
      await openGlideFixture(page, "&heightCap=12500&cold=46");
      await startScrollSampler(page, {
        targetSelector: `[data-block-id="${MIDDLE_SEND_ID}"]`,
        timeoutMs: 4_000,
        midGlideMode: "none",
        retargetMessageId: null,
      });
      await page.evaluate(() => {
        window.__quoteJumpProbe?.requestGlideJump({
          kind: "block",
          blockId: "send-2-b",
        });
      });
      const result = await finishScrollSampler(
        page,
        testInfo,
        `far-cold-no-glide-${layout.name}`,
      );
      const request = await page.evaluate(() =>
        window.__quoteJumpProbe
          ?.issuedRequests()
          .find((issued) => issued.blockId === "send-2-b"),
      );
      expect(request).toMatchObject({ blockId: "send-2-b" });
      expect(request?.glide).toBeUndefined();

      // The capped cold landing misses on main in this fixture.
      expect(result.requestIssuedAtFrame).not.toBeNull();
      const issueFrame = result.requestIssuedAtFrame ?? 0;
      const frames = result.samples
        .filter((sample) => sample.frame >= issueFrame)
        .map((sample) => sample.scrollTop);
      expect(longestMovingFrameRun(frames)).toBeLessThan(3);
      await expect(page.locator(SCROLLER)).toBeVisible();
      expect(pageErrors).toEqual([]);
    });
  });
}

test.describe("reply quote glide motion", () => {
  test.use({ viewport: { width: 1280, height: 800 } });

  test("pressing a far quote takes an instant step then glides into the highlighted target", async ({
    page,
    browser,
  }, testInfo) => {
    await openGlideFixture(page, "");
    const targetBlock = blockOf(page, MIDDLE_SEND_ID);
    const strip = stripContaining(page, FAR_STRIP_SNIPPET);

    await startScrollSampler(page, {
      targetSelector: `[data-block-id="${MIDDLE_SEND_ID}"]`,
      midGlideMode: "none",
      retargetMessageId: null,
    });
    await strip.click();
    const result = await finishScrollSampler(page, testInfo, "far-glide");

    const travel = result.startScrollTop - result.endScrollTop;
    expect(travel).toBeGreaterThan(result.viewport * 3);

    // Find the largest single-frame drop (the instant approach step).
    let maxDrop = 0;
    let maxDropIdx = 0;
    for (let i = 1; i < result.motion.length; i += 1) {
      const drop = result.motion[i - 1] - result.motion[i];
      if (drop > maxDrop) {
        maxDrop = drop;
        maxDropIdx = i;
      }
    }
    expect(maxDrop).toBeGreaterThan(result.viewport);

    // After the instant step, a few frames of smooth motion in the same
    // direction (target moves DOWN on screen) with no overshoot, centred on the
    // card and held after settlement.
    const tail = result.motion.slice(maxDropIdx);
    const tailDistinct = dedupeMotion(tail);
    expect(tailDistinct.length).toBeGreaterThanOrEqual(3);
    const afterStepTargetTops: number[] = [];
    for (const sample of result.samples.slice(
      result.motionStartIndex + maxDropIdx,
    )) {
      if (sample.targetTop !== null) {
        afterStepTargetTops.push(sample.targetTop);
      }
    }
    assertMonotonicTargetTops(afterStepTargetTops);
    await assertFarOneDestination(page, targetBlock, result);
    expect(await inView(page, targetBlock)).toBe(true);

    await captureGlideShotsIfRequested(browser, {
      viewport: { width: 1280, height: 800 },
      kind: "far",
      stripSnippet: FAR_STRIP_SNIPPET,
      touch: false,
    });
  });

  test("with reduced motion on, a near quote lands within one or two frames with the highlight", async ({
    page,
  }, testInfo) => {
    await page.emulateMedia({ reducedMotion: "reduce" });
    await openGlideFixture(page, "");
    const targetRow = rowOf(page, NEAR_ROW);
    const strip = stripContaining(page, NEAR_STRIP_SNIPPET);

    await startScrollSampler(page, {
      targetSelector: `${SCROLLER} [data-message-id="${NEAR_ROW}"]`,
      midGlideMode: "none",
      retargetMessageId: null,
    });
    await strip.click();
    const result = await finishScrollSampler(
      page,
      testInfo,
      "near-reduced-motion",
    );

    expect(result.startScrollTop - result.endScrollTop).toBeGreaterThan(
      result.viewport * 0.5,
    );
    expect(result.distinct.length).toBeLessThanOrEqual(3);
    await expect(targetRow).toHaveAttribute(
      "data-navigation-highlighted",
      "true",
    );
    expect(await inView(page, targetRow)).toBe(true);
  });

  test("with Panel animations off, a near quote lands within one or two frames with the highlight", async ({
    page,
  }, testInfo) => {
    await openGlideFixture(page, "&panelAnimations=0");
    const targetRow = rowOf(page, NEAR_ROW);
    const strip = stripContaining(page, NEAR_STRIP_SNIPPET);

    await startScrollSampler(page, {
      targetSelector: `${SCROLLER} [data-message-id="${NEAR_ROW}"]`,
      midGlideMode: "none",
      retargetMessageId: null,
    });
    await strip.click();
    const result = await finishScrollSampler(
      page,
      testInfo,
      "near-panel-animations-off",
    );

    expect(result.startScrollTop - result.endScrollTop).toBeGreaterThan(
      result.viewport * 0.5,
    );
    expect(result.distinct.length).toBeLessThanOrEqual(3);
    await expect(targetRow).toHaveAttribute(
      "data-navigation-highlighted",
      "true",
    );
    expect(await inView(page, targetRow)).toBe(true);
  });

  test("retargeting a running glide to a second message does not snap back", async ({
    page,
  }, testInfo) => {
    await openGlideFixture(page, "");
    const targets = await prepareVisibleGlideTargets(page);
    const secondRow = rowOf(page, targets.secondMessageId);

    await startScrollSampler(page, {
      targetSelector: `${SCROLLER} [data-message-id="${targets.secondMessageId}"]`,
      startTargetSelector: `${SCROLLER} [data-message-id="${targets.firstMessageId}"]`,
      requestMessageId: targets.firstMessageId,
      midGlideMode: "retarget",
      retargetMessageId: targets.secondMessageId,
    });
    const result = await finishScrollSampler(
      page,
      testInfo,
      "mid-glide-retarget",
    );

    expect(result.midGlideTriggerError).toBeNull();
    expect(result.midGlideTriggeredAtFrame).not.toBeNull();
    expect(result.endScrollTop - targets.startScrollTop).toBeGreaterThanOrEqual(
      300,
    );
    expectMonotonicMotion(
      result.motion,
      result.startScrollTop,
      result.endScrollTop,
    );
    await expect(secondRow).toHaveAttribute(
      "data-navigation-highlighted",
      "true",
    );
    expect(await inView(page, secondRow)).toBe(true);
    await expect(
      page.locator(
        `${SCROLLER} [data-message-id="${targets.firstMessageId}"][data-navigation-highlighted="true"]`,
      ),
    ).toHaveCount(0);

    await nextFrames(page, HOLD_FRAMES);
    expect(await inView(page, secondRow)).toBe(true);
    expect(
      Math.abs((await scrollTopOf(page)) - result.endScrollTop),
    ).toBeLessThanOrEqual(1);
  });

  test("a new message appended and growing at the bottom mid-glide does not pull the glide off target", async ({
    page,
  }, testInfo) => {
    await openGlideFixture(page, "");
    const targets = await prepareVisibleGlideTargets(page);
    const targetRow = rowOf(page, targets.secondMessageId);

    await startScrollSampler(page, {
      targetSelector: `${SCROLLER} [data-message-id="${targets.secondMessageId}"]`,
      requestMessageId: targets.secondMessageId,
      midGlideMode: "append-and-grow",
      retargetMessageId: null,
    });
    const result = await finishScrollSampler(
      page,
      testInfo,
      "mid-glide-append-grow",
    );

    expect(result.midGlideTriggerError).toBeNull();
    expect(result.midGlideTriggeredAtFrame).not.toBeNull();
    expect(result.endScrollTop - targets.startScrollTop).toBeGreaterThanOrEqual(
      300,
    );
    expectMonotonicMotion(
      result.motion,
      result.startScrollTop,
      result.endScrollTop,
    );
    expect(result.midGlideTriggeredAtScrollTop).not.toBeNull();
    expect(result.midGlideStep2AtFrame).not.toBeNull();
    // The append must have fired strictly mid-flight (before arrival) and
    // motion must have continued for at least 3 more distinct positions.
    const appendTop = result.midGlideTriggeredAtScrollTop ?? 0;
    expect(appendTop).toBeGreaterThan(result.startScrollTop + 0.5);
    expect(appendTop).toBeLessThan(result.endScrollTop - 5);
    const afterAppendTops = result.samples
      .slice(result.midGlideTriggeredAtFrame ?? 0)
      .map((s) => s.scrollTop);
    expect(dedupeMotion(afterAppendTops).length).toBeGreaterThanOrEqual(3);

    await expect(targetRow).toHaveAttribute(
      "data-navigation-highlighted",
      "true",
    );
    expect(await inView(page, targetRow)).toBe(true);

    await nextFrames(page, HOLD_FRAMES);
    expect(await inView(page, targetRow)).toBe(true);
    expect(
      Math.abs((await scrollTopOf(page)) - result.endScrollTop),
    ).toBeLessThanOrEqual(1);
  });

  test("a small wheel mid-glide stops the glide, clears the highlight, and holds position through an append", async ({
    page,
  }) => {
    await openGlideFixture(page, "");
    const targets = await prepareVisibleGlideTargets(page);
    const scrollerCentre = await centreOf(page.locator(SCROLLER));
    await page.mouse.move(scrollerCentre.x, scrollerCentre.y);

    await requestGlideAndWaitForStart(page, targets.secondMessageId);

    await page.mouse.wheel(0, 120);
    const settledTop = await waitForScrollSettled(page, 600);
    await expect(
      page.locator('[data-navigation-highlighted="true"]'),
    ).toHaveCount(0);

    // No further glide motion after the wheel settles.
    await nextFrames(page, 20);
    expect(
      Math.abs((await scrollTopOf(page)) - settledTop),
    ).toBeLessThanOrEqual(1);

    // Appending a new message keeps the reader where they stopped.
    await page.evaluate(() => {
      window.__quoteJumpProbe?.appendMessage(
        "Follow-up message after small wheel interrupt.",
      );
    });
    await nextFrames(page, 15);
    expect(
      Math.abs((await scrollTopOf(page)) - settledTop),
    ).toBeLessThanOrEqual(2);
    expect(await distanceFromEnd(page)).toBeGreaterThan(20);
  });

  test("wheeling to the tail mid-glide resumes following on subsequent appends", async ({
    page,
  }) => {
    await openGlideFixture(page, "");
    const targets = await prepareVisibleGlideTargets(page);
    const scrollerCentre = await centreOf(page.locator(SCROLLER));
    await page.mouse.move(scrollerCentre.x, scrollerCentre.y);

    await requestGlideAndWaitForStart(page, targets.secondMessageId);

    await page.mouse.wheel(0, 2800);
    for (let attempt = 1; attempt < 3; attempt += 1) {
      await page.waitForTimeout(300);
      if ((await distanceFromEnd(page)) <= 2) break;
      await page.mouse.wheel(0, 2800);
    }
    await waitForScrollSettled(page, 600);
    expect(await distanceFromEnd(page)).toBeLessThanOrEqual(2);

    for (let n = 1; n <= 2; n += 1) {
      await page.evaluate((count) => {
        window.__quoteJumpProbe?.appendMessage(
          `Appended message ${String(count)} after wheeling back to the tail.`,
        );
      }, n);
      await expect.poll(() => distanceFromEnd(page)).toBeLessThanOrEqual(2);
    }
  });

  test("switching from Focus to Detailed mid-glide cancels the quote without gliding Detailed or replaying on return", async ({
    page,
  }) => {
    await openGlideFixture(page, "");
    const targets = await prepareVisibleGlideTargets(page);

    await startScrollSampler(page, {
      targetSelector: `${SCROLLER} [data-message-id="${targets.secondMessageId}"]`,
      requestMessageId: targets.secondMessageId,
      midGlideMode: "switch-view",
      retargetMessageId: null,
    });
    expect(await page.evaluate(() => window.__glideActionTriggered)).toBeNull();
    await expect(page.locator(SCROLLER)).toBeVisible();
    await nextFrames(page, 4);
    const detailedInitialTop = await scrollTopOf(page);

    await nextFrames(page, 36);
    const detailedLaterTop = await scrollTopOf(page);
    expect(Math.abs(detailedLaterTop - detailedInitialTop)).toBeLessThanOrEqual(
      4,
    );
    const outcomes = await page.evaluate(() =>
      window.__quoteJumpProbe?.outcomes(),
    );
    const original = (
      await page.evaluate(() => window.__quoteJumpProbe?.issuedRequests())
    )?.find((request) => request.messageId === targets.secondMessageId);
    expect(original).toBeDefined();
    const originalOutcomes = outcomes?.filter(
      (outcome) => outcome.requestId === original?.requestId,
    );
    expect(originalOutcomes?.length).toBeGreaterThan(0);
    expect(
      originalOutcomes?.every((outcome) => outcome.outcome === "cancelled"),
    ).toBe(true);
    expect(
      outcomes?.some(
        (outcome) =>
          outcome.requestId === original?.requestId &&
          outcome.outcome === "landed",
      ),
    ).toBe(false);
    await expect(
      page.locator('[data-navigation-highlighted="true"]'),
    ).toHaveCount(0);

    // Switching back to Focus must not replay the cancelled glide.
    await page.evaluate(() => {
      window.__quoteJumpProbe?.switchView(true);
    });
    await expect(page.locator(SCROLLER)).toBeVisible();
    await nextFrames(page, 10);
    const focusInitialTop = await scrollTopOf(page);

    await nextFrames(page, 36);
    expect(
      Math.abs((await scrollTopOf(page)) - focusInitialTop),
    ).toBeLessThanOrEqual(4);
    const finalOutcomes = await page.evaluate(() =>
      window.__quoteJumpProbe?.outcomes(),
    );
    expect(
      finalOutcomes?.some(
        (outcome) =>
          outcome.requestId === original?.requestId &&
          outcome.outcome === "landed",
      ),
    ).toBe(false);
    const finalOriginalOutcomes = finalOutcomes?.filter(
      (outcome) => outcome.requestId === original?.requestId,
    );
    expect(finalOriginalOutcomes?.length).toBeGreaterThan(0);
    expect(
      finalOriginalOutcomes?.every(
        (outcome) => outcome.outcome === "cancelled",
      ),
    ).toBe(true);
    const glideResult = await page.evaluate(() => window.__glideSampleDone);
    expect(glideResult?.midGlideTriggerError).toBeNull();
    await expect(
      page.locator('[data-navigation-highlighted="true"]'),
    ).toHaveCount(0);
  });

  test("pressing a cold tall quoted card lands monotonically at its centre and holds", async ({
    page,
  }, testInfo) => {
    await openGlideFixture(page, "&tallCard=75");
    const targetBlock = blockOf(page, MIDDLE_SEND_ID);
    const strip = stripContaining(page, FAR_STRIP_SNIPPET);

    await startScrollSampler(page, {
      targetSelector: `[data-block-id="${MIDDLE_SEND_ID}"]`,
      midGlideMode: "none",
      retargetMessageId: null,
    });
    await strip.click();
    const result = await finishScrollSampler(page, testInfo, "far-tall-cold");

    expect(result.distinct.length).toBeGreaterThan(4);
    await assertFarOneDestination(page, targetBlock, result);
  });

  test("a cold near target in the same slice lands at once", async ({
    page,
  }, testInfo) => {
    await openGlideFixture(page, "&cold=48");
    const targetRow = rowOf(page, RETARGET_ROW);

    await startScrollSampler(page, {
      targetSelector: `${SCROLLER} [data-message-id="${RETARGET_ROW}"]`,
      midGlideMode: "none",
      retargetMessageId: null,
    });
    await page.evaluate(() => {
      window.__quoteJumpProbe?.requestGlideJump({
        kind: "message",
        messageId: "message-46",
      });
    });
    const result = await finishScrollSampler(
      page,
      testInfo,
      "cold-near-landed-at-once",
    );

    const requests = await page.evaluate(() =>
      window.__quoteJumpProbe?.issuedRequests(),
    );
    const request = requests?.find(
      (issued) => issued.messageId === RETARGET_ROW,
    );
    expect(request).toBeDefined();
    expect(request?.glide).toBeUndefined();
    expect(result.requestIssuedAtFrame).not.toBeNull();
    const issueFrame = result.requestIssuedAtFrame ?? 0;
    const afterIssue = result.samples
      .filter((sample) => sample.frame >= issueFrame)
      .map((sample) => sample.scrollTop);
    // The direct landing can make three one-frame measurement corrections;
    // a glide spans about twenty moving frames.
    expect(longestMovingFrameRun(afterIssue)).toBeLessThan(8);
    await expect(targetRow).toHaveAttribute(
      "data-navigation-highlighted",
      "true",
    );
    const targetTop = await targetRow.evaluate((row, selector) => {
      const scroller = row.closest(selector);
      if (!(scroller instanceof HTMLElement)) throw new Error("no scroller");
      return (
        row.getBoundingClientRect().top - scroller.getBoundingClientRect().top
      );
    }, SCROLLER);
    expect(Math.abs(targetTop - 48)).toBeLessThanOrEqual(2);
  });

  test("hiding and quickly re-showing the pane mid-glide stops the glide without replaying it", async ({
    page,
  }, testInfo) => {
    await openGlideFixture(page, "");
    const targets = await prepareVisibleGlideTargets(page);
    const targetRow = rowOf(page, targets.secondMessageId);

    await startScrollSampler(page, {
      targetSelector: `${SCROLLER} [data-message-id="${targets.secondMessageId}"]`,
      requestMessageId: targets.secondMessageId,
      midGlideMode: "hide-and-show-pane",
      retargetMessageId: null,
    });
    expect(await page.evaluate(() => window.__glideActionTriggered)).toBeNull();
    const result = await finishScrollSampler(
      page,
      testInfo,
      "hidden-pane-mid-glide",
    );
    expect(result.midGlideTriggerError).toBeNull();
    const hiddenIndex = result.samples.findIndex(
      (sample) => sample.scrollerHeight === 0,
    );
    expect(hiddenIndex).toBeGreaterThanOrEqual(0);
    const shownIndex = result.samples.findIndex(
      (sample, index) => index > hiddenIndex && sample.scrollerHeight > 0,
    );
    expect(shownIndex).toBeGreaterThan(hiddenIndex);

    // Showing again within two frames does not replay the glide.
    const afterShowTops = result.samples
      .slice(shownIndex)
      .map((sample) => sample.scrollTop);
    expect(dedupeMotion(afterShowTops).length).toBeLessThanOrEqual(2);

    await expect(targetRow).toHaveAttribute(
      "data-navigation-highlighted",
      "true",
    );
    expect(await inView(page, targetRow)).toBe(true);
  });
});

// A bot's record drawn as two rows around work the bots view does not draw
// (`?split=1`): the first holds the send to the person, the trailing one only
// private prose. Opening a search hit on the send must land on the send.
test.describe("a jump to a bot's message in a record drawn as two rows", () => {
  test.use({ viewport: { width: 1280, height: 800 } });

  const SPLIT_SEND_ROW = "message-11";
  const SPLIT_TRAILING_ROW = "message-900";
  const SPLIT_SEND_ID = "send-split";
  const SPLIT_RECORD = "record-split";

  async function openSplit(page: Page, mode: string): Promise<void> {
    await page.goto(`${fixture("courier-quote-jump")}?split=${mode}`);
    await page.waitForFunction(() => window.__quoteJumpProbe?.ready === true);
    await expect(page.locator(SCROLLER)).toBeVisible();
    await nextFrames(page, 4);
  }

  test("a person-reply jump lands on the send, with the prose not drawn", async ({
    page,
  }) => {
    await openSplit(page, "1");
    await page.evaluate(
      ([messageId, snippet]) => {
        window.__quoteJumpProbe?.requestJump({
          kind: "person-reply",
          messageId,
          snippet,
          at: snippet.indexOf("shipped"),
        });
      },
      [SPLIT_RECORD, "The release shipped to every region"],
    );
    await page.waitForFunction(
      () => (window.__quoteJumpProbe?.landings().length ?? 0) > 0,
    );
    await nextFrames(page, SETTLE_FRAMES);

    expect(
      await page.evaluate(() => window.__quoteJumpProbe?.landings()),
    ).toEqual([SPLIT_SEND_ROW]);
    await expect(blockOf(page, SPLIT_SEND_ID)).toBeInViewport();
    await expect(
      blockOf(page, SPLIT_SEND_ID).getByText(
        "The release shipped to every region",
      ),
    ).toBeVisible();
    await expect(page.getByText("Private working notes")).toHaveCount(0);
  });

  test("a person-reply jump lands on the completed retry after a steer, and the refused send is not drawn", async ({
    page,
  }) => {
    await openSplit(page, "retry");
    await page.evaluate(
      ([messageId, snippet]) => {
        window.__quoteJumpProbe?.requestJump({
          kind: "person-reply",
          messageId,
          snippet,
          at: snippet.indexOf("shipped"),
        });
      },
      [SPLIT_RECORD, "The release shipped to every region"],
    );
    await page.waitForFunction(
      () => (window.__quoteJumpProbe?.landings().length ?? 0) > 0,
    );
    await nextFrames(page, SETTLE_FRAMES);

    expect(
      await page.evaluate(() => window.__quoteJumpProbe?.landings()),
    ).toEqual([SPLIT_TRAILING_ROW]);
    await expect(blockOf(page, "send-retry")).toBeInViewport();
    await expect(blockOf(page, "send-errored")).toHaveCount(0);
  });

  test("a plain message jump to the same record lands on its trailing row", async ({
    page,
  }) => {
    await openSplit(page, "1");
    await page.evaluate((messageId) => {
      window.__quoteJumpProbe?.requestJump({ kind: "message", messageId });
    }, SPLIT_RECORD);
    await page.waitForFunction(
      () => (window.__quoteJumpProbe?.landings().length ?? 0) > 0,
    );

    expect(
      await page.evaluate(() => window.__quoteJumpProbe?.landings()),
    ).toEqual([SPLIT_TRAILING_ROW]);
  });
});

test.describe("a reply to a bot message starting with bold markdown", () => {
  test.use({ viewport: { width: 1280, height: 800 } });

  test("shows clean text in the reply strip and reply bar and still jumps to the answered message", async ({
    page,
  }) => {
    await page.goto(`${fixture("courier-quote-jump")}?markdown=bold`);
    await page.waitForFunction(() => window.__quoteJumpProbe?.ready === true);
    await expect(page.locator(SCROLLER)).toBeVisible();
    await expect(page.locator(STRIP)).toHaveCount(2);
    await nextFrames(page, 4);

    const personStrip = stripOf(page, PERSON_STRIP_TEXT);
    const replyBar = page.getByTestId("courier-reply-bar");

    await expect(personStrip).toBeVisible();
    await expect(personStrip).toContainText(
      "The database change (cloud, staging first):",
    );
    await expect(personStrip).not.toContainText("*");

    await expect(replyBar).toBeVisible();
    await expect(replyBar).toContainText(
      "The database change (cloud, staging first):",
    );
    await expect(replyBar).not.toContainText("*");

    // The quoted turn is far above the reader, not on screen.
    await expect(rowOf(page, BOT_TURN_ROW)).toHaveCount(0);

    await personStrip.click();

    await expect(
      page.getByText("The database change", { exact: false }).first(),
    ).toBeVisible();
    await expectLandedAndHeld(page, blockOf(page, MIDDLE_SEND_ID));
    expect(await page.evaluate(() => window.__quoteJumpProbe?.jumps())).toEqual(
      [{ kind: "block", blockId: MIDDLE_SEND_ID }],
    );
    expect(
      await page.evaluate(() => window.__quoteJumpProbe?.landings()),
    ).toEqual([BOT_TURN_ROW]);
  });
});

test.describe("repeated jumps to an already-highlighted target", () => {
  test.use({ viewport: { width: 1280, height: 800 } });

  test("replays the highlight overlay animation from the start when jumping to the same send again", async ({
    page,
  }) => {
    await openFixture(page);
    await stripOf(page, PERSON_STRIP_TEXT).click();

    const targetBlock = blockOf(page, MIDDLE_SEND_ID);
    await expect(targetBlock).toHaveAttribute(
      "data-navigation-highlighted",
      "true",
    );
    await expect.poll(() => inView(page, targetBlock)).toBe(true);

    const beforeTimes = await targetBlock.evaluate((node, blockId) => {
      const overlays = node
        .getAnimations({ subtree: true })
        .filter(
          (animation): animation is CSSAnimation =>
            "animationName" in animation &&
            animation.animationName === "navigation-highlight-overlay",
        );
      const rewindsPerOverlay: Array<Array<number | null>> = [];
      for (const animation of overlays) {
        animation.pause();
        animation.currentTime = 1_400;
        const recorded: Array<number | null> = [];
        rewindsPerOverlay.push(recorded);
        const originalPlay = animation.play.bind(animation);
        animation.play = (): void => {
          const time = animation.currentTime;
          recorded.push(typeof time === "number" ? time : null);
          originalPlay();
        };
      }
      const pinned = overlays.map((animation) => {
        const time = animation.currentTime;
        return typeof time === "number" ? time : null;
      });
      window.__highlightReplayCapture = {
        rewindsPerOverlay,
        playStates: () => overlays.map((animation) => animation.playState),
      };
      window.__quoteJumpProbe?.requestJump({ kind: "block", blockId });
      return pinned;
    }, MIDDLE_SEND_ID);
    expect(beforeTimes).toEqual([1_400, 1_400]);

    await expect
      .poll(() =>
        page.evaluate(() => {
          const capture = window.__highlightReplayCapture;
          return (
            (window.__quoteJumpProbe?.landings().length ?? 0) === 2 &&
            capture !== undefined &&
            capture.rewindsPerOverlay.length === 2 &&
            capture.rewindsPerOverlay.every((rewinds) => rewinds.length >= 1)
          );
        }),
      )
      .toBe(true);

    const replaySnapshot = await page.evaluate(() => {
      const capture = window.__highlightReplayCapture;
      if (capture === undefined) return null;
      return {
        rewindsPerOverlay: capture.rewindsPerOverlay,
        playStates: capture.playStates(),
      };
    });
    if (replaySnapshot === null) {
      throw new Error("expected highlight replay capture");
    }
    expect(replaySnapshot.rewindsPerOverlay).toHaveLength(2);
    for (const rewinds of replaySnapshot.rewindsPerOverlay) {
      expect(rewinds.length).toBeGreaterThanOrEqual(1);
      for (const rewoundTo of rewinds) {
        expect(rewoundTo).toBe(0);
      }
    }
    expect(replaySnapshot.playStates).toEqual(["running", "running"]);
  });
});
