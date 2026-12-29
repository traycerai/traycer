import { expect, type Locator, type Page } from "@playwright/test";

import { boxOf, fixture, type Box } from "./fixtures.ts";
import { hoverUntilOutlined } from "./selection-outline.ts";

// The `canvas-play` fixture: two boards on one canvas, their pages served by
// the spec's own page.

/** An item where another person's drag has it, in canvas coordinates. */
export interface TeammateDragItem {
  readonly kind: "note" | "board";
  readonly id: string;
  readonly x: number;
  readonly y: number;
}

export interface PlayProbe {
  readonly ready: boolean;
  readonly splitCanvasPane: () => string | null;
  readonly closeCanvasPane: (paneId: string) => void;
  readonly showCommentsSidebar: (shown: boolean) => void;
  readonly addPointThread: () => void;
  readonly addItemThread: (noteId: string, threadId: string) => void;
  readonly draftAnchor: () => unknown;
  readonly removeNote: (noteId: string) => void;
  readonly refuseNextCreate: () => void;
  readonly removeBoardAFile: () => void;
  readonly removeBoardAEntry: () => void;
  readonly addNote: (
    noteId: string,
    note: Readonly<Record<string, string | number>>,
  ) => void;
  readonly addSavingComment: (
    threadId: string,
    on: { readonly noteId: string } | { readonly elementId: string },
  ) => void;
  readonly addSecondThreadOnBoardA: () => void;
  readonly makeBoardBThreadOlder: () => void;
  readonly seedSidebarPinLayout: () => void;
  readonly rewriteBoardA: () => void;
  readonly holdNextIdWrite: () => void;
  readonly isIdWriteHeld: () => boolean;
  readonly refuseHeldIdWrite: () => void;
  readonly answerHeldIdWrite: () => void;
  readonly holdBoardReloadRead: () => void;
  readonly isBoardReloadReadHeld: () => boolean;
  readonly releaseBoardReloadRead: () => void;
  readonly isBoardReloadReadComplete: () => boolean;
  readonly publishStampedBoardA: () => boolean;
  readonly changeStylesheet: () => void;
  /** With `?teammate`, someone else changes boards and the reading order. */
  readonly changeAsTeammate: (change: {
    readonly boards: Readonly<
      Record<string, Readonly<Record<string, string | number>>>
    >;
    readonly order: readonly string[];
  }) => void;
  /** With `?teammate`, someone else drags these; none ends their drag. */
  readonly dragAsTeammate: (items: readonly TeammateDragItem[]) => void;
  readonly serve: (url: string) => Promise<{
    readonly status: number;
    readonly mediaType: string;
    readonly base64: string;
  }>;
}
export interface ProbeWindow extends Window {
  __playProbe?: PlayProbe;
}
export function board(within: Page | Locator, title: string) {
  return within.frameLocator(`iframe[title="${title}"]`);
}

/**
 * Boards come from an address no network answers; the page serves them, each
 * with `appended` at its end.
 */
export async function serveBoardsFromPage(
  page: Page,
  appended: string,
): Promise<void> {
  await page.route(
    /^https:\/\/artifact-[^/]+\.traycer-artifact\.invalid\//,
    async (route) => {
      const served = await page.evaluate(
        (url) => (window as ProbeWindow).__playProbe?.serve(url),
        route.request().url(),
      );
      if (served === undefined) {
        await route.abort();
        return;
      }
      await route.fulfill({
        status: served.status,
        contentType: served.mediaType,
        body: Buffer.concat([
          Buffer.from(served.base64, "base64"),
          Buffer.from(appended),
        ]),
      });
    },
  );
}

export async function loadCanvas(page: Page, query: string): Promise<void> {
  await page.goto(`${fixture("canvas-play")}${query}`);
  await page.waitForFunction(
    () => (window as ProbeWindow).__playProbe?.ready === true,
  );
  // The positive event: both boards' pages are drawn.
  await expect(board(page, "A").locator('[data-tid="name"]')).toHaveText("A");
  await expect(board(page, "B").locator('[data-tid="name"]')).toHaveText("B");
}

/** Serves the boards and opens the fixture with `query`. */
export async function openCanvas(page: Page, query: string): Promise<void> {
  await serveBoardsFromPage(page, "");
  await loadCanvas(page, query);
}

