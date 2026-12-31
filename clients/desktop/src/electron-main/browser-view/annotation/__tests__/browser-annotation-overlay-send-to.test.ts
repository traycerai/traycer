import { JSDOM } from "jsdom";
import { afterEach, describe, expect, it } from "vitest";
import type { BrowserAnnotationTargetOption } from "../../../../ipc-contracts/browser-annotation-types";
import { ANNOTATION_OVERLAY_GUEST_SOURCE } from "../browser-annotation-overlay-guest.generated";
import { sanitizeAnnotationBindingPayload } from "../browser-annotation-overlay-script";

/*
 * The Send to button in the annotate layer, booted from the generated page
 * script in a DOM. The page events it emits are read through the same parser
 * the desktop applies to them.
 */

const ALPHA: BrowserAnnotationTargetOption = {
  kind: "bot",
  chatId: "bot-alpha",
  label: "Alpha",
  lastUsed: false,
  mascot: {
    viewBox: "0 0 16 16",
    layers: [
      { fill: "#4a6fe3", path: "M0 0h4v4H0z" },
      { fill: "#112233", path: "M8 8h2v2H8z" },
    ],
  },
};
const ALPHA_THREAD: BrowserAnnotationTargetOption = {
  kind: "thread",
  chatId: "thread-alpha",
  label: "Alpha thread",
  lastUsed: true,
};
const BETA: BrowserAnnotationTargetOption = {
  kind: "bot",
  chatId: "bot-beta",
  label: "Beta",
  lastUsed: false,
  mascot: {
    viewBox: "0 0 16 16",
    layers: [{ fill: "#d47ee6", path: "M2 2h6v6H2z" }],
  },
};
const TARGETS = [ALPHA, ALPHA_THREAD, BETA];

type Window = JSDOM["window"];

interface Overlay {
  readonly window: Window;
  readonly shadow: ShadowRoot;
  /** The chats the page has asked to attach a note to, in order. */
  readonly attachRequests: () => string[];
  /** The route arriving from the app. */
  readonly setTargets: (
    targets: readonly BrowserAnnotationTargetOption[],
    defaultChatId: string | null,
  ) => void;
}

const openWindows: Window[] = [];

/**
 * jsdom has no popover, which the list opens and closes with: this stands in
 * for the platform's open state and the `toggle` event it fires.
 */
function installPopover(window: Window): void {
  const open = new WeakSet<Element>();
  window.HTMLElement.prototype.showPopover = function showPopover(
    this: HTMLElement,
  ) {
    open.add(this);
    this.dispatchEvent(new window.Event("toggle"));
  };
  window.HTMLElement.prototype.hidePopover = function hidePopover(
    this: HTMLElement,
  ) {
    open.delete(this);
    this.dispatchEvent(new window.Event("toggle"));
  };
  const nativeMatches = window.Element.prototype.matches;
  Reflect.set(
    window.Element.prototype,
    "matches",
    function matches(this: Element, selector: string): boolean {
      return selector === ":popover-open"
        ? open.has(this)
        : nativeMatches.call(this, selector);
    },
  );
}

