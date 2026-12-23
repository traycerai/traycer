import type { BrowserViewportState } from "@traycer/protocol/host/browser/viewport";
import type { BrowserViewportController } from "@/components/browser-tile/use-browser-viewport";
import {
  PRIMARY_TILE_CHROME_CAPABILITIES,
  type TileController,
} from "@/components/epic-canvas/renderers/tile-controller";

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

/** A primary browser tab's viewport controls, doing nothing. */
export const VIEWPORT: BrowserViewportController = {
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
  controlsId: "viewport-controls-1",
  open: noop,
  close: noop,
  reset: () => Promise.resolve(),
  resize: () => Promise.resolve(),
  setRatioLocked: noop,
  claim: noop,
  setTrigger: noop,
};

/** The same tab's toolbar controls, doing nothing. */
export const TILE: TileController = {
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
  url: "https://example.com/",
  addressValue: "https://example.com/",
  setAddressInput: noop,
  focusAddress: noop,
  onAddressChange: noop,
  onAddressFocusChange: noop,
  onAddressRevert: null,
  onNavigate: noop,
};
