import { mkdir, writeFile } from "node:fs/promises";
import path from "node:path";
import {
  expect,
  test,
  type Locator,
  type Page,
  type TestInfo,
} from "@playwright/test";

import { centreOf, fixture, nextFrames } from "./support/fixtures.ts";

// A chat that carries a migration reason refuses typing and sending. Real
// input is the claim: trusted keystrokes into the real composer, with the
// focus where the person left it, and the send chords after the reason takes
// the composer away. jsdom has no real editor focus to leave behind. What each
// surface closes, and keeps, is proven in Vitest
// (`chat-tile-migration-*.test.tsx`). The fixture
// (`src/__tests__/browser/chat-migration-composer.tsx`) is the real chat tile
// with fake transports, which record every frame the app sends.
//
// Pictures: each screen a reason puts in the chat is attached;
// CHAT_MIGRATION_COMPOSER_SHOTS_DIR=<dir> also writes them into <dir>.

type Reason = "updating" | "unchecked" | "set-aside";

declare global {
  interface Window {
    __migrationComposer?: {
      readonly ready: boolean;
      readonly giveReason: (reason: Reason) => void;
      readonly endReason: () => void;
      readonly sent: () => ReadonlyArray<string>;
      readonly askQuestion: () => void;
      readonly labelAgent: () => void;
      readonly setDarkTheme: () => void;
    };
  }
}

// Each names the chat by its kind ("This bot …"), as the task panel reads it.
const NOTICES: Readonly<Record<Reason, RegExp>> = {
  updating:
    /^This (bot|thread|agent) is read-only until its update finishes\.$/,
  unchecked:
    /^We couldn't finish checking this (bot|thread|agent)\. It's read-only for now\.$/,
  "set-aside":
    /^This (bot|thread|agent) couldn't be updated to the new version\. Nothing in it was deleted\. Report it so we can fix it\.$/,
};

const SHOTS_DIR = process.env.CHAT_MIGRATION_COMPOSER_SHOTS_DIR;
const AGENT_NOTICE =
  "Workers take their work from their bot. Message the bot instead.";

test.use({
  viewport: { width: 900, height: 700 },
  colorScheme: "light",
  deviceScaleFactor: 1,
});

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

/** The chat tile at `size`, loaded, with no reason yet. */
async function openAt(
  page: Page,
  size: { readonly width: number; readonly height: number },
): Promise<void> {
  await page.setViewportSize(size);
  await page.goto(fixture("chat-migration-composer"));
  await expect(page.getByText("An earlier message")).toBeVisible();
  await expect(messageBox(page)).toBeVisible();
}

function give(page: Page, reason: Reason): Promise<void> {
  return page.evaluate(
    (given) => window.__migrationComposer?.giveReason(given),
    reason,
  );
}

async function picture(
  page: Page,
  testInfo: TestInfo,
  name: string,
): Promise<void> {
  await nextFrames(page, 3);
  const shot = await page.screenshot({ animations: "disabled" });
  await testInfo.attach(name, { body: shot, contentType: "image/png" });
  if (SHOTS_DIR === undefined) return;
  await mkdir(SHOTS_DIR, { recursive: true });
  await writeFile(path.join(SHOTS_DIR, `${name}.png`), shot);
}

/** The unchecked notice with its two actions. */
async function expectUncheckedNotice(page: Page): Promise<void> {
  await expect(page.getByText(NOTICES.unchecked)).toBeVisible();
  await expect(page.getByRole("button", { name: "Try again" })).toBeVisible();
  await expect(
    page.getByRole("button", { name: "Report issue" }),
  ).toBeVisible();
}

const DESKTOP_SHOT = { width: 900, height: 420 };
const PHONE_SHOT = { width: 390, height: 560 };

