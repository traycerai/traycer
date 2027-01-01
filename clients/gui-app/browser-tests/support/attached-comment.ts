import { expect, type Locator, type Page } from "@playwright/test";

import { boxOf, fixture, wheelsDelivered, type Box } from "./fixtures.ts";
import { serveArtifactFiles, type ServedFile } from "./serve-artifacts.ts";

// For the specs of a comment attached to a message, on
// `src/__tests__/browser/attached-comment-chip.tsx`.

/** Enough 80px wheel events to take a shown board far out of the pane. */
const PAN_AWAY_EVENTS = 30;

export interface ProbeWindow extends Window {
  __attachedCommentProbe?: {
    readonly serve: (url: string) => Promise<ServedFile>;
    readonly openArtifact: (id: string) => void;
    readonly removeArtifact: (id: string) => void;
    readonly swapApprovers: () => Promise<void>;
    readonly commentSays: (text: string) => void;
    readonly attachComment: () => void;
    readonly settledArtifact: () => string | null;
    readonly focusedArtifact: () => string | null;
    readonly holdLookUps: () => void;
    readonly answerLookUp: () => Promise<boolean>;
  };
  __photograph?: (clip: Box) => Promise<string>;
}

// A phone's chat input names the bot instead.
export const chatInput = (page: Page) =>
  page.getByRole("textbox", { name: /^(Ask anything|Message Release helper)/ });

export const canvasPane = (page: Page) =>
  page.getByRole("application", { name: "Canvas", exact: true });

export async function openAttachedCommentPage(
  page: Page,
  query: string,
): Promise<void> {
  await serveArtifactFiles(page, (url) =>
    page.evaluate(
      (requested) =>
        (window as ProbeWindow).__attachedCommentProbe?.serve(requested),
      url,
    ),
  );
  await page.goto(`${fixture("attached-comment-chip")}${query}`);
  await expect(chatInput(page)).toBeVisible();
}

export async function writeInChat(page: Page, text: string): Promise<void> {
  await chatInput(page).click();
  await page.keyboard.insertText(text);
  await expect(chatInput(page)).toHaveText(text);
}

/** Whether `inner` lies wholly inside `outer`. */
export function isInside(inner: Box, outer: Box): boolean {
  return (
    inner.x >= outer.x &&
    inner.y >= outer.y &&
    inner.x + inner.width <= outer.x + outer.width &&
    inner.y + inner.height <= outer.y + outer.height
  );
}

/** Wheels the canvas until `board` is out of its pane. */
export async function panAway(page: Page, board: Locator): Promise<void> {
  const pane = await boxOf(canvasPane(page));
  await page.mouse.move(pane.x + pane.width / 2, pane.y + pane.height / 2);
  await wheelsDelivered(
    page,
    Array.from({ length: PAN_AWAY_EVENTS }, () => ({
      deltaX: 80,
      deltaY: 60,
    })),
    0,
  );
  // A board far enough out is not drawn at all.
  await expect
    .poll(async () => {
      if ((await board.count()) === 0) return true;
      const drawn = await boxOf(board);
      return drawn.x + drawn.width < pane.x;
    })
    .toBe(true);
}
