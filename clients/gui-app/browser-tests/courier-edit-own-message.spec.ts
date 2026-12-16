import { expect, test, type Locator, type Page } from "@playwright/test";

import { fixture, nextFrames } from "./support/fixtures.ts";

// A person's own bubble in a bot's chat, edited in place (fixture
// `src/__tests__/browser/courier-edit-own-message.tsx`: the real list in the
// bubble view over forty of the person's messages). On a phone the editor
// takes the whole column and the line under it stays inside the screen with
// Cancel and Send in reach; on a wide screen the editor is no wider than a
// bubble may be; and opening or closing the editor on a bubble in the middle
// of a scrolled list does not move that bubble on screen. Widths and scroll
// position are the claim, so a real browser.

const SCROLLER = '[data-testid="chat-messages-scroll"]';
const EDITOR = "[data-courier-user-message-editor]";
const NOTE = "Sending replaces this and clears the messages after it.";
/** A bubble may shift by rounding only. */
const JUMP_TOLERANCE_PX = 2;
/**
 * The list re-seats its rows when it comes to rest, and its scroll node
 * carries this attribute while a re-seat waits for that
 * (`data-row-slice-rest-wait` in `chat-messages.tsx`). A measurement taken
 * while it is set could miss the jump the re-seat makes.
 */
const REST_WAIT_ATTRIBUTE = "data-row-slice-rest-wait";

/**
 * Waits until the list is at rest: two frames for the action's layout, the
 * rest-wait attribute gone from the scroll node, then two frames for the
 * re-seat it ended with.
 */
async function waitForListAtRest(page: Page): Promise<void> {
  await nextFrames(page, 2);
  await page.evaluate(
    ({ selector, attribute }) =>
      new Promise<void>((resolve) => {
        const found = document.querySelector(selector);
        if (!(found instanceof HTMLElement)) throw new Error("no scroller");
        const node: HTMLElement = found;
        if (!node.hasAttribute(attribute)) {
          resolve();
          return;
        }
        const observer = new MutationObserver(() => {
          if (node.hasAttribute(attribute)) return;
          observer.disconnect();
          resolve();
        });
        observer.observe(node, {
          attributes: true,
          attributeFilter: [attribute],
        });
      }),
    { selector: SCROLLER, attribute: REST_WAIT_ATTRIBUTE },
  );
  await nextFrames(page, 2);
}

/**
 * Scrolls the list up into its middle and returns the message nearest the
 * centre of the list's frame, whose bubble the tests then edit.
 */
async function scrollToMiddleRow(page: Page): Promise<Locator> {
  await expect(page.locator(SCROLLER)).toBeVisible();
  await expect(
    page.locator(`${SCROLLER} [data-message-id]`).first(),
  ).toBeVisible();
  await page.evaluate((selector) => {
    const node = document.querySelector(selector);
    if (!(node instanceof HTMLElement)) throw new Error("no scroller");
    node.scrollTop = node.scrollHeight / 2;
  }, SCROLLER);
  await waitForListAtRest(page);
  const id = await page.evaluate((selector) => {
    const node = document.querySelector(selector);
    if (!(node instanceof HTMLElement)) throw new Error("no scroller");
    const frame = node.getBoundingClientRect();
    const middle = frame.top + frame.height / 2;
    let best: { id: string; distance: number } | null = null;
    for (const row of node.querySelectorAll("[data-message-id]")) {
      const box = row.getBoundingClientRect();
      const distance = Math.abs(box.top + box.height / 2 - middle);
      const rowId = row.getAttribute("data-message-id");
      if (rowId !== null && (best === null || distance < best.distance)) {
        best = { id: rowId, distance };
      }
    }
    if (best === null) throw new Error("no message in the list");
    return best.id;
  }, SCROLLER);
  return page.locator(`${SCROLLER} [data-message-id="${id}"]`);
}

const FOCUS_MENU = '[data-testid="courier-focus-menu"]';

/**
 * Presses the bubble's Edit as a person does: on a wide screen the line shows
 * while the pointer is over the bubble, and on a phone a tap on the bubble
 * opens it.
 */
