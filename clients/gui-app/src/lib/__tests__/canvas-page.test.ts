import { afterEach, describe, expect, it, vi } from "vitest";
import {
  focusCanvasPageBox,
  focusForPress,
  leaseCanvasPage,
  listenForKeys,
  postToFrame,
  setCanvasPageOpener,
  standInForCanvasPageBox,
  type CanvasPage,
} from "@/lib/canvas-page";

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

/**
 * A canvas page that is open, and boxes in it standing in for holes in the
 * app's page, as `CanvasMovingLayer` makes them.
 */
function openCanvasPage() {
  const pageDocument = frameIn(document).contentDocument;
  if (pageDocument === null) throw new Error("no page document");
  setCanvasPageOpener(() => ({
    document: pageDocument,
    postToFrame: () => undefined,
    setTouchAreas: () => undefined,
    setSharpness: () => undefined,
    close: () => undefined,
  }));
  const lease = leaseCanvasPage();
  const stands: Array<() => void> = [];
  const boxFor = (hole: Element): HTMLElement => {
    const box = pageDocument.createElement("div");
    box.tabIndex = -1;
    pageDocument.body.append(box);
    stands.push(standInForCanvasPageBox(box, hole));
    return box;
  };
  return {
    pageDocument,
    boxFor,
    close: () => {
      for (const stop of stands) stop();
      lease?.release();
    },
  };
}

function keydown(target: Element): void {
  target.dispatchEvent(
    new (target.ownerDocument.defaultView ?? window).KeyboardEvent("keydown", {
      code: "ArrowRight",
      bubbles: true,
    }),
  );
}

describe("listenForKeys", () => {
  // The app's page never hears a key pressed in the canvas page, so the box
  // relays it.
  it("hears a key pressed in the box of a hole inside its element, and no other", () => {
    vi.useFakeTimers();
    const page = openCanvasPage();
    const surface = document.body.appendChild(document.createElement("div"));
    const hole = surface.appendChild(document.createElement("div"));
    const elsewhere = document.body.appendChild(document.createElement("div"));
    const box = page.boxFor(hole);
    const inBox = box.appendChild(page.pageDocument.createElement("button"));
    const heardBySurface = vi.fn();
    const heardElsewhere = vi.fn();
    const stopSurface = listenForKeys(surface, heardBySurface);
    const stopElsewhere = listenForKeys(elsewhere, heardElsewhere);

    keydown(inBox);

    expect(heardBySurface).toHaveBeenCalledTimes(1);
    expect(heardElsewhere).not.toHaveBeenCalled();

    stopSurface();
    stopElsewhere();
    keydown(inBox);
    surface.dispatchEvent(new KeyboardEvent("keydown", { bubbles: true }));
    expect(heardBySurface).toHaveBeenCalledTimes(1);

    page.close();
    vi.runAllTimers();
  });
});

describe("focusCanvasPageBox", () => {
  it("focuses the box of a hole inside the element while the page has the keyboard", () => {
    vi.useFakeTimers();
    const page = openCanvasPage();
    const surface = document.body.appendChild(document.createElement("div"));
    const hole = surface.appendChild(document.createElement("div"));
    const otherHole = document.body.appendChild(document.createElement("div"));
    const box = page.boxFor(hole);
    const otherBox = page.boxFor(otherHole);
    const held = page.pageDocument.body.appendChild(
      page.pageDocument.createElement("button"),
    );
    held.focus();
    expect(page.pageDocument.hasFocus()).toBe(true);

    focusCanvasPageBox(surface);

    expect(page.pageDocument.activeElement).toBe(box);
    expect(page.pageDocument.activeElement).not.toBe(otherBox);

    page.close();
    vi.runAllTimers();
  });

  it("leaves the page alone while it does not have the keyboard", () => {
    vi.useFakeTimers();
    const page = openCanvasPage();
    const surface = document.body.appendChild(document.createElement("div"));
    const box = page.boxFor(surface.appendChild(document.createElement("div")));
    expect(page.pageDocument.hasFocus()).toBe(false);

    focusCanvasPageBox(surface);

    expect(page.pageDocument.activeElement).not.toBe(box);

    page.close();
    vi.runAllTimers();
  });
});

describe("focusForPress", () => {
  it("leaves the canvas page's focus on the box that was pressed in", () => {
    vi.useFakeTimers();
    const page = openCanvasPage();
    const surface = document.body.appendChild(document.createElement("div"));
    surface.tabIndex = -1;
    const box = page.boxFor(surface.appendChild(document.createElement("div")));
    const board = box.appendChild(page.pageDocument.createElement("button"));
    board.focus();
    expect(page.pageDocument.activeElement).toBe(board);

    focusForPress(surface, board);

    expect(page.pageDocument.activeElement).toBe(box);

    page.close();
    vi.runAllTimers();
  });
});
