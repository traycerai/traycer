import {
  expect,
  test,
  type Locator,
  type Page,
  type TestInfo,
  type JSHandle,
} from "@playwright/test";
import type { TiptapEditorHTMLElement } from "@tiptap/core";

import {
  NOT_SHOWN,
  expectPointing,
  IN_VIEW,
  lineSays,
} from "./support/comment-line.ts";
import { fixture, nextFrames, type Box } from "./support/fixtures.ts";
import { atRest, dragFinger } from "./support/phone-artifact.ts";
import { hoverUntilOutlined } from "./support/selection-outline.ts";

// An artifact card in a task chat is a row of a virtualized list, and its
// comment surface can be raised over the task. What the reader has typed in a
// comment draft lives only in that row, so the list must not unmount it and a
// blocker that yields the raise must not take the draft with it. The pieces
// are covered in jsdom; this drives the real card inside the real transcript
// (`ChatMessages` over LegendList), where a row really unmounts when it
// scrolls far away.
//
// Each page lives in a sandboxed frame; Playwright's frame locators read it.

test.use({ viewport: { width: 900, height: 700 }, actionTimeout: 10_000 });

const CARD_A = "Report A";
const CARD_B = "Report B";
const DISCARD_QUESTION = "Discard this comment draft?";

interface ChatCardProbe {
  readonly serve: (url: string) => Promise<{
    readonly status: number;
    readonly mediaType: string;
    readonly base64: string;
  }>;
  readonly advanceHead: (artifactId: string) => void;
  readonly holdBlocker: () => void;
  readonly releaseBlocker: () => void;
  readonly failNextCreate: () => void;
  readonly openedArtifacts: () => readonly string[];
  readonly revealThread: (artifactId: string) => void;
  readonly appendNextReply: () => void;
}
interface ProbeWindow extends Window {
  __chatCardProbe?: ChatCardProbe;
}

interface FirstWheelWindow extends Window {
  __firstWheel?: {
    readonly tops: number[];
    readonly shown: () => boolean;
  };
}

/** The `window.confirm` questions the page asked; each is dismissed. */
function recordConfirms(page: Page): string[] {
  const asked: string[] = [];
  page.on("dialog", (dialog) => {
    asked.push(dialog.message());
    void dialog.dismiss();
  });
  return asked;
}

async function serveArtifactFromPage(page: Page): Promise<void> {
  await page.route(
    /^https:\/\/artifact-[^/]+\.traycer-artifact\.invalid\//,
    async (route) => {
      const served = await page.evaluate(
        (url) => (window as ProbeWindow).__chatCardProbe?.serve(url),
        route.request().url(),
      );
      if (served === undefined) {
        await route.abort();
        return;
      }
      await route.fulfill({
        status: served.status,
        contentType: served.mediaType,
        body: Buffer.from(served.base64, "base64"),
      });
    },
  );
}

async function callProbe(
  page: Page,
  call: "holdBlocker" | "releaseBlocker" | "failNextCreate" | "appendNextReply",
): Promise<void> {
  await page.evaluate((name) => {
    const probe = (window as ProbeWindow).__chatCardProbe;
    if (probe === undefined) throw new Error("no chat-card probe");
    probe[name]();
  }, call);
}

async function advanceHead(page: Page, artifactId: string): Promise<void> {
  await page.evaluate((id) => {
    const probe = (window as ProbeWindow).__chatCardProbe;
    if (probe === undefined) throw new Error("no chat-card probe");
    probe.advanceHead(id);
  }, artifactId);
}

function card(page: Page, title: string): Locator {
  return page.getByRole("figure", { name: `Artifact: ${title}` });
}

function pageFrame(page: Page, title: string) {
  return page.frameLocator(`iframe[title="${title}"]`);
}

function raisedCard(page: Page, title: string): Locator {
  return page.getByRole("dialog", { name: title });
}

function draftBox(page: Page): Locator {
  return page.locator('[data-slot="anchored-draft-popover"]');
}

function draftText(page: Page): Locator {
  return draftBox(page).locator('[contenteditable="true"]');
}

function transcriptNode(): string {
  return '[data-testid="chat-messages-scroll"]';
}

async function scrollTranscriptTo(page: Page, top: number): Promise<void> {
  const scroller = page.locator(transcriptNode());
  const rect = await scroller.boundingBox();
  if (rect === null) throw new Error("no transcript scroller");
  const offset = await scroller.evaluate((node) => node.scrollTop);
  // Wheel over the gutter so the transcript sees reader intent and the
  // artifact's sandboxed iframe does not receive the wheel.
  await page.mouse.move(rect.x + 6, rect.y + rect.height / 2);
  await page.mouse.wheel(0, top - offset);
  await nextFrames(page, 4);
}

async function scrollTranscriptToEnd(page: Page): Promise<void> {
  await page.evaluate((selector) => {
    const node = document.querySelector(selector);
    if (node === null) throw new Error("no transcript scroller");
    node.scrollTop = node.scrollHeight;
  }, transcriptNode());
  await nextFrames(page, 4);
}

/** Scroll to the end in steps, as a reader does, so the list recycles rows. */
async function scrollDownThrough(page: Page): Promise<void> {
  for (let top = 600; top <= 20_000; top += 1_500) {
    await scrollTranscriptTo(page, top);
  }
  await scrollTranscriptToEnd(page);
}

async function open(page: Page): Promise<void> {
  await openAt(page, fixture("chat-artifact-card"));
}

async function openAt(page: Page, url: string): Promise<void> {
  await serveArtifactFromPage(page);
  await page.goto(url);
  await expect(page.locator(transcriptNode())).toBeVisible();
}

/** Scroll the transcript up to the card, as a reader scrolling back would. */
async function bringIntoView(page: Page, title: string): Promise<void> {
  const row = card(page, title);
  for (let top = 0; top <= 3000; top += 300) {
    await scrollTranscriptTo(page, top);
    if ((await row.count()) > 0) break;
  }
  await row.scrollIntoViewIfNeeded();
  await expect(row).toBeVisible();
  await expect(pageFrame(page, title).locator("#known")).toBeVisible();
}

/**
 * Raise the card with its inline Expand button, which comes up on focus, and
 * turn Comments on inside the raised card. An inline card has no Comments.
 */
async function raiseCard(page: Page, title: string): Promise<void> {
  await expandCard(page, title);
  const toggle = raisedCard(page, title).getByRole("button", {
    name: "Comments",
  });
  await toggle.focus();
  await page.keyboard.press("Enter");
  await expect(toggle).toHaveAttribute("aria-pressed", "true");
}

async function expandCard(page: Page, title: string): Promise<void> {
  await card(page, title).getByRole("button", { name: "Expand" }).focus();
  await page.keyboard.press("Enter");
  await expect(raisedCard(page, title)).toBeVisible();
}

async function elementBox(
  page: Page,
  title: string,
  selector: string,
): Promise<Box> {
  const frameBox = await page.locator(`iframe[title="${title}"]`).boundingBox();
  if (frameBox === null) throw new Error("no layout box for the frame");
  const inner = await pageFrame(page, title)
    .locator(selector)
    .evaluate((element) => {
      const rect = element.getBoundingClientRect();
      return { x: rect.x, y: rect.y, width: rect.width, height: rect.height };
    });
  return { ...inner, x: frameBox.x + inner.x, y: frameBox.y + inner.y };
}

async function elementCenter(
  page: Page,
  title: string,
  selector: string,
): Promise<{ x: number; y: number }> {
  const { x, y, width, height } = await elementBox(page, title, selector);
  return { x: Math.round(x + width / 2), y: Math.round(y + height / 2) };
}

/** Pick an element of the raised card's page, which opens its comment draft. */
async function pickElement(
  page: Page,
  title: string,
  selector: string,
): Promise<void> {
  await hoverUntilOutlined(page, page, () => elementBox(page, title, selector));
  const center = await elementCenter(page, title, selector);
  await page.mouse.click(center.x, center.y);
}

/** Pick an element of the raised card's page and type into its draft. */
async function openDraft(
  page: Page,
  title: string,
  selector: string,
  words: string,
): Promise<void> {
  await pickElement(page, title, selector);
  await expect(page.getByRole("dialog", { name: "New comment" })).toBeVisible();
  await draftText(page).fill(words);
  await expect(draftText(page)).toHaveText(words);
}

/** The raised card's draft box. */
function draftIn(page: Page, title: string): Locator {
  return raisedCard(page, title).locator(
    '[data-slot="anchored-draft-popover"]',
  );
}

function closeButton(page: Page, title: string): Locator {
  return raisedCard(page, title).getByRole("button", {
    name: "Close",
    exact: true,
  });
}

async function closeCard(page: Page, title: string): Promise<void> {
  const close = closeButton(page, title);
  await close.focus();
  await page.keyboard.press("Enter");
  await expect(raisedCard(page, title)).toHaveCount(0);
}

/** `window.confirm` questions, answered as `accept` says at the time. */
function answerConfirms(page: Page): { asked: string[]; accept: boolean } {
  const state = { asked: [] as string[], accept: false };
  page.on("dialog", (dialog) => {
    state.asked.push(dialog.message());
    void (state.accept ? dialog.accept() : dialog.dismiss());
  });
  return state;
}

/**
 * Card A's draft is parked: a blocker lowered A while the draft held `words`
 * (none when empty), and then went away.
 */