/** The overlay over a page, with one element already marked so the note can be sent. */
function bootOverlayWithMark(): Overlay {
  const { window } = new JSDOM(
    "<!doctype html><html><body><div id='target'>target</div></body></html>",
    { pretendToBeVisual: true, runScripts: "outside-only" },
  );
  openWindows.push(window);
  const { document } = window;
  Object.defineProperty(window, "innerWidth", { value: 1_200 });
  Object.defineProperty(window, "innerHeight", { value: 900 });
  Object.defineProperty(window, "CSS", {
    configurable: true,
    value: { escape: (value: string) => value },
  });
  installPopover(window);
  // The overlay's shadow root is closed on a real page, which hides what is
  // inside it from a listener on the window: keep it closed, and take the root
  // from the call that makes it.
  const overlayShadow: { root: ShadowRoot | null } = { root: null };
  const nativeAttachShadow = window.Element.prototype.attachShadow;
  window.Element.prototype.attachShadow = function captureShadow(init) {
    overlayShadow.root = nativeAttachShadow.call(this, init);
    return overlayShadow.root;
  };
  const target = document.querySelector("#target");
  if (!(target instanceof window.HTMLElement)) {
    throw new Error("missing target");
  }
  target.getBoundingClientRect = () =>
    window.DOMRect.fromRect({ x: 20, y: 200, width: 120, height: 40 });
  document.elementsFromPoint = () => [target];

  const pageEvents: string[] = [];
  Reflect.set(window, "__traycerAnnotation", (event: string) => {
    pageEvents.push(event);
  });
  window.eval(ANNOTATION_OVERLAY_GUEST_SOURCE);
  const host = document.querySelector('[data-traycer-annotation="host"]');
  if (!(host instanceof window.HTMLElement) || overlayShadow.root === null) {
    throw new Error("annotation overlay did not boot");
  }
  if (host.shadowRoot !== null) {
    throw new Error("the overlay's shadow root must stay closed");
  }
  window.dispatchEvent(
    new window.MouseEvent("pointerdown", {
      bubbles: true,
      button: 0,
      cancelable: true,
      clientX: 40,
      clientY: 220,
    }),
  );
  const setTargetsHook: unknown = Reflect.get(
    window,
    "__traycerAnnotationSetTargetChatLabel",
  );
  if (typeof setTargetsHook !== "function") {
    throw new Error("the overlay offers no target hook");
  }
  return {
    window,
    shadow: overlayShadow.root,
    attachRequests: () =>
      pageEvents.flatMap((event) => {
        const parsed = sanitizeAnnotationBindingPayload(event);
        return parsed?.type === "attachRequested"
          ? [parsed.payload.targetChatId]
          : [];
      }),
    setTargets: (targets, defaultChatId) => {
      Reflect.apply(setTargetsHook, window, [targets, defaultChatId]);
    },
  };
}

function query<T extends Element>(
  overlay: Overlay,
  selector: string,
  type: new () => T,
): T {
  const found = overlay.shadow.querySelector(selector);
  if (!(found instanceof type)) throw new Error(`no ${selector}`);
  return found;
}

function sendButton(overlay: Overlay): HTMLButtonElement {
  return query(overlay, ".target-send", overlay.window.HTMLButtonElement);
}

function arrowButton(overlay: Overlay): HTMLButtonElement {
  return query(overlay, ".target-trigger", overlay.window.HTMLButtonElement);
}

/** A key press as the browser delivers it: it crosses the shadow boundary. */
function pressKey(
  overlay: Overlay,
  on: Element,
  init: KeyboardEventInit,
): void {
  on.dispatchEvent(
    new overlay.window.KeyboardEvent("keydown", {
      ...init,
      bubbles: true,
      cancelable: true,
      composed: true,
    }),
  );
}

/** A key press where the focus is, as the person makes it. */
function pressKeyInFocus(overlay: Overlay, init: KeyboardEventInit): void {
  const focused = overlay.shadow.activeElement;
  if (focused === null) throw new Error("nothing in the overlay has focus");
  pressKey(overlay, focused, init);
}

/** The chat whose list row holds focus. */
function focusedChatId(overlay: Overlay): string | null {
  return overlay.shadow.activeElement?.getAttribute("data-chat-id") ?? null;
}

function listRows(overlay: Overlay): HTMLElement[] {
  return Array.from(
    overlay.shadow.querySelectorAll<HTMLElement>(".target-option"),
  );
}

function pathsOf(
  mark: Element,
): Array<{ fill: string | null; d: string | null }> {
  return Array.from(mark.querySelectorAll("path")).map((path) => ({
    fill: path.getAttribute("fill"),
    d: path.getAttribute("d"),
  }));
}

afterEach(() => {
  for (const window of openWindows.splice(0)) window.close();
});

