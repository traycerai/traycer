import { vi } from "vitest";
import type { BrowserViewportState } from "@traycer/protocol/host/browser/viewport";
import type { BrowserViewportController } from "@/components/browser-tile/use-browser-viewport";

export function viewportState(
  width: number,
  height: number,
  mode: "fixed" | "fit",
): BrowserViewportState {
  return {
    sessionId: "session-1",
    tabId: "tab-1",
    intent: mode === "fixed" ? { mode, width, height } : { mode },
    applied: mode === "fixed" ? { width, height, dpr: 1 } : null,
    revision: 1,
    source: "user",
    fitOwnerId: null,
    touch: false,
  };
}

export function makeController(
  overrides: Partial<BrowserViewportController>,
): BrowserViewportController {
  const state = overrides.state ?? viewportState(390, 844, "fixed");
  return {
    state,
    size: overrides.size === undefined ? state.applied : overrides.size,
    expanded: true,
    pending: false,
    resetsToFit: state.intent.mode === "fixed",
    disabled: false,
    error: null,
    dismissError: vi.fn(),
    previewScale: 1,
    previewScaleSetting: null,
    setPreviewScale: vi.fn(),
    previewOrigin: null,
    ratioLocked: false,
    ratio: null,
    resizeScale: 1,
    setRatio: vi.fn(),
    fitOwnedHere: true,
    controlsId: "viewport-controls-1",
    open: vi.fn(),
    close: vi.fn(),
    reset: vi.fn<BrowserViewportController["reset"]>(() => Promise.resolve()),
    resize: vi.fn<BrowserViewportController["resize"]>(() => Promise.resolve()),
    setRatioLocked: vi.fn(),
    claim: vi.fn(),
    setTrigger: vi.fn(),
    ...overrides,
  };
}
