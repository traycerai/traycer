import { act } from "@testing-library/react";
import { afterEach, describe, expect, it, onTestFinished, vi } from "vitest";
import { finishTestFile, resetTestFileState } from "./test-file-reset";

const KEY = "__testFileResetProbe";

afterEach(() => {
  resetTestFileState();
});

describe("what one test file leaves for the next", () => {
  // First, so that no other case's reset has run before the "before" reading.
  it("keeps what jsdom answers :focus-visible from", () => {
    const focusVisibleFromTextInput = (): boolean => {
      const input = document.createElement("input");
      const button = document.createElement("button");
      document.body.append(input, button);
      input.focus();
      button.focus();
      return button.matches(":focus-visible");
    };
    const before = focusVisibleFromTextInput();

    resetTestFileState();

    expect([before, focusVisibleFromTextInput()]).toEqual([true, true]);
  });

  it("removes a global the file added and restores one it replaced", () => {
    const realFetch = globalThis.fetch;
    Reflect.set(globalThis, KEY, 1);
    globalThis.fetch = () => Promise.reject(new Error("replaced"));

    resetTestFileState();

    expect(Reflect.has(globalThis, KEY)).toBe(false);
    expect(globalThis.fetch).toBe(realFetch);
  });

  it("restores a global Vitest keeps behind an accessor", () => {
    const width = window.innerWidth;
    window.innerWidth = width + 123;

    resetTestFileState();

    expect(window.innerWidth).toBe(width);
  });

  it("restores a DOM prototype, whether patched or spied over a fake timer", () => {
    const realFocus: unknown = Reflect.get(HTMLElement.prototype, "focus");
    HTMLElement.prototype.focus = () => undefined;
    const realClearTimeout: unknown = Reflect.get(globalThis, "clearTimeout");
    vi.useFakeTimers();
    vi.spyOn(window, "clearTimeout");

    resetTestFileState();

    expect(Reflect.get(HTMLElement.prototype, "focus")).toBe(realFocus);
    expect(Reflect.get(globalThis, "clearTimeout")).toBe(realClearTimeout);
  });

  it("cancels a timer the file left running", async () => {
    const fired = vi.fn<() => void>();
    setTimeout(fired, 0);
    setInterval(fired, 0);

    resetTestFileState();
    // Real on purpose: a real timer left running is the thing under test.
    await new Promise((resolve) => setTimeout(resolve, 5));

    expect(fired).not.toHaveBeenCalled();
  });

  it("restores a constructor's static and console, whether replaced or added", () => {
    const hadCreateObjectURL = Reflect.has(URL, "createObjectURL");
    const realCreateObjectURL: unknown = Reflect.get(URL, "createObjectURL");
    const realError = console.error;
    URL.createObjectURL = vi.fn(() => "blob:leaked");
    console.error = () => undefined;

    resetTestFileState();

    expect(Reflect.has(URL, "createObjectURL")).toBe(hadCreateObjectURL);
    expect(Reflect.get(URL, "createObjectURL")).toBe(realCreateObjectURL);
    expect(console.error).toBe(realError);
  });

  it("cancels an immediate the file left queued", async () => {
    const fired = vi.fn<() => void>();
    setImmediate(fired);

    resetTestFileState();
    // Real on purpose: a real immediate left queued is the thing under test.
    await new Promise((resolve) => setTimeout(resolve, 5));

    expect(fired).not.toHaveBeenCalled();
  });

  it("closes a broadcast channel the file left open", async () => {
    const heard = vi.fn<() => void>();
    const left = new BroadcastChannel(KEY);
    left.onmessage = heard;

    resetTestFileState();
    const next = new BroadcastChannel(KEY);
    next.postMessage("next file");
    // Real on purpose: Node delivers channel messages on its own event loop.
    await new Promise((resolve) => setTimeout(resolve, 20));
    next.close();

    expect(heard).not.toHaveBeenCalled();
  });

  it("removes a listener on the window and the document", () => {
    const heard = vi.fn<() => void>();
    window.addEventListener("resize", heard);
    document.addEventListener("keydown", heard);

    resetTestFileState();
    window.dispatchEvent(new Event("resize"));
    document.dispatchEvent(new Event("keydown"));

    expect(heard).not.toHaveBeenCalled();
  });

  it("clears an expando on a long-lived node, so React listens again", () => {
    Reflect.set(document.body, KEY, true);

    resetTestFileState();

    expect(Reflect.has(document.body, KEY)).toBe(false);
  });

  it("clears the DOM, storage, cookies and URL", () => {
    document.body.appendChild(document.createElement("div"));
    document.head.appendChild(document.createElement("style"));
    document.documentElement.setAttribute("data-theme", "dark");
    window.localStorage.setItem(KEY, "1");
    window.sessionStorage.setItem(KEY, "1");
    document.cookie = `${KEY}=1`;
    window.history.replaceState(null, "", "/elsewhere?q=1");

    resetTestFileState();

    expect(document.body.childElementCount).toBe(0);
    expect(document.head.childElementCount).toBe(0);
    expect(document.documentElement.hasAttribute("data-theme")).toBe(false);
    expect(window.localStorage.getItem(KEY)).toBeNull();
    expect(window.sessionStorage.getItem(KEY)).toBeNull();
    expect(document.cookie).toBe("");
    expect(window.location.pathname).toBe("/");
    expect(window.location.search).toBe("");
  });

  it("waits for an import the file left in flight before it ends", async () => {
    vi.resetModules();
    const imported = vi.fn<() => void>();
    void import("@/lib/chat/transient-live-assistant-message-id").then(
      imported,
    );

    await finishTestFile();

    expect(imported).toHaveBeenCalledOnce();
  });

  it("keeps the state Vitest set for the file that runs now", () => {
    const key = "__vitest_worker__";
    const descriptor = Reflect.getOwnPropertyDescriptor(globalThis, key);
    if (descriptor === undefined) throw new Error("Vitest renamed its state");
    onTestFinished(() => {
      Object.defineProperty(globalThis, key, descriptor);
    });
    const state: unknown = descriptor.value;
    if (typeof state !== "object") throw new Error("Vitest changed its state");
    const next = { ...state };
    Object.defineProperty(globalThis, key, { ...descriptor, value: next });

    resetTestFileState();

    expect(Reflect.get(globalThis, key)).toBe(next);
  });

  it("names the file that ends with an act still open, once", async () => {
    let close = (): void => undefined;
    const leftOpen = (async () => {
      await act(
        () =>
          new Promise<void>((resolve) => {
            close = resolve;
          }),
      );
    })();
    onTestFinished(() => {
      close();
      return leftOpen;
    });

    await expect(finishTestFile()).rejects.toThrow(
      "test-file-reset.test.ts ended with an act() still open",
    );
    await expect(finishTestFile()).resolves.toBeUndefined();

    close();
    await leftOpen;
    await expect(finishTestFile()).resolves.toBeUndefined();
  });

  it("answers hasFocus() false again after the file focused something", () => {
    const button = document.createElement("button");
    document.body.appendChild(button);
    button.focus();
    expect(document.hasFocus()).toBe(true);

    resetTestFileState();

    expect(document.hasFocus()).toBe(false);
  });

  it("does not count a synthetic focus event as the window taking focus", () => {
    const button = document.createElement("button");
    document.body.appendChild(button);

    button.dispatchEvent(new FocusEvent("focus"));

    expect(document.hasFocus()).toBe(false);
  });
});