async function parkDraftInA(page: Page, words: string): Promise<void> {
  await bringIntoView(page, CARD_A);
  await raiseCard(page, CARD_A);
  if (words === "") {
    await pickElement(page, CARD_A, "#known");
    await expect(
      page.getByRole("dialog", { name: "New comment" }),
    ).toBeVisible();
  } else {
    await openDraft(page, CARD_A, "#known", words);
  }
  await callProbe(page, "holdBlocker");
  await expect(raisedCard(page, CARD_A)).toHaveCount(0);
  await callProbe(page, "releaseBlocker");
}

/** The toggle's place when the card shows an older version: disabled, with why. */
async function expectLatestVersionNotice(
  page: Page,
  title: string,
): Promise<void> {
  const toggle = raisedCard(page, title).getByRole("button", {
    name: "Comments",
  });
  await expect(toggle).toBeDisabled();
  await toggle.hover({ force: true });
  await expect(page.getByRole("tooltip")).toContainText(
    "Comments are on the latest version",
  );
}

function marked(page: Page, mark: string): Locator {
  return page.locator(`[data-fixture-mark="${mark}"]`);
}

async function mark(locator: Locator, name: string): Promise<void> {
  await locator.evaluate((element, value) => {
    element.setAttribute("data-fixture-mark", value);
  }, name);
}

async function boxOf(locator: Locator) {
  const box = await locator.boundingBox();
  if (box === null) throw new Error("no layout box");
  return { top: box.y, bottom: box.y + box.height, height: box.height };
}

/** Scroll the transcript until `edge` of the locator sits `offset` under its top. */
async function scrollEdgeTo(
  page: Page,
  locator: Locator,
  edge: "top" | "bottom",
  offset: number,
): Promise<void> {
  const scroller = page.locator(transcriptNode());
  const delta =
    (await boxOf(locator))[edge] - (await boxOf(scroller)).top - offset;
  await scroller.evaluate((node, by) => {
    node.scrollTop += by;
  }, delta);
  await nextFrames(page, 4);
}

/** Card A's preview, its frame, and its controls with the row that sticks. */
function previewA(page: Page) {
  const preview = card(page, CARD_A);
  const toolbar = preview.getByRole("toolbar", {
    name: "HTML artifact controls",
  });
  return {
    preview,
    toolbar,
    row: toolbar.locator("xpath=.."),
    frame: page.locator(`iframe[title="${CARD_A}"]`),
  };
}

async function expectedCardHeight(page: Page): Promise<number> {
  return page
    .locator("[data-chat-pane]")
    .evaluate((pane) =>
      Math.max(240, Math.min(480, pane.getBoundingClientRect().height * 0.5)),
    );
}

async function expectCardHeight(page: Page): Promise<number> {
  const expected = await expectedCardHeight(page);
  await expect
    .poll(async () => (await boxOf(card(page, CARD_A))).height)
    .toBeCloseTo(expected, 0);
  return expected;
}

async function startPreviewSamples(
  page: Page,
  rows: { readonly above: string; readonly below: string },
): Promise<JSHandle<PreviewRecording>> {
  return page.evaluateHandle(
    ({ title, above: aboveKey, below: belowKey, selector }) => {
      const scroll = document.querySelector(selector);
      const card = document.querySelector(`[aria-label="Artifact: ${title}"]`);
      const above = document.querySelector(`[data-row-key="${aboveKey}"]`);
      const below = document.querySelector(`[data-row-key="${belowKey}"]`);
      if (scroll === null || card === null || above === null || below === null)
        throw new Error(
          "the preview and neighboring chat rows must be mounted",
        );
      const samples: PreviewSample[] = [];
      let frame = 0;
      const sample = (): void => {
        samples.push({
          cardHeight: card.getBoundingClientRect().height,
          cardTop: card.getBoundingClientRect().top,
          gap: scroll.scrollHeight - scroll.clientHeight - scroll.scrollTop,
          aboveTop: above.getBoundingClientRect().top,
          belowTop: below.getBoundingClientRect().top,
        });
        frame = requestAnimationFrame(sample);
      };
      sample();
      return { samples, stop: () => cancelAnimationFrame(frame) };
    },
    { title: CARD_A, ...rows, selector: transcriptNode() },
  );
}

interface PreviewSample {
  readonly cardHeight: number;
  readonly cardTop: number;
  readonly gap: number;
  readonly aboveTop: number;
  readonly belowTop: number;
}

interface PreviewRecording {
  readonly samples: PreviewSample[];
  stop(): void;
}

async function expectStablePreviewSamples(
  samples: JSHandle<PreviewRecording>,
): Promise<void> {
  const values = await samples.evaluate((recording) => recording.samples);
  expect(values.length).toBeGreaterThan(12);
  for (const field of [
    "cardHeight",
    "cardTop",
    "aboveTop",
    "belowTop",
    "gap",
  ] as const) {
    const measurements = values.map((sample) => sample[field]);
    expect(
      Math.max(...measurements) - Math.min(...measurements),
      field,
    ).toBeLessThanOrEqual(1);
  }
  await samples.evaluate((recording) => recording.stop());
}

test("a desktop card uses the pane's half-height, with a 240 px floor and 480 px cap", async ({
  page,
}) => {
  await page.setViewportSize({ width: 900, height: 1_300 });
  await openAt(page, `${fixture("chat-artifact-card")}?tall`);
  await bringIntoView(page, CARD_A);
  for (const [paneHeight, expected] of [
    [400, 240],
    [600, 300],
    [800, 400],
    [1_100, 480],
  ] as const) {
    await page.locator("[data-chat-pane]").evaluate((pane, height) => {
      pane.style.flex = "none";
      pane.style.height = `${String(height)}px`;
    }, paneHeight);
    expect(await expectCardHeight(page)).toBeCloseTo(expected, 0);
  }
});

/** A page longer than its card on a computer is whole and live. */
async function expectLongPageLive(page: Page): Promise<void> {
  const { frame } = previewA(page);
  await expect.poll(() => pageRoom(page)).toBeGreaterThan(0);
  await nextFrames(page, 4);
  expect(
    await frame.evaluate((element) => element.closest("[inert]") !== null),
  ).toBe(false);
  await expect(frame).toHaveCSS("mask-image", "none");
}

/** How far card A's page can scroll. */
function pageRoom(page: Page): Promise<number> {
  return pageFrame(page, CARD_A)
    .locator("html")
    .evaluate((root) => root.scrollHeight - root.clientHeight);
}

test("a longer page scrolls inside its card, and the wheel goes on to the chat at both ends", async ({
  page,
}) => {
  await openLongCard(page, 60);
  const scroller = page.locator(transcriptNode());
  const chatAt = () => scroller.evaluate((node) => node.scrollTop);
  const pageAt = async () => (await pageState(page)).scrolled;
  const start = await chatAt();
  const { height } = await boxOf(card(page, CARD_A));
  const over = await elementCenter(page, CARD_A, "#plain");
  await page.mouse.move(over.x, over.y);

  await page.mouse.wheel(0, 100);
  await expect.poll(pageAt).toBe(100);
  expect(await chatAt()).toBe(start);

  const room = await pageRoom(page);
  await page.mouse.wheel(0, room);
  await expect.poll(async () => room - (await pageAt())).toBeLessThan(1);
  expect(await chatAt()).toBe(start);

  await page.mouse.wheel(0, 50);
  await expect.poll(chatAt).toBeCloseTo(start + 50, 0);

  await page.mouse.wheel(0, -room);
  await expect.poll(pageAt).toBe(0);
  expect(await chatAt()).toBeCloseTo(start + 50, 0);

  await page.mouse.wheel(0, -50);
  await expect.poll(chatAt).toBeCloseTo(start, 0);
  expect((await boxOf(card(page, CARD_A))).height).toBeCloseTo(height, 0);
});

test("a longer page's own controls work in its card", async ({ page }) => {
  await openLongCard(page, 60);
  await expectLongPageLive(page);
  const link = await elementCenter(page, CARD_A, "#link");

  await page.mouse.click(link.x, link.y);

  await expect.poll(async () => (await pageState(page)).followed).toBe("yes");
  await pageFrame(page, CARD_A).locator("summary").click();
  await expect(pageFrame(page, CARD_A).locator("#more")).toHaveAttribute(
    "open",
    "",
  );
  await expect(raisedCard(page, CARD_A)).toHaveCount(0);
});

test("the wheel over a long page leaves the latest message once the page is at its top", async ({
  page,
}) => {
  await openAt(page, `${fixture("chat-artifact-card")}?tall&last`);
  await scrollTranscriptToEnd(page);
  await expectLongPageLive(page);
  await atRest(card(page, CARD_A));
  const scroller = page.locator(transcriptNode());
  const end = await scroller.evaluate((node) => node.scrollTop);
  const over = await elementCenter(page, CARD_A, "#plain");
  await page.mouse.move(over.x, over.y);

  await page.mouse.wheel(0, -120);

  await expect
    .poll(() => scroller.evaluate((node) => node.scrollTop))
    .toBeCloseTo(end - 120, 0);
  await nextFrames(page, 12);
  expect(await scroller.evaluate((node) => node.scrollTop)).toBeCloseTo(
    end - 120,
    0,
  );
});

test("a page read further down while raised keeps its place in the card", async ({
  page,
}) => {
  await openLongCard(page, 60);
  await expandCard(page, CARD_A);
  await pageFrame(page, CARD_A)
    .locator("body")
    .evaluate(() => window.scrollTo(0, 600));

  await closeCard(page, CARD_A);

  await expectCardHeight(page);
  await nextFrames(page, 4);
  expect((await pageState(page)).scrolled).toBe(600);
});

