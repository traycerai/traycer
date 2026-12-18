import { expect, test, type Locator, type Page } from "@playwright/test";

import { boxOf, centreOf, fixture, nextFrames } from "./support/fixtures.ts";

// A chat with no stated kind takes no person's typing or send until its own
// host says it is open. Real input is the claim: trusted keystrokes into the
// real composer, at a desktop and a phone width, and a chord pressed where the
// message box was. What each surface closes is proven in Vitest
// (`chat-tile-unlabelled-closed.test.tsx` and its neighbours). The fixture
// (`src/__tests__/browser/chat-unlabelled-closed.tsx`) is the real chat tile
// with fake transports, which record every frame the app sends.

type Answer = {
  readonly kindlessAreUpdating?: boolean;
};

declare global {
  interface Window {
    __unlabelledClosed?: {
      readonly ready: boolean;
      readonly answer: (result: Answer) => void;
      readonly clearAnswer: () => void;
      readonly stateKind: (kind: "bot" | "thread") => void;
      readonly madeHere: () => void;
      readonly runsOlder: () => void;
      readonly runsCurrent: () => void;
      readonly sent: () => ReadonlyArray<string>;
    };
  }
}

// Each names the chat by its kind ("This bot …"), as the task panel reads it.
const NEUTRAL =
  /^We couldn't load access details for this (bot|thread|agent)\. It's read-only for now\.$/;
const UPDATING =
  /^This (bot|thread|agent) is read-only until its update finishes\.$/;
const OLDER =
  /This (bot|thread|agent) is on .+, which runs an older Traycer\. Update Traycer there to use it from here\./;

const SIZES = [
  ["desktop", { width: 900, height: 600 }],
  ["phone", { width: 390, height: 780 }],
] as const;

test.use({ colorScheme: "light", deviceScaleFactor: 1 });

function messageBox(page: Page): Locator {
  return page.getByTestId("chat-tile").locator('[contenteditable="true"]');
}

function sends(page: Page): Promise<number> {
  return page.evaluate(
    () =>
      window.__unlabelledClosed?.sent().filter((kind) => kind === "send")
        .length ?? 0,
  );
}

/** The chat tile at `size`, loaded, before its host has said anything. */
async function openAt(
  page: Page,
  size: { readonly width: number; readonly height: number },
): Promise<void> {
  await page.setViewportSize(size);
  await page.goto(fixture("chat-unlabelled-closed"));
  await expect(page.getByText("An earlier message")).toBeVisible();
}

async function typeIntoMessageBox(page: Page, text: string): Promise<void> {
  const point = await centreOf(messageBox(page));
  await page.mouse.click(point.x, point.y);
  await expect(messageBox(page)).toBeFocused();
  await page.keyboard.type(text);
  await expect(messageBox(page)).toContainText(text);
}

/** Typing and both send chords, wherever the focus now is. */
async function typeAndPressSend(page: Page): Promise<void> {
  await page.keyboard.type("into a closed chat");
  await page.keyboard.press("Enter");
  await page.keyboard.press("ControlOrMeta+Enter");
  await nextFrames(page, 3);
}

