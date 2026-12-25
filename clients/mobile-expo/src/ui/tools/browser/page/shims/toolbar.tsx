import { useEffect, useEffectEvent, type ReactNode } from "react";
import { flushSync } from "react-dom";
import type { TileController } from "@/components/epic-canvas/renderers/tile-controller";
import { DEFAULT_BROWSER_TILE_URL } from "@/lib/browser-view/browser-tile-defaults";
import { onCommand, post } from "../bridge";
import type { Chrome, Command } from "../protocol";
import { InBar } from "./focus-keeping-button";

interface Props {
  readonly controller: TileController;
  readonly loading: boolean;
  readonly openOnPhone: ReactNode;
}

let latest: TileController | null = null;

function chromeOf({ controller, loading }: Props): Chrome {
  const { viewport } = controller;
  const { size, state } = viewport ?? {};
  return {
    url: controller.url === DEFAULT_BROWSER_TILE_URL ? "" : controller.url,
    address:
      controller.addressValue === DEFAULT_BROWSER_TILE_URL
        ? ""
        : controller.addressValue,
    canGoBack: controller.canGoBack,
    canGoForward: controller.canGoForward,
    disabled: controller.disabled,
    loading,
    private: controller.profile === "isolated",
    viewport:
      viewport === null
        ? null
        : {
            fit: state?.intent.mode === "fit",
            fitOwnedHere: viewport.fitOwnedHere,
            size: size ?? null,
            pending: viewport.pending,
            disabled: viewport.disabled,
            error: viewport.error,
          },
  };
}

/** The app draws the bar. This hands it what to show and takes its presses. */
export function BrowserTileToolbarCompact(props: Props) {
  const { controller } = props;
  const chrome = JSON.stringify(chromeOf(props));
  useEffect(() => {
    post({ type: "chrome", chrome: JSON.parse(chrome) as Chrome });
  }, [chrome]);
  useEffect(() => {
    latest = controller;
  });
  const act = useEffectEvent((command: Command) => {
    const viewport = controller.viewport;
    switch (command.type) {
      case "back":
        return controller.onBack();
      case "forward":
        return controller.onForward();
      case "reload":
        return controller.onReload();
      case "navigate":
        return navigate(command.url);
      case "fit":
        if (viewport === null) return;
        viewport.dismissError();
        // Choosing Fit explicitly can take another viewer's Fit.
        if (!viewport.resetsToFit) viewport.claim();
        void viewport.reset().catch(() => undefined);
        return;
      case "resize":
        if (viewport === null) return;
        viewport.dismissError();
        void viewport
          .resize(command.size.width, command.size.height, null)
          .catch(() => undefined);
    }
  });
  useEffect(() => onCommand((command) => act(command)), []);
  return <InBar value>{props.openOnPhone}</InBar>;
}

// The tile submits the text its field holds, so the address goes in first.
function navigate(url: string): void {
  flushSync(() => {
    latest?.onAddressFocusChange(true);
    latest?.onAddressChange(url);
  });
  latest?.onNavigate(submitEvent());
  latest?.onAddressFocusChange(false);
}

function submitEvent(): Parameters<TileController["onNavigate"]>[0] {
  const event = new SubmitEvent("submit", { cancelable: true });
  const target = document.createElement("form");
  return {
    nativeEvent: event,
    currentTarget: target,
    target,
    bubbles: false,
    cancelable: true,
    defaultPrevented: false,
    eventPhase: 0,
    isTrusted: true,
    preventDefault: () => event.preventDefault(),
    isDefaultPrevented: () => event.defaultPrevented,
    stopPropagation: () => undefined,
    isPropagationStopped: () => false,
    persist: () => undefined,
    timeStamp: event.timeStamp,
    type: "submit",
  };
}

/** Only a window with a mouse draws this one. */
export function BrowserTileToolbar() {
  return null;
}
