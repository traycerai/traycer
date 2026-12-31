/**
 * The canvas page the iOS shell draws under the app. The native plugin is a
 * fake and the window `window.open` returns is a same-origin frame's, so the
 * page is a real document with its own scripts.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { openCanvasPage } from "../src/canvas-page";

const { setSharpness, setTouchAreas } = vi.hoisted(() => ({
  setSharpness: vi.fn(() => Promise.resolve()),
  setTouchAreas: vi.fn(() => Promise.resolve()),
}));
vi.mock("@capacitor/core", () => ({
  registerPlugin: () => ({ setSharpness, setTouchAreas }),
}));

/** jsdom measures nothing, so a test says when the app's size was measured. */
const sizeWatchers = new Set<() => void>();

class FakeResizeObserver implements ResizeObserver {
  private readonly measured: () => void;

  constructor(callback: ResizeObserverCallback) {
    this.measured = () => callback([], this);
  }

  observe(): void {
    sizeWatchers.add(this.measured);
  }

  unobserve(): void {}

  disconnect(): void {
    sizeWatchers.delete(this.measured);
  }
}

beforeEach(() => {
  vi.stubGlobal("ResizeObserver", FakeResizeObserver);
});

/** Every page a test opened, closed after it so none keeps following. */
const closers: (() => void)[] = [];

/** The window the app is handed for its canvas page. */
function stubWindowOpen() {
  const frame = document.createElement("iframe");
  document.body.append(frame);
  const view = frame.contentWindow;
  if (view === null) throw new Error("no window");
  vi.spyOn(window, "open").mockReturnValue(view);
  return { view, close: vi.spyOn(view, "close") };
}

function open() {
  const opened = stubWindowOpen();
  const page = openCanvasPage();
  if (page === null) throw new Error("the canvas page did not open");
  closers.push(page.close);
  return { ...opened, page };
}

/**
 * Makes a change to the app's document and resolves once observers have been
 * told of it. Observers are told in the order they started watching, so the
 * page's mirroring has run by then.
 */
function changing(change: () => void): Promise<void> {
  return new Promise((resolve) => {
    const observer = new MutationObserver(() => {
      observer.disconnect();
      resolve();
    });
    observer.observe(document.documentElement, {
      attributes: true,
      childList: true,
      subtree: true,
      characterData: true,
    });
    change();
  });
}

function appStyle(css: string): HTMLStyleElement {
  const style = document.createElement("style");
  style.textContent = css;
  document.head.append(style);
  return style;
}

function stylesIn(page: Document): (string | null)[] {
  return [...page.head.querySelectorAll("style")].map(
    (style) => style.textContent,
  );
}

afterEach(() => {
  for (const close of closers.splice(0)) close();
  document.head.replaceChildren();
  document.body.replaceChildren();
  for (const name of document.documentElement.getAttributeNames())
    document.documentElement.removeAttribute(name);
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  vi.useRealTimers();
  sizeWatchers.clear();
  setSharpness.mockClear();
  setTouchAreas.mockClear();
});

describe("openCanvasPage", () => {
  it("starts the page with the app's stylesheets and root attributes", () => {
    appStyle(".a { color: red }");
    const link = document.createElement("link");
    link.rel = "stylesheet";
    link.setAttribute("href", "assets/app.css");
    const icon = document.createElement("link");
    icon.rel = "icon";
    icon.setAttribute("href", "icon.png");
    document.head.append(link, icon);
    document.documentElement.setAttribute("class", "dark");
    document.documentElement.setAttribute("style", "--inset: 4px;");

    const { page } = open();

    expect(stylesIn(page.document)).toEqual([".a { color: red }"]);
    expect(
      [...page.document.head.querySelectorAll("link")].map((copy) =>
        copy.getAttribute("href"),
      ),
    ).toEqual([new URL("assets/app.css", document.baseURI).href]);
    expect(page.document.documentElement.getAttribute("class")).toBe("dark");
    expect(page.document.documentElement.getAttribute("style")).toBe(
      "--inset: 4px;",
    );
  });

  it("keeps the page's styles and root attributes in step with the app's", async () => {
    const first = appStyle(".a {}");
    document.documentElement.setAttribute("data-theme", "dusk");
    const { page } = open();

    await changing(() => appStyle(".b {}"));
    expect(stylesIn(page.document)).toEqual([".a {}", ".b {}"]);

    await changing(() => {
      first.textContent = ".a { color: blue }";
    });
    expect(stylesIn(page.document)).toEqual([".a { color: blue }", ".b {}"]);

    await changing(() => first.remove());
    expect(stylesIn(page.document)).toEqual([".b {}"]);

    await changing(() => {
      document.documentElement.removeAttribute("data-theme");
      document.documentElement.setAttribute("class", "light");
    });
    expect(page.document.documentElement.hasAttribute("data-theme")).toBe(
      false,
    );
    expect(page.document.documentElement.getAttribute("class")).toBe("light");
  });

  it("copies a style the app inserts earlier to the same place in the page", async () => {
    const first = appStyle(".b {}");
    const last = appStyle(".d {}");
    const { page } = open();

    await changing(() => last.before(appStyle(".c {}")));
    await changing(() => first.before(appStyle(".a {}")));

    expect(stylesIn(page.document)).toEqual([
      ".a {}",
      ".b {}",
      ".c {}",
      ".d {}",
    ]);
  });

  it("posts to a frame from a script of the page's own", () => {
    const { page } = open();
    const frame = page.document.createElement("iframe");
    page.document.body.append(frame);
    const target = frame.contentWindow;
    if (target === null) throw new Error("no frame window");
    const posted = vi.spyOn(target, "postMessage");

    page.postToFrame(target, { hello: "board" });

    expect(posted).toHaveBeenCalledWith({ hello: "board" }, "*");
  });

  it("lays the page out as wide as the app after a resize, sending no sharpness", () => {
    vi.useFakeTimers();
    const { page } = open();

    vi.spyOn(window, "innerWidth", "get").mockReturnValue(812);
    window.dispatchEvent(new Event("resize"));
    vi.advanceTimersByTime(1000);

    expect(
      page.document
        .querySelector('meta[name="viewport"]')
        ?.getAttribute("content"),
    ).toMatch(/^width=812,/);
    expect(setSharpness).not.toHaveBeenCalled();
  });

  it("lays the page out anew when the app's width changes with no resize event", () => {
    const { page } = open();

    vi.spyOn(window, "innerWidth", "get").mockReturnValue(1180);
    for (const measured of sizeWatchers) measured();

    expect(
      page.document
        .querySelector('meta[name="viewport"]')
        ?.getAttribute("content"),
    ).toMatch(/^width=1180,/);
  });

  it("lets go of its boards every time the app's page takes the focus, until closed", () => {
    const { view, page } = open();
    // jsdom has no window focus of its own.
    const focused = vi.spyOn(view, "focus").mockImplementation(() => undefined);

    window.dispatchEvent(new Event("focus"));
    window.dispatchEvent(new Event("focus"));
    expect(focused).toHaveBeenCalledTimes(2);

    page.close();
    window.dispatchEvent(new Event("focus"));
    expect(focused).toHaveBeenCalledTimes(2);
  });

  it("stops following the app and closes the window on close", async () => {
    const { page, close } = open();

    page.close();
    setSharpness.mockClear();
    await changing(() => {
      appStyle(".late {}");
      document.documentElement.setAttribute("class", "late");
    });
    window.dispatchEvent(new Event("resize"));

    expect(close).toHaveBeenCalledTimes(1);
    expect(stylesIn(page.document)).toEqual([]);
    expect(page.document.documentElement.hasAttribute("class")).toBe(false);
    expect(setSharpness).not.toHaveBeenCalled();
  });
});

