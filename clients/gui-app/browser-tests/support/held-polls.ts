import type { Page } from "@playwright/test";

// The app asks a page where an element is again every 250 ms. With that held,
// what the app then shows has come of what the page said unasked.

declare global {
  interface Window {
    __arePollsHeld?: boolean;
  }
}

/** To be called before the app loads. */
export async function installPollHold(page: Page): Promise<void> {
  await page.addInitScript(() => {
    if (window !== window.top) return;
    const every = window.setInterval.bind(window);
    Object.assign(window, {
      setInterval: (
        run: () => void,
        delay: number | undefined,
        ...args: unknown[]
      ) =>
        every(
          () => {
            if (delay !== 250 || window.__arePollsHeld !== true) run();
          },
          delay,
          ...args,
        ),
    });
  });
}

export async function holdPolls(page: Page, isHeld: boolean): Promise<void> {
  await page.evaluate((held) => {
    window.__arePollsHeld = held;
  }, isHeld);
}