test("a growing form in use stays live when the window narrows to phone width", async ({
  page,
}) => {
  await openAt(page, `${fixture("chat-artifact-card")}?controls`);
  await bringIntoView(page, CARD_A);
  await pageFrame(page, CARD_A)
    .locator("body")
    .evaluate((body) => {
      const input = document.createElement("input");
      input.id = "growing-form";
      body.append(input);
    });
  const input = pageFrame(page, CARD_A).locator("#growing-form");
  await input.click();
  await input.evaluate((element) => {
    element.ownerDocument.body.style.minHeight = `${String(
      window.innerHeight + 600,
    )}px`;
  });
  await expectLongPageLive(page);
  await input.evaluate(() => window.scrollTo(0, 40));

  await page.setViewportSize({ width: 390, height: 700 });
  await expectCardTotalHeight(page, 240);
  await nextFrames(page, 5);

  const inert = () =>
    previewA(page).frame.evaluate(
      (element) => element.closest("[inert]") !== null,
    );
  expect(await inert()).toBe(false);
  // A page cut for even a moment goes back to its top.
  expect((await pageState(page)).scrolled).toBe(40);
  await input.pressSequentially("kept");
  await expect(input).toHaveValue("kept");

  await page
    .locator('[data-row-key="message-2"]')
    .click({ position: { x: 8, y: 8 } });
  await expect.poll(inert).toBe(true);
});

async function openMoreAfterUncut(page: Page): Promise<void> {
  const { frame } = previewA(page);
  await expect
    .poll(() =>
      frame.evaluate((element) => element.closest("[inert]") !== null),
    )
    .toBe(false);
  const content = pageFrame(page, CARD_A);
  const summary = content.locator("summary");
  // The parent can drop inert before Chrome routes input into the frame.
  // Wait for the page itself to see the pointer before the one press.
  await expect
    .poll(async () => {
      await summary.hover();
      return summary.evaluate((element) => element.matches(":hover"));
    })
    .toBe(true);
  await summary.click();
  await expect(content.locator("#more")).toHaveAttribute("open", "");
}

async function expectCutFrame(page: Page): Promise<void> {
  const frame = previewA(page).frame;
  const frameHeight = await boxOf(frame).then((box) => box.height);
  const cardHeight = await boxOf(card(page, CARD_A)).then((box) => box.height);
  expect(frameHeight).toBeLessThanOrEqual(cardHeight);
  await expect
    .poll(() =>
      frame.evaluate((element) => element.closest("[inert]") !== null),
    )
    .toBe(true);
  await expect
    .poll(() =>
      frame.evaluate((element) =>
        getComputedStyle(element).maskImage.includes("gradient"),
      ),
    )
    .toBe(true);
}

async function setPageRootHeight(page: Page, height: string): Promise<void> {
  await pageFrame(page, CARD_A)
    .locator("body")
    .evaluate((body, value) => {
      Object.assign(body.style, {
        height: value,
        padding: "0",
        margin: "0",
        border: "0",
      });
    }, height);
  await nextFrames(page, 4);
}

test("page size reads stay at one per frame during multiple mutation bursts", async ({
  page,
}) => {
  await openAt(page, fixture("chat-artifact-card"));
  await bringIntoView(page, CARD_A);
  // Keep both observed boxes fixed so only changes inside the page can
  // trigger a measurement.
  await pageFrame(page, CARD_A)
    .locator("html")
    .evaluate((root) => {
      root.style.height = "100%";
    });
  await setPageRootHeight(page, "100%");
  const reads = await pageFrame(page, CARD_A)
    .locator("body")
    .evaluate(async (body) => {
      const child = document.createElement("div");
      body.append(child);
      const counts = new Map<number, number>();
      const originalRect = body.getBoundingClientRect.bind(body);
      body.getBoundingClientRect = () => {
        const time = Number(document.timeline.currentTime);
        counts.set(time, (counts.get(time) ?? 0) + 1);
        return originalRect();
      };
      // Each mutation reaches the observer separately in the same frame.
      for (let step = 0; step < 12; step += 1) {
        await new Promise<number>(requestAnimationFrame);
        child.style.height = `${String(40 + step * 7)}px`;
        await Promise.resolve();
        child.textContent = String(step);
        child.dispatchEvent(
          new TransitionEvent("transitionend", { bubbles: true }),
        );
      }
      await new Promise<number>(requestAnimationFrame);
      return Array.from(counts.values());
    });
  expect(reads.length).toBeGreaterThanOrEqual(12);
  expect(Math.max(...reads)).toBe(1);
});

async function openTallCard(page: Page): Promise<void> {
  await openAt(page, `${fixture("chat-artifact-card")}?tall`);
  await bringIntoView(page, CARD_A);
  await expectCardHeight(page);
  await expectLongPageLive(page);
}

/**
 * When a reader's first wheel goes in, counted from the browser's report of
 * the list's opening scroll: before the list hears that report, with its rows
 * still hidden, or in the next frame callback, when they can be shown already.
 */
const FIRST_WHEELS = [
  { when: "as the opening scroll is reported", waitsForFrame: false },
  { when: "a frame after the opening scroll", waitsForFrame: true },
] as const;

for (const { when, waitsForFrame } of FIRST_WHEELS) {
  test(`a reader's first wheel to the top ${when} keeps the transcript at the top`, async ({
    page,
  }) => {
    // A capture listener, so it runs before the list's own scroll listener, and
    // a frame callback it queues runs ahead of any that listener queues.
    await page.addInitScript(
      ({ selector, waitsForFrame }) => {
        if (window.top !== window) return;
        const hidden = (node: Element): boolean => {
          for (
            let element = node.querySelector("[data-message-id]");
            element instanceof HTMLElement && element !== node;
            element = element.parentElement
          ) {
            if (element.style.opacity === "0") return true;
          }
          return false;
        };
        const onScroll = (event: Event): void => {
          const node = event.target;
          if (!(node instanceof HTMLElement) || !node.matches(selector)) return;
          if (node.scrollTop <= 0 || !hidden(node)) return;
          document.removeEventListener("scroll", onScroll, true);
          if (waitsForFrame) requestAnimationFrame(() => wheel(node));
          else wheel(node);
        };
        const wheel = (node: HTMLElement): void => {
          // Chrome applies a passive wheel's scroll before it dispatches the
          // event, and reports the scroll afterwards.
          node.scrollTop = 0;
          node.dispatchEvent(
            new WheelEvent("wheel", {
              deltaY: -node.scrollHeight,
              bubbles: true,
            }),
          );
          /** The transcript's offset: at the wheel, then once a frame. */
          const tops: number[] = [];
          const sample = (): void => {
            tops.push(node.scrollTop);
            requestAnimationFrame(sample);
          };
          sample();
          (window as FirstWheelWindow).__firstWheel = {
            tops,
            shown: () => !hidden(node),
          };
        };
        document.addEventListener("scroll", onScroll, true);
      },
      { selector: transcriptNode(), waitsForFrame },
    );
    await open(page);

    // The rows are shown where the reader is.
    await page.waitForFunction(
      () => (window as FirstWheelWindow).__firstWheel?.shown() === true,
      undefined,
      { polling: "raf" },
    );
    await expect(card(page, CARD_A)).toBeVisible();
    await expect(pageFrame(page, CARD_A).locator("#known")).toBeVisible();

    const tops = await page.evaluate(
      () => (window as FirstWheelWindow).__firstWheel?.tops ?? [],
    );
    expect(Math.max(...tops)).toBeLessThanOrEqual(1);
  });
}

test("the blank part of the stuck row keeps the pointer off the page under it", async ({
  page,
}) => {
  await openTallCard(page);
  const { preview, toolbar, row } = previewA(page);
  await scrollEdgeTo(page, preview, "top", -(await boxOf(preview)).height / 3);
  const rowBox = await row.boundingBox();
  const toolbarBox = await toolbar.boundingBox();
  if (rowBox === null || toolbarBox === null) throw new Error("no layout box");
  const x = rowBox.x + 8;
  // The premise: this point of the row is beside the controls.
  expect(toolbarBox.x).toBeGreaterThan(x);

  const hitsRow = await row.evaluate(
    (element, point) =>
      element.contains(document.elementFromPoint(point.x, point.y)),
    { x, y: rowBox.y + rowBox.height / 2 },
  );

  expect(hitsRow).toBe(true);
});

async function collapsedInnerDisclosure(page: Page) {
  await openAt(page, `${fixture("chat-artifact-card")}?tall&nested`);
  const triggerOf = (name: string) =>
    page.getByRole("button").filter({ hasText: name }).first();
  const outer = triggerOf("Nester");
  for (let top = 0; top <= 3000; top += 300) {
    await scrollTranscriptTo(page, top);
    if ((await outer.count()) > 0) break;
  }
  // A mounted virtual row can still be settling after the wheel. Bring the
  // header into view first, then wait for its actual click point to hold.
  await outer.scrollIntoViewIfNeeded();
  await expect
    .poll(() =>
      outer.evaluate(async (element) => {
        const clickPoint = () => {
          const rect = element.getBoundingClientRect();
          return {
            x: rect.left + rect.width / 2,
            y: rect.top + rect.height / 2,
          };
        };
        const before = clickPoint();
        await new Promise<void>((resolve) => {
          requestAnimationFrame(() => requestAnimationFrame(() => resolve()));
        });
        const after = clickPoint();
        return (
          Math.abs(after.x - before.x) < 0.5 &&
          Math.abs(after.y - before.y) < 0.5 &&
          element.contains(document.elementFromPoint(after.x, after.y))
        );
      }),
    )
    .toBe(true);
  await outer.click();
  return { outer, inner: triggerOf("Inner") };
}

/**
 * Card A two subagent cards deep, both opened: the outer card's header, the
 * inner one's, and the preview under them.
 */
