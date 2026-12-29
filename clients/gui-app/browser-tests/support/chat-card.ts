import { expect, type Locator, type Page } from "@playwright/test";

import { nextFrames } from "./fixtures.ts";

// For the specs of an artifact card in the real transcript
// (`src/__tests__/browser/chat-artifact-card.tsx`), whose probe serves its
// pages and stands in for the rest of the app.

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
  readonly revealThread: (artifactId: string) => boolean;
}

export interface ChatCardWindow extends Window {
  __chatCardProbe?: ChatCardProbe;
}

export async function serveArtifactFromPage(page: Page): Promise<void> {
  await page.route(
    /^https:\/\/artifact-[^/]+\.traycer-artifact\.invalid\//,
    async (route) => {
      const served = await page.evaluate(
        (url) => (window as ChatCardWindow).__chatCardProbe?.serve(url),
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

export function card(page: Page, title: string): Locator {
  return page.getByRole("figure", { name: `Artifact: ${title}` });
}

export function pageFrame(page: Page, title: string) {
  return page.frameLocator(`iframe[title="${title}"]`);
}

export function raisedCard(page: Page, title: string): Locator {
  return page.getByRole("dialog", { name: title });
}

export function transcriptNode(): string {
  return '[data-testid="chat-messages-scroll"]';
}

export async function openAt(page: Page, url: string): Promise<void> {
  await serveArtifactFromPage(page);
  await page.goto(url);
  await expect(page.locator(transcriptNode())).toBeVisible();
}

export async function scrollTranscriptTo(
  page: Page,
  top: number,
): Promise<void> {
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

/** Scroll the transcript up to the card, as a reader scrolling back would. */
export async function bringIntoView(page: Page, title: string): Promise<void> {
  const row = card(page, title);
  for (let top = 0; top <= 3000; top += 300) {
    await scrollTranscriptTo(page, top);
    if ((await row.count()) > 0) break;
  }
  await row.scrollIntoViewIfNeeded();
  await expect(row).toBeVisible();
  await expect(pageFrame(page, title).locator("#known")).toBeVisible();
}

/** Scroll the transcript so `locator`'s top sits `offset` px under its top edge. */
export async function scrollCardTopTo(
  page: Page,
  locator: Locator,
  offset: number,
): Promise<void> {
  const scroller = page.locator(transcriptNode());
  const scrollerBox = await scroller.boundingBox();
  const cardBox = await locator.boundingBox();
  if (scrollerBox === null || cardBox === null)
    throw new Error("no layout box for transcript or card");
  const delta = cardBox.y - scrollerBox.y - offset;
  await scroller.evaluate((node, by) => {
    node.scrollTop += by;
  }, delta);
  await nextFrames(page, 4);
}
