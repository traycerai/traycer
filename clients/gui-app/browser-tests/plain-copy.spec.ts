import { test, expect, type Page } from "@playwright/test";
import { fixture } from "./support/fixtures.ts";

declare global {
  interface Window {
    readPlainEdit: () => { saved: string; model: string | undefined };
  }
}

async function copy(page: Page): Promise<string> {
  await page.evaluate(() => navigator.clipboard.writeText("empty"));
  await page.keyboard.press("ControlOrMeta+c");
  return page.evaluate(() => navigator.clipboard.readText());
}

for (const view of ["file", "single", "bundle", "chat"]) {
  test(`copying plain text in ${view} view preserves blank and spaces-only rows`, async ({
    page,
    context,
  }) => {
    await context.grantPermissions(["clipboard-read", "clipboard-write"]);
    await page.goto(
      fixture("plain-copy") +
        "?view=" +
        view +
        (view === "single" || view === "file" ? "&worker" : ""),
    );
    const body = page
      .locator(view === "chat" ? "pre" : "diffs-container [data-content]")
      .first();
    await expect(body).toContainText("delta");
    // A cold chat first paints a fallback, then replaces it with highlighted nodes.
    if (view === "chat")
      await expect(body.locator("code span").first()).toBeAttached();
    if (view === "file") {
      await page.getByRole("button", { name: "Find delta" }).click();
      await expect
        .poll(() =>
          page.evaluate(() =>
            Array.from(CSS.highlights.values(), (highlight) =>
              Array.from(highlight, (range) =>
                range instanceof Range ? range.toString() : null,
              ),
            ).flat(),
          ),
        )
        .toContain("delta");
      const lines = body.locator("[data-line]");
      await expect(lines).toHaveCount(10);
      expect(
        await lines.evaluateAll(
          (rows) =>
            new Set(rows.map((row) => row.getBoundingClientRect().height)).size,
        ),
      ).toBe(1);
      await expect(
        page.locator(
          'diffs-container [data-column-number][data-line-index="8"]',
        ),
      ).toHaveText("9");
    }
    const [a, b] = await body.evaluate((root) => {
      function point(label: string, end: boolean) {
        const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
        while (walker.nextNode()) {
          const node = walker.currentNode;
          const index = (node.textContent ?? "").indexOf(label);
          if (index < 0) continue;
          const r = document.createRange();
          r.setStart(node, index);
          r.setEnd(node, index + label.length);
          const rect = r.getBoundingClientRect();
          return {
            x: end ? rect.right - 1 : rect.left + 1,
            y: rect.top + rect.height / 2,
          };
        }
        throw new Error("Missing text " + label);
      }
      return [point("alpha", false), point("delta", true)];
    });
    await page.mouse.move(a.x, a.y);
    await page.mouse.down();
    await page.mouse.move(b.x, b.y, { steps: 6 });
    await page.mouse.up();
    const expected = "alpha\n\nbeta\n\n\ngamma\n   \ndelta";
    expect.soft(await copy(page)).toBe(expected);
    await page.keyboard.press("ControlOrMeta+a");
    expect(await copy(page)).toBe("\n" + expected + "\n");
  });
}

test("typing into a blank plain row and deleting a character updates the row, editor and saved file", async ({
  page,
}) => {
  await page.goto(fixture("diff-edit-focus") + "?blank");
  const line = page.locator(
    'diffs-container [data-additions] [data-content] > [data-line="2"]',
  );
  await line.click();
  await expect(
    page.locator('diffs-container [contenteditable="true"]'),
  ).toBeAttached();
  await page.keyboard.type("middle!");
  await page.keyboard.press("Backspace");
  await expect(line).toHaveText("middle");
  const expected = "alpha\nmiddle\nbeta";
  await expect
    .poll(() => page.evaluate(() => window.readPlainEdit()))
    .toEqual({ saved: expected, model: expected });
});
