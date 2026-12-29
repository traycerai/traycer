import type { Page } from "@playwright/test";

// A page's answers held on their way to the app, for what a person does before
// one arrives.

interface AnswerHold {
  /** What the answers to hold have in them; `null` holds none. */
  key: string | null;
  readonly held: MessageEvent<unknown>[];
  readonly release: () => void;
}

declare global {
  interface Window {
    __answerHold?: AnswerHold;
  }
}

/** To be called before the app loads. */
export async function installAnswerHold(page: Page): Promise<void> {
  await page.addInitScript(() => {
    if (window !== window.top) return;
    const released = new WeakSet<Event>();
    const hold: AnswerHold = {
      key: null,
      held: [],
      release: () => {
        hold.key = null;
        for (const { data, origin, source } of hold.held.splice(0)) {
          const again = new MessageEvent("message", { data, origin, source });
          released.add(again);
          window.dispatchEvent(again);
        }
      },
    };
    window.__answerHold = hold;
    window.addEventListener(
      "message",
      (event: MessageEvent<{ readonly result?: unknown } | null>) => {
        const result = event.data?.result;
        if (hold.key === null || released.has(event)) return;
        if (typeof result !== "object" || result === null) return;
        if (!(hold.key in result)) return;
        event.stopImmediatePropagation();
        hold.held.push(event);
      },
      true,
    );
  });
}

/** Holds every answer with `key` in it from now on: a place, or an id written. */
export async function holdAnswers(
  page: Page,
  key: "drawn" | "stamped",
): Promise<void> {
  await page.evaluate((name) => {
    if (window.__answerHold !== undefined) window.__answerHold.key = name;
  }, key);
}

export async function waitForHeldAnswer(page: Page): Promise<void> {
  await page.waitForFunction(() => (window.__answerHold?.held.length ?? 0) > 0);
}

/** Lets the held answers arrive, and holds no more. */
export async function releaseAnswers(page: Page): Promise<void> {
  await page.evaluate(() => window.__answerHold?.release());
}