async function openNestedCard(page: Page) {
  const { outer, inner } = await collapsedInnerDisclosure(page);
  await inner.click();
  await previewA(page).preview.scrollIntoViewIfNeeded();
  await expectCardHeight(page);
  return {
    outerHeader: outer.locator("xpath=.."),
    innerHeader: inner.locator("xpath=.."),
  };
}

test("a preview two subagent cards deep keeps its controls under both stuck headers", async ({
  page,
}) => {
  const { outerHeader, innerHeader } = await openNestedCard(page);
  const { preview, toolbar, row } = previewA(page);

  await scrollEdgeTo(page, preview, "top", -(await boxOf(preview)).height / 3);

  const scrollportTop = (await boxOf(page.locator(transcriptNode()))).top;
  expect(Math.abs((await boxOf(outerHeader)).top - scrollportTop)).toBeLessThan(
    1,
  );
  await expect
    .poll(async () =>
      Math.abs(
        (await boxOf(innerHeader)).top - (await boxOf(outerHeader)).bottom,
      ),
    )
    .toBeLessThan(1.5);
  await expect
    .poll(async () =>
      Math.abs((await boxOf(row)).top - (await boxOf(innerHeader)).bottom),
    )
    .toBeLessThan(1.5);
  await toolbar.getByRole("button", { name: "Expand" }).click({ trial: true });
});

test("opening the inner subagent keeps its clicked header in place", async ({
  page,
}) => {
  const { inner } = await collapsedInnerDisclosure(page);
  await inner.evaluate((element) => {
    element.addEventListener(
      "pointerdown",
      () => {
        element.setAttribute(
          "data-pressed-at",
          String(element.getBoundingClientRect().top),
        );
      },
      { once: true },
    );
  });

  await inner.click();
  await expectCardHeight(page);
  await nextFrames(page, 8);

  const pressedAt = await inner.getAttribute("data-pressed-at");
  expect(pressedAt).not.toBeNull();
  expect(
    Math.abs((await boxOf(inner)).top - Number(pressedAt)),
  ).toBeLessThanOrEqual(1);
});

test("a resize after an unannounced scrollIntoView keeps the revealed header", async ({
  page,
}) => {
  const { inner } = await collapsedInnerDisclosure(page);
  const scroller = page.locator(transcriptNode());
  // Opening Nester can leave the transcript partway to Inner. Start at the
  // top so the browser has room to make a distinct, unannounced move.
  await expect
    .poll(async () => {
      await scrollTranscriptTo(page, 0);
      return scroller.evaluate((node) => node.scrollTop);
    })
    .toBe(0);
  const revealed = await inner.evaluate((element, selector) => {
    const node = element.closest(selector);
    if (node === null) throw new Error("no transcript scroller");
    element.scrollIntoView({ block: "center", behavior: "instant" });
    return {
      scrollTop: node.scrollTop,
      headerTop: element.getBoundingClientRect().top,
    };
  }, transcriptNode());
  expect(revealed.scrollTop).toBeGreaterThan(100);
  await nextFrames(page, 4);

  const heightBefore = await scroller.evaluate((node) => node.scrollHeight);
  await inner.evaluate((element) => {
    if (!element.parentElement) throw new Error("no disclosure header");
    element.parentElement.style.paddingBottom = "180px";
  });
  await expect
    .poll(() => scroller.evaluate((node) => node.scrollHeight))
    .toBeGreaterThan(heightBefore);
  await nextFrames(page, 8);

  expect(
    Math.abs((await boxOf(inner)).top - revealed.headerTop),
  ).toBeLessThanOrEqual(1);
});

test("an unannounced offset stays put after the reader detaches", async ({
  page,
}) => {
  await openNestedCard(page);
  const { preview } = previewA(page);
  await scrollEdgeTo(page, preview, "top", -(await boxOf(preview)).height / 3);
  await nextFrames(page, 8);
  const scroller = page.locator(transcriptNode());
  await expect(scroller).toHaveAttribute("data-scroll-mode", "free-scrolling");
  const target = await scroller.evaluate((node) => {
    const next = node.scrollTop + 120;
    node.scrollTop = next;
    return next;
  });
  await nextFrames(page, 12);

  expect(await scroller.evaluate((node) => node.scrollTop)).toBe(target);
  await expect(scroller).toHaveAttribute("data-scroll-mode", "free-scrolling");
});

for (const level of ["inner", "outer"] as const) {
  test(`controls leaving a nested preview pass under the ${level} subagent header`, async ({
    page,
  }) => {
    const headers = await openNestedCard(page);
    const header =
      level === "inner" ? headers.innerHeader : headers.outerHeader;
    const { preview, toolbar, row } = previewA(page);
    await scrollEdgeTo(
      page,
      preview,
      "top",
      -(await boxOf(preview)).height / 3,
    );
    const scrollportTop = (await boxOf(page.locator(transcriptNode()))).top;
    const stuckBottom = (await boxOf(header)).bottom;

    // The preview ends just under the header, so its row is partly behind it.
    await scrollEdgeTo(
      page,
      preview,
      "bottom",
      stuckBottom - scrollportTop + 10,
    );

    const controls = await toolbar.boundingBox();
    if (controls === null) throw new Error("no layout box");
    const point = {
      x: controls.x + controls.width / 2,
      y: stuckBottom - 6,
    };
    // The premise: the header is still stuck, and the controls reach under it.
    expect(Math.abs((await boxOf(header)).bottom - stuckBottom)).toBeLessThan(
      1,
    );
    expect((await boxOf(row)).top).toBeLessThan(point.y);
    expect((await boxOf(row)).bottom).toBeGreaterThan(point.y);

    const hitsHeader = await header.evaluate(
      (element, at) => element.contains(document.elementFromPoint(at.x, at.y)),
      point,
    );

    expect(hitsHeader).toBe(true);
  });
}

test("a page that grows as its preview leaves the transcript's top moves no scroll", async ({
  page,
}) => {
  await openTallCard(page);
  const { preview } = previewA(page);
  const scroller = page.locator(transcriptNode());
  await scrollEdgeTo(page, preview, "bottom", 10);
  const before = await scroller.evaluate((node) => node.scrollTop);

  await pageFrame(page, CARD_A)
    .locator("body")
    .evaluate((body) => {
      body.style.minHeight = "2400px";
    });
  await expectLongPageLive(page);
  await expectCardHeight(page);
  await nextFrames(page, 4);

  const after = await scroller.evaluate((node) => node.scrollTop);
  expect(Math.abs(after - before)).toBeLessThan(1);
});

test("a long inline page keeps its controls inside the fixed card", async ({
  page,
}) => {
  await openAt(page, `${fixture("chat-artifact-card")}?tall`);
  await bringIntoView(page, CARD_A);
  const preview = card(page, CARD_A);
  const frame = page.locator(`iframe[title="${CARD_A}"]`);
  const toolbar = preview.getByRole("toolbar", {
    name: "HTML artifact controls",
  });
  const row = toolbar.locator("xpath=..");
  await expectCardHeight(page);
  await expectLongPageLive(page);
  await expect(toolbar).toHaveCSS("opacity", "1");
  await expect(toolbar.getByRole("button", { name: "Expand" })).toHaveCount(1);
  expect((await boxOf(row)).bottom).toBeLessThanOrEqual(
    (await boxOf(preview)).bottom + 1,
  );
  expect((await boxOf(frame)).bottom).toBeCloseTo(
    (await boxOf(preview)).bottom,
    0,
  );

  const scroller = page.locator(transcriptNode());
  await scrollEdgeTo(page, preview, "top", -100);
  const scrollportTop = (await boxOf(scroller)).top;
  expect(Math.abs((await boxOf(row)).top - scrollportTop)).toBeLessThan(1);
  await toolbar.getByRole("button", { name: "Open in panel" }).click({
    trial: true,
  });
  await scrollEdgeTo(page, preview, "bottom", 10);
  expect((await boxOf(row)).top).toBeLessThan((await boxOf(scroller)).top);
  expect((await boxOf(row)).bottom).toBeLessThanOrEqual(
    (await boxOf(preview)).bottom + 1,
  );
});

function openedArtifacts(page: Page): Promise<readonly string[] | undefined> {
  return page.evaluate(() =>
    (window as ProbeWindow).__chatCardProbe?.openedArtifacts(),
  );
}

/** What card A's page has had happen to it: a followed link, its own scroll. */
function pageState(page: Page) {
  return pageFrame(page, CARD_A)
    .locator("body")
    .evaluate((body) => ({
      followed: body.dataset.followed ?? null,
      scrolled: window.scrollY,
    }));
}

/** Raise card A as a revealed comment thread does, the phone's one way. */
async function raiseFromThread(page: Page): Promise<void> {
  await page.evaluate(() => {
    const probe = (window as ProbeWindow).__chatCardProbe;
    if (probe === undefined) throw new Error("no chat card probe");
    probe.revealThread("report-a");
  });
  await expect(raisedCard(page, CARD_A)).toBeVisible();
}

/** Card A's long preview with a link, its top `offset` under the transcript's. */
async function openLongCard(page: Page, offset: number): Promise<void> {
  await openAt(page, `${fixture("chat-artifact-card")}?tall&controls`);
  await bringIntoView(page, CARD_A);
  await scrollEdgeTo(page, card(page, CARD_A), "top", offset);
}

async function expectCardTotalHeight(
  page: Page,
  height: number,
): Promise<void> {
  await expect
    .poll(async () => (await boxOf(card(page, CARD_A))).height)
    .toBeCloseTo(height, 0);
}

interface CardSamplesWindow extends Window {
  __cardSamples?: number[];
}