for (const [name, size] of SIZES) {
  test.describe(`at a ${name} width`, () => {
    test("a chat its host has not answered for is read-only: no message box, and typing and send chords send nothing", async ({
      page,
    }) => {
      await openAt(page, size);

      await expect(page.getByText(NEUTRAL)).toBeVisible();
      await expect(messageBox(page)).toHaveCount(0);
      await typeAndPressSend(page);
      // A press where the message box would be puts no editor under the keyboard.
      await page.mouse.click(size.width / 2, size.height - 40);
      await typeAndPressSend(page);

      expect(await sends(page)).toBe(0);
      await expect(page.getByText("into a closed chat")).toHaveCount(0);
    });

    test("opens to typing and sending once its host states its kind", async ({
      page,
    }) => {
      await openAt(page, size);
      await expect(messageBox(page)).toHaveCount(0);

      await page.evaluate(() => window.__unlabelledClosed?.stateKind("bot"));

      await expect(messageBox(page)).toBeVisible();
      await expect(page.getByText(NEUTRAL)).toHaveCount(0);
      await typeIntoMessageBox(page, "now open");
      await page.keyboard.press("Enter");
      await expect.poll(() => sends(page)).toBe(1);
    });

    test("a chat being updated says so and takes no message; the answer lost gives back the neutral notice, never an open box", async ({
      page,
    }) => {
      await openAt(page, size);
      await page.evaluate(() =>
        window.__unlabelledClosed?.answer({ kindlessAreUpdating: true }),
      );
      await expect(page.getByText(UPDATING)).toBeVisible();
      await expect(messageBox(page)).toHaveCount(0);

      await page.evaluate(() => window.__unlabelledClosed?.clearAnswer());

      await expect(page.getByText(NEUTRAL)).toBeVisible();
      await expect(messageBox(page)).toHaveCount(0);
      expect(await sends(page)).toBe(0);
    });

    test("a chat this window made is open from the start, and stays open when the host's answer is lost", async ({
      page,
    }) => {
      await openAt(page, size);
      await page.evaluate(() => window.__unlabelledClosed?.madeHere());
      await expect(messageBox(page)).toBeVisible();
      await page.evaluate(() =>
        window.__unlabelledClosed?.answer({ kindlessAreUpdating: true }),
      );
      await page.evaluate(() => window.__unlabelledClosed?.clearAnswer());

      await expect(messageBox(page)).toBeVisible();
      await typeIntoMessageBox(page, "my own chat");
      await page.keyboard.press("Enter");
      await expect.poll(() => sends(page)).toBe(1);
    });

    test("a computer known to run an older Traycer closes even a labelled chat, with Update now, until it offers the migration's methods", async ({
      page,
    }) => {
      await openAt(page, size);
      await page.evaluate(() => window.__unlabelledClosed?.stateKind("bot"));
      await expect(messageBox(page)).toBeVisible();

      await page.evaluate(() => window.__unlabelledClosed?.runsOlder());

      await expect(page.getByText(OLDER)).toBeVisible();
      await expect(
        page.getByTestId("chat-older-computer-update"),
      ).toBeVisible();
      await expect(messageBox(page)).toHaveCount(0);
      await typeAndPressSend(page);
      expect(await sends(page)).toBe(0);

      await page.evaluate(() => window.__unlabelledClosed?.runsCurrent());

      await expect(messageBox(page)).toBeVisible();
      await expect(page.getByText(OLDER)).toHaveCount(0);
    });
  });
}

test("at a phone width the older-computer Update button stays inside the bar without overflowing", async ({
  page,
}) => {
  await openAt(page, { width: 390, height: 844 });
  await page.evaluate(() => window.__unlabelledClosed?.stateKind("bot"));
  await expect(messageBox(page)).toBeVisible();

  await page.evaluate(() => window.__unlabelledClosed?.runsOlder());

  const bar = page
    .getByTestId("chat-tile")
    .locator("[data-mobile-shell-touch-scope]")
    .filter({ has: page.getByTestId("chat-older-computer-update") });
  const update = bar.getByTestId("chat-older-computer-update");
  await expect(update).toBeVisible();
  await nextFrames(page, 2);

  const [barBox, updateBox, overflow] = await Promise.all([
    boxOf(bar),
    boxOf(update),
    bar.evaluate((element) => ({
      scrollWidth: element.scrollWidth,
      clientWidth: element.clientWidth,
    })),
  ]);

  expect(updateBox.x + updateBox.width).toBeLessThanOrEqual(
    barBox.x + barBox.width,
  );
  expect(overflow.scrollWidth).toBeLessThanOrEqual(overflow.clientWidth);
});
