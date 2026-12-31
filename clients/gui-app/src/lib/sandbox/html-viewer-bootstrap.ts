/** Runs inside plain HTML artifacts, never canvas boards or MCP Apps. */
function htmlViewerBootstrap(): void {
  const isRecord = (value: unknown): value is Record<string, unknown> =>
    typeof value === "object" && value !== null;
  const host = window.parent;
  let scale = 1;
  let zoomEnabled = false;
  let bodyZoom = 1;
  let pendingFrame = 0;
  let fadeTimer = 0;
  let dragging = false;
  let hovering = false;
  // Made before a script of the page runs, or one of the app that notes who makes
  // a closed shadow.
  const overlay = document.createElement("div");
  overlay.setAttribute("data-traycer-html-scrollbars", "");
  const shadow = overlay.attachShadow({ mode: "closed" });
  let vertical: HTMLButtonElement | null = null;
  let horizontal: HTMLButtonElement | null = null;

  let reportedTitle = "";
  const notifyZoom = (): void => {
    reportedTitle = document.title;
    host.postMessage(
      {
        jsonrpc: "2.0",
        method: "traycer/notifications/html-view",
        params: { scale, title: reportedTitle },
      },
      "*",
    );
  };
  const showScrollbars = (): void => {
    overlay.setAttribute("data-active", "");
    window.clearTimeout(fadeTimer);
    fadeTimer = window.setTimeout(() => {
      if (dragging || hovering) return;
      overlay.removeAttribute("data-active");
    }, 1000);
  };
  // The vertical track starts below the space the page keeps for the app's
  // controls (the page bootstrap's own variable, not any padding the page
  // gives its root), so the thumb is never under them at the top.
  const trackStart = (isVertical: boolean): number =>
    isVertical
      ? Number.parseFloat(
          window
            .getComputedStyle(document.documentElement)
            .getPropertyValue("--traycer-page-inset-top"),
        ) || 0
      : 0;
  const updateScrollbars = (): void => {
    pendingFrame = 0;
    const root = document.scrollingElement;
    if (root === null || vertical === null || horizontal === null) return;
    for (const [button, isVertical] of [
      [vertical, true],
      [horizontal, false],
    ] as const) {
      const viewport = isVertical ? window.innerHeight : window.innerWidth;
      const extent = isVertical ? root.scrollHeight : root.scrollWidth;
      const max = Math.max(0, extent - viewport);
      const position = isVertical
        ? root.scrollTop
        : Math.min(
            max,
            Math.max(
              0,
              root.scrollLeft +
                (window.getComputedStyle(root).direction === "rtl" ? max : 0),
            ),
          );
      const start = trackStart(isVertical);
      const track = Math.max(0, viewport - 12 - start);
      const length = Math.min(track, Math.max(28, (viewport / extent) * track));
      const offset =
        start + (max === 0 ? 0 : (position / max) * (track - length));
      button.hidden = extent <= viewport + 1;
      button.style[isVertical ? "height" : "width"] = `${length}px`;
      button.style.transform = isVertical
        ? `translateY(${offset}px)`
        : `translateX(${offset}px)`;
      button.setAttribute("aria-valuemax", String(max));
      button.setAttribute("aria-valuenow", String(Math.round(position)));
    }
  };
  const scheduleScrollbars = (): void => {
    if (pendingFrame === 0)
      pendingFrame = window.requestAnimationFrame(updateScrollbars);
  };
  type Point = { x: number; y: number };
  const setScale = (next: number, from: Point, to: Point): void => {
    const body = document.querySelector("body");
    if (body === null) return;
    const target = Math.max(0.25, Math.min(4, next));
    const ratio = target / scale;
    if (ratio === 1 && from.x === to.x && from.y === to.y) return;
    const left = (window.scrollX + from.x) * ratio - to.x;
    const top = (window.scrollY + from.y) * ratio - to.y;
    if (target !== scale) {
      scale = target;
      body.style.zoom = String(bodyZoom * scale);
    }
    window.scrollTo({ left, top, behavior: "instant" });
    scheduleScrollbars();
    showScrollbars();
    if (ratio !== 1) notifyZoom();
  };
  const onWheel = (event: WheelEvent): void => {
    if (!zoomEnabled || !event.ctrlKey || event.defaultPrevented) return;
    event.preventDefault();
    // Trackpad pinch arrives as fine-grained Ctrl-wheel on Chromium.
    let unit = 1;
    if (event.deltaMode === 1) unit = 16;
    else if (event.deltaMode === 2) unit = window.innerHeight;
    const pixels = event.deltaY * unit;
    const point = { x: event.clientX, y: event.clientY };
    setScale(scale * Math.exp(-pixels * 0.005), point, point);
  };

  // The pinch listens after the page's own touch handlers, so a page that
  // takes a pinch for itself (a map) keeps it. While the reader comments on
  // the page (the app says so in `traycer/html/view`), the selection script
  // keeps a touch's start and end from the page's handlers at the window's
  // capture, so there the pinch listens ahead of it. It never stops a
  // touch's moves, so those need no second ear.
  let commenting = false;
  const inPhase =
    (capture: boolean, handler: (event: TouchEvent) => void) =>
    (event: TouchEvent): void => {
      if (capture === commenting) handler(event);
    };
  const listenToTouch = (
    type: "touchstart" | "touchend" | "touchcancel",
    handler: (event: TouchEvent) => void,
  ): void => {
    for (const capture of [true, false])
      window.addEventListener(type, inPhase(capture, handler), {
        capture,
        passive: true,
      });
  };

  let pinch: { distance: number; scale: number; x: number; y: number } | null =
    null;
  const touchGeometry = (touches: TouchList) => {
    const first = touches.item(0);
    const second = touches.item(1);
    if (touches.length !== 2 || first === null || second === null) return null;
    return {
      distance: Math.max(
        1,
        Math.hypot(
          first.clientX - second.clientX,
          first.clientY - second.clientY,
        ),
      ),
      x: (first.clientX + second.clientX) / 2,
      y: (first.clientY + second.clientY) / 2,
    };
  };
  listenToTouch("touchstart", (event) => {
    const geometry = zoomEnabled ? touchGeometry(event.touches) : null;
    pinch = geometry === null ? null : { ...geometry, scale };
  });
  const onTouchMove = (event: TouchEvent): void => {
    const geometry = touchGeometry(event.touches);
    if (!zoomEnabled || pinch === null || geometry === null) return;
    if (event.cancelable) event.preventDefault();
    setScale(
      (pinch.scale * geometry.distance) / pinch.distance,
      pinch,
      geometry,
    );
    pinch = { ...pinch, x: geometry.x, y: geometry.y };
  };
  const setZoomEnabled = (enabled: boolean): void => {
    if (zoomEnabled === enabled) return;
    zoomEnabled = enabled;
    pinch = null;
    if (enabled) {
      window.addEventListener("wheel", onWheel, { passive: false });
      window.addEventListener("touchmove", onTouchMove, { passive: false });
    } else {
      window.removeEventListener("wheel", onWheel);
      window.removeEventListener("touchmove", onTouchMove);
    }
  };
  // Where the reader is, for the app to hand to the document that replaces
  // this one after an edit: the block at the top of the view, named by its
  // tag and the start of its text so it is found again wherever the edit
  // moved it, and the plain offsets for a page that no longer has it.
  const anchorText = (element: Element): string =>
    element.textContent.replace(/\s+/g, " ").trim().slice(0, 120);
  const anchorAtTop = (): {
    tag: string;
    text: string;
    offset: number;
  } | null => {
    const x = window.innerWidth / 2;
    let spanning: Element | null = null;
    for (let y = trackStart(true) + 4; y < window.innerHeight; y += 24) {
      const element = document.elementFromPoint(x, y);
      if (
        element === null ||
        element === document.documentElement ||
        element === document.body ||
        element === overlay ||
        anchorText(element) === ""
      )
        continue;
      const box = element.getBoundingClientRect();
      // A block taller than the view is a container: its top does not move
      // with what an edit adds inside it, so it is the last resort.
      if (box.height <= window.innerHeight) {
        return {
          tag: element.tagName,
          text: anchorText(element),
          offset: box.top,
        };
      }
      spanning ??= element;
    }
    return spanning === null
      ? null
      : {
          tag: spanning.tagName,
          text: anchorText(spanning),
          offset: spanning.getBoundingClientRect().top,
        };
  };
  // An iframe under a `display:none` ancestor loses its layout box (even when
  // Chromium keeps `innerWidth`/`innerHeight` at their last non-zero size) and
  // resets its scroll to 0. Skip reporting while collapsed so a hide-time
  // scroll event or pending debounce timer never overwrites the reader's saved
  // place with 0.
  const viewportCollapsed = (): boolean =>
    window.innerWidth === 0 ||
    window.innerHeight === 0 ||
    document.documentElement.getClientRects().length === 0;
  let pendingRestore: Record<string, unknown> | null = null;
  let pendingRestoreFrame = 0;
  let pendingRestoreFramesLeft = 0;
  let scrollReport = 0;
  const cancelPendingRestore = (): void => {
    pendingRestore = null;
    pendingRestoreFramesLeft = 0;
    if (pendingRestoreFrame !== 0) {
      window.cancelAnimationFrame(pendingRestoreFrame);
      pendingRestoreFrame = 0;
    }
  };
  window.addEventListener(
    "scroll",
    () => {
      window.clearTimeout(scrollReport);
      if (viewportCollapsed()) return;
      if (window.scrollX !== 0 || window.scrollY !== 0) cancelPendingRestore();
      scrollReport = window.setTimeout(() => {
        if (viewportCollapsed()) return;
        host.postMessage(
          {
            jsonrpc: "2.0",
            method: "traycer/notifications/html-view",
            params: {
              scroll: {
                top: window.scrollY,
                left: window.scrollX,
                anchor: anchorAtTop(),
              },
            },
          },
          "*",
        );
      }, 150);
    },
    { passive: true },
  );
  const applyScroll = (params: Record<string, unknown>): void => {
    window.scrollTo({
      left: typeof params.left === "number" ? params.left : 0,
      top: typeof params.top === "number" ? params.top : 0,
      behavior: "instant",
    });
    const anchor = params.anchor;
    if (
      !isRecord(anchor) ||
      typeof anchor.tag !== "string" ||
      typeof anchor.text !== "string" ||
      typeof anchor.offset !== "number"
    )
      return;
    // Of several blocks that read the same, the one nearest where it was.
    let nearest: number | null = null;
    for (const candidate of document.getElementsByTagName(anchor.tag)) {
      if (anchorText(candidate) !== anchor.text) continue;
      const delta = candidate.getBoundingClientRect().top - anchor.offset;
      if (nearest === null || Math.abs(delta) < Math.abs(nearest))
        nearest = delta;
    }
    if (nearest !== null)
      window.scrollBy({ top: nearest, behavior: "instant" });
  };
  const runRestore = (params: Record<string, unknown>): void => {
    if (
      params.onlyIfAtTop === true &&
      (window.scrollX !== 0 || window.scrollY !== 0)
    )
      return;
    window.clearTimeout(scrollReport);
    applyScroll(params);
    if (document.readyState === "complete") return;
    // Images and fonts still loading move the page under the reader, so the
    // place is found once more when they are in, unless something has
    // scrolled the page since.
    const restored = window.scrollY;
    window.addEventListener(
      "load",
      () => {
        if (!viewportCollapsed() && window.scrollY === restored)
          applyScroll(params);
      },
      { once: true },
    );
  };
  const flushPendingRestore = (): void => {
    if (pendingRestore === null || viewportCollapsed()) return;
    const params = pendingRestore;
    cancelPendingRestore();
    runRestore(params);
  };
  // Returning an already-laid-out OOPIF from `display:none` to its same size
  // triggers neither `resize` nor `ResizeObserver`, while `requestAnimationFrame`
  // pauses under `display:none` and runs on the first rendered frame. Cap ticks
  // so environments that run rAF while collapsed never spin; `resize` and
  // `ResizeObserver` remain armed for later layout changes.
  const schedulePendingRestore = (): void => {
    if (pendingRestoreFrame !== 0 || pendingRestore === null) return;
    pendingRestoreFrame = window.requestAnimationFrame(() => {
      pendingRestoreFrame = 0;
      if (pendingRestore === null) return;
      if (!viewportCollapsed()) {
        flushPendingRestore();
        return;
      }
      if (pendingRestoreFramesLeft > 0) {
        pendingRestoreFramesLeft -= 1;
        schedulePendingRestore();
      }
    });
  };
  const restoreScroll = (params: Record<string, unknown>): void => {
    // In an out-of-process iframe, `traycer/html/scroll` sent right as the
    // parent removes `display:none` can arrive ahead of the new layout box.
    // Hold it and apply on the first non-collapsed animation frame or layout
    // observation.
    if (viewportCollapsed()) {
      pendingRestore = params;
      pendingRestoreFramesLeft = 10;
      schedulePendingRestore();
      return;
    }
    cancelPendingRestore();
    runRestore(params);
  };
  window.addEventListener("message", (event: MessageEvent<unknown>) => {
    if (event.source !== host || !isRecord(event.data)) return;
    const data = event.data;
    if (!isRecord(data.params)) return;
    const params = data.params;
    if (data.method === "traycer/html/scroll") {
      restoreScroll(params);
      return;
    }
    if (data.method !== "traycer/html/view") return;
    if (commenting !== (params.commenting === true)) {
      commenting = params.commenting === true;
      pinch = null;
    }
    setZoomEnabled(params.enabled === true);
    if (typeof params.scale === "number" && Number.isFinite(params.scale)) {
      const center = { x: window.innerWidth / 2, y: window.innerHeight / 2 };
      setScale(params.scale, center, center);
    }
    notifyZoom();
  });
  const endPinch = (): void => {
    pinch = null;
  };
  listenToTouch("touchend", endPinch);
  listenToTouch("touchcancel", endPinch);

  document.addEventListener(
    "DOMContentLoaded",
    () => {
      const body = document.querySelector("body");
      bodyZoom =
        body === null ? 1 : Number.parseFloat(getComputedStyle(body).zoom) || 1;
      const style = document.createElement("style");
      style.textContent = `
      :root { scrollbar-width: none; --traycer-scrollbar-thumb: transparent; }
      :root::-webkit-scrollbar { display: none; }
      :where(body, body *) { scrollbar-width: thin; scrollbar-color: var(--traycer-scrollbar-thumb) transparent; }
      :where(body, body *)::-webkit-scrollbar { width: 4px; height: 4px; }
      :where(body, body *)::-webkit-scrollbar-track { background: transparent; }
      :where(body, body *)::-webkit-scrollbar-thumb { background: var(--traycer-scrollbar-thumb); border-radius: 4px; }
      :where(body, body *)::-webkit-scrollbar-corner { background: transparent; }
    `;
      document.head.appendChild(style);
      // A page can take another title while it is read.
      new MutationObserver(() => {
        if (document.title !== reportedTitle) notifyZoom();
      }).observe(document.head, {
        childList: true,
        characterData: true,
        subtree: true,
      });
      const sheet = document.createElement("style");
      sheet.textContent = `
      :host { position: fixed; inset: 0; z-index: 2147483647; pointer-events: none; }
      button { position: absolute; appearance: none; border: 0; padding: 0; margin: 0; border-radius: 4px; background: var(--color-text-tertiary, GrayText); opacity: 0; transition: opacity 200ms; pointer-events: none; touch-action: none; }
      button[hidden] { display: none; }
      :host([data-active]) button, button:focus-visible { opacity: .5; pointer-events: auto; }
      button:hover, button:active { opacity: .85; }
      .vertical { right: 3px; top: 6px; width: 5px; }
      .horizontal { left: 6px; bottom: 3px; height: 5px; }
      @media (prefers-reduced-motion: reduce) { button { transition: none; } }
    `;
      shadow.appendChild(sheet);
      const makeThumb = (isVertical: boolean): HTMLButtonElement => {
        const button = document.createElement("button");
        button.type = "button";
        button.className = isVertical ? "vertical" : "horizontal";
        button.setAttribute("role", "scrollbar");
        button.setAttribute(
          "aria-label",
          isVertical ? "Scroll page vertically" : "Scroll page horizontally",
        );
        button.setAttribute(
          "aria-orientation",
          isVertical ? "vertical" : "horizontal",
        );
        button.setAttribute("aria-valuemin", "0");
        let start: {
          pointerId: number;
          coordinate: number;
          scroll: number;
        } | null = null;
        button.addEventListener("pointerdown", (event) => {
          if (event.button !== 0) return;
          event.preventDefault();
          dragging = true;
          start = {
            pointerId: event.pointerId,
            coordinate: isVertical ? event.clientY : event.clientX,
            scroll: isVertical ? window.scrollY : window.scrollX,
          };
          button.setPointerCapture(event.pointerId);
          showScrollbars();
        });
        button.addEventListener("pointermove", (event) => {
          const root = document.scrollingElement;
          if (
            start === null ||
            start.pointerId !== event.pointerId ||
            root === null
          )
            return;
          const viewport = isVertical ? window.innerHeight : window.innerWidth;
          const extent = isVertical ? root.scrollHeight : root.scrollWidth;
          const length = isVertical ? button.offsetHeight : button.offsetWidth;
          const delta =
            (isVertical ? event.clientY : event.clientX) - start.coordinate;
          const position =
            start.scroll +
            (delta * (extent - viewport)) /
              Math.max(1, viewport - 12 - trackStart(isVertical) - length);
          window.scrollTo(
            isVertical
              ? { top: position, behavior: "instant" }
              : { left: position, behavior: "instant" },
          );
        });
        const finish = (): void => {
          start = null;
          dragging = false;
          showScrollbars();
        };
        button.addEventListener("pointerup", finish);
        button.addEventListener("pointercancel", finish);
        button.addEventListener("lostpointercapture", finish);
        button.addEventListener("pointerenter", () => {
          hovering = true;
          showScrollbars();
        });
        button.addEventListener("pointerleave", () => {
          hovering = false;
          showScrollbars();
        });
        button.addEventListener("keydown", (event) => {
          let amount = 0;
          if (event.key === "PageDown") amount = window.innerHeight;
          else if (event.key === "PageUp") amount = -window.innerHeight;
          else if (event.key === "ArrowDown" || event.key === "ArrowRight")
            amount = 40;
          else if (event.key === "ArrowUp" || event.key === "ArrowLeft")
            amount = -40;
          if (amount === 0) return;
          event.preventDefault();
          window.scrollBy(
            isVertical
              ? { top: amount, behavior: "instant" }
              : { left: amount, behavior: "instant" },
          );
        });
        shadow.appendChild(button);
        return button;
      };
      vertical = makeThumb(true);
      horizontal = makeThumb(false);
      document.documentElement.appendChild(overlay);
      const nestedTimers = new Map<HTMLElement, number>();
      document.addEventListener(
        "scroll",
        (event) => {
          scheduleScrollbars();
          showScrollbars();
          // Only the scroller being used changes colour. Updating a root theme
          // variable on every scroll would restyle a large artifact's whole DOM.
          const target = event.target;
          if (
            target instanceof HTMLElement &&
            target !== document.scrollingElement
          ) {
            const previous = nestedTimers.get(target);
            if (previous !== undefined) window.clearTimeout(previous);
            else
              target.style.setProperty(
                "--traycer-scrollbar-thumb",
                "var(--color-text-tertiary, GrayText)",
              );
            nestedTimers.set(
              target,
              window.setTimeout(() => {
                target.style.removeProperty("--traycer-scrollbar-thumb");
                nestedTimers.delete(target);
              }, 1000),
            );
          }
        },
        { capture: true, passive: true },
      );
      document.addEventListener(
        "pointermove",
        (event) => {
          if (
            event.clientX >= window.innerWidth - 14 ||
            event.clientY >= window.innerHeight - 14
          )
            showScrollbars();
        },
        { passive: true },
      );
      const onLayout = (): void => {
        flushPendingRestore();
        scheduleScrollbars();
      };
      window.addEventListener("resize", onLayout, { passive: true });
      const observer = new ResizeObserver(onLayout);
      observer.observe(document.documentElement);
      if (body !== null) observer.observe(body);
      onLayout();
    },
    { once: true },
  );
}

export function buildHtmlViewerPrelude(): string {
  return `<script>(${htmlViewerBootstrap.toString()})();</script>`;
}
