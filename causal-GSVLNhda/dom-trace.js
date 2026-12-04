(() => {
  const page = document.querySelector("webview") === null ? "guest" : "app";
  const label = (value) => value === window ? "window" : value instanceof Element ? value.tagName : null;
  const record = (kind, props) => console.log("FIXTURE_TRACE " + JSON.stringify({
    lane: page, kind, time: performance.timeOrigin + performance.now(),
    active: label(document.activeElement), hasFocus: document.hasFocus(), ...props,
  }));
  for (const name of ["focus", "blur", "focusin", "focusout", "pointerdown", "mousedown"]) {
    window.addEventListener(name, (event) => record(name, {
      target: label(event.target), related: label(event.relatedTarget),
      trusted: event.isTrusted, origin: event.sourceCapabilities === null || event.sourceCapabilities === undefined ? "none" : "device",
      x: event.clientX, y: event.clientY,
    }), true);
  }
  const wrap = (object, method, labelName) => {
    const descriptor = Object.getOwnPropertyDescriptor(object, method);
    if (typeof descriptor?.value !== "function") return;
    Object.defineProperty(object, method, {
      ...descriptor,
      value: function (...args) {
        const stack = String(new Error().stack).split("\n").slice(2,5).map(row => row.replace(/^.*\//, ""));
        record("js-" + method, { target: labelName ?? label(this), stack });
        return Reflect.apply(descriptor.value, this, args);
      },
    });
  };
  if (page === "app") {
    for (const prototype of [HTMLElement.prototype, SVGElement.prototype]) {
      wrap(prototype, "focus");
      wrap(prototype, "blur");
    }
    wrap(window, "focus", "window");
    document.addEventListener("DOMContentLoaded", () => {
      const webview = customElements.get("webview")?.prototype;
      if (webview instanceof HTMLElement) wrap(webview, "focus", "WEBVIEW");
    }, { once: true });
  }
})();