for (const [suffix, size] of [
  ["", DESKTOP_SHOT],
  ["-phone", PHONE_SHOT],
] as const) {
  test(`picture: updating${suffix}`, async ({ page }, testInfo) => {
    await openAt(page, size);
    await give(page, "updating");
    await expect(page.getByText(NOTICES.updating)).toBeVisible();
    await picture(page, testInfo, `updating${suffix}`);
  });

  test(`picture: unchecked${suffix}`, async ({ page }, testInfo) => {
    await openAt(page, size);
    await give(page, "unchecked");
    await expectUncheckedNotice(page);
    await picture(page, testInfo, `unchecked${suffix}`);
  });
}

test("picture: unchecked-dark", async ({ page }, testInfo) => {
  await openAt(page, DESKTOP_SHOT);
  await give(page, "unchecked");
  await page.evaluate(() => window.__migrationComposer?.setDarkTheme());
  await expect(page.locator("html")).toHaveClass(/\bdark\b/);
  await expectUncheckedNotice(page);
  await picture(page, testInfo, "unchecked-dark");
});

test("picture: set-aside", async ({ page }, testInfo) => {
  await openAt(page, DESKTOP_SHOT);
  await give(page, "set-aside");
  await expect(page.getByText(NOTICES["set-aside"])).toBeVisible();
  await expect(
    page.getByRole("button", { name: "Report issue" }),
  ).toBeVisible();
  await picture(page, testInfo, "set-aside");
});

test("picture: question-card", async ({ page }, testInfo) => {
  await openAt(page, { width: 900, height: 600 });
  await give(page, "updating");
  await page.evaluate(() => window.__migrationComposer?.askQuestion());
  await expect(page.getByTestId("interview-card")).toBeVisible();
  await expect(page.getByText(NOTICES.updating)).toBeVisible();
  await picture(page, testInfo, "question-card");
});

test("picture: agent", async ({ page }, testInfo) => {
  await openAt(page, DESKTOP_SHOT);
  await page.evaluate(() => window.__migrationComposer?.labelAgent());
  await expect(page.getByText(AGENT_NOTICE)).toBeVisible();
  await picture(page, testInfo, "agent");
});

test("a multiline draft regains its own height after the updating notice", async ({
  page,
}) => {
  await openAt(page, { width: 900, height: 700 });
  const box = messageBox(page);
  await box.click();
  for (const line of ["one", "two", "three", "four", "five"]) {
    await page.keyboard.insertText(line);
    await page.keyboard.press("Shift+Enter");
  }
  await nextFrames(page, 12);
  const height = await box.evaluate((el) => el.getBoundingClientRect().height);
  await give(page, "updating");
  await expect(page.getByText(NOTICES.updating)).toBeVisible();
  await page.evaluate(() => window.__migrationComposer?.endReason());
  await expect(box).toContainText("five");
  await expect
    .poll(() => box.evaluate((el) => el.getBoundingClientRect().height))
    .toBe(height);
  expect(await sends(page)).toBe(0);
});

test("a question stays open when the update ends in Detailed", async ({
  page,
}) => {
  await openAt(page, { width: 900, height: 600 });
  await give(page, "updating");
  await page.evaluate(() => window.__migrationComposer?.askQuestion());
  const question = page.getByTestId("interview-card");
  await expect(question).toBeVisible();
  await expect(page.getByText(NOTICES.updating)).toBeVisible();
  await nextFrames(page, 6);
  const pane = page.getByTestId("chat-messages-scroll");
  const stable = await pane.evaluate(async (node) => {
    window.__migrationComposer?.endReason();
    for (let i = 0; i < 12; ++i) {
      await new Promise(requestAnimationFrame);
      const question = document.querySelector('[data-testid="interview-card"]');
      if (
        !node.isConnected ||
        !question?.checkVisibility({
          opacityProperty: true,
          visibilityProperty: true,
        })
      )
        return false;
    }
    return true;
  });
  expect(stable).toBe(true);
  await expect(page.getByText(NOTICES.updating)).toHaveCount(0);
  await expect(question).toBeInViewport();
  await expect(page.getByText("An earlier message")).toBeInViewport();
  expect(await sends(page)).toBe(0);
});