describe("the Send to button in the annotate layer", () => {
  it("reads Send to with the default's mark and name, and sends there", () => {
    const overlay = bootOverlayWithMark();
    overlay.setTargets(TARGETS, "bot-beta");

    const send = sendButton(overlay);
    expect(send.firstChild?.textContent).toBe("Send to");
    expect(send.querySelector(".target-name")?.textContent).toBe("Beta");
    expect(pathsOf(send)).toEqual([{ fill: "#d47ee6", d: "M2 2h6v6H2z" }]);
    expect(overlay.shadow.textContent).not.toContain("Send to agent");

    send.click();

    expect(overlay.attachRequests()).toEqual(["bot-beta"]);
  });

  it("lists the bots with their mascots and each thread indented under its bot, marking the one used last", () => {
    const overlay = bootOverlayWithMark();
    overlay.setTargets(TARGETS, "bot-beta");

    const rows = listRows(overlay);
    expect(rows.map((row) => [row.dataset.chatId, row.dataset.kind])).toEqual([
      ["bot-alpha", "bot"],
      ["thread-alpha", "thread"],
      ["bot-beta", "bot"],
    ]);
    expect(
      rows.map((row) => row.querySelector(".target-name")?.textContent),
    ).toEqual(["Alpha", "Alpha thread", "Beta"]);
    expect(pathsOf(rows[0])).toEqual([
      { fill: "#4a6fe3", d: "M0 0h4v4H0z" },
      { fill: "#112233", d: "M8 8h2v2H8z" },
    ]);
    const threadMark = rows[1].querySelector(".target-mark");
    expect(threadMark?.getAttribute("data-kind")).toBe("thread");
    expect(pathsOf(rows[1]).map((path) => path.fill)).toEqual([null, null]);
    expect(
      rows.map((row) => row.querySelector(".target-meta")?.textContent ?? null),
    ).toEqual([null, "Last used", null]);
    const stylesheet = overlay.shadow.querySelector("style")?.textContent ?? "";
    expect(stylesheet).toMatch(
      /\.target-option\[data-kind='thread'\]\{padding-inline-start:/,
    );
  });

  it("labels the arrow, ties it to the list and opens the list on a key press with the default's row in focus", () => {
    const overlay = bootOverlayWithMark();
    overlay.setTargets(TARGETS, "bot-beta");

    const arrow = arrowButton(overlay);
    const menu = query(overlay, ".target-menu", overlay.window.HTMLElement);
    expect(arrow.getAttribute("aria-label")).toBe("Choose who to send to");
    expect(arrow.getAttribute("aria-controls")).toBe(menu.id);

    pressKey(overlay, arrow, { key: "ArrowDown" });

    expect(menu.matches(":popover-open")).toBe(true);
    expect(arrow.getAttribute("aria-expanded")).toBe("true");
    expect(focusedChatId(overlay)).toBe("bot-beta");
  });

  it("starts at the last row on Up when the open menu's trigger has focus", () => {
    const overlay = bootOverlayWithMark();
    overlay.setTargets(TARGETS, "bot-alpha");
    arrowButton(overlay).focus();
    query(overlay, ".target-menu", overlay.window.HTMLElement).showPopover();

    pressKeyInFocus(overlay, { key: "ArrowUp" });

    expect(focusedChatId(overlay)).toBe("bot-beta");
  });

  it("moves focus down and up the open list's rows with the arrow keys", () => {
    const overlay = bootOverlayWithMark();
    overlay.setTargets(TARGETS, "bot-alpha");
    pressKey(overlay, arrowButton(overlay), { key: "ArrowDown" });
    const focusedAfter = (key: string): string | null => {
      pressKeyInFocus(overlay, { key });
      return focusedChatId(overlay);
    };

    expect(focusedChatId(overlay)).toBe("bot-alpha");
    expect(focusedAfter("ArrowDown")).toBe("thread-alpha");
    expect(focusedAfter("ArrowDown")).toBe("bot-beta");
    expect(focusedAfter("ArrowUp")).toBe("thread-alpha");
  });

  it.each([
    {
      name: "a bot's name",
      chatId: "bot-beta",
      pick: (row: HTMLElement) => row.querySelector(".target-name"),
    },
    {
      name: "a bot's mascot",
      chatId: "bot-alpha",
      pick: (row: HTMLElement) => row.querySelector("path"),
    },
    {
      name: "a thread's mark",
      chatId: "thread-alpha",
      pick: (row: HTMLElement) => row.querySelector("svg"),
    },
  ])("sends to the row whose $name is clicked", ({ chatId, pick }) => {
    const overlay = bootOverlayWithMark();
    overlay.setTargets(TARGETS, "bot-beta");
    const row = listRows(overlay).find(
      (candidate) => candidate.dataset.chatId === chatId,
    );
    const clicked = row === undefined ? null : pick(row);
    if (clicked === null) throw new Error("no part to click");

    clicked.dispatchEvent(
      new overlay.window.MouseEvent("click", {
        bubbles: true,
        cancelable: true,
      }),
    );

    expect(overlay.attachRequests()).toEqual([chatId]);
  });

  describe("with the focus in the comment box", () => {
    function focusedComment(overlay: Overlay): HTMLTextAreaElement {
      const comment = query(
        overlay,
        "textarea",
        overlay.window.HTMLTextAreaElement,
      );
      comment.focus();
      return comment;
    }

    it("sends to the default when Enter is pressed, but not the Enter that confirms composed text", () => {
      const overlay = bootOverlayWithMark();
      overlay.setTargets(TARGETS, "thread-alpha");
      const comment = focusedComment(overlay);

      pressKey(overlay, comment, { key: "Enter", isComposing: true });
      expect(overlay.attachRequests()).toEqual([]);

      // The mark is still there and nothing is pending, so the next Enter sends.
      pressKey(overlay, comment, { key: "Enter" });
      expect(overlay.attachRequests()).toEqual(["thread-alpha"]);
    });

    it("sends nothing when Shift+Enter breaks the line", () => {
      const overlay = bootOverlayWithMark();
      overlay.setTargets(TARGETS, "thread-alpha");

      pressKey(overlay, focusedComment(overlay), {
        key: "Enter",
        shiftKey: true,
      });

      expect(overlay.attachRequests()).toEqual([]);
    });
  });

  it("sends to the row in focus, not the default, when Enter is pressed in the open list, and closes it", () => {
    const overlay = bootOverlayWithMark();
    overlay.setTargets(TARGETS, "bot-alpha");
    const menu = query(overlay, ".target-menu", overlay.window.HTMLElement);
    pressKey(overlay, arrowButton(overlay), { key: "ArrowDown" });
    pressKeyInFocus(overlay, { key: "ArrowDown" });
    expect(focusedChatId(overlay)).toBe("thread-alpha");
    expect(menu.matches(":popover-open")).toBe(true);

    pressKeyInFocus(overlay, { key: "Enter" });

    expect(overlay.attachRequests()).toEqual(["thread-alpha"]);
    expect(menu.matches(":popover-open")).toBe(false);
  });

  it("disables both parts when there is nobody to send to", () => {
    const overlay = bootOverlayWithMark();
    overlay.setTargets(TARGETS, "bot-beta");
    expect([
      sendButton(overlay).disabled,
      arrowButton(overlay).disabled,
    ]).toEqual([false, false]);

    overlay.setTargets([], null);

    expect([
      sendButton(overlay).disabled,
      arrowButton(overlay).disabled,
    ]).toEqual([true, true]);
  });

  it("disables both parts while a note is being attached, and sends it once", () => {
    const overlay = bootOverlayWithMark();
    overlay.setTargets(TARGETS, "bot-beta");
    sendButton(overlay).click();

    // The app's route arrives again while the capture is still in flight.
    overlay.setTargets(TARGETS, "bot-beta");
    sendButton(overlay).click();

    expect([
      sendButton(overlay).disabled,
      arrowButton(overlay).disabled,
    ]).toEqual([true, true]);
    expect(overlay.attachRequests()).toEqual(["bot-beta"]);
  });
});
