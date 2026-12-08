import { afterEach, describe, expect, it, vi } from "vitest";
import {
  leaseCanvasPage,
  postToFrame,
  setCanvasPageOpener,
  type CanvasPage,
} from "@/lib/canvas-page";
import { useCanvasPageOpenStore } from "@/stores/canvas-page-open-store";

function frameIn(owner: Document): HTMLIFrameElement {
  const frame = owner.createElement("iframe");
  owner.body.append(frame);
  return frame;
}

function windowOf(frame: HTMLIFrameElement): Window {
  const view = frame.contentWindow;
  if (view === null) throw new Error("no frame window");
  return view;
}

afterEach(() => {
  setCanvasPageOpener(null);
  document.body.replaceChildren();
  vi.useRealTimers();
});

describe("postToFrame", () => {
  it("posts through the canvas page only to a frame that is in it", () => {
    vi.useFakeTimers();
    const pageDocument = frameIn(document).contentDocument;
    if (pageDocument === null) throw new Error("no page document");
    const throughPage = vi.fn<CanvasPage["postToFrame"]>();
    setCanvasPageOpener(() => ({
      document: pageDocument,
      postToFrame: throughPage,
      setTouchAreas: () => undefined,
      setSharpness: () => undefined,
      close: () => undefined,
    }));
    const lease = leaseCanvasPage();
    const inPage = frameIn(pageDocument);
    const inApp = frameIn(document);
    const direct = vi.spyOn(windowOf(inApp), "postMessage");
    const directToPageFrame = vi.spyOn(windowOf(inPage), "postMessage");

    postToFrame(inPage, { to: "page" });
    postToFrame(inApp, { to: "app" });

    expect(throughPage.mock.calls).toEqual([
      [windowOf(inPage), { to: "page" }],
    ]);
    expect(directToPageFrame).not.toHaveBeenCalled();
    expect(direct.mock.calls).toEqual([[{ to: "app" }, "*"]]);

    lease?.release();
    vi.runAllTimers();
  });
});

describe("leaseCanvasPage", () => {
  it("ignores what a released lease says it shows", () => {
    vi.useFakeTimers();
    const setTouchAreas = vi.fn<CanvasPage["setTouchAreas"]>();
    const close = vi.fn<CanvasPage["close"]>();
    setCanvasPageOpener(() => ({
      document: document.implementation.createHTMLDocument(),
      postToFrame: () => undefined,
      setTouchAreas,
      setSharpness: () => undefined,
      close,
    }));
    const gone = leaseCanvasPage();
    const staying = leaseCanvasPage();
    gone?.release();
    setTouchAreas.mockClear();

    gone?.show({
      areas: [{ x: 0, y: 0, width: 10, height: 10 }],
      exclusions: [],
      sharpness: 1,
    });
    expect(setTouchAreas).not.toHaveBeenCalled();

    staying?.release();
    vi.runAllTimers();
    expect(close).toHaveBeenCalledTimes(1);
  });
});

describe("whether the canvas page is open", () => {
  const open = (): boolean => useCanvasPageOpenStore.getState().open;

  it("is true from the first lease until the last release closes the page", () => {
    vi.useFakeTimers();
    setCanvasPageOpener(() => ({
      document: document.implementation.createHTMLDocument(),
      postToFrame: () => undefined,
      setTouchAreas: () => undefined,
      setSharpness: () => undefined,
      close: () => undefined,
    }));
    expect(open()).toBe(false);

    const first = leaseCanvasPage();
    const second = leaseCanvasPage();
    expect(open()).toBe(true);

    first?.release();
    vi.runAllTimers();
    expect(open()).toBe(true);

    second?.release();
    // The page closes a task later.
    expect(open()).toBe(true);
    vi.runAllTimers();
    expect(open()).toBe(false);
  });

  it("stays false when no page can be opened", () => {
    setCanvasPageOpener(() => null);

    expect(leaseCanvasPage()).toBeNull();
    expect(open()).toBe(false);
  });
});
