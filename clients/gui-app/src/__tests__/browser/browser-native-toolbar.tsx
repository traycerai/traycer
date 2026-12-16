import { useEffect, useState } from "react";
import { createRoot } from "react-dom/client";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { MockRunnerHost } from "@traycer-clients/shared/host-client/mock/mock-runner-host";
import type { BrowserViewportState } from "@traycer/protocol/host/browser/viewport";
import { NativeBrowserToolbar } from "@/components/browser-tile/native-browser-toolbar";
import type { BrowserViewportController } from "@/components/browser-tile/use-browser-viewport";
import {
  PRIMARY_TILE_CHROME_CAPABILITIES,
  type TileController,
} from "@/components/epic-canvas/renderers/tile-controller";
import { useAddressDraft } from "@/components/epic-canvas/renderers/use-address-draft";
import { normalizeBrowserAddressInput } from "@/lib/browser-view/browser-tab-display";
import { TooltipProvider } from "@/components/ui/tooltip";
import { RunnerHostContext } from "@/providers/runner-host-context";
import "@/lib/theme-applier";
import "@/index.css";

const queryClient = new QueryClient();
const runnerHost = new MockRunnerHost({
  signInUrl: "https://auth.example/sign-in",
  authnBaseUrl: "https://auth.example",
  localHost: null,
  hosts: [],
  workspaceFolderPickerPaths: undefined,
  hasLocalHost: undefined,
  traycerCli: undefined,
});

const VIEWPORT_STATE: BrowserViewportState = {
  sessionId: "session-1",
  tabId: "tab-1",
  intent: { mode: "fit" },
  applied: null,
  revision: 1,
  source: "user",
  fitOwnerId: null,
  touch: false,
};

const noop = (): void => undefined;

const VIEWPORT: BrowserViewportController = {
  state: VIEWPORT_STATE,
  size: null,
  expanded: false,
  pending: false,
  resetsToFit: false,
  disabled: false,
  error: null,
  dismissError: noop,
  previewScale: 1,
  previewScaleSetting: null,
  setPreviewScale: noop,
  previewOrigin: null,
  ratioLocked: false,
  ratio: null,
  resizeScale: 1,
  setRatio: noop,
  fitOwnedHere: true,
  open: noop,
  reset: () => Promise.resolve(),
  resize: () => Promise.resolve(),
  setRatioLocked: noop,
  claim: noop,
  setTrigger: noop,
};

export function ToolbarFixture() {
  const [held, setHeld] = useState(true);
  const [navigations, setNavigations] = useState<readonly string[]>([]);
  // The tile's own address draft, so typing, Escape and focus behave as there.
  const liveUrl = navigations.at(-1) ?? "https://example.com/";
  const draft = useAddressDraft(liveUrl, navigations.length);
  const { focusAddress } = draft;
  // The tile's Ctrl/Cmd+L reaches the controller's focusAddress the same way.
  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent): void => {
      if (!(event.ctrlKey || event.metaKey) || event.key.toLowerCase() !== "l")
        return;
      event.preventDefault();
      focusAddress();
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [focusAddress]);
  const controller: TileController = {
    viewport: VIEWPORT,
    capabilities: PRIMARY_TILE_CHROME_CAPABILITIES,
    profile: "primary",
    computerName: null,
    selectAddressOnFocus: false,
    canGoBack: true,
    canGoForward: true,
    zoomPercent: 100,
    disabled: false,
    zoomLocked: false,
    annotation: {
      isActive: false,
      canStart: true,
      zoomLocked: false,
      toggle: noop,
    },
    onBack: noop,
    onForward: noop,
    onReload: noop,
    onStop: noop,
    onZoomOut: noop,
    onZoomIn: noop,
    onResetZoom: noop,
    onOpenDevTools: noop,
    onClearSite: noop,
    url: liveUrl,
    addressValue: draft.addressValue,
    setAddressInput: draft.setAddressInput,
    focusAddress,
    onAddressChange: draft.onAddressChange,
    onAddressFocusChange: draft.onAddressFocusChange,
    onAddressRevert: draft.onAddressRevert,
    onNavigate: (event) => {
      event.preventDefault();
      const destination = normalizeBrowserAddressInput(
        draft.addressValue,
        "google",
      );
      draft.onAddressSubmitted(destination);
      setNavigations((list) => [...list, destination]);
    },
  };
  return (
    <>
      <div
        data-testid="tile"
        className="flex flex-col bg-canvas text-foreground"
      >
        <NativeBrowserToolbar
          controller={controller}
          pictureInPicture={{ disabled: false, convert: noop }}
          loading={false}
          canRelease={held}
          onRelease={() => setHeld(false)}
        />
      </div>
      <output data-testid="navigations">{JSON.stringify(navigations)}</output>
    </>
  );
}

const root = document.querySelector("#root");
if (root === null) throw new Error("fixture root missing");
createRoot(root).render(
  <QueryClientProvider client={queryClient}>
    <RunnerHostContext.Provider value={runnerHost}>
      <TooltipProvider>
        <ToolbarFixture />
      </TooltipProvider>
    </RunnerHostContext.Provider>
  </QueryClientProvider>,
);
