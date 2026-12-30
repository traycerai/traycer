import type { FrameLocator, Page } from "@playwright/test";

// What a framed page answers to the app's questions about where one of its
// elements is, as the app's window hears it.

export interface PlaceAnswer {
  readonly method: string;
  /** `true` on the questions of the comment's line, the one the page watches for. */
  readonly watchesSight: boolean | undefined;
  readonly box: {
    readonly x: number;
    readonly y: number;
    readonly width: number;
    readonly height: number;
  } | null;
  readonly cutOff: boolean;
  /** When it arrived, by the window's `performance.now()`. */
  readonly at: number;
}

type Asked = Pick<PlaceAnswer, "method" | "watchesSight"> & {
  readonly id: unknown;
};

type Replied = Pick<PlaceAnswer, "box" | "cutOff" | "at">;

interface AnswerWindow extends Window {
  __placeAnswers?: PlaceAnswer[];
}

/**
 * Records the answers of the page in `frame`, to be read with the function
 * answered. The page says in the app's window which question each was to.
 */
export async function recordPlaceAnswers(
  page: Page,
  frame: FrameLocator,
): Promise<() => Promise<readonly PlaceAnswer[]>> {
  await page.evaluate(() => {
    const replies = new Map<unknown, Map<unknown, Replied>>();
    const answers: PlaceAnswer[] = [];
    Object.assign(window, { __placeAnswers: answers });
    window.addEventListener(
      "message",
      (
        event: MessageEvent<{
          readonly id?: unknown;
          readonly result?: Omit<Replied, "at">;
          readonly placeAsked?: Asked;
        } | null>,
      ) => {
        const { id, result, placeAsked } = event.data ?? {};
        const heard = replies.get(event.source) ?? new Map<unknown, Replied>();
        replies.set(event.source, heard);
        if (result?.cutOff !== undefined) {
          const { box, cutOff } = result;
          heard.set(id, { box, cutOff, at: performance.now() });
        }
        if (placeAsked === undefined) return;
        const reply = heard.get(placeAsked.id);
        const { method, watchesSight } = placeAsked;
        if (reply !== undefined)
          answers.push({ method, watchesSight, ...reply });
      },
    );
  });
  await frame.locator("html").evaluate(() => {
    // After the page's own listener, so each answer has left before this does.
    window.addEventListener(
      "message",
      (
        event: MessageEvent<{
          readonly id?: unknown;
          readonly method?: unknown;
          readonly params?: { readonly watchesSight?: boolean };
        } | null>,
      ) => {
        const { id, method, params } = event.data ?? {};
        if (
          method !== "traycer/canvas/element-box" &&
          method !== "traycer/canvas/keep-element-in-view"
        )
          return;
        const placeAsked = {
          id,
          method,
          watchesSight: params?.watchesSight,
        };
        window.parent.postMessage({ placeAsked }, "*");
      },
    );
  });
  return () =>
    page.evaluate(() => (window as AnswerWindow).__placeAnswers ?? []);
}
