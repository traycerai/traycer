import { useState } from "react";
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

const CONTROLLER: TileController = {
  viewport: VIEWPORT,
  capabilities: PRIMARY_TILE_CHROME_CAPABILITIES,
  profile: "primary",
  computerName: null,
  url: "https://example.com/",
  addressValue: "https://example.com/",
  selectAddressOnFocus: false,
  setAddressInput: noop,
  focusAddress: noop,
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
  onNavigate: (event) => event.preventDefault(),
  onAddressChange: noop,
  onAddressFocusChange: noop,
  onAddressRevert: null,
  onBack: noop,
  onForward: noop,
  onReload: noop,
  onStop: noop,
  onZoomOut: noop,
  onZoomIn: noop,
  onResetZoom: noop,
  onOpenDevTools: noop,
  onClearSite: noop,
};

export function ToolbarFixture() {
  const [held, setHeld] = useState(true);
  return (
    <div data-testid="tile" className="flex flex-col bg-canvas text-foreground">
      <NativeBrowserToolbar
        controller={CONTROLLER}
        pictureInPicture={{ disabled: false, convert: noop }}
        loading={false}
        canRelease={held}
        onRelease={() => setHeld(false)}
      />
    </div>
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
