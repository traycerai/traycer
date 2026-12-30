import type { Page } from "@playwright/test";

declare global {
  interface Window {
    __paintedPrompt: (row: Element) => string | null;
  }
}

/** Read the prompt alone, without the sender, timestamp or queue controls. */
export async function installPromptReader(page: Page): Promise<void> {
  await page.evaluate(() => {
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
      }
      return text.replace(/\s+/g, " ").trim();
    };
  });
}
