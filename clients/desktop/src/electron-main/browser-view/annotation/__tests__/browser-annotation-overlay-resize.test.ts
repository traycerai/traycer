import { JSDOM } from "jsdom";
import { afterEach, describe, expect, it } from "vitest";
import type {
  BrowserAnnotationAttachRequest,
  BrowserAnnotationCssRect,
  BrowserAnnotationTargetOption,
} from "../../../../ipc-contracts/browser-annotation-types";
import { ANNOTATION_OVERLAY_GUEST_SOURCE } from "../browser-annotation-overlay-guest.generated";
import { sanitizeAnnotationBindingPayload } from "../browser-annotation-overlay-script";

type Window = JSDOM["window"];

const DEFAULT_TARGET: BrowserAnnotationTargetOption = {
  kind: "bot",
  chatId: "bot-alpha",
  label: "Alpha",
  lastUsed: true,
  mascot: {
    viewBox: "0 0 16 16",
    layers: [{ fill: "#4a6fe3", path: "M0 0h4v4H0z" }],
  },
};

const INITIAL_RECT: BrowserAnnotationCssRect = {
  x: 20,
  y: 200,
  width: 120,
  height: 40,
};

const SHIFTED_RECT: BrowserAnnotationCssRect = {
  x: 260,
  y: 420,
  width: 180,
  height: 50,
};

interface ResizeOverlay {
  readonly window: Window;
  readonly target: HTMLElement;
  readonly outline: HTMLElement;
  readonly badge: HTMLElement;
  readonly editor: HTMLElement;
  readonly comment: HTMLTextAreaElement;
  readonly errorLine: HTMLElement;
  readonly hover: HTMLElement;
  readonly hoverLabel: HTMLElement;
  readonly pickerRoot: HTMLElement;
  readonly pickerTrigger: HTMLButtonElement;
  readonly pickerMenu: HTMLElement;
  readonly setViewportSize: (width: number, height: number) => void;
  readonly setTargetRect: (rect: BrowserAnnotationCssRect) => void;
  readonly addElement: (
    id: string,
    initialElementRect: BrowserAnnotationCssRect,
  ) => { readonly setRect: (rect: BrowserAnnotationCssRect) => void };
  readonly pointerDown: (x: number, y: number) => void;
  readonly outlines: () => HTMLElement[];
  readonly pendingAnimationFrames: () => number;
  readonly flushAnimationFrames: () => void;
  readonly pressEnterInComment: () => void;
  readonly attachRequests: () => BrowserAnnotationAttachRequest[];
}

function pointInRect(
  rect: BrowserAnnotationCssRect,
  x: number,
  y: number,
): boolean {
  return (
    rect.width > 0 &&
    rect.height > 0 &&
    x >= rect.x &&
    x <= rect.x + rect.width &&
    y >= rect.y &&
    y <= rect.y + rect.height
  );
}

const openWindows: Window[] = [];

