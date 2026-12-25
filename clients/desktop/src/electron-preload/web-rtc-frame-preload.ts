import { contextBridge } from "electron";

/**
 * Takes WebRTC out of a page, as a browser with WebRTC turned off has it. For
 * sessions `electron-main/browser-view/web-rtc-closure.ts` closed.
 */
contextBridge.executeInMainWorld({
  func: () => {
    const takeOut = (view: Window | null): void => {
      if (view === null) return;
      try {
        Reflect.deleteProperty(view, "RTCPeerConnection");
        Reflect.deleteProperty(view, "webkitRTCPeerConnection");
      } catch {
        // Another site's page, which has had this preload itself.
      }
    };
    takeOut(window);

    // No preload runs in a frame's blank page, and Chromium closes the tab if
    // WebRTC is used there. Scripts do look for it there when a page has none,
    // so it goes as the page reaches for the frame. A Proxy, since the getters
    // must still read as the browser's own.
    const takeOutOnRead = <Value>(
      name: "contentWindow" | "contentDocument",
      viewOf: (value: Value) => Window | null,
    ): void => {
      const frame = HTMLIFrameElement.prototype;
      const property = Object.getOwnPropertyDescriptor(frame, name);
      if (property?.get === undefined) return;
      Object.defineProperty(frame, name, {
        ...property,
        get: new Proxy(property.get, {
          apply: (read, self, args): Value => {
            const value: Value = Reflect.apply(read, self, args);
            takeOut(viewOf(value));
            return value;
          },
        }),
      });
    };
    takeOutOnRead<Window | null>("contentWindow", (view) => view);
    takeOutOnRead<Document | null>(
      "contentDocument",
      (page) => page?.defaultView ?? null,
    );
  },
  args: [],
});
