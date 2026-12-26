import { expect, test, type Page } from "@playwright/test";

import { fixture } from "./support/fixtures.ts";

// The bubble tells from its elements whether `courier-bubble-stamp.css` wrote
// the hidden copy of the time on its last line. Only a real browser computes a
// `::after`, so only here can the two be held to each other.

interface Ending {
  readonly name: string;
  /** Whether the stylesheet drew the copy somewhere on the last-child chain. */
  readonly copy: boolean;
  /** Whether the bubble put its time on the last line. */
  readonly inline: boolean;
}

function readEndings(page: Page): Promise<Ending[]> {
  return page.locator("[data-courier-stamp-frame]").evaluateAll((frames) =>
    frames.map((frame) => {
      const body = frame.querySelector(":scope > [data-courier-stamp-body]");
      if (body === null) throw new Error("the bubble has no stamped body");
      let copy = false;
      for (
        let element = body.lastElementChild;
        element !== null;
        element = element.lastElementChild
      ) {
        if (getComputedStyle(element, "::after").content.endsWith(' / ""')) {
          copy = true;
          break;
        }
      }
      return {
        name:
          frame.closest("[data-case]")?.getAttribute("data-case") ??
          body.textContent,
        copy,
        inline: frame.hasAttribute("data-courier-stamp-inline"),
      };
    }),
  );
}

test("the time shares the last line where the stylesheet writes the copy", async ({
  page,
}) => {
  await page.goto(fixture("courier-bubble-stamp-ending"));
  await expect(page.locator("[data-case]").first()).toBeVisible();
  const endings = await readEndings(page);

  expect(endings.filter(({ copy, inline }) => copy !== inline)).toEqual([]);
  expect(
    endings.filter(({ inline }) => !inline).map(({ name }) => name),
  ).toEqual([
    // Show more sits after the text, so the time takes its own line under it.
    "paragraph before Show more",
    "code",
    "table",
    "image",
    "paragraph 10 deep",
    "list item 10 deep",
    "quote 10 deep",
  ]);
});

test("a conversation's real markdown agrees with the stylesheet", async ({
  page,
}) => {
  await page.goto(fixture("courier-bubble-time"));
  await expect(
    page.locator("[data-courier-stamp-frame]").first(),
  ).toBeVisible();
  const endings = await readEndings(page);

  expect(endings.filter(({ copy, inline }) => copy !== inline)).toEqual([]);
  expect(new Set(endings.map(({ inline }) => inline))).toEqual(
    new Set([true, false]),
  );
});