/**
 * Opens a chat whose last message is card A, with every page's bytes held back,
 * and records where the message above the card stands, once a frame, from when
 * the chat has opened until the check. Resolves to the pages' release.
 */
async function watchAboveLastCard(
  page: Page,
  query: string,
): Promise<() => void> {
  await serveArtifactFromPage(page);
  const held = Promise.withResolvers<void>();
  let asked = false;
  await page.route(
    /^https:\/\/artifact-[^/]+\.traycer-artifact\.invalid\//,
    async (route) => {
      asked = true;
      await held.promise;
      await route.fallback();
    },
  );
  await page.goto(`${fixture("chat-artifact-card")}?${query}`);
  await expect.poll(() => asked).toBe(true);
  const above = page.locator('[data-message-id="message-78"]');
  await expect(above).toBeVisible();
  // The list still measures its rows for a few frames after it first shows.
  await atRest(above);
  await above.evaluate((element) => {
    const samples: number[] = [];
    (window as CardSamplesWindow).__cardSamples = samples;
    const sample = (): void => {
      samples.push(element.getBoundingClientRect().top);
      requestAnimationFrame(sample);
    };
    sample();
  });
  return held.resolve;
}

async function expectNoMove(page: Page): Promise<void> {
  const tops = await page.evaluate(
    () => (window as CardSamplesWindow).__cardSamples ?? [],
  );
  expect(tops.length).toBeGreaterThan(12);
  expect(Math.max(...tops) - Math.min(...tops)).toBeLessThan(1);
}

/** Hold the document after the app has read it, so recording starts before
 * the frame can draw, crash, or report its size. */
async function holdDocument(page: Page): Promise<() => void> {
  const held = Promise.withResolvers<void>();
  await page.route(
    /^https:\/\/artifact-[^/]+\.traycer-artifact\.invalid\//,
    async (route) => {
      await held.promise;
      await route.fallback();
    },
    { times: 1 },
  );
  return held.resolve;
}

async function watchSample(page: Page, scrolled: boolean) {
  const above = page.locator('[data-row-key="message-76"]');
  await expect(above).toBeVisible();
  await expect(page.locator('[data-row-key="message-78"]')).toBeVisible();
  await atRest(above);
  const scroller = page.locator(transcriptNode());
  if (scrolled) {
    const end = await scroller.evaluate(
      (node) => node.scrollHeight - node.clientHeight,
    );
    await scrollTranscriptTo(page, end - 115);
  } else await scrollTranscriptToEnd(page);
  await expect
    .poll(() =>
      scroller.evaluate(
        (node) => node.scrollHeight - node.clientHeight - node.scrollTop,
      ),
    )
    .toBeCloseTo(scrolled ? 115 : 0, 0);
  return startPreviewSamples(page, {
    above: "message-76",
    below: "message-78",
  });
}

for (const layout of [
  { name: "desktop", width: 900, height: 700, phone: false, cardHeight: 350 },
  { name: "phone", width: 390, height: 960, phone: true, cardHeight: 240 },
  {
    name: "sideways phone",
    width: 740,
    height: 390,
    phone: true,
    cardHeight: 140,
  },
]) {
  for (const scrolled of [false, true]) {
    const device = {
      ...layout,
      scrolled,
      name: scrolled ? layout.name + " above the end" : layout.name,
    };
    test.describe(device.name, () => {
      test.use({
        viewport: { width: device.width, height: device.height },
        hasTouch: device.phone,
        isMobile: device.phone,
      });
      for (const action of ["automatically", "with Retry"]) {
        test(`a waiting preview recovers ${action} without moving the reader`, async ({
          page,
        }) => {
          await page.clock.install();
          await serveArtifactFromPage(page);
          const release = await holdDocument(page);
          await page.goto(
            `${fixture("chat-artifact-card")}?sample&hold&late&gone`,
          );
          const row = card(page, CARD_A);
          const scroller = page.locator(transcriptNode());
          const samples = await watchSample(page, scrolled);
          await expectCardTotalHeight(page, device.cardHeight);
          await expect(row.getByText("Loading…")).toBeVisible();
          await page.clock.fastForward(15_000);
          const retry = row.getByRole("button", { name: "Retry" });
          await expect(retry).toBeVisible();
          await expect(
            row.getByText("Couldn't load this page from its host."),
          ).toBeVisible();
          if (device.phone && !device.scrolled) {
            await retry.tap({ trial: true });
            const open = row.getByRole("button", { name: "Open " + CARD_A });
            await open.tap();
            await expect
              .poll(() => openedArtifacts(page))
              .toEqual(["report-a"]);
          }
          await page.evaluate(() =>
            document.body.setAttribute("data-arrived", ""),
          );
          if (action === "with Retry") await retry.click({ scroll: "none" });
          else await page.clock.fastForward(15_000);
          await expect(previewA(page).frame).toBeVisible();
          await nextFrames(page, 3);
          release();
          await expect(pageFrame(page, CARD_A).locator("#known")).toBeVisible();
          await expect(retry).toHaveCount(0);
          await page.clock.fastForward(600);
          await nextFrames(page, 3);
          await page.clock.fastForward(100);
          await expect(
            pageFrame(page, CARD_A).getByText("Drawn later"),
          ).toBeAttached();
          await pageFrame(page, CARD_A)
            .locator("body")
            .evaluate((body) => {
              body.style.minHeight = "2400px";
            });
          if (device.phone) await expectCutFrame(page);
          else await expectLongPageLive(page);
          await advanceHead(page, "report-a");
          await expect(pageFrame(page, CARD_A).locator("#known")).toContainText(
            "version 2",
          );
          await nextFrames(page, 4);
          await expectStablePreviewSamples(samples);
          const beforeAppend = await scroller.evaluate(
            (node) => node.scrollTop,
          );
          await callProbe(page, "appendNextReply");
          const appended = page.locator('[data-row-key="message-79"]');
          await expect(appended).toBeAttached();
          if (device.scrolled) {
            await expect
              .poll(() =>
                scroller.evaluate(
                  (node) =>
                    node.scrollHeight - node.clientHeight - node.scrollTop,
                ),
              )
              .toBeGreaterThan(150);
            await expect
              .poll(() => scroller.evaluate((node) => node.scrollTop))
              .toBeCloseTo(beforeAppend, 0);
          } else {
            await expect
              .poll(() =>
                scroller.evaluate(
                  (node) =>
                    node.scrollHeight - node.clientHeight - node.scrollTop,
                ),
              )
              .toBeLessThan(1);
            await expect(appended).toBeVisible();
          }
        });
      }

      test("a crash and Reload keep the card and neighboring lines fixed", async ({
        page,
      }) => {
        await serveArtifactFromPage(page);
        const release = await holdDocument(page);
        await page.goto(`${fixture("chat-artifact-card")}?sample&crash-once`);
        const row = card(page, CARD_A);
        const samples = await watchSample(page, scrolled);
        release();
        await expect(
          row.getByText("This artifact stopped responding."),
        ).toBeVisible();
        await expectCardTotalHeight(page, device.cardHeight);
        await row.getByRole("button", { name: "Reload" }).click();

        await expect(pageFrame(page, CARD_A).locator("#known")).toBeVisible();
        await nextFrames(page, 12);
        await expectStablePreviewSamples(samples);
        await expectCardTotalHeight(page, device.cardHeight);
      });

      test("three short-page remounts preserve the reserved card height", async ({
        page,
      }) => {
        await openAt(page, `${fixture("chat-artifact-card")}?sample`);
        const known = pageFrame(page, CARD_A).locator("#known");
        await expect(known).toBeVisible();
        const row = card(page, CARD_A);
        for (let remount = 0; remount < 3; remount += 1) {
          await page.locator(transcriptNode()).evaluate((node) => {
            node.scrollTop = 0;
          });
          await expect(row).toHaveCount(0);
          const release = await holdDocument(page);
          await scrollTranscriptToEnd(page);
          await expect(row).toBeVisible();
          await expectCardTotalHeight(page, device.cardHeight);
          const samples = await watchSample(page, scrolled);
          release();
          await expect(known).toBeVisible();
          await nextFrames(page, 13);
          await expectStablePreviewSamples(samples);
        }
      });
    });
  }
}

test("short, late growing, and version-switched pages leave both neighboring lines still", async ({
  page,
}) => {
  await openAt(page, `${fixture("chat-artifact-card")}?late&gone`);
  await bringIntoView(page, CARD_A);
  const above = page.locator('[data-row-key="message-2"]');
  const below = page.locator('[data-row-key="message-4"]');
  await expect(above).toBeVisible();
  await expect(below).toBeVisible();
  await atRest(card(page, CARD_A));
  const samples = await startPreviewSamples(page, {
    above: "message-2",
    below: "message-4",
  });
  await nextFrames(page, 8);

  await pageFrame(page, CARD_A)
    .locator("body")
    .evaluate((body) => {
      body.style.minHeight = "2400px";
    });
  await expectLongPageLive(page);
  await expect(pageFrame(page, CARD_A).getByText("Drawn later")).toBeAttached();
  await advanceHead(page, "report-a");
  await expect(pageFrame(page, CARD_A).locator("#known")).toContainText(
    "version 2",
  );
  await nextFrames(page, 12);

  await expectStablePreviewSamples(samples);
});

