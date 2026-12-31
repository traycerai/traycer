import { expect, test } from "@playwright/test";
import { fixture } from "./support/fixtures";

test("a reply shows plain code before a cold grammar replaces unselected fences", async ({
  page,
}) => {
  await page.goto(`${fixture("kept-thread-switch")}?steps=40`);
  await page.waitForFunction(() => window.__switchProbe.ready());
  const long = page.getByTestId("stable-tile-surface-record-tile-long");
  const code = long.locator("pre code").filter({ hasText: "handler39" });

  // Select the last fence in the first frame in which a reader can see it.
  const first = await page.evaluate(async () => {
    const button = document.querySelector<HTMLButtonElement>(
      '[data-testid="strip-long"]',
    );
    if (!button) throw new Error("Missing long thread");
    button.click();
    for (;;) {
      await new Promise<void>((resolve) =>
        requestAnimationFrame(() => resolve()),
      );
      const fence = Array.from(document.querySelectorAll("pre code")).find(
        (node) =>
          node.textContent.includes("handler39") &&
          node.checkVisibility({
            opacityProperty: true,
            visibilityProperty: true,
          }),
      );
      if (!fence) continue;
      const scroll = fence.closest('[data-testid="chat-messages-scroll"]');
      if (!scroll) throw new Error("Missing chat scroller");
      const viewport = scroll.getBoundingClientRect();
      const rect = fence.getBoundingClientRect();
      if (
        rect.bottom <= viewport.top ||
        rect.top >= viewport.bottom ||
        rect.height === 0
      )
        continue;
      const selection = window.getSelection();
      if (!selection) throw new Error("Missing selection");
      selection.selectAllChildren(fence);
      return {
        highlighted: fence.closest("pre.shiki") !== null,
        text: selection.toString(),
        top: rect.top,
      };
    }
  });
  expect(first.highlighted).toBe(false);
  expect(first.text).toContain("handler39");
  await expect(code).toBeInViewport();
  await expect(long.locator("pre.shiki").first()).toBeAttached();
  expect(await page.evaluate(() => window.getSelection()?.toString())).toBe(
    first.text,
  );
  // Drag backwards from inside the code to before the fence.
  const kept = await code.evaluate((node) => {
    const text = node.firstChild;
    const block = node.closest("[data-quote-code-block]");
    const selection = document.getSelection();
    if (!(text instanceof Text) || !block || !selection)
      throw new Error("Missing plain code");
    selection.setBaseAndExtent(text, 6, block, 0);
    document.dispatchEvent(new Event("selectionchange"));
    return text.isConnected && selection.anchorNode === text;
  });
  expect(kept).toBe(true);
  // Start a new selection as soon as the first one releases the highlight.
  // A queued replacement must not discard that second selection.
  await code.evaluate((node) => {
    const selection = document.getSelection();
    const block = node.closest("[data-quote-code-block]");
    if (!selection || !block) throw new Error("Missing selected block");
    selection.removeAllRanges();
    document.dispatchEvent(new Event("selectionchange"));
    const current = block.querySelector("pre code");
    if (!current) throw new Error("Missing code");
    selection.selectAllChildren(current);
  });
  await expect(code.locator("span.line").first()).toBeAttached();
  expect(
    await page.evaluate(() => window.getSelection()?.toString()),
  ).toContain("handler39");
  await page.evaluate(() => window.getSelection()?.removeAllRanges());
  const top = await code.evaluate((node) => node.getBoundingClientRect().top);
  expect(Math.abs(top - first.top)).toBeLessThanOrEqual(1);
});