/** A canvas page, painted at full sharpness, on a fake clock. */
function openOnFakeClock() {
  vi.useFakeTimers();
  return open().page;
}

describe("openCanvasPage giving up", () => {
  function warnings() {
    return vi.spyOn(console, "warn").mockImplementation(() => undefined);
  }

  it("says so when the app is given no window", () => {
    const warn = warnings();
    vi.spyOn(window, "open").mockReturnValue(null);

    expect(openCanvasPage()).toBeNull();
    expect(warn.mock.calls).toEqual([
      [
        "[canvas-page] not opened: window.open gave no window; the canvas is drawn in the app's page",
      ],
    ]);
  });

  it("says so, and closes the window, when the page's script does not run", () => {
    const warn = warnings();
    const { view, close } = stubWindowOpen();
    // The script's definition goes nowhere, as if it had never run.
    Object.defineProperty(view, "postToFrame", {
      get: () => undefined,
      set: () => undefined,
    });

    expect(openCanvasPage()).toBeNull();
    expect(warn.mock.calls).toEqual([
      [
        "[canvas-page] not opened: the page's script did not run; the canvas is drawn in the app's page",
      ],
    ]);
    expect(close).toHaveBeenCalledTimes(1);
  });

  it("says nothing when the page opens", () => {
    const warn = warnings();

    open();

    expect(warn).not.toHaveBeenCalled();
  });
});

describe("openCanvasPage sharpness", () => {
  it("sends a change once it has held for 150 ms", () => {
    const page = openOnFakeClock();

    page.setSharpness(0.5);
    vi.advanceTimersByTime(149);
    expect(setSharpness).not.toHaveBeenCalled();

    vi.advanceTimersByTime(1);
    expect(setSharpness.mock.calls).toEqual([[{ sharpness: 0.5 }]]);
  });

  it("sends only the last of two values asked within the wait", () => {
    const page = openOnFakeClock();

    page.setSharpness(0.5);
    vi.advanceTimersByTime(100);
    page.setSharpness(0.25);
    vi.advanceTimersByTime(149);
    expect(setSharpness).not.toHaveBeenCalled();

    vi.advanceTimersByTime(1000);
    expect(setSharpness.mock.calls).toEqual([[{ sharpness: 0.25 }]]);
  });

  it("does not restart the wait when the same value is asked again", () => {
    const page = openOnFakeClock();

    page.setSharpness(0.5);
    vi.advanceTimersByTime(100);
    page.setSharpness(0.5);
    vi.advanceTimersByTime(50);
    expect(setSharpness.mock.calls).toEqual([[{ sharpness: 0.5 }]]);

    for (let asked = 0; asked < 8; asked += 1) {
      page.setSharpness(0.5);
      vi.advanceTimersByTime(100);
    }
    expect(setSharpness).toHaveBeenCalledTimes(1);
  });

  it("drops a pending change when the page's own sharpness is asked for", () => {
    const page = openOnFakeClock();

    page.setSharpness(0.5);
    vi.advanceTimersByTime(100);
    page.setSharpness(1);
    vi.advanceTimersByTime(1000);

    expect(setSharpness).not.toHaveBeenCalled();
  });

  it("sends nothing once closed within the wait", () => {
    const page = openOnFakeClock();

    page.setSharpness(0.5);
    vi.advanceTimersByTime(100);
    page.close();
    vi.advanceTimersByTime(1000);

    expect(setSharpness).not.toHaveBeenCalled();
  });
});
