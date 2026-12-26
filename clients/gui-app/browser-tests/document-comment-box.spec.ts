import { expect, test, type Locator, type Page } from "@playwright/test";

import { expectPointing, IN_VIEW, lineSays } from "./support/comment-line.ts";
import { fixture } from "./support/fixtures.ts";

// The box of a comment on a PDF or on a presentation: beside what the comment
// is on, and, once that is scrolled out of view, saying so with the way back.
// Real layout and scrolling, which jsdom has none of.

test.use({ viewport: { width: 1000, height: 600 }, actionTimeout: 10_000 });

const WORDS = "words";

function commentBox(page: Page): Locator {
  return page.locator('[data-slot="anchored-draft-popover"]');
}

function field(page: Page): Locator {
  return commentBox(page).locator("[contenteditable]");
}

/** Scrolls what scrolls the document that `on` is in, past a shadow root too. */
async function scrollDocument(on: Locator, to: number): Promise<void> {
  await on.evaluate((element, top) => {
    const scrolls = (node: Element): boolean =>
      node.scrollHeight > node.clientHeight &&
      /auto|scroll/.test(getComputedStyle(node).overflowY);
    let node: Element | null = element;
    while (node !== null && !scrolls(node)) {
      const root = node.getRootNode();
      node =
        node.parentElement ?? (root instanceof ShadowRoot ? root.host : null);
    }
    if (node === null) throw new Error("nothing scrolls the document");
    node.scrollTop = top;
  }, to);
}

for (const viewer of [
  {
    kind: "pdf",
    name: "a PDF",
    /** Comments on the selected text of the first page. */
    comment: async (page: Page): Promise<Locator> => {
      const line = page.getByText("A harbour by the wall.").first();
      await line.selectText();
      await page
        .getByRole("button", { name: "Comment on selected text" })
        .click();
      return line;
    },
  },
  {
    kind: "pptx",
    name: "a presentation",
    /** Comments on the text box of the first slide. */
    comment: async (page: Page): Promise<Locator> => {
      const shape = page
        .locator(".pptx-el")
        .filter({ hasText: "A harbour by the wall." });
      await shape.click();
      return shape;
    },
  },
])
  test(`the box of a comment on ${viewer.name} says when that is out of view, and pressed brings it back`, async ({
    page,
  }) => {
    await page.goto(`${fixture("canvas-play")}?document=${viewer.kind}`);
    await page.getByRole("button", { name: /^Comments/ }).click();
    const commented = await viewer.comment(page);
    await expect(field(page)).toBeFocused();
    await page.keyboard.type(WORDS);
    await expect.poll(() => lineSays(commentBox(page))).toEqual(IN_VIEW);
    const line = commentBox(page).locator(":scope > button").first();

    await scrollDocument(commented, 100_000);

    await expectPointing(commentBox(page), 0);
    await expect(field(page)).toHaveText(WORDS);

    await line.click();

    await expect.poll(() => lineSays(commentBox(page))).toEqual(IN_VIEW);
    await expect(commented).toBeInViewport();
    await expect(field(page)).toBeFocused();
  });
