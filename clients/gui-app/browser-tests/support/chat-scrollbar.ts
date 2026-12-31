import { expect, type Locator, type Page } from "@playwright/test";

export async function showNativeScrollbar(page: Page): Promise<void> {
  await page.addStyleTag({
    content: `
      [data-testid="chat-messages-scroll"] { scrollbar-width:auto !important; }
      [data-testid="chat-messages-scroll"]::-webkit-scrollbar { display:block !important; width: 16px !important; }
      [data-testid="chat-messages-scroll"]::-webkit-scrollbar-track { background:white !important; }
      [data-testid="chat-messages-scroll"]::-webkit-scrollbar-thumb { background:black !important; }
    `,
  });
}

export async function nativeThumb(scroller: Locator) {
  const thumb = await scroller.evaluate((node) => {
    if (!(node instanceof HTMLElement))
      throw new Error("Expected the conversation's HTML scroll container");
    const box = node.getBoundingClientRect();
    const gutter = node.offsetWidth - node.clientWidth;
    return {
      gutter,
      x: box.right - gutter / 2,
      y:
        box.top +
        (node.clientHeight * (node.scrollTop + node.clientHeight / 2)) /
          node.scrollHeight,
      top: box.top,
      bottom: box.bottom,
    };
  });
  expect(thumb.gutter).toBeGreaterThan(0);
  return thumb;
}