/** The canvas twice, side by side. */
export async function openTwoPanes(page: Page): Promise<Locator> {
  await serveBoardsFromPage(page, "");
  await page.goto(`${fixture("canvas-play")}?twoPanes`);
  await page.waitForFunction(
    () => (window as ProbeWindow).__playProbe?.ready === true,
  );
  return page.locator("[data-fixture-pane]");
}

/** An element of a board's page, where the canvas draws it. */
export async function boxOnBoard(
  within: Page | Locator,
  title: string,
  selector: string,
): Promise<Box> {
  const frameBox = await boxOf(within.locator(`iframe[title="${title}"]`));
  const inBoard = await board(within, title)
    .locator(selector)
    .evaluate((element) => {
      const { x, y, width, height } = element.getBoundingClientRect();
      return { x, y, width, height, viewportWidth: innerWidth };
    });
  const scale = frameBox.width / inBoard.viewportWidth;
  return {
    x: frameBox.x + inBoard.x * scale,
    y: frameBox.y + inBoard.y * scale,
    width: inBoard.width * scale,
    height: inBoard.height * scale,
  };
}

/** The centre of an element of a board's page, where the canvas draws it. */
export async function pointOnBoard(
  within: Page | Locator,
  title: string,
  selector: string,
): Promise<{ readonly x: number; readonly y: number }> {
  const { x, y, width, height } = await boxOnBoard(within, title, selector);
  return { x: x + width / 2, y: y + height / 2 };
}

/** Picks an element of a board with the mouse, once the board takes a press. */
export async function pickOnBoard(
  page: Page,
  within: Page | Locator,
  title: string,
  selector: string,
): Promise<void> {
  await hoverUntilOutlined(page, within, () =>
    boxOnBoard(within, title, selector),
  );
  const at = await pointOnBoard(within, title, selector);
  await page.mouse.click(at.x, at.y);
}

export function commentsToggle(page: Page) {
  return page.getByRole("button", { name: "Comments" });
}

/** React Flow has the zoom once the pane no longer carries the stretch. */
export async function waitForSettle(page: Page): Promise<void> {
  await page.waitForFunction(
    () =>
      document.querySelector<HTMLElement>(".react-flow__pane")?.style
        .transform === "",
  );
}

/**
 * Waits for the viewport transform to stay unchanged across five consecutive
 * animation frames, so any 200ms glide (including one triggered on a frame
 * after a resize) has finished before measuring.
 */
export async function waitForViewportSteady(page: Page): Promise<void> {
  await page.locator(".react-flow__viewport").evaluate(
    (element) =>
      new Promise<void>((resolve) => {
        let previous = getComputedStyle(element).transform;
        let steady = 0;
        const step = (): void => {
          const current = getComputedStyle(element).transform;
          steady = current === previous ? steady + 1 : 0;
          previous = current;
          if (steady >= 5) {
            resolve();
            return;
          }
          requestAnimationFrame(step);
        };
        requestAnimationFrame(step);
      }),
  );
}

/**
 * Opens `?threeBoards` and runs all its boards by way of full view: on the
 * second page, from its board B back to C and to A of the first page, and to C
 * again. Full view is left on C, over a canvas still on the second page.
 */
export async function walkBothPagesInFullView(page: Page): Promise<void> {
  await serveBoardsFromPage(page, "");
  await page.goto(`${fixture("canvas-play")}?threeBoards`);
  await page.waitForFunction(
    () => (window as ProbeWindow).__playProbe?.ready === true,
  );
  const pages = page.getByRole("button", { name: "Pages", exact: true });
  await pages.click();
  await page.getByRole("button", { name: "Page 2", exact: true }).click();
  // The closed menu hands the keyboard to its button from a timer. A press
  // before that could have the button take it back.
  await expect(pages).toBeFocused();
  await page.getByRole("button", { name: "Play B fullscreen" }).click();
  for (const [step, title] of [
    ["Previous board", "C"],
    ["Previous board", "A"],
    ["Next board", "C"],
  ]) {
    await page.getByRole("button", { name: step }).click();
    await expect(page.getByRole("button", { name: "Choose board" })).toHaveText(
      title,
    );
    await expect(board(page, title).locator('[data-tid="name"]')).toHaveText(
      title,
    );
  }
}