async function pressEdit(page: Page, row: Locator): Promise<void> {
  const bubble = row.getByText(/^Message \d+:/u);
  const touch = await page.evaluate(
    () => matchMedia("(pointer: coarse)").matches,
  );
  if (touch) {
    const found = await box(bubble);
    await page.touchscreen.tap(
      found.x + found.width / 2,
      found.y + found.height / 2,
    );
  } else {
    await bubble.hover();
  }
  // On a phone the focus menu is drawn over the list, not inside the row.
  const edit = touch
    ? page.locator(FOCUS_MENU).getByRole("menuitem", { name: "Edit" })
    : row.getByRole("button", { name: "Edit" });
  await edit.click();
}

async function openEditor(page: Page): Promise<Locator> {
  await page.goto(fixture("courier-edit-own-message"));
  const row = await scrollToMiddleRow(page);
  await pressEdit(page, row);
  await expect(row.locator(EDITOR)).toBeVisible();
  await expect(row.getByText(NOTE)).toBeVisible();
  await nextFrames(page, 3);
  return row;
}

async function box(target: Locator) {
  const found = await target.boundingBox();
  if (found === null) throw new Error("the element has no box");
  return found;
}

test.describe("a bubble in the middle of a scrolled list", () => {
  test.use({ viewport: { width: 1280, height: 800 } });

  test("stays where it is on screen when its editor opens and when it closes", async ({
    page,
  }) => {
    await page.goto(fixture("courier-edit-own-message"));
    const row = await scrollToMiddleRow(page);
    const before = (await box(row)).y;

    await pressEdit(page, row);
    await expect(row.locator(EDITOR)).toBeVisible();
    await waitForListAtRest(page);
    expect(Math.abs((await box(row)).y - before)).toBeLessThanOrEqual(
      JUMP_TOLERANCE_PX,
    );

    await row.getByRole("button", { name: "Cancel" }).click();
    await expect(row.locator(EDITOR)).toHaveCount(0);
    await waitForListAtRest(page);
    expect(Math.abs((await box(row)).y - before)).toBeLessThanOrEqual(
      JUMP_TOLERANCE_PX,
    );
  });

  test("has an editor no wider than the bubble column", async ({ page }) => {
    const row = await openEditor(page);

    const column = await box(row.locator(EDITOR));
    const editorFrame = await box(row.locator(`${EDITOR} > div`).first());
    expect(editorFrame.width).toBeLessThanOrEqual(column.width * 0.86 + 1);
    expect(editorFrame.width).toBeGreaterThan(0);
  });
});

for (const width of [360, 390] as const) {
  test.describe(`phone ${String(width)} wide`, () => {
    test.use({
      viewport: { width, height: 640 },
      isMobile: true,
      hasTouch: true,
      deviceScaleFactor: 1,
    });

    test("the editor and its line stay inside the screen, and Cancel and Send are in full view", async ({
      page,
    }) => {
      const row = await openEditor(page);

      const editor = await box(row.locator(EDITOR));
      const note = await box(row.getByText(NOTE));
      expect(editor.x).toBeGreaterThanOrEqual(0);
      expect(editor.x + editor.width).toBeLessThanOrEqual(width);
      expect(note.x).toBeGreaterThanOrEqual(0);
      expect(note.x + note.width).toBeLessThanOrEqual(width);
      expect(
        await page.evaluate(
          () =>
            document.documentElement.scrollWidth <=
            document.documentElement.clientWidth,
        ),
      ).toBe(true);

      for (const name of ["Cancel", "Send edit"]) {
        const button = row.getByRole("button", { name });
        await expect(button).toBeVisible();
        const found = await box(button);
        expect(found.x).toBeGreaterThanOrEqual(0);
        expect(found.x + found.width).toBeLessThanOrEqual(width);
        // Not clipped by the editor around it.
        expect(found.x).toBeGreaterThanOrEqual(editor.x);
        expect(found.x + found.width).toBeLessThanOrEqual(
          editor.x + editor.width,
        );
      }
    });
  });
}
