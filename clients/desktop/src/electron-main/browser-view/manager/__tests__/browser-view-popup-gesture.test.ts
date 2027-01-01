import { EventEmitter } from "node:events";
import { describe, expect, it } from "vitest";
import {
  BROWSER_VIEW_POPUP_GESTURE_WINDOW_MS,
  trackBrowserViewPopupGesture,
} from "../browser-view-popup-gesture";

class FakeOpener extends EventEmitter {
  gesture(type: string): void {
    if (type === "mouseDown") {
      this.emit("before-mouse-event", {}, { type, button: "left" });
    }
    if (type === "keyDown" || type === "rawKeyDown") {
      this.emit("input-event", {}, { type, key: "Enter", isAutoRepeat: false });
      return;
    }
    this.emit("input-event", {}, { type });
  }
}

describe("trackBrowserViewPopupGesture", () => {
  it("counts a press in an out-of-process frame without an input-event", () => {
    const opener = new FakeOpener();
    const gesture = trackBrowserViewPopupGesture(opener, () => 1_000);
    opener.emit(
      "before-mouse-event",
      {},
      { type: "mouseDown", button: "left" },
    );
    opener.emit("before-mouse-event", {}, { type: "mouseUp", button: "left" });
    expect(gesture.peek()).toBe(false);
    expect(gesture.consume()).toBe(true);
    expect(gesture.consume()).toBe(false);
  });

  it("ignores a press prevented by the guest input guard", () => {
    const opener = new FakeOpener();
    const gesture = trackBrowserViewPopupGesture(opener, () => 1_000);
    opener.emit(
      "before-mouse-event",
      { defaultPrevented: true },
      { type: "mouseDown", button: "left" },
    );
    expect(gesture.consume()).toBe(false);
  });

  it("grants a tap only once, even with compatibility mouse input", () => {
    const opener = new FakeOpener();
    const gesture = trackBrowserViewPopupGesture(opener, () => 1_000);
    opener.gesture("touchStart");
    opener.gesture("touchEnd");
    opener.gesture("gestureTap");
    expect(gesture.consume()).toBe(true);
    opener.emit("input-event", {}, { type: "mouseDown", button: "left" });
    opener.gesture("mouseUp");
    expect(gesture.consume()).toBe(false);
  });

  it("does not grant a popup for a scroll or cancelled touch", () => {
    const opener = new FakeOpener();
    const gesture = trackBrowserViewPopupGesture(opener, () => 1_000);
    opener.gesture("touchStart");
    opener.gesture("gestureScrollBegin");
    opener.gesture("touchCancel");
    expect(gesture.consume()).toBe(false);
  });

  it("does not count a buttonless focus hand-back", () => {
    const opener = new FakeOpener();
    const gesture = trackBrowserViewPopupGesture(opener, () => 1_000);
    opener.emit(
      "before-mouse-event",
      {},
      { type: "mouseDown", button: "none" },
    );
    opener.emit("input-event", {}, { type: "mouseUp", button: "none" });
    expect(gesture.consume()).toBe(false);
  });

  it("does not rearm on release after a popup on mouse down", () => {
    const opener = new FakeOpener();
    const gesture = trackBrowserViewPopupGesture(opener, () => 1_000);
    for (const type of ["mouseDown", "mouseUp"]) {
      for (const event of ["before-mouse-event", "input-event"]) {
        opener.emit(event, {}, { type, button: "left" });
      }
      expect(gesture.consume()).toBe(type === "mouseDown");
    }
  });

  it("renews an unspent long press only on its matching release", () => {
    let now = 0;
    const opener = new FakeOpener();
    const gesture = trackBrowserViewPopupGesture(opener, () => now);
    const mouse = (type: string, button: string) =>
      opener.emit("before-mouse-event", {}, { type, button });
    mouse("mouseDown", "left");
    now += 1500;
    mouse("mouseUp", "right");
    mouse("mouseUp", "left");
    expect(gesture.consume()).toBe(true);
    mouse("mouseUp", "left");
    expect(gesture.consume()).toBe(false);
    mouse("mouseDown", "right");
    now += 1500;
    mouse("mouseUp", "left");
    expect(gesture.consume()).toBe(false);
  });

  it("allows touchend to open before gestureTap, once", () => {
    const opener = new FakeOpener();
    const gesture = trackBrowserViewPopupGesture(opener, () => 1000);
    opener.gesture("touchStart");
    opener.gesture("touchEnd");
    expect(gesture.consume()).toBe(true);
    opener.gesture("gestureTap");
    expect(gesture.consume()).toBe(false);
    opener.gesture("touchStart");
    opener.gesture("gestureScrollBegin");
    opener.gesture("touchEnd");
    expect(gesture.consume()).toBe(false);
  });

  it("does not carry an unused press to another page", () => {
    const opener = new FakeOpener();
    const gesture = trackBrowserViewPopupGesture(opener, () => 1_000);
    opener.gesture("mouseDown");
    opener.emit("did-navigate");
    expect(gesture.consume()).toBe(false);
  });

  it("consumes a gesture observed inside the window", () => {
    let now = 1_000;
    const opener = new FakeOpener();
    const gesture = trackBrowserViewPopupGesture(opener, () => now);
    opener.gesture("mouseDown");
    now += BROWSER_VIEW_POPUP_GESTURE_WINDOW_MS;
    expect(gesture.consume()).toBe(true);
  });

  it("expires a gesture older than the window", () => {
    let now = 1_000;
    const opener = new FakeOpener();
    const gesture = trackBrowserViewPopupGesture(opener, () => now);
    opener.gesture("mouseDown");
    now += BROWSER_VIEW_POPUP_GESTURE_WINDOW_MS + 1;
    expect(gesture.consume()).toBe(false);
  });

  it.each(["Enter", " "])("counts an accepted frame key once (%j)", (key) => {
    const opener = new FakeOpener();
    const gesture = trackBrowserViewPopupGesture(opener, () => 1000);
    const down = { type: "keyDown", key, isAutoRepeat: false };
    opener.emit("before-input-event", {}, down);
    expect(gesture.peek()).toBe(false);
    expect(gesture.consume()).toBe(true);
    opener.emit("before-input-event", {}, { ...down, isAutoRepeat: true });
    opener.emit(
      "input-event",
      {},
      { ...down, type: "rawKeyDown", isAutoRepeat: true },
    );
    opener.emit("before-input-event", {}, { ...down, type: "keyUp" });
    expect(gesture.consume()).toBe(false);
  });

  it("ignores shortcut modifiers and a key taken by the app", () => {
    const opener = new FakeOpener();
    const gesture = trackBrowserViewPopupGesture(opener, () => 1000);
    const down = { type: "keyDown", isAutoRepeat: false };
    opener.emit("before-input-event", {}, { ...down, key: "Control" });
    opener.emit(
      "before-input-event",
      { defaultPrevented: true },
      { ...down, key: "l", control: true },
    );
    opener.emit("input-event", {}, { ...down, type: "rawKeyDown", key: "l" });
    expect(gesture.consume()).toBe(false);
  });

  it.each(["keyDown", "rawKeyDown"])(
    "counts CDP %s without a before event, even after a frame key",
    (type) => {
      for (const key of ["Enter", " "]) {
        const opener = new FakeOpener();
        const gesture = trackBrowserViewPopupGesture(opener, () => 1000);
        const event = (type: string, isAutoRepeat: boolean) =>
          opener.emit("input-event", {}, { type, key, isAutoRepeat });
        for (const afterFrame of [false, true]) {
          if (afterFrame) {
            // A frame has only the before events. Its pair cannot leak to CDP.
            opener.emit("before-input-event", {}, { type: "keyDown", key });
            expect(gesture.consume()).toBe(true);
            opener.emit("before-input-event", {}, { type: "keyUp", key });
          }
          event(type, false);
          expect(gesture.peek()).toBe(true);
          if (key === "Enter") expect(gesture.consume()).toBe(true);
          if (type === "rawKeyDown") event("char", false);
          event(type, true);
          event("keyUp", false);
          if (key === " ") expect(gesture.consume()).toBe(true);
          expect(gesture.consume()).toBe(false);
        }
      }
    },
  );

  it("does not rearm on a page key’s paired input-event", () => {
    const opener = new FakeOpener();
    const gesture = trackBrowserViewPopupGesture(opener, () => 1000);
    opener.emit("before-input-event", {}, { type: "keyDown", key: "Enter" });
    expect(gesture.consume()).toBe(true);
    opener.emit("input-event", {}, { type: "rawKeyDown", key: "Enter" });
    expect(gesture.consume()).toBe(false);
    opener.emit("before-input-event", {}, { type: "keyDown", key: "Enter" });
    opener.emit("input-event", {}, { type: "rawKeyDown", key: "Enter" });
    expect(gesture.peek()).toBe(true);
    expect(gesture.consume()).toBe(true);
    expect(gesture.consume()).toBe(false);
  });

  it("is single-use: one click cannot open two popups", () => {
    const now = 1_000;
    const opener = new FakeOpener();
    const gesture = trackBrowserViewPopupGesture(opener, () => now);
    opener.gesture("keyDown");
    expect(gesture.consume()).toBe(true);
    expect(gesture.consume()).toBe(false);
  });

  it("does not count a character sent alone as a press", () => {
    const opener = new FakeOpener();
    const gesture = trackBrowserViewPopupGesture(opener, () => 1_000);
    opener.gesture("char");
    expect(gesture.consume()).toBe(false);
  });

  it("does not let a character open a second popup after the press was used", () => {
    const opener = new FakeOpener();
    const gesture = trackBrowserViewPopupGesture(opener, () => 1_000);
    opener.gesture("rawKeyDown");
    expect(gesture.peek()).toBe(true);
    expect(gesture.consume()).toBe(true);
    opener.gesture("char");
    expect(gesture.consume()).toBe(false);
  });

  it("peek reports a recent gesture without consuming it", () => {
    let now = 1_000;
    const opener = new FakeOpener();
    const gesture = trackBrowserViewPopupGesture(opener, () => now);
    opener.gesture("mouseDown");
    // Repeatable, unlike consume(); still bounded by the window.
    expect(gesture.peek()).toBe(true);
    expect(gesture.peek()).toBe(true);
    now += BROWSER_VIEW_POPUP_GESTURE_WINDOW_MS + 1;
    expect(gesture.peek()).toBe(false);
  });

  it("ignores non-activating input types", () => {
    const now = 1_000;
    const opener = new FakeOpener();
    const gesture = trackBrowserViewPopupGesture(opener, () => now);
    opener.gesture("mouseMove");
    expect(gesture.consume()).toBe(false);
  });

  it("never consumes without an observed gesture", () => {
    const opener = new FakeOpener();
    const gesture = trackBrowserViewPopupGesture(opener, () => 1_000);
    expect(gesture.consume()).toBe(false);
  });

  it("fails closed when the input stream is unobservable", () => {
    const opener = new FakeOpener();
    opener.on = (): never => {
      throw new Error("no input stream");
    };
    const gesture = trackBrowserViewPopupGesture(opener, () => 1_000);
    expect(gesture.consume()).toBe(false);
    gesture.dispose();
  });

  it("stops observing after dispose", () => {
    let now = 1_000;
    const opener = new FakeOpener();
    const gesture = trackBrowserViewPopupGesture(opener, () => now);
    gesture.dispose();
    opener.gesture("mouseDown");
    now += 1;
    expect(gesture.consume()).toBe(false);
    expect(opener.listenerCount("input-event")).toBe(0);
    expect(opener.listenerCount("before-mouse-event")).toBe(0);
    expect(opener.listenerCount("did-navigate")).toBe(0);
  });
});
