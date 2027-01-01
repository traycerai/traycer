import type { Page } from "@playwright/test";

declare global {
  interface Window {
    __paintedPrompt: (row: Element) => string | null;
  }
}

/** Read the prompt alone, without the sender, timestamp or queue controls. */
export async function installPromptReader(page: Page): Promise<void> {
  await page.evaluate(() => {
    function isClipped(parent: Element, box: DOMRect): boolean {
      // Both the preview scroller and the queue can clip text inside the viewport.
      for (
        let ancestor: Element | null = parent;
        ancestor;
        ancestor = ancestor.parentElement
      ) {
        const { overflowX, overflowY } = getComputedStyle(ancestor);
        if (overflowX === "visible" && overflowY === "visible") continue;
        const bounds = ancestor.getBoundingClientRect();
        const left = bounds.left + ancestor.clientLeft;
        const top = bounds.top + ancestor.clientTop;
        if (
          (overflowX !== "visible" &&
            (box.left < left || box.right > left + ancestor.clientWidth)) ||
          (overflowY !== "visible" &&
            (box.top < top || box.bottom > top + ancestor.clientHeight))
        )
          return true;
      }
      return false;
    }

    window.__paintedPrompt = (row) => {
      const contents = row.querySelectorAll(
        '[data-chat-find-unit$=":content"], [data-testid="queued-message-content-preview"]',
      );
      if (contents.length !== 1) return null;
      const content = contents[0];
      // A row can keep its box while its text is transparent or offscreen.
      let text = "";
      const walker = document.createTreeWalker(content, NodeFilter.SHOW_TEXT);
      const range = document.createRange();
      for (let node = walker.nextNode(); node; node = walker.nextNode()) {
        // The image chip adds its own label and a hidden clipboard copy.
        const parent = node.parentElement;
        if (parent?.closest('[data-composer-chip="image-attachment"]'))
          continue;
        const part = node.textContent ?? "";
        text += part;
        if (!part.trim()) continue;
        if (
          !parent?.checkVisibility({
            opacityProperty: true,
            visibilityProperty: true,
          })
        )
          return null;
        range.selectNodeContents(node);
        const box = range.getBoundingClientRect();
        if (
          box.width <= 0 ||
          box.height <= 0 ||
          box.top < 0 ||
          box.bottom > innerHeight ||
          box.left < 0 ||
          box.right > innerWidth
        )
          return null;
        if (isClipped(parent, box)) return null;
      }
      return text.replace(/\s+/g, " ").trim();
    };
  });
}
