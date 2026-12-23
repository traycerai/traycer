import { vi } from "vitest";

/** Defines `<webview>` as Electron does: only `customElements.get` finds it. */
export function defineElectronWebview(webview: CustomElementConstructor): void {
  const get = customElements.get.bind(customElements);
  vi.spyOn(customElements, "get").mockImplementation((name) =>
    name === "webview" ? webview : get(name),
  );
}
