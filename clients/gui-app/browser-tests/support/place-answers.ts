import type { FrameLocator, Page } from "@playwright/test";

// What a framed page answers to the app's questions about where one of its
// elements is, and what it says of them unasked, as the app's window hears it.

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
  /**
   * Which it was to arrive of the messages counted in the app's window, answers
   * and reports alike. It orders them, which a clock cannot: two delivered
   * together can bear the same time.
   */
  readonly receipt: number;
}

/** The app's window, with the count both recorders here number messages by. */
export interface CountingWindow extends Window {
  __receipts?: number;
}

type Asked = Pick<PlaceAnswer, "method" | "watchesSight"> & {
  readonly id: unknown;
};

type Replied = Pick<PlaceAnswer, "box" | "cutOff" | "receipt">;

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
          readonly result?: Omit<Replied, "receipt">;
          readonly placeAsked?: Asked;
        } | null>,
      ) => {
        const { id, result, placeAsked } = event.data ?? {};
        const heard = replies.get(event.source) ?? new Map<unknown, Replied>();
        replies.set(event.source, heard);
        if (result?.cutOff !== undefined) {
          const { box, cutOff } = result;
          // Numbered as it arrives, not as the page says what it answered.
          const counted = window as CountingWindow;
          counted.__receipts = (counted.__receipts ?? 0) + 1;
          heard.set(id, { box, cutOff, receipt: counted.__receipts });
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

export interface PageReport {
  /**
   * `mark` is a test's own, sent from the page by posting `{ mark: true }`, to
   * tell what the page said before something it did there from what it said
   * after.
   */
  readonly kind: "sight" | "layout" | "mark";
  /** As `PlaceAnswer.receipt`, in the same count. */
  readonly receipt: number;
}

interface ReportWindow extends Window {
  __pageReports?: PageReport[];
}

/** Records what pages say from now on, to be read with the function answered. */
export async function recordPageReports(
  page: Page,
): Promise<() => Promise<readonly PageReport[]>> {
  await page.evaluate(() => {
    const reports: PageReport[] = [];
    const kinds = new Map<unknown, PageReport["kind"]>([
      ["traycer/canvas/sight", "sight"],
      ["traycer/canvas/layout", "layout"],
    ]);
    Object.assign(window, { __pageReports: reports });
    window.addEventListener(
      "message",
      (
        event: MessageEvent<{
          readonly method?: unknown;
          readonly mark?: boolean;
        } | null>,
      ) => {
        const { method, mark } = event.data ?? {};
        const kind = mark === true ? "mark" : kinds.get(method);
        if (kind === undefined) return;
        const counted = window as CountingWindow;
        counted.__receipts = (counted.__receipts ?? 0) + 1;
        reports.push({ kind, receipt: counted.__receipts });
      },
    );
  });
  return () =>
    page.evaluate(() => (window as ReportWindow).__pageReports ?? []);
}
