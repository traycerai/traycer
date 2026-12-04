import { expect, test, type Locator, type Page } from "@playwright/test";

import { centreOf, fixture, nextFrames } from "./support/fixtures.ts";

// A chat that carries a migration reason refuses typing and sending. Real
// input is the claim: trusted keystrokes into the real composer, with the
// focus where the person left it, and the send chords after the reason takes
// the composer away. jsdom has no real editor focus to leave behind. What each
// surface closes, and keeps, is proven in Vitest
// (`chat-tile-migration-*.test.tsx`). The fixture
// (`src/__tests__/browser/chat-migration-composer.tsx`) is the real chat tile
// with fake transports, which record every frame the app sends.

type Reason = "updating" | "unchecked" | "set-aside";

declare global {
  interface Window {
    __migrationComposer?: {
      readonly ready: boolean;
      readonly giveReason: (reason: Reason) => void;
      readonly endReason: () => void;
      readonly sent: () => ReadonlyArray<string>;
    };
  }
}

const NOTICES: Readonly<Record<Reason, string>> = {
  updating: "This chat is read-only until its update finishes.",
  unchecked: "We couldn't finish checking this chat. It's read-only for now.",
  "set-aside":
    "This chat couldn't be updated to the new version. Nothing in it was deleted. Report it so we can fix it.",
};

test.use({ viewport: { width: 900, height: 700 }, colorScheme: "light" });

/** The tile's message box. */
function messageBox(page: Page): Locator {
  return page.getByTestId("chat-tile").locator('[contenteditable="true"]');
}

function sends(page: Page): Promise<number> {
  return page.evaluate(
    () =>
      window.__migrationComposer?.sent().filter((kind) => kind === "send")
        .length ?? 0,
  );
}

/** Clicks into the message box where it is on screen and types `text`. */
async function typeIntoMessageBox(page: Page, text: string): Promise<void> {
  const point = await centreOf(messageBox(page));
  await page.mouse.click(point.x, point.y);
  await expect(messageBox(page)).toBeFocused();
  await page.keyboard.type(text);
  await expect(messageBox(page)).toContainText(text);
}

/** Opens the chat and shows that a typed message is sent while it has no reason. */
async function openAndSendOnce(page: Page): Promise<void> {
  await page.goto(fixture("chat-migration-composer"));
  await expect(page.getByText("An earlier message")).toBeVisible();
  await typeIntoMessageBox(page, "before the reason");
  await page.keyboard.press("Enter");
  await expect.poll(() => sends(page)).toBe(1);
}

/** Typing and both send chords, wherever the focus now is. */
async function typeAndPressSend(page: Page): Promise<void> {
  await page.keyboard.type("after the reason");
  await page.keyboard.press("Enter");
  await page.keyboard.press("ControlOrMeta+Enter");
  await nextFrames(page, 3);
}

for (const reason of ["updating", "unchecked", "set-aside"] as const) {
  test(`a draft in the message box when the chat gets its ${reason} reason can be neither added to nor sent`, async ({
    page,
  }) => {
    await openAndSendOnce(page);
    await typeIntoMessageBox(page, "half written");
    const boxWasAt = await centreOf(messageBox(page));

    await page.evaluate(
      (given) => window.__migrationComposer?.giveReason(given),
      reason,
    );

    await expect(page.getByText(NOTICES[reason])).toBeVisible();
    await expect(messageBox(page)).toHaveCount(0);
    await typeAndPressSend(page);
    // A press where the message box was puts no editor under the keyboard.
    await page.mouse.click(boxWasAt.x, boxWasAt.y);
    await typeAndPressSend(page);

    expect(await sends(page)).toBe(1);
    await expect(page.getByText("after the reason")).toHaveCount(0);
  });
}

test("a chat takes typing and sends again once its reason ends", async ({
  page,
}) => {
  await openAndSendOnce(page);
  await page.evaluate(() => window.__migrationComposer?.giveReason("updating"));
  await expect(messageBox(page)).toHaveCount(0);

  await page.evaluate(() => window.__migrationComposer?.endReason());

  await expect(messageBox(page)).toBeVisible();
  await typeIntoMessageBox(page, "typed after");
  await page.keyboard.press("Enter");
  await expect.poll(() => sends(page)).toBe(2);
});
