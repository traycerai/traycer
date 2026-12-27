import { expect, type Locator, type Page } from "@playwright/test";
import { boxOf, nextFrames, type Box } from "./fixtures.ts";

declare global {
  interface Window {
    __answerHeld: (op: string) => void;
  }
}

function answerOf(card: Locator, name: string): Locator {
  return card.getByRole("button", { name, exact: true });
}

function placesOf(
  card: Locator,
  names: ReadonlyArray<string>,
): Promise<ReadonlyArray<Box>> {
  return Promise.all(names.map((name) => boxOf(answerOf(card, name))));
}

/**
 * Draws a card with `op` held and answers it. "Not now" and each of `adding`
 * stand where they stood, now to press; or, for a person who `mayAdd` nothing,
 * "Not now" does, alone with the line that says whom to ask.
 */
export async function expectAnswersHoldPlaces(input: {
  readonly page: Page;
  readonly card: Locator;
  readonly op: string;
  readonly adding: ReadonlyArray<string>;
  readonly mayAdd: boolean;
}): Promise<void> {
  const { page, card, op, adding, mayAdd } = input;
  const decline = answerOf(card, "Not now");
  await expect(decline).toBeEnabled();
  const waiting = answerOf(card, adding[0]);
  await expect(waiting).toBeDisabled();
  await nextFrames(page, 2);
  const names = ["Not now", ...adding];
  const before = await placesOf(card, names);

  await page.evaluate((name) => window.__answerHeld(name), op);

  if (mayAdd) {
    await expect(waiting).toBeEnabled();
    await nextFrames(page, 2);
    expect(await placesOf(card, names)).toEqual(before);
    return;
  }
  await expect(card.getByText(/^Ask a team admin/)).toBeVisible();
  await nextFrames(page, 2);
  for (const name of adding) await expect(answerOf(card, name)).toHaveCount(0);
  expect(await placesOf(card, ["Not now"])).toEqual([before[0]]);
}
