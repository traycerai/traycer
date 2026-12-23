import type { BrowserViewNativeTabCapability } from "@traycer-clients/shared/platform/browser-view";
import type { BrowserViewEntry } from "../browser-view-entry";
import { NativeBrowserViewLifecycle } from "../native-browser-view-lifecycle";
import { FakeWebContents } from "../../debug/__tests__/browser-debug-session-test-support";

export function createNativeCaptureEntry(
  contents: FakeWebContents,
): BrowserViewEntry {
  const capability: BrowserViewNativeTabCapability = {
    hostId: "host",
    sessionId: "session",
    tabId: "tab",
    registrationId: "registration",
  };
  const lifecycle = new NativeBrowserViewLifecycle();
  lifecycle.completeProvisioning(capability, null);
  lifecycle.accept();
  return {
    surface: {
      windowId: "window",
      viewTabId: "view",
      paneId: "pane",
      tileInstanceId: "tile",
      pageSessionId: "page",
    },
    surfaceBindingId: "binding",
    guestKey: "guest",
    identity: {
      key: capability,
      ...capability,
      lifecycleWindowId: "window",
      ensuredOnConnectionId: null,
      lifecycle,
    },
    profile: "primary",
    partition: "persist:traycer-browser",
    webContents: contents,
    listeners: {},
    desiredVisible: true,
    requestedUrl: "https://example.test/",
    currentUrl: "https://example.test/",
    currentTitle: "Example",
    status: "ready",
    statusReason: null,
    navigationAttempt: 0,
    findState: {
      appRequestId: 0,
      query: "",
      matchCase: false,
      sessionsByElectronRequestId: new Map(),
    },
    certificateError: null,
    debugSession: null,
    seedLease: null,
    agentCdpLease: null,
    annotationSession: null,
    devToolsWindow: null,
    rendererResetPending: false,
    internalNavigation: false,
    succeededByReplacement: false,
    closePromise: null,
  };
}