// A phone's card is a preview: the top of the page, under one button.
test.describe("on a phone", () => {
  test.use({
    viewport: { width: 390, height: 700 },
    hasTouch: true,
    isMobile: true,
  });

  for (const { held, viewport, height } of [
    { held: "upright", viewport: { width: 390, height: 700 }, height: 240 },
    { held: "sideways", viewport: { width: 740, height: 390 }, height: 140 },
  ]) {
    test(`a long page is cut at ${String(height)} px ${held}`, async ({
      page,
    }) => {
      await page.setViewportSize(viewport);
      await openAt(page, `${fixture("chat-artifact-card")}?tall`);
      await bringIntoView(page, CARD_A);

      await expectCardTotalHeight(page, height);
    });
  }

  test("a page fits at the threshold and becomes cut one pixel beyond it", async ({
    page,
  }) => {
    await openAt(page, `${fixture("chat-artifact-card")}?controls`);
    await bringIntoView(page, CARD_A);
    const frame = previewA(page).frame;
    const height = await frame.evaluate((element) => element.clientHeight);
    await pageFrame(page, CARD_A)
      .locator("body")
      .evaluate((body, pageHeight) => {
        body.style.boxSizing = "border-box";
        body.style.height = `${String(pageHeight)}px`;
      }, height);
    await expect
      .poll(() =>
        frame.evaluate((element) => element.closest("[inert]") !== null),
      )
      .toBe(false);

    await pageFrame(page, CARD_A)
      .locator("body")
      .evaluate((body, pageHeight) => {
        body.style.height = `${String(pageHeight + 1)}px`;
      }, height);
    await expect
      .poll(() =>
        frame.evaluate((element) => element.closest("[inert]") !== null),
      )
      .toBe(true);
    await expectCutFrame(page);
  });

  test("a quarter-pixel over the well does not count as scroll overflow", async ({
    page,
  }) => {
    await openAt(page, fixture("chat-artifact-card"));
    await bringIntoView(page, CARD_A);
    const frame = previewA(page).frame;
    const wellHeight = await frame.evaluate((element) => element.clientHeight);
    await setPageRootHeight(page, `${String(wellHeight + 0.25)}px`);
    await expectCardTotalHeight(page, 240);
    await expect(previewA(page).frame).toHaveCSS("mask-image", "none");
    await expect
      .poll(() =>
        frame.evaluate((element) => element.closest("[inert]") !== null),
      )
      .toBe(false);
  });

  test("Tab never enters the cut page", async ({ page }) => {
    await openAt(page, `${fixture("chat-artifact-card")}?tall&controls`);
    await bringIntoView(page, CARD_A);
    await expectCutFrame(page);
    const open = card(page, CARD_A).getByRole("button", { name: "Open" });
    const frame = previewA(page).frame;
    await open.focus();
    for (let tab = 0; tab < 6; tab += 1) {
      await page.keyboard.press("Tab");
      expect(
        await frame.evaluate((element) => document.activeElement === element),
      ).toBe(false);
    }
  });

  for (const parent of ["body", "#app"]) {
    for (const change of ["grows", "shrinks"]) {
      test(`a child of a full-height ${parent} ${change} after load`, async ({
        page,
      }) => {
        await openAt(page, `${fixture("chat-artifact-card")}?controls`);
        await bringIntoView(page, CARD_A);
        const growing = change === "grows";
        const content = pageFrame(page, CARD_A);
        await content.locator("body").evaluate(
          (body, options) => {
            const app = document.createElement("div");
            const child = document.createElement("div");
            child.id = "changing";
            child.style.height = options.growing ? "1px" : "900px";
            if (options.parent === "#app") {
              app.id = "app";
              app.style.height = "100%";
              while (body.firstChild !== null) app.append(body.firstChild);
              body.append(app);
            }
            (options.parent === "#app" ? app : body).append(child);
            for (const el of [document.documentElement, body])
              Object.assign(el.style, {
                height: "100%",
                padding: "0",
                margin: "0",
              });
          },
          { growing, parent },
        );
        await nextFrames(page, 6);
        const frame = previewA(page).frame;
        const inert = () =>
          frame.evaluate((element) => element.closest("[inert]") !== null);
        await expect.poll(inert).toBe(!growing);
        await content.locator("#changing").evaluate(
          (el, value) => {
            el.style.height = value;
          },
          growing ? "900px" : "1px",
        );
        if (growing) await expectCutFrame(page);
        else await openMoreAfterUncut(page);
      });
    }
  }

  test("a swipe that starts on a preview's link scrolls the chat and not the page", async ({
    page,
  }) => {
    await openLongCard(page, 200);
    const scroller = page.locator(transcriptNode());
    const before = await scroller.evaluate((node) => node.scrollTop);
    const from = await elementCenter(page, CARD_A, "#link");

    await dragFinger(page, from, { x: from.x, y: from.y - 150 });

    await expect
      .poll(() => scroller.evaluate((node) => node.scrollTop))
      .toBeGreaterThan(before + 100);
    await nextFrames(page, 8);
    expect(await pageState(page)).toEqual({ followed: null, scrolled: 0 });
    expect(await openedArtifacts(page)).toEqual([]);
  });

  test("a tap on a link in a preview opens the artifact instead", async ({
    page,
  }) => {
    await openLongCard(page, 200);
    const link = await elementCenter(page, CARD_A, "#link");
    expect(await openedArtifacts(page)).toEqual([]);

    await page.touchscreen.tap(link.x, link.y);

    await expect.poll(() => openedArtifacts(page)).toEqual(["report-a"]);
    await nextFrames(page, 8);
    expect(await pageState(page)).toEqual({ followed: null, scrolled: 0 });
  });

  test("touch focus keeps a growing form live until the tap leaves the frame", async ({
    page,
  }) => {
    await openAt(page, `${fixture("chat-artifact-card")}?controls`);
    await bringIntoView(page, CARD_A);
    await pageFrame(page, CARD_A)
      .locator("body")
      .evaluate((body) => {
        const input = document.createElement("input");
        input.id = "touch-growing-form";
        body.append(input);
      });
    const input = pageFrame(page, CARD_A).locator("#touch-growing-form");
    const touchPoint = await elementCenter(page, CARD_A, "#touch-growing-form");
    await page.touchscreen.tap(touchPoint.x, touchPoint.y);
    await expect(input).toBeFocused();
    await input.evaluate((element) => {
      element.ownerDocument.body.style.minHeight = `${String(window.innerHeight + 600)}px`;
    });
    await expect
      .poll(() =>
        previewA(page).frame.evaluate(
          (element) => element.closest("[inert]") !== null,
        ),
      )
      .toBe(false);

    await page
      .locator('[data-row-key="message-2"]')
      .tap({ position: { x: 8, y: 8 } });

    await expect
      .poll(() =>
        previewA(page).frame.evaluate(
          (element) => element.closest("[inert]") !== null,
        ),
      )
      .toBe(true);
  });

  test("a page that fits is shown whole and its own controls work", async ({
    page,
  }) => {
    await openAt(page, `${fixture("chat-artifact-card")}?controls`);
    await bringIntoView(page, CARD_A);
    await expectCardTotalHeight(page, 240);
    expect((await boxOf(previewA(page).frame)).height).toBeCloseTo(240, 0);
    await expect(previewA(page).frame).toHaveCSS("mask-image", "none");

    // A `click`: Playwright's `tap` never follows through inside a
    // cross-origin frame.
    await pageFrame(page, CARD_A).locator("summary").click();

    await expect(pageFrame(page, CARD_A).locator("#more")).toHaveAttribute(
      "open",
      "",
    );
    expect(await openedArtifacts(page)).toEqual([]);
  });

  test("the chat stays still while a preview at its end loads", async ({
    page,
  }) => {
    const release = await watchAboveLastCard(page, "tall&last");

    release();
    await expect(pageFrame(page, CARD_A).locator("#known")).toBeVisible();
    await expectCardTotalHeight(page, 240);
    await nextFrames(page, 12);

    await expectNoMove(page);
  });

  test("a line above a cut page does not make the card taller", async ({
    page,
  }) => {
    const release = await watchAboveLastCard(page, "tall&last&gone");

    release();
    await expect(card(page, CARD_A).getByText("Showing latest")).toBeVisible();
    await expect(pageFrame(page, CARD_A).locator("#known")).toBeAttached();
    await expectCardTotalHeight(page, 240);
    await nextFrames(page, 12);
    expect((await boxOf(previewA(page).frame)).bottom).toBeCloseTo(
      (await boxOf(card(page, CARD_A))).bottom,
      0,
    );
    await expectNoMove(page);
  });

  test("the chat stays still while a page draws itself after its load", async ({
    page,
  }) => {
    const release = await watchAboveLastCard(page, "late&last");

    release();
    await expect(
      pageFrame(page, CARD_A).getByText("Drawn later"),
    ).toBeAttached();
    await expectCardTotalHeight(page, 240);
    await nextFrames(page, 12);

    await expectNoMove(page);
  });

  test("a preview read further down while raised shows its top again", async ({
    page,
  }) => {
    await openLongCard(page, 200);
    await raiseFromThread(page);
    await pageFrame(page, CARD_A)
      .locator("body")
      .evaluate(() => window.scrollTo(0, 600));
    await expect.poll(async () => (await pageState(page)).scrolled).toBe(600);

    await closeButton(page, CARD_A).tap();

    await expect(raisedCard(page, CARD_A)).toHaveCount(0);
    await expectCardTotalHeight(page, 240);
    await expect.poll(async () => (await pageState(page)).scrolled).toBe(0);
  });

  test("zooming a slightly too-tall page out makes its preview's controls usable", async ({
    page,
  }) => {
    await openAt(page, `${fixture("chat-artifact-card")}?controls`);
    await bringIntoView(page, CARD_A);
    const height = await previewA(page).frame.evaluate(
      (element) => element.clientHeight,
    );
    await setPageRootHeight(page, `${String(Math.ceil(height * 1.1))}px`);
    await expectCutFrame(page);
    await raiseFromThread(page);
    const raised = raisedCard(page, CARD_A);
    await raised.getByRole("button", { name: "More actions" }).tap();
    await page.getByRole("menuitem", { name: "Zoom out" }).tap();
    // The menu stays open for the next step.
    await page.keyboard.press("Escape");
    await expect(page.getByRole("menu")).toHaveCount(0);

    await closeCard(page, CARD_A);

    await openMoreAfterUncut(page);
  });

  test("a phone preview's Open button stays at the transcript's top until the preview ends", async ({
    page,
  }) => {
    await openAt(page, `${fixture("chat-artifact-card")}?tall`);
    await bringIntoView(page, CARD_A);
    const preview = card(page, CARD_A);
    const frame = previewA(page).frame;
    const open = preview.getByRole("button", { name: `Open ${CARD_A}` });
    const scroller = page.locator(transcriptNode());
    await expectCardTotalHeight(page, 240);

    await scrollEdgeTo(page, preview, "top", 40);
    await expect(preview.getByRole("toolbar")).toHaveCount(0);
    // It takes no room from the page.
    expect((await boxOf(open)).top).toBeGreaterThanOrEqual(
      (await boxOf(frame)).top,
    );

    await scrollEdgeTo(page, preview, "top", -120);
    const scrollportTop = (await boxOf(scroller)).top;
    expect((await boxOf(frame)).top).toBeLessThan(scrollportTop);
    expect((await boxOf(open)).top).toBeGreaterThanOrEqual(scrollportTop);
    expect((await boxOf(open)).top - scrollportTop).toBeLessThan(16);
    // It stays above what covers the cut page.
    await open.click({ trial: true });

    // It leaves with the preview's end rather than staying over what follows.
    await scrollEdgeTo(page, preview, "bottom", 10);
    expect((await boxOf(open)).top).toBeLessThan((await boxOf(scroller)).top);
    expect((await boxOf(open)).bottom).toBeLessThanOrEqual(
      (await boxOf(preview)).bottom,
    );
  });
});

