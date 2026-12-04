export function createForwardingGuestCatcher(
  webview: HTMLElement,
): HTMLDivElement {
  const catcher = document.createElement("div");
  catcher.tabIndex = -1;
  catcher.focus = (options: FocusOptions | undefined) => webview.focus(options);
  return catcher;
}
