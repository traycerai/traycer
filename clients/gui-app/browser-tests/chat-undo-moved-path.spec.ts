import { expect, test, type Locator } from "@playwright/test";

import { fixture } from "./support/fixtures.ts";

// An undo the host refused for one file because its path now leads elsewhere,
// seen on the real chat tile. Real layout is the claim: a long path is cut at
// its start, so the file's name stays inside the toast. What the toast says for
// other mixes of results is proven in Vitest
// (`chat-tile-session-state.test.ts`).

const FILE_NAME = "preferences-panel.tsx";
const MOVED_PATH =
  "/Users/someone/Developer/a-rather-long-organisation-name/monorepo-with-a-long-name/packages/feature-area/src/components/settings/panels/" +
  FILE_NAME;
const RESTORED_PATH = "/Users/someone/Developer/project/src/restored.ts";

const SIZES = [
  ["desktop", { width: 1280, height: 800 }],
  ["phone", { width: 390, height: 780 }],
] as const;

test.use({ colorScheme: "light", deviceScaleFactor: 1 });

/**
 * Where the path's last `tail` characters, the line that clips them and the
 * toast are painted, all read in one frame since the toast slides in.
 */
function paintedPath(path: Locator, tail: string) {
  return path.evaluate((run, text) => {
    const words = run.firstChild;
    if (!(words instanceof Text) || !words.data.endsWith(text)) {
      throw new Error("the path's text does not end with " + text);
    }
    const line = run.parentElement;
    const toast = run.closest("[data-sonner-toast]");
    if (line === null || toast === null) {
      throw new Error("the path is not on a line of a toast");
    }
    const range = document.createRange();
    range.setStart(words, words.length - text.length);
    range.setEnd(words, words.length);
    function edges(painted: Element | Range) {
      const { left, right, top, bottom } = painted.getBoundingClientRect();
      return { left, right, top, bottom };
    }
    return {
      name: edges(range),
      line: edges(line),
      toast: edges(toast),
      cut: line.scrollWidth - line.clientWidth,
    };
  }, tail);
}

for (const [name, size] of SIZES) {
  test(`at a ${name} width, an undo that skipped a moved path warns and keeps the file's name in view`, async ({
    page,
  }) => {
    await page.setViewportSize(size);
    await page.goto(fixture("chat-unlabelled-closed"));
    await expect(page.getByText("An earlier message")).toBeVisible();
    await page.evaluate(() => window.__unlabelledClosed?.stateKind("bot"));

    await page.evaluate(
      ([moved, restored]) =>
        window.__unlabelledClosed?.restoreCompleted([
          {
            filePath: moved,
            status: "skipped",
            operation: "edit",
            reason: "path_moved",
          },
          {
            filePath: restored,
            status: "restored",
            operation: "edit",
            reason: null,
          },
        ]),
      [MOVED_PATH, RESTORED_PATH] as const,
    );

    const toast = page
      .locator("[data-sonner-toast]")
      .filter({ hasText: "1 restored, 1 skipped, 0 failed" });
    await expect(toast).toBeVisible();
    await expect(toast).toHaveAttribute("data-type", "warning");
    await expect(
      toast.getByText(
        "Not undone: this path now leads to a different file than the one that was edited.",
      ),
    ).toBeVisible();
    await expect(
      toast.getByRole("button", { name: "Report issue" }),
    ).toHaveCount(0);

    const path = toast.getByText(MOVED_PATH);
    await expect(path).toBeVisible();
    const painted = await paintedPath(path, FILE_NAME);
    // The path is longer than its line, so something of it has to be cut.
    expect(painted.cut).toBeGreaterThan(0);
    for (const box of [painted.line, painted.toast]) {
      expect(painted.name.left).toBeGreaterThanOrEqual(box.left);
      expect(painted.name.right).toBeLessThanOrEqual(box.right);
      expect(painted.name.top).toBeGreaterThanOrEqual(box.top);
      expect(painted.name.bottom).toBeLessThanOrEqual(box.bottom);
    }

    await toast.getByRole("button", { name: "Show details" }).click();
    const details = page
      .locator("[data-sonner-toast]")
      .filter({ hasText: "Restore details" });
    await expect(details.getByText(`skipped: ${MOVED_PATH}`)).toBeVisible();
    await expect(
      details.getByText(
        "this path now leads to a different file than the one that was edited",
      ),
    ).toBeVisible();
  });
}
