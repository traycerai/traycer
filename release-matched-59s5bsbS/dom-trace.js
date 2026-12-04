(() => {
  const lane = document.querySelector("webview") === null ? "guest" : "app";
  for (const kind of (lane === "guest" ? ["blur"] : ["focus", "pointerdown"])) {
    window.addEventListener(kind, (event) => {
      if (kind === "focus" && event.target !== window) return;
      const target = event.target instanceof Element ? event.target.tagName : "window";
      if (kind === "pointerdown") console.timeStamp("fixture:DOM pointerdown");
      console.log("FIXTURE_TRACE " + JSON.stringify({
        lane, kind, time: performance.timeOrigin + performance.now(),
        active: document.activeElement?.tagName, hasFocus: document.hasFocus(),
        target, trusted: event.isTrusted, x: event.clientX, y: event.clientY,
      }));
    }, true);
  }
})();