test("a blocker that lowers a raised card keeps its draft, its row and the approval", async ({
  page,
}) => {
  const confirms = recordConfirms(page);
  await open(page);
  await bringIntoView(page, CARD_A);
  await expect(
    card(page, CARD_A).getByRole("button", { name: "Comments" }),
  ).toHaveCount(0);
  await raiseCard(page, CARD_A);
  await openDraft(page, CARD_A, "#known", "unsent words");
  await mark(draftBox(page), "draft-a");
  await mark(card(page, CARD_A), "row-a");

  await callProbe(page, "holdBlocker");

  // The raise yields; the draft waits where it was written, with its text.
  await expect(raisedCard(page, CARD_A)).toHaveCount(0);
  await expect(marked(page, "draft-a")).toHaveCount(1);
  await expect(
    marked(page, "draft-a").locator('[contenteditable="true"]'),
  ).toHaveText("unsent words");

  // The approval is the reader's next press: it takes it, and no question
  // about discarding the draft stands in its way.
  await page.getByRole("button", { name: "Approve" }).click();
  await expect(page.locator("body")).toHaveAttribute("data-approves", "1");
  await nextFrames(page, 4);
  expect(confirms).toEqual([]);

  // Far from the card the list unmounts rows; this one it must keep.
  await scrollDownThrough(page);
  await expect(card(page, CARD_B)).toHaveCount(0);
  await expect(marked(page, "row-a")).toHaveCount(1);
  await expect(marked(page, "draft-a")).toHaveCount(1);
  await scrollTranscriptTo(page, 0);
  await expect(marked(page, "row-a")).toBeVisible();
  await expect(marked(page, "draft-a")).toHaveCount(1);
  await expect(
    marked(page, "draft-a").locator('[contenteditable="true"]'),
  ).toHaveText("unsent words");

  await callProbe(page, "releaseBlocker");
  await expandCard(page, CARD_A);
  await expect(page.getByRole("dialog", { name: "New comment" })).toBeVisible();
  await expect(marked(page, "draft-a")).toHaveCount(1);
  await expect(draftText(page)).toHaveText("unsent words");
});

test("a head that moves past the capture keeps the raised card and the draft", async ({
  page,
}) => {
  recordConfirms(page);
  await open(page);
  await bringIntoView(page, CARD_A);
  await raiseCard(page, CARD_A);
  await openDraft(page, CARD_A, "#known", "words in flight");
  await mark(raisedCard(page, CARD_A), "raised-a");
  await mark(draftBox(page), "draft-a");

  await advanceHead(page, "report-a");

  // The card now shows an older version of the artifact, and comments are on
  // the latest one: the toggle gives way, the surface and the draft stay.
  await expectLatestVersionNotice(page, CARD_A);
  await expect(
    raisedCard(page, CARD_A).and(marked(page, "raised-a")),
  ).toBeVisible();
  await expect(marked(page, "draft-a")).toHaveCount(1);
  await expect(draftText(page)).toHaveText("words in flight");
});

test("Escape in the second card's draft asks about discarding it, and keeping it keeps its text", async ({
  page,
}) => {
  const confirms = recordConfirms(page);
  await open(page);
  await bringIntoView(page, CARD_A);
  await bringIntoView(page, CARD_B);
  await raiseCard(page, CARD_B);
  await openDraft(page, CARD_B, "#known", "typed words");
  // The first card is still mounted behind: two comment surfaces share the key.
  await expect(card(page, CARD_A)).toHaveCount(1);

  await page.keyboard.press("Escape");

  await expect.poll(() => confirms.length).toBe(1);
  expect(confirms[0]).toContain(DISCARD_QUESTION);
  await expect(page.getByRole("dialog", { name: "New comment" })).toBeVisible();
  await expect(draftText(page)).toHaveText("typed words");
});

test("Escape in a draft opened while the Comments label is still fading out asks about discarding it", async ({
  page,
}) => {
  const confirms = recordConfirms(page);
  await open(page);
  // Holds the pressed toggle's closed tooltip in its fade, so Escape is typed
  // while it is still mounted.
  await page.addStyleTag({
    content:
      '[data-slot="tooltip-content"][data-state="closed"] { animation-duration: 600s !important; }',
  });
  await bringIntoView(page, CARD_A);
  await bringIntoView(page, CARD_B);
  await raiseCard(page, CARD_B);
  await openDraft(page, CARD_B, "#known", "typed words");
  await expect(
    page.locator('[data-slot="tooltip-content"][data-state="closed"]'),
  ).toHaveCount(1);
  await expect(draftText(page)).toBeFocused();

  await page.keyboard.press("Escape");

  await expect.poll(() => confirms.length).toBe(1);
  expect(confirms[0]).toContain(DISCARD_QUESTION);
  await expect(page.getByRole("dialog", { name: "New comment" })).toBeVisible();
  await expect(draftText(page)).toHaveText("typed words");
});

// Its Comment presses are the spec's only pointer presses on a control laid
// over the cross-origin page frame (every other control is driven by focus
// and Enter), and a press that never reaches the button leaves nothing in a
// screenshot to say where it went. A trace keeps the pointer events, their
// targets and the draft box's position at each action. CI's runner records
// none, and a describe cannot turn the `trace` option on (it would need a
// worker of its own), so where the runner records none this case records one
// itself and keeps it only when it fails.
test.describe(() => {
  // A context takes one recording at a time, and where the runner traces (a
  // local run, or `--trace`) its own trace already covers the case.
  const runnerTraces = (testInfo: TestInfo): boolean => {
    const { trace } = testInfo.project.use;
    const mode = typeof trace === "object" ? trace.mode : trace;
    return mode !== undefined && mode !== "off";
  };

  test.beforeEach(async ({ context }, testInfo) => {
    if (runnerTraces(testInfo)) return;
    await context.tracing.start({ screenshots: true, snapshots: true });
  });

  test.afterEach(async ({ context }, testInfo) => {
    if (runnerTraces(testInfo)) return;
    const failed = testInfo.status !== testInfo.expectedStatus;
    const path = testInfo.outputPath("trace.zip");
    try {
      await context.tracing.stop(failed ? { path } : {});
    } catch (error) {
      // Tracing that never started, or a context already closed: the case's
      // own result stands, and the note says why no trace came with it.
      testInfo.annotations.push({
        type: "trace not kept",
        description: error instanceof Error ? error.message : String(error),
      });
      return;
    }
    if (failed) {
      await testInfo.attach("trace", { path, contentType: "application/zip" });
    }
  });

  test("a create that fails after the comment id was written keeps the draft and the latest version, and posting again pins the comment", async ({
    page,
  }) => {
    recordConfirms(page);
    await open(page);
    await bringIntoView(page, CARD_A);
    await raiseCard(page, CARD_A);
    const toggle = raisedCard(page, CARD_A).getByRole("button", {
      name: "Comments",
    });
    const paragraph = pageFrame(page, CARD_A).locator("#plain");
    await paragraph.evaluate((element) => {
      element.setAttribute("data-same-document", "yes");
    });
    await openDraft(page, CARD_A, "#plain", "first try");
    await callProbe(page, "failNextCreate");

    const draft = page.getByRole("dialog", { name: "New comment" });
    await draft.getByRole("button", { name: "Comment", exact: true }).click();

    await expect(page.locator("body")).toHaveAttribute("data-edits", "1");
    await expect(draft.getByRole("alert")).toBeVisible();
    await expect(page.locator("body")).toHaveAttribute("data-creates", "0");
    await expect(draftText(page)).toHaveText("first try");

    await draft.getByRole("button", { name: "Comment", exact: true }).click();

    await expect(page.locator("body")).toHaveAttribute("data-creates", "1");
    await expect(draft).toHaveCount(0);
    // The id the comment wrote changed the page's file and nothing else, so
    // the card is still the latest version, in the document it had.
    const pin = raisedCard(page, CARD_A).locator("[data-comment-pin]");
    await expect(pin).toBeVisible();
    await expect(
      raisedCard(page, CARD_A).getByRole("button", {
        name: "HTML version history: Latest",
      }),
    ).toBeVisible();
    await expect(toggle).toBeEnabled();
    await expect(paragraph).toHaveAttribute("data-same-document", "yes");

    // A real save of the page still leaves the card's capture behind.
    await advanceHead(page, "report-a");

    await expectLatestVersionNotice(page, CARD_A);
    await expect(pin).toHaveCount(0);
  });
});

