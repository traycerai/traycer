import { expect, test, type Page } from "@playwright/test";

import { fixture, nextFrames } from "./support/fixtures.ts";

// In the phone app a service that needs a sign-in shows where to do it, on the
// same line as Refresh, Delete and the switch (`provider-mcp-phone-refresh`).
// Pressing Refresh marks the row busy. Nothing may move for that: the sentence
// must not wrap, the switch must not drop under it, and the rows below must
// stay where a finger is about to press. Only a real layout shows it, at the
// width the list has in the app.
//
// Set MCP_PHONE_REFRESH_SHOTS_DIR to save each row at rest and while it
// refreshes, as text<size>-<provider>-<row>-rest.png and -refreshing.png.

const SHOTS_DIR = process.env.MCP_PHONE_REFRESH_SHOTS_DIR;

/** The app's default and largest text, and the list's width on a 390px phone. */
const TEXT_SIZES = [
  { text: 15, listWidth: 320 },
  { text: 20, listWidth: 298 },
] as const;

const ROWS = [
  {
    provider: "claude-code",
    name: "linear",
    sentence: "Sign in from the Traycer desktop app",
  },
  {
    provider: "codex",
    name: "local-notes",
    sentence: "Sign in from Traycer on that computer.",
  },
  {
    provider: "claude-code",
    name: "local-notes",
    sentence: "Sign-in unavailable",
  },
] as const;

test.use({
  viewport: { width: 390, height: 844 },
  deviceScaleFactor: 3,
  hasTouch: true,
  isMobile: true,
});

/** Every row's box, and its sentence's and controls', by "<row> <part>". */
function layout(page: Page): Promise<Record<string, string>> {
  return page.evaluate(() => {
    const boxes: Record<string, string> = {};
    for (const row of document.querySelectorAll("li")) {
      const name = (
        row.querySelector('button[aria-label^="Expand "]')?.ariaLabel ?? ""
      ).replace("Expand ", "");
      const parts: Record<string, Element | null | undefined> = {
        row,
        sentence: [...row.querySelectorAll("span")].findLast((span) =>
          /^Sign[ -]in /.test(span.textContent),
        ),
        refresh: row.querySelector('button[aria-label^="Refresh "]'),
        delete: row.querySelector('button[aria-label^="Delete "]'),
        switch: row.querySelector('[role="switch"]'),
      };
      for (const [part, element] of Object.entries(parts)) {
        if (!element) continue;
        const box = element.getBoundingClientRect();
        // From the top of the page, so a scroll is no movement.
        boxes[`${name} ${part}`] = [
          `x ${box.x.toFixed(2)}`,
          `y ${(box.y + window.scrollY).toFixed(2)}`,
          `width ${box.width.toFixed(2)}`,
          `height ${box.height.toFixed(2)}`,
        ].join(", ");
      }
    }
    return boxes;
  });
}

for (const { text, listWidth } of TEXT_SIZES) {
  for (const { provider, name, sentence } of ROWS) {
    test(`refreshing a row that says "${sentence}" moves nothing at text size ${String(text)}`, async ({
      page,
    }) => {
      const shoot = async (state: "rest" | "refreshing"): Promise<void> => {
        if (SHOTS_DIR === undefined) return;
        await page.screenshot({
          path: `${SHOTS_DIR}/text${String(text)}-${provider}-${name}-${state}.png`,
          fullPage: true,
        });
      };
      await page.goto(
        `${fixture("provider-mcp-phone-refresh")}?provider=${provider}&text=${String(text)}`,
      );
      const row = page.getByRole("listitem").filter({ hasText: name });
      await expect(row.getByText(sentence, { exact: true })).toBeVisible();
      await expect(page.getByRole("listitem")).toHaveCount(5);
      await expect(page.locator("html")).toHaveCSS(
        "font-size",
        `${String(text)}px`,
      );
      await nextFrames(page, 2);
      const width = await row.evaluate(
        (node) => node.getBoundingClientRect().width,
      );
      expect(Math.abs(width - listWidth)).toBeLessThan(1);

      const rest = await layout(page);
      expect(Object.keys(rest)).toEqual(
        expect.arrayContaining(
          ["row", "sentence", "refresh", "delete", "switch"].map(
            (part) => `${name} ${part}`,
          ),
        ),
      );
      await shoot("rest");

      const refresh = row.getByRole("button", { name: `Refresh ${name}` });
      await refresh.tap();
      await expect(refresh).toBeDisabled();
      await nextFrames(page, 2);
      await shoot("refreshing");
      expect(await layout(page)).toEqual(rest);
    });
  }
}
