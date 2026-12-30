import { JSDOM, VirtualConsole, type DOMWindow } from "jsdom";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { PICTURE_IN_PICTURE_SETTLE_MS } from "@/lib/picture-in-picture-return";
import { buildDocument } from "../sandbox-document";

// A video in a served page floats in a picture-in-picture window the page
// cannot see from outside, so the bootstrap reports its enter and its leave
// to the app. These run the document `buildDocument` composes, the way the
// frame does, in a window that is its own parent, so what the bootstrap posts
// to the app lands in `posted`. The bootstrap counts only the browser's own
// events, which jsdom never fires, so the browser's event is played by a
// trusted stand-in handed to the handler the bootstrap registered.

const NONCE = "n-1";
const ENTERED = "traycer/notifications/picture-in-picture-entered";
const LEFT = "traycer/notifications/picture-in-picture-left";

interface Page {
  readonly window: DOMWindow;
  readonly posted: unknown[];
  readonly video: HTMLVideoElement;
  /** What the bootstrap registered on the window for each event type. */
  readonly handlers: ReadonlyMap<string, EventListener>;
}

const windows: DOMWindow[] = [];

beforeEach(() => {
  vi.useFakeTimers();
});

afterEach(() => {
  vi.useRealTimers();
  for (const window of windows.splice(0)) window.close();
});

function between(text: string, open: string, close: string): string {
  const start = text.indexOf(open);
  const end = text.indexOf(close, start + open.length);
  if (start === -1 || end === -1) throw new Error(`no ${open} in the document`);
  return text.slice(start + open.length, end);
}

function startPage(): Page {
  const composed = buildDocument({
    html: "",
    csp: null,
    nonce: NONCE,
    theme: {
      appliesToRoot: true,
      colorScheme: "dark",
      background: null,
      variables: [],
    },
    shortcuts: [],
    artifactPage: "found",
  });
  const { window } = new JSDOM("<!doctype html><html><body></body></html>", {
    runScripts: "dangerously",
    url: "traycer-artifact://artifact-a1--m1/site/index.html",
    virtualConsole: new VirtualConsole(),
  });
  windows.push(window);
  const posted: unknown[] = [];
  window.postMessage = (message: unknown) => {
    posted.push(message);
  };
  const handlers = new Map<string, EventListener>();
  const addListener = window.addEventListener.bind(window);
  window.addEventListener = (
    type: string,
    listener: EventListenerOrEventListenerObject,
    options: boolean | AddEventListenerOptions | undefined,
  ): void => {
    if (typeof listener === "function") handlers.set(type, listener);
    addListener(type, listener, options);
  };
  window.eval(between(composed, "<script>", "</script>"));
  const video = window.document.createElement("video");
  window.document.body.append(video);
  // Without what every served page says as it starts.
  posted.length = 0;
  return { window, posted, video, handlers };
}

/** jsdom plays nothing, so a video's play state is declared on the element. */
function declarePaused(video: HTMLVideoElement, paused: boolean): void {
  Object.defineProperty(video, "paused", { value: paused, configurable: true });
}

/** The browser's own event, which only the browser can make trusted. */
function browserFires(
  page: Page,
  type: "enterpictureinpicture" | "leavepictureinpicture",
): void {
  const handler = page.handlers.get(type);
  if (handler === undefined) throw new Error(`no ${type} handler registered`);
  const event = new Proxy(new page.window.Event(type, { bubbles: true }), {
    get: (nativeEvent, property) => {
      if (property === "isTrusted") return true;
      if (property === "target") return page.video;
      const value: unknown = Reflect.get(nativeEvent, property);
      if (typeof value !== "function") return value;
      return (...args: unknown[]): unknown =>
        Reflect.apply(value, nativeEvent, args);
    },
  });
  handler(event);
}

/** The page's own script making the same event up. */
function pageDispatches(
  page: Page,
  type: "enterpictureinpicture" | "leavepictureinpicture",
): void {
  page.video.dispatchEvent(new page.window.Event(type, { bubbles: true }));
}

function postedMethods(page: Page): unknown[] {
  return page.posted.flatMap((message) =>
    typeof message === "object" && message !== null && "method" in message
      ? [message.method]
      : [],
  );
}

describe("a served page's picture-in-picture reports", () => {
  it("tells the app a video entered the floating window, with the page's nonce", () => {
    const page = startPage();

    browserFires(page, "enterpictureinpicture");

    expect(page.posted).toContainEqual({
      jsonrpc: "2.0",
      method: ENTERED,
      params: { nonce: NONCE },
    });
  });

  it("tells the app a video still playing left it, once the settle has passed", () => {
    const page = startPage();
    declarePaused(page.video, false);

    browserFires(page, "leavepictureinpicture");
    vi.advanceTimersByTime(PICTURE_IN_PICTURE_SETTLE_MS - 1);
    expect(postedMethods(page)).not.toContain(LEFT);

    vi.advanceTimersByTime(1);
    expect(page.posted).toContainEqual({
      jsonrpc: "2.0",
      method: LEFT,
      params: { nonce: NONCE },
    });
  });

  // The window's Close button pauses the video a moment after the leave, so a
  // read at the leave itself would take Close for a return to the page.
  it("stays silent for a video the window's Close button paused after the leave", () => {
    const page = startPage();
    declarePaused(page.video, false);

    browserFires(page, "leavepictureinpicture");
    declarePaused(page.video, true);
    vi.advanceTimersByTime(PICTURE_IN_PICTURE_SETTLE_MS * 2);

    expect(postedMethods(page)).not.toContain(LEFT);
  });

  // The page can post the reports itself, so this does not make them proof of
  // a floating window; it keeps a page's own `dispatchEvent` from raising the
  // app's window on a video that never floated.
  it("ignores picture-in-picture events the page dispatches itself", () => {
    const page = startPage();
    declarePaused(page.video, false);

    pageDispatches(page, "enterpictureinpicture");
    pageDispatches(page, "leavepictureinpicture");
    vi.advanceTimersByTime(PICTURE_IN_PICTURE_SETTLE_MS * 2);

    expect(postedMethods(page)).toEqual([]);
  });
});
