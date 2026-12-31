import {
  expect,
  test,
  type Locator,
  type Page,
  type TestInfo,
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
  call: "holdBlocker" | "releaseBlocker" | "failNextCreate",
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

async function expectTallFrame(page: Page, above: number): Promise<void> {
  await expect
    .poll(async () => (await boxOf(previewA(page).frame)).height)
    .toBeGreaterThan(above);
}

async function openTallCard(page: Page): Promise<void> {
  await openAt(page, `${fixture("chat-artifact-card")}?tall`);
  await bringIntoView(page, CARD_A);
  await expectTallFrame(page, 1_700);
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
  await scrollEdgeTo(page, preview, "top", -700);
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
  await expectTallFrame(page, 1_700);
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

  await scrollEdgeTo(page, preview, "top", -700);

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
  await expectTallFrame(page, 1_700);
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
  await scrollEdgeTo(page, preview, "top", -700);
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
    await scrollEdgeTo(page, preview, "top", -700);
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
  await expectTallFrame(page, 2_300);
  await nextFrames(page, 4);

  const after = await scroller.evaluate((node) => node.scrollTop);
  expect(Math.abs(after - before)).toBeLessThan(1);
});

test("an inline preview's controls stay at the transcript's top until the preview ends", async ({
  page,
}) => {
  const viewport = { width: 900, height: 700 };
  await openAt(page, `${fixture("chat-artifact-card")}?tall`);
  await bringIntoView(page, CARD_A);
  const preview = card(page, CARD_A);
  const frame = page.locator(`iframe[title="${CARD_A}"]`);
  const toolbar = preview.getByRole("toolbar", {
    name: "HTML artifact controls",
  });
  // The toolbar's row, which is what sticks.
  const row = toolbar.locator("xpath=..");
  const scroller = page.locator(transcriptNode());
  await expect
    .poll(async () => (await boxOf(frame)).height)
    .toBeGreaterThan(viewport.height * 2);

  // Before any scrolling inside it, the row has its own room above the page
  // and is on show with no pointer over the card.
  await scrollEdgeTo(page, preview, "top", 40);
  await expect(toolbar).toHaveCSS("opacity", "1");
  await expect(toolbar.getByRole("button", { name: "Expand" })).toHaveCount(1);
  expect((await boxOf(row)).bottom).toBeLessThanOrEqual(
    (await boxOf(frame)).top,
  );

  // Far down the page the row holds the transcript's top, over the frame,
  // and its control takes the pointer there.
  await scrollEdgeTo(page, preview, "top", -viewport.height);
  const scrollportTop = (await boxOf(scroller)).top;
  expect((await boxOf(frame)).top).toBeLessThan(scrollportTop);
  expect(Math.abs((await boxOf(row)).top - scrollportTop)).toBeLessThan(1);
  await toolbar.getByRole("button", { name: "Open in panel" }).click({
    trial: true,
  });

  // It leaves with the preview's end rather than staying over what follows.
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

/** Card A's long preview with a link, its top `offset` under the transcript's. */
async function openCutCard(page: Page, offset: number): Promise<void> {
  await openAt(page, `${fixture("chat-artifact-card")}?tall&controls`);
  await bringIntoView(page, CARD_A);
  await expectFrameHeight(page, 240);
  await scrollEdgeTo(page, card(page, CARD_A), "top", offset);
}

async function expectFrameHeight(page: Page, height: number): Promise<void> {
  await expect
    .poll(async () => (await boxOf(previewA(page).frame)).height)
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

for (const device of [
  { name: "desktop", width: 900, height: 700, phone: false },
  { name: "phone", width: 390, height: 960, phone: true },
  {
    name: "phone above the end",
    width: 390,
    height: 960,
    phone: true,
    scrolled: true,
  },
  { name: "sideways phone", width: 740, height: 390, phone: true },
]) {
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
        // Hold the real page until we have measured the transition to the
        // iframe. Desktop then fits the height reported by the document.
        const held = Promise.withResolvers<void>();
        await page.route(
          /^https:\/\/artifact-[^/]+\.traycer-artifact\.invalid\//,
          async (route) => {
            await held.promise;
            await route.fallback();
          },
        );
        await page.goto(`${fixture("chat-artifact-card")}?last&hold`);
        const row = card(page, CARD_A);
        const above = page.locator('[data-row-key="message-78"]');
        await expect(above).toBeVisible();
        await atRest(above);
        const scroller = page.locator(transcriptNode());
        if (device.scrolled) {
          const end = await scroller.evaluate(
            (node) => node.scrollHeight - node.clientHeight,
          );
          await scrollTranscriptTo(page, end - 115);
          await expect
            .poll(() =>
              scroller.evaluate(
                (node) =>
                  node.scrollHeight - node.clientHeight - node.scrollTop,
              ),
            )
            .toBeGreaterThan(100);
          await nextFrames(page, 8);
        }
        const samples = await row.evaluateHandle(
          (element, { preceding, scroll }) => {
            const frames = {
              height: [] as number[],
              top: [] as number[],
              offset: [] as number[],
              gap: [] as number[],
            };
            const sample = () => {
              frames.height.push(element.getBoundingClientRect().height);
              frames.top.push(preceding.getBoundingClientRect().top);
              if (scroll) {
                frames.offset.push(scroll.scrollTop);
                frames.gap.push(
                  scroll.scrollHeight - scroll.clientHeight - scroll.scrollTop,
                );
              }
              requestAnimationFrame(sample);
            };
            sample();
            return frames;
          },
          {
            preceding: await above.elementHandle(),
            scroll: device.scrolled ? await scroller.elementHandle() : null,
          },
        );
        await expect(row.getByText("Loading…")).toBeVisible();
        await page.clock.fastForward(15_000);
        const retry = row.getByRole("button", { name: "Retry" });
        await expect(retry).toBeVisible();
        await expect(
          row.getByText("Couldn't load this page from its host."),
        ).toBeVisible();
        const room = await boxOf(row);
        const status = await boxOf(row.getByRole("status"));
        if (device.phone && !device.scrolled) {
          expect(status.height).toBeCloseTo(room.height, 0);
          await retry.tap({ trial: true });
          const open = row.getByRole("button", { name: "Open " + CARD_A });
          await open.tap();
          await expect.poll(() => openedArtifacts(page)).toEqual(["report-a"]);
        }
        await page.evaluate(() =>
          document.body.setAttribute("data-arrived", ""),
        );
        if (action === "with Retry") await retry.click({ scroll: "none" });
        else await page.clock.fastForward(15_000);
        await expect(previewA(page).frame).toBeVisible();
        await nextFrames(page, 3);
        const beforeLoad = await samples.jsonValue();
        held.resolve();
        await expect(pageFrame(page, CARD_A).locator("#known")).toBeVisible();
        await expect(retry).toHaveCount(0);
        await page.clock.fastForward(600);
        await nextFrames(page, 3);
        const through = device.phone ? await samples.jsonValue() : beforeLoad;
        for (const values of Object.values(through)) {
          expect(Math.max(...values) - Math.min(...values)).toBeLessThanOrEqual(
            1,
          );
        }
      });
    }
  });
}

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

      await expectFrameHeight(page, height);
    });
  }

  test("a swipe that starts on a preview's link scrolls the chat and not the page", async ({
    page,
  }) => {
    await openCutCard(page, 200);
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
    await openCutCard(page, 200);
    const link = await elementCenter(page, CARD_A, "#link");
    expect(await openedArtifacts(page)).toEqual([]);

    await page.touchscreen.tap(link.x, link.y);

    await expect.poll(() => openedArtifacts(page)).toEqual(["report-a"]);
    await nextFrames(page, 8);
    expect(await pageState(page)).toEqual({ followed: null, scrolled: 0 });
  });

  test("a page that fits is shown whole and its own controls work", async ({
    page,
  }) => {
    await openAt(page, `${fixture("chat-artifact-card")}?controls`);
    await bringIntoView(page, CARD_A);
    const content = () =>
      pageFrame(page, CARD_A)
        .locator("html")
        .evaluate((html) => html.getBoundingClientRect().height);
    await expect
      .poll(
        async () =>
          (await boxOf(previewA(page).frame)).height - (await content()),
      )
      .toBeCloseTo(0, 0);
    expect(await content()).toBeLessThan(240);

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
    await expectFrameHeight(page, 240);
    await nextFrames(page, 12);

    await expectNoMove(page);
  });

  test("a line above a cut page does not make the card taller", async ({
    page,
  }) => {
    const release = await watchAboveLastCard(page, "tall&last&gone");

    release();
    await expect(card(page, CARD_A).getByText("Showing latest")).toBeVisible();
    await expectFrameHeight(page, 240);
    await nextFrames(page, 12);

    expect((await boxOf(card(page, CARD_A))).height).toBeCloseTo(240, 0);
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
    await expectFrameHeight(page, 240);
    await nextFrames(page, 12);

    await expectNoMove(page);
  });

  test("a short preview scrolled back to has its height at once", async ({
    page,
  }) => {
    await open(page);
    await bringIntoView(page, CARD_A);
    const preview = card(page, CARD_A);
    await expect
      .poll(async () => (await boxOf(preview)).height)
      .toBeLessThan(200);
    const height = (await boxOf(preview)).height;
    await scrollDownThrough(page);
    await expect(preview).toHaveCount(0);
    await page.evaluate((title) => {
      const samples: number[] = [];
      (window as CardSamplesWindow).__cardSamples = samples;
      const sample = (): void => {
        const row = document.querySelector(`[aria-label="Artifact: ${title}"]`);
        if (row !== null) samples.push(row.getBoundingClientRect().height);
        requestAnimationFrame(sample);
      };
      sample();
    }, CARD_A);

    await bringIntoView(page, CARD_A);
    await nextFrames(page, 8);

    const heights = await page.evaluate(
      () => (window as CardSamplesWindow).__cardSamples ?? [],
    );
    expect(heights.length).toBeGreaterThan(8);
    expect(Math.max(...heights)).toBeCloseTo(height, 0);
    expect(Math.min(...heights)).toBeCloseTo(height, 0);
  });

  test("a preview read further down while raised shows its top again", async ({
    page,
  }) => {
    await openCutCard(page, 200);
    await page.evaluate(() => {
      const probe = (window as ProbeWindow).__chatCardProbe;
      if (probe === undefined) throw new Error("no chat card probe");
      probe.revealThread("report-a");
    });
    await expect(raisedCard(page, CARD_A)).toBeVisible();
    await pageFrame(page, CARD_A)
      .locator("body")
      .evaluate(() => window.scrollTo(0, 600));
    await expect.poll(async () => (await pageState(page)).scrolled).toBe(600);

    await closeButton(page, CARD_A).tap();

    await expect(raisedCard(page, CARD_A)).toHaveCount(0);
    await expectFrameHeight(page, 240);
    await expect.poll(async () => (await pageState(page)).scrolled).toBe(0);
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
    await expectFrameHeight(page, 240);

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