test("starting a comment in another card asks before it replaces a parked draft, and declining keeps it", async ({
  page,
}) => {
  const answers = answerConfirms(page);
  await open(page);
  await parkDraftInA(page, "unsent words");

  await bringIntoView(page, CARD_B);
  await raiseCard(page, CARD_B);
  await pickElement(page, CARD_B, "#known");

  await expect.poll(() => answers.asked.length).toBe(1);
  expect(answers.asked[0]).toContain(DISCARD_QUESTION);
  await expect(draftIn(page, CARD_B)).toHaveCount(0);
  await closeCard(page, CARD_B);
  await expandCard(page, CARD_A);
  await expect(draftIn(page, CARD_A)).toHaveCount(1);
  await expect(draftText(page)).toHaveText("unsent words");
});

test("accepting the question replaces the parked draft with the new one", async ({
  page,
}) => {
  const answers = answerConfirms(page);
  answers.accept = true;
  await open(page);
  await parkDraftInA(page, "unsent words");

  await bringIntoView(page, CARD_B);
  await raiseCard(page, CARD_B);
  await pickElement(page, CARD_B, "#known");

  await expect.poll(() => answers.asked.length).toBe(1);
  expect(answers.asked[0]).toContain(DISCARD_QUESTION);
  await expect(draftIn(page, CARD_B)).toHaveCount(1);
  // The draft takes focus when its editor mounts; Close's Enter must not race it.
  await expect(draftText(page)).toBeFocused();
  await closeCard(page, CARD_B);
  await expandCard(page, CARD_A);
  await expect(draftIn(page, CARD_A)).toHaveCount(0);
});

/** How far the draft's box is from standing under the element it is on. */
async function offElement(page: Page, title: string): Promise<number> {
  const frame = await page.locator(`iframe[title="${title}"]`).boundingBox();
  const bottom = await pageFrame(page, title)
    .locator("#known")
    .evaluate((known) => known.getBoundingClientRect().bottom);
  const box = await draftBox(page).boundingBox();
  if (frame === null || box === null) return Number.POSITIVE_INFINITY;
  return Math.abs(box.y - (frame.y + bottom + 8));
}

/** Scrolls the card's page, which `?tall` gives the room. */
async function scrollPage(
  page: Page,
  title: string,
  to: number,
): Promise<void> {
  await pageFrame(page, title)
    .locator("body")
    .evaluate((_, top) => scrollTo(0, top), to);
}

// A raised card's page is drawn over the window: the box is placed by where the
// page is drawn, not by the card's row, which has no height left.
test("a comment's box in a raised card follows its element, and says when that is out of view", async ({
  page,
}) => {
  await openAt(page, `${fixture("chat-artifact-card")}?tall`);
  await bringIntoView(page, CARD_A);
  await raiseCard(page, CARD_A);
  await openDraft(page, CARD_A, "#known", "typed words");
  await expect.poll(() => offElement(page, CARD_A)).toBeLessThanOrEqual(1);

  // Part of the element is still in view.
  await scrollPage(page, CARD_A, 20);

  await expect.poll(() => offElement(page, CARD_A)).toBeLessThanOrEqual(1);
  expect(await lineSays(draftBox(page))).toEqual(IN_VIEW);

  await scrollPage(page, CARD_A, 1200);

  await expectPointing(draftBox(page), 0);

  await draftBox(page).locator(":scope > button").first().click();

  await expect.poll(() => lineSays(draftBox(page))).toEqual(IN_VIEW);
  await expect.poll(() => offElement(page, CARD_A)).toBeLessThanOrEqual(1);
  await expect(draftText(page)).toBeFocused();
});

test("a parked draft's box stands under its element when the card is raised again, and as the page scrolls", async ({
  page,
}) => {
  await openAt(page, `${fixture("chat-artifact-card")}?tall`);
  await parkDraftInA(page, "unsent words");

  await expandCard(page, CARD_A);

  await expect(draftText(page)).toHaveText("unsent words");
  await expect.poll(() => offElement(page, CARD_A)).toBeLessThanOrEqual(1);

  await scrollPage(page, CARD_A, 20);

  await expect.poll(() => offElement(page, CARD_A)).toBeLessThanOrEqual(1);
});

/** Picks a version from the raised card's history. */
async function pickVersion(
  page: Page,
  title: string,
  version: RegExp,
): Promise<void> {
  await raisedCard(page, title)
    .getByRole("button", { name: /^HTML version history/ })
    .click();
  await page.getByRole("menuitemradio", { name: version }).click();
  await expect(page.getByRole("menu")).toHaveCount(0);
}

// A card holding an older version takes no comments, and keeps the box.
test("a comment's box on a card says out of view, with no arrow, while the card shows an older version", async ({
  page,
}) => {
  recordConfirms(page);
  await open(page);
  await bringIntoView(page, CARD_A);
  await raiseCard(page, CARD_A);
  // The card's capture is now the older of two versions.
  await advanceHead(page, "report-a");
  await expectLatestVersionNotice(page, CARD_A);
  await pickVersion(page, CARD_A, /Latest/);
  await expect(pageFrame(page, CARD_A).locator("#known")).toHaveText(
    `${CARD_A} version 2`,
  );
  await openDraft(page, CARD_A, "#known", "typed words");
  expect(await lineSays(draftBox(page))).toEqual(IN_VIEW);

  await pickVersion(page, CARD_A, /^Version 1/);

  await expect.poll(() => lineSays(draftBox(page))).toEqual(NOT_SHOWN);
  await expect(draftText(page)).toHaveText("typed words");

  await pickVersion(page, CARD_A, /Latest/);

  await expect.poll(() => lineSays(draftBox(page))).toEqual(IN_VIEW);
});

test("an empty parked draft is replaced without a question", async ({
  page,
}) => {
  const answers = answerConfirms(page);
  await open(page);
  await parkDraftInA(page, "");

  await bringIntoView(page, CARD_B);
  await raiseCard(page, CARD_B);
  await pickElement(page, CARD_B, "#known");

  await expect(draftIn(page, CARD_B)).toHaveCount(1);
  // The draft takes focus when its editor mounts; Close's Enter must not race it.
  await expect(draftText(page)).toBeFocused();
  expect(answers.asked).toEqual([]);
  await closeCard(page, CARD_B);
  await expandCard(page, CARD_A);
  await expect(draftIn(page, CARD_A)).toHaveCount(0);
});

interface FieldFocusWindow extends Window {
  __fieldFocus?: {
    /** The field has been asked for the keyboard since its editor opened. */
    askedSinceOpen: boolean;
    /** Lands the held requests and holds none from then on. */
    readonly letThrough: () => void;
  };
}

/**
 * Lets a comment field take the keyboard the first time it is asked to, and
 * holds every later request until `letThrough`, so the test says when a second
 * one lands. A busy machine does that by chance.
 */
async function holdLaterFieldRequests(page: Page): Promise<void> {
  await page.evaluate(() => {
    const focus: unknown = Reflect.get(HTMLElement.prototype, "focus");
    if (typeof focus !== "function") throw new Error("no focus to hold");
    const held: (() => void)[] = [];
    let asked = false;
    let released = false;
    const state = {
      askedSinceOpen: false,
      letThrough: (): void => {
        released = true;
        for (const request of held.splice(0)) request();
      },
    };
    HTMLElement.prototype.focus = function (
      this: TiptapEditorHTMLElement,
      options: FocusOptions | undefined,
    ) {
      const request = (): void => {
        Reflect.apply(focus, this, [options]);
      };
      if (this.dataset.slot !== "comment-composer-editor") {
        request();
        return;
      }
      if (this.editor?.isInitialized === true) state.askedSinceOpen = true;
      if (!asked || released) request();
      else held.push(request);
      asked = true;
    };
    (window as FieldFocusWindow).__fieldFocus = state;
  });
}

test("Close keeps the keyboard it is given once a new comment's field has had it", async ({
  page,
}) => {
  await open(page);
  await bringIntoView(page, CARD_A);
  await raiseCard(page, CARD_A);
  await holdLaterFieldRequests(page);
  await pickElement(page, CARD_A, "#known");
  await expect(draftText(page)).toBeFocused();
  // Wait for the field's own request. The editor library queues it for the
  // next frame and marks the editor initialized in the same step, so that flag
  // alone is a frame early. A request made of an initialized editor is that
  // one, or one landing in the same frame.
  await expect
    .poll(() =>
      page.evaluate(
        () => (window as FieldFocusWindow).__fieldFocus?.askedSinceOpen,
      ),
    )
    .toBe(true);

  await closeButton(page, CARD_A).focus();
  await page.evaluate(() =>
    (window as FieldFocusWindow).__fieldFocus?.letThrough(),
  );
  await page.keyboard.press("Enter");

  await expect(raisedCard(page, CARD_A)).toHaveCount(0);
});
