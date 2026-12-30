import type { Page } from "@playwright/test";

// A page's answers held on their way to the app, for what a person does before
// one arrives.

interface AnswerHold {
  /** What the answers to hold have in them; `null` holds none. */
  key: string | null;
  /** The board whose page's answers to hold; `null` for every page's. */
  from: string | null;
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
      from: null,
      held: [],
      release: () => {
        hold.key = null;
        hold.from = null;
        for (const { data, origin, source } of hold.held.splice(0)) {
          const again = new MessageEvent("message", { data, origin, source });
          released.add(again);
          window.dispatchEvent(again);
        }
      },
    };
    window.__answerHold = hold;
    // The app gives a page half a second to keep an element in view, and five to
    // describe one, and then goes on without it, which a board's hold is not to
    // run into.
    const wait = window.setTimeout.bind(window);
    Object.assign(window, {
      setTimeout: (
        run: TimerHandler,
        delay: number | undefined,
        ...args: unknown[]
      ) =>
        wait(
          run,
          hold.from !== null && (delay === 500 || delay === 5_000)
            ? 60_000
            : delay,
          ...args,
        ),
    });
    window.addEventListener(
      "message",
      (event: MessageEvent<{ readonly result?: unknown } | null>) => {
        const result = event.data?.result;
        if (hold.key === null || released.has(event)) return;
        if (typeof result !== "object" || result === null) return;
        if (!(hold.key in result)) return;
        if (
          hold.from !== null &&
          event.source !==
            document.querySelector<HTMLIFrameElement>(
              `iframe[title="${hold.from}"]`,
            )?.contentWindow
        )
          return;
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

/**
 * As `holdAnswers` for one board's page alone, so that another's still arrive,
 * and for as long as it takes: the app waits for a held answer until then.
 * `element` is what a page says of the element it was asked to describe.
 */
export async function holdBoardAnswers(
  page: Page,
  key: "drawn" | "stamped" | "element",
  board: string,
): Promise<void> {
  await page.evaluate(
    ([name, title]) => {
      if (window.__answerHold === undefined) return;
      window.__answerHold.key = name;
      window.__answerHold.from = title;
    },
    [key, board] as const,
  );
}

export async function waitForHeldAnswer(page: Page): Promise<void> {
  await page.waitForFunction(() => (window.__answerHold?.held.length ?? 0) > 0);
}

/**
 * With a board's `element` answers held, lets the one for a press through and
 * holds the next from that board: its description of what was pressed, which a
 * new comment waits for.
 */
export async function holdDescriptionAfterHit(
  page: Page,
  board: string,
): Promise<void> {
  await waitForHeldAnswer(page);
  await page.evaluate((title) => {
    const hold = window.__answerHold;
    if (hold === undefined) return;
    hold.release();
    hold.key = "element";
    hold.from = title;
  }, board);
  await waitForHeldAnswer(page);
}

/** Lets the held answers arrive, and holds no more. */
export async function releaseAnswers(page: Page): Promise<void> {
  await page.evaluate(() => window.__answerHold?.release());
}