/**
 * jsdom has no popover API; emulate open state and the `toggle` event so
 * target-picker placement runs the same path as Chromium.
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

function query<T extends Element>(
  shadow: ShadowRoot,
  selector: string,
  type: new () => T,
): T {
  const found = shadow.querySelector(selector);
  if (!(found instanceof type)) throw new Error(`missing ${selector}`);
  return found;
}

function bootOverlayWithMarkedElement(
  initialRect: BrowserAnnotationCssRect,
): ResizeOverlay {
  const { window } = new JSDOM(
    "<!doctype html><html><body><div id='target'>target</div></body></html>",
    { pretendToBeVisual: true, runScripts: "outside-only" },
  );
  openWindows.push(window);
  const { document } = window;

  let viewportWidth = 1_200;
  let viewportHeight = 900;
  let targetRect: BrowserAnnotationCssRect = { ...initialRect };

  Object.defineProperty(window, "innerWidth", {
    configurable: true,
    get: () => viewportWidth,
  });
  Object.defineProperty(window, "innerHeight", {
    configurable: true,
    get: () => viewportHeight,
  });
  Object.defineProperty(window, "scrollX", {
    configurable: true,
    get: () => 0,
  });
  Object.defineProperty(window, "scrollY", {
    configurable: true,
    get: () => 0,
  });
  Object.defineProperty(window, "CSS", {
    configurable: true,
    value: { escape: (value: string) => value },
  });
  installPopover(window);

  let nextFrameId = 0;
  const pendingFrames = new Map<number, FrameRequestCallback>();
  window.requestAnimationFrame = (callback: FrameRequestCallback): number => {
    nextFrameId += 1;
    pendingFrames.set(nextFrameId, callback);
    return nextFrameId;
  };
  window.cancelAnimationFrame = (handle: number): void => {
    pendingFrames.delete(handle);
  };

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
  target.getBoundingClientRect = () => window.DOMRect.fromRect(targetRect);
  const hitTargets: Array<{
    readonly element: HTMLElement;
    readonly getRect: () => BrowserAnnotationCssRect;
  }> = [{ element: target, getRect: () => targetRect }];
  document.elementsFromPoint = (x, y) =>
    hitTargets
      .filter(
        ({ element, getRect }) =>
          element.isConnected &&
          element.style.display !== "none" &&
          pointInRect(getRect(), x, y),
      )
      .map(({ element }) => element);

  const rawEvents: string[] = [];
  Reflect.set(window, "__traycerAnnotation", (event: string) => {
    rawEvents.push(event);
  });

  window.eval(ANNOTATION_OVERLAY_GUEST_SOURCE);
  const host = document.querySelector('[data-traycer-annotation="host"]');
  if (!(host instanceof window.HTMLElement) || overlayShadow.root === null) {
    throw new Error("annotation overlay did not boot");
  }
  if (host.shadowRoot !== null) {
    throw new Error("the overlay's shadow root must stay closed");
  }

  const setTargetsHook: unknown = Reflect.get(
    window,
    "__traycerAnnotationSetTargetChatLabel",
  );
  if (typeof setTargetsHook !== "function") {
    throw new Error("missing target label hook");
  }
  Reflect.apply(setTargetsHook, window, [
    [DEFAULT_TARGET],
    DEFAULT_TARGET.chatId,
  ]);

  const pointerDown = (x: number, y: number): void => {
    window.dispatchEvent(
      new window.MouseEvent("pointerdown", {
        bubbles: true,
        button: 0,
        cancelable: true,
        clientX: x,
        clientY: y,
      }),
    );
  };
  pointerDown(
    initialRect.x + initialRect.width / 2,
    initialRect.y + initialRect.height / 2,
  );

  const shadow = overlayShadow.root;
  const outline = query(shadow, ".outline:not(.region)", window.HTMLElement);
  const badge = query(shadow, ".badge", window.HTMLElement);
  const editor = query(shadow, ".editor", window.HTMLElement);
  const comment = query(shadow, "textarea", window.HTMLTextAreaElement);
  const errorLine = query(shadow, ".error", window.HTMLElement);
  const hover = query(shadow, ".hover", window.HTMLElement);
  const hoverLabel = query(shadow, ".hover-label", window.HTMLElement);
  const pickerRoot = query(shadow, ".target-picker", window.HTMLElement);
  const pickerTrigger = query(
    shadow,
    ".target-trigger",
    window.HTMLButtonElement,
  );
  const pickerMenu = query(shadow, ".target-menu", window.HTMLElement);

  return {
    window,
    target,
    outline,
    badge,
    editor,
    comment,
    errorLine,
    hover,
    hoverLabel,
    pickerRoot,
    pickerTrigger,
    pickerMenu,
    setViewportSize: (width, height) => {
      viewportWidth = width;
      viewportHeight = height;
    },
    setTargetRect: (rect) => {
      targetRect = { ...rect };
    },
    addElement: (id, initialElementRect) => {
      const element = document.createElement("div");
      element.id = id;
      element.textContent = id;
      let rect: BrowserAnnotationCssRect = { ...initialElementRect };
      element.getBoundingClientRect = () => window.DOMRect.fromRect(rect);
      document.body.appendChild(element);
      hitTargets.push({ element, getRect: () => rect });
      return {
        setRect: (nextRect) => {
          rect = { ...nextRect };
        },
      };
    },
    pointerDown,
    outlines: () =>
      Array.from(shadow.querySelectorAll<HTMLElement>(".outline:not(.region)")),
    pendingAnimationFrames: () => pendingFrames.size,
    flushAnimationFrames: () => {
      const callbacks = Array.from(pendingFrames.values());
      pendingFrames.clear();
      for (const callback of callbacks) {
        callback(0);
      }
    },
    pressEnterInComment: () => {
      comment.focus();
      comment.dispatchEvent(
        new window.KeyboardEvent("keydown", {
          key: "Enter",
          bubbles: true,
          cancelable: true,
          composed: true,
        }),
      );
    },
    attachRequests: () =>
      rawEvents.flatMap((event) => {
        const parsed = sanitizeAnnotationBindingPayload(event);
        return parsed?.type === "attachRequested" ? [parsed.payload] : [];
      }),
  };
}

afterEach(() => {
  for (const window of openWindows.splice(0)) window.close();
});

describe("annotation overlay resize", () => {
  it("repaints the outline and note box on resize, keeps the typed comment without attaching, and attaches with the new bounds on Enter", () => {
    const overlay = bootOverlayWithMarkedElement(INITIAL_RECT);
    overlay.comment.value = "Fix wrapping at narrow width";

    expect({
      left: overlay.outline.style.left,
      top: overlay.outline.style.top,
      width: overlay.outline.style.width,
      height: overlay.outline.style.height,
    }).toEqual({
      left: "20px",
      top: "200px",
      width: "120px",
      height: "40px",
    });
    expect({
      left: overlay.editor.style.left,
      top: overlay.editor.style.top,
    }).toEqual({
      left: "20px",
      top: "248px",
    });

    overlay.setViewportSize(760, 900);
    overlay.setTargetRect(SHIFTED_RECT);
    overlay.window.dispatchEvent(new overlay.window.Event("resize"));
    expect(overlay.pendingAnimationFrames()).toBe(1);
    overlay.flushAnimationFrames();

    expect({
      left: overlay.outline.style.left,
      top: overlay.outline.style.top,
      width: overlay.outline.style.width,
      height: overlay.outline.style.height,
    }).toEqual({
      left: "260px",
      top: "420px",
      width: "180px",
      height: "50px",
    });
    expect({
      left: overlay.editor.style.left,
      top: overlay.editor.style.top,
    }).toEqual({
      left: "260px",
      top: "478px",
    });
    expect(overlay.badge.style.left).toBe("260px");
    expect(overlay.badge.style.top).toBe("398px");
    expect(overlay.comment.value).toBe("Fix wrapping at narrow width");
    expect(overlay.attachRequests()).toEqual([]);

    overlay.pressEnterInComment();

    expect(overlay.outline.classList.contains("invalid")).toBe(false);
    const requests = overlay.attachRequests();
    expect(requests).toHaveLength(1);
    expect(requests[0]).toMatchObject({
      targetChatId: DEFAULT_TARGET.chatId,
      comment: "Fix wrapping at narrow width",
      unionRect: SHIFTED_RECT,
      marks: [
        {
          kind: "element",
          bounds: SHIFTED_RECT,
          selector: "#target",
        },
      ],
    });
    expect(requests[0]?.elements[0]?.boundingBox).toEqual({
      x: 260,
      y: 420,
      width: 180,
      height: 50,
      top: 420,
      right: 440,
      bottom: 470,
      left: 260,
    });
  });

  it("flushes the resize rebase when Enter is pressed before the animation frame runs", () => {
    const overlay = bootOverlayWithMarkedElement(INITIAL_RECT);
    overlay.comment.value = "Sent immediately after drag";

    overlay.setViewportSize(760, 900);
    overlay.setTargetRect(SHIFTED_RECT);
    overlay.window.dispatchEvent(new overlay.window.Event("resize"));
    expect(overlay.pendingAnimationFrames()).toBe(1);

    // Do not flush rAF before pressing Enter.
    overlay.pressEnterInComment();

    expect(overlay.outline.classList.contains("invalid")).toBe(false);
    expect(overlay.outline.style.left).toBe("260px");
    expect(overlay.outline.style.top).toBe("420px");
    const requests = overlay.attachRequests();
    expect(requests).toHaveLength(1);
    expect(requests[0]).toMatchObject({
      targetChatId: DEFAULT_TARGET.chatId,
      comment: "Sent immediately after drag",
      unionRect: SHIFTED_RECT,
      marks: [
        {
          kind: "element",
          bounds: SHIFTED_RECT,
          selector: "#target",
        },
      ],
    });

    // The already-queued frame stays harmless after attach starts.
    overlay.flushAnimationFrames();
    expect(overlay.attachRequests()).toHaveLength(1);
  });

  it("does not overwrite stored bounds when hidden on resize, marks it invalid while hidden, and attaches once visible again at its original rect", () => {
    const overlay = bootOverlayWithMarkedElement(INITIAL_RECT);
    overlay.comment.value = "Hidden on narrow layout";

    overlay.setViewportSize(640, 900);
    overlay.target.style.display = "none";
    overlay.setTargetRect({ x: 0, y: 0, width: 0, height: 0 });
    overlay.window.dispatchEvent(new overlay.window.Event("resize"));
    overlay.flushAnimationFrames();

    overlay.pressEnterInComment();

    expect(overlay.attachRequests()).toEqual([]);
    expect(overlay.outline.classList.contains("invalid")).toBe(true);
    expect(overlay.badge.classList.contains("invalid")).toBe(true);
    expect(overlay.badge.textContent).toBe("re-mark");
    expect(overlay.errorLine.style.display).toBe("block");
    expect(overlay.errorLine.textContent).toBe(
      "Some marks need re-marking before sending.",
    );

    // Restoring visibility at the original rect without another resize succeeds
    // only if the hidden resize did not overwrite entry.model.bounds to 0x0.
    overlay.target.style.display = "";
    overlay.setTargetRect(INITIAL_RECT);
    overlay.pressEnterInComment();

    expect(overlay.outline.classList.contains("invalid")).toBe(false);
    const requests = overlay.attachRequests();
    expect(requests).toHaveLength(1);
    expect(requests[0]).toMatchObject({
      targetChatId: DEFAULT_TARGET.chatId,
      comment: "Hidden on narrow layout",
      unionRect: INITIAL_RECT,
      marks: [
        {
          kind: "element",
          bounds: INITIAL_RECT,
          selector: "#target",
        },
      ],
    });
  });

  it("does not forgive an already-invalid element mark on a subsequent resize", () => {
    const overlay = bootOverlayWithMarkedElement(INITIAL_RECT);

    // Move without a resize so Enter marks it invalid.
    overlay.setTargetRect(SHIFTED_RECT);
    overlay.pressEnterInComment();
    expect(overlay.attachRequests()).toEqual([]);
    expect(overlay.outline.classList.contains("invalid")).toBe(true);

    // A later resize must not rebase the already-invalid mark back to valid.
    overlay.setViewportSize(760, 900);
    overlay.window.dispatchEvent(new overlay.window.Event("resize"));
    overlay.flushAnimationFrames();
    overlay.pressEnterInComment();

    expect(overlay.attachRequests()).toEqual([]);
    expect(overlay.outline.classList.contains("invalid")).toBe(true);
    expect(overlay.badge.textContent).toBe("re-mark");
  });

  it("does not forgive a rejected mark on resize after an unrelated page click clears its invalid styling", () => {
    const overlay = bootOverlayWithMarkedElement(INITIAL_RECT);
    const otherInitial: BrowserAnnotationCssRect = {
      x: 20,
      y: 80,
      width: 120,
      height: 40,
    };
    const otherAfterRafResize: BrowserAnnotationCssRect = {
      x: 300,
      y: 120,
      width: 140,
      height: 40,
    };
    const otherAfterImmediateResize: BrowserAnnotationCssRect = {
      x: 360,
      y: 160,
      width: 140,
      height: 40,
    };
    const other = overlay.addElement("other", otherInitial);
    overlay.pointerDown(
      otherInitial.x + otherInitial.width / 2,
      otherInitial.y + otherInitial.height / 2,
    );
    const otherOutline = overlay.outlines()[1];
    if (otherOutline === undefined) {
      throw new Error("expected second mark outline");
    }

    // Move #target without a resize so Enter rejects it while #other stays valid.
    overlay.setTargetRect(SHIFTED_RECT);
    overlay.pressEnterInComment();
    expect(overlay.attachRequests()).toEqual([]);
    expect(overlay.outline.classList.contains("invalid")).toBe(true);
    expect(overlay.badge.classList.contains("invalid")).toBe(true);
    expect(otherOutline.classList.contains("invalid")).toBe(false);

    // An unrelated click on blank page space clears visual invalid styling only.
    overlay.pointerDown(900, 100);
    expect(overlay.outline.classList.contains("invalid")).toBe(false);
    expect(overlay.badge.classList.contains("invalid")).toBe(false);
    expect(overlay.badge.textContent).toBe("div");

    // Subsequent resize via rAF rebases #other without forgiving #target.
    overlay.setViewportSize(760, 900);
    other.setRect(otherAfterRafResize);
    overlay.window.dispatchEvent(new overlay.window.Event("resize"));
    overlay.flushAnimationFrames();
    overlay.pressEnterInComment();

    expect(overlay.attachRequests()).toEqual([]);
    expect(overlay.outline.classList.contains("invalid")).toBe(true);
    expect(overlay.badge.classList.contains("invalid")).toBe(true);
    expect(overlay.badge.textContent).toBe("re-mark");
    expect(otherOutline.classList.contains("invalid")).toBe(false);
    expect(otherOutline.style.left).toBe("300px");
    expect(otherOutline.style.top).toBe("120px");

    // Clear visual invalid styling again and press Enter immediately before rAF runs.
    overlay.pointerDown(900, 100);
    expect(overlay.outline.classList.contains("invalid")).toBe(false);
    expect(overlay.badge.classList.contains("invalid")).toBe(false);

    overlay.setViewportSize(680, 900);
    other.setRect(otherAfterImmediateResize);
    overlay.window.dispatchEvent(new overlay.window.Event("resize"));
    expect(overlay.pendingAnimationFrames()).toBe(1);
    overlay.pressEnterInComment();

    expect(overlay.attachRequests()).toEqual([]);
    expect(overlay.outline.classList.contains("invalid")).toBe(true);
    expect(overlay.badge.classList.contains("invalid")).toBe(true);
    expect(overlay.badge.textContent).toBe("re-mark");
    expect(otherOutline.classList.contains("invalid")).toBe(false);
    expect(otherOutline.style.left).toBe("360px");
    expect(otherOutline.style.top).toBe("160px");

    // Toggling #target off leaves only #other, confirming its rebased bounds attach.
    overlay.pointerDown(
      SHIFTED_RECT.x + SHIFTED_RECT.width / 2,
      SHIFTED_RECT.y + SHIFTED_RECT.height / 2,
    );
    overlay.pressEnterInComment();

    const requests = overlay.attachRequests();
    expect(requests).toHaveLength(1);
    expect(requests[0]).toMatchObject({
      targetChatId: DEFAULT_TARGET.chatId,
      unionRect: otherAfterImmediateResize,
      marks: [
        {
          kind: "element",
          bounds: otherAfterImmediateResize,
          selector: "#other",
        },
      ],
    });
  });

  it("repositions an open target picker menu to follow the moved editor within the narrowed viewport", () => {
    const overlay = bootOverlayWithMarkedElement({
      x: 700,
      y: 200,
      width: 120,
      height: 40,
    });
    const menuWidth = 220;
    const menuHeight = 120;
    // Derive the picker's box from the editor's placed coordinates so jsdom
    // reflects the real layoutChrome() -> targetPicker.reposition() sequence.
    overlay.pickerRoot.getBoundingClientRect = () => {
      const editorLeft = Number.parseFloat(overlay.editor.style.left) || 0;
      const editorTop = Number.parseFloat(overlay.editor.style.top) || 0;
      return overlay.window.DOMRect.fromRect({
        x: editorLeft + 240,
        y: editorTop + 40,
        width: 200,
        height: 30,
      });
    };
    overlay.pickerMenu.getBoundingClientRect = () =>
      overlay.window.DOMRect.fromRect({
        x: 0,
        y: 0,
        width: menuWidth,
        height: menuHeight,
      });

    overlay.pickerTrigger.dispatchEvent(
      new overlay.window.KeyboardEvent("keydown", {
        key: "ArrowDown",
        bubbles: true,
        cancelable: true,
        composed: true,
      }),
    );
    expect(overlay.pickerMenu.matches(":popover-open")).toBe(true);
    expect({
      left: overlay.pickerMenu.style.left,
      top: overlay.pickerMenu.style.top,
    }).toEqual({
      left: "920px",
      top: "162px",
    });

    const narrowedWidth = 460;
    overlay.setViewportSize(narrowedWidth, 900);
    overlay.setTargetRect({ x: 180, y: 420, width: 120, height: 40 });
    overlay.window.dispatchEvent(new overlay.window.Event("resize"));
    overlay.flushAnimationFrames();

    expect(overlay.pickerMenu.matches(":popover-open")).toBe(true);
    expect(overlay.editor.style.left).toBe("18px");
    expect(overlay.editor.style.top).toBe("468px");
    // Clamped to narrowedWidth - menuWidth - 8 (460 - 220 - 8 = 232).
    expect({
      left: overlay.pickerMenu.style.left,
      top: overlay.pickerMenu.style.top,
    }).toEqual({
      left: `${String(narrowedWidth - menuWidth - 8)}px`,
      top: "382px",
    });
  });

  it("hides the hover outline when the hovered element becomes display: none on resize", () => {
    const overlay = bootOverlayWithMarkedElement(INITIAL_RECT);

    overlay.window.dispatchEvent(
      new overlay.window.MouseEvent("pointermove", {
        bubbles: true,
        cancelable: true,
        clientX: INITIAL_RECT.x + INITIAL_RECT.width / 2,
        clientY: INITIAL_RECT.y + INITIAL_RECT.height / 2,
      }),
    );
    expect(overlay.hover.classList.contains("visible")).toBe(true);
    expect(overlay.hoverLabel.classList.contains("visible")).toBe(true);

    overlay.target.style.display = "none";
    overlay.setTargetRect({ x: 0, y: 0, width: 0, height: 0 });
    overlay.window.dispatchEvent(new overlay.window.Event("resize"));
    overlay.flushAnimationFrames();

    expect(overlay.hover.classList.contains("visible")).toBe(false);
    expect(overlay.hoverLabel.classList.contains("visible")).toBe(false);
  });
});
