import type {
  BrowserSessionsStreamEvent,
  BrowserSessionsStreamKey,
  BrowserSessionsStreamSend,
  BrowserViewNativeTabCapability,
  BrowserViewNativeTabStatusChange,
} from "@traycer-clients/shared/platform/browser-view";
import type { BrowserSessionInfo } from "@traycer/protocol/host/browser/contracts";
import { FakeBrowserViewBridge } from "@/lib/browser-view/__tests__/fake-browser-view-bridge";
import {
  sessionInfo,
  tabInfo,
} from "@/lib/browser-view/sessions/__tests__/browser-session-test-kit";

export const BRIDGE_SESSION_ID = "docs-session";
export const BRIDGE_TAB_ID = "docs-tab";
export const BRIDGE_TAB_URL = "https://docs.example.test/rollout";
const REGISTRATION_ID = "docs-registration";

/**
 * A desktop whose browser holds one loaded tab, live in this window, and opens
 * no other. The page is the app's own `<webview>`: a real one in Electron, an
 * empty element anywhere else.
 */
export class OneTabBrowserBridge extends FakeBrowserViewBridge {
  private readonly tab: BrowserViewNativeTabCapability;
  private readonly profile: BrowserSessionInfo["profile"];

  constructor(hostId: string, profile: BrowserSessionInfo["profile"]) {
    super({});
    this.profile = profile;
    this.tab = {
      hostId,
      sessionId: BRIDGE_SESSION_ID,
      tabId: BRIDGE_TAB_ID,
      registrationId: REGISTRATION_ID,
    };
  }

  override openSessionsStream(key: BrowserSessionsStreamKey): Promise<void> {
    const events: readonly BrowserSessionsStreamEvent[] = [
      {
        kind: "status",
        continuity: null,
        lifecycle: "live",
        errorMessage: null,
        remoteDesktopPlacementPending: false,
        supportsReopenTabHere: false,
      },
      {
        kind: "frame",
        frame: {
          kind: "snapshot",
          hasBinaryPayload: false,
          sessions: [
            sessionInfo({
              sessionId: BRIDGE_SESSION_ID,
              hostId: key.hostId,
              scope: key.scope,
              profile: this.profile,
              runtime: { kind: "electron", revision: 1 },
              tabs: [
                tabInfo({
                  tabId: BRIDGE_TAB_ID,
                  url: BRIDGE_TAB_URL,
                  title: "Rollout guide",
                }),
              ],
            }),
          ],
        },
      },
      { kind: "tabBound", capability: this.tab },
    ];
    queueMicrotask(() => {
      this.emitGuestMountRequested({
        registrationId: REGISTRATION_ID,
        partition: "docs",
      });
      for (const event of events) this.emitSessionsStreamEvent({ key, event });
    });
    return super.openSessionsStream(key);
  }

  override sendSessionsFrame(input: BrowserSessionsStreamSend): Promise<void> {
    const { key, frame } = input;
    if (frame.kind === "openTab") {
      const { requestId } = frame;
      queueMicrotask(() => {
        this.emitSessionsStreamEvent({
          key,
          event: {
            kind: "frame",
            frame: {
              kind: "openTabResult",
              hasBinaryPayload: false,
              requestId,
              result: { ok: false, reason: "This page can't be opened." },
            },
          },
        });
      });
    }
    return super.sendSessionsFrame(input);
  }

  override onNativeTabStatusChange(
    handler: (change: BrowserViewNativeTabStatusChange) => void,
  ): { dispose: () => void } {
    let listening = true;
    queueMicrotask(() => {
      if (!listening) return;
      handler({
        ...this.tab,
        url: BRIDGE_TAB_URL,
        title: "Rollout guide",
        status: "ready",
        reason: null,
        canGoBack: false,
        canGoForward: false,
        zoomPercent: 100,
        navigationAttempt: 1,
        viewed: true,
        userActivated: false,
      });
    });
    return {
      dispose: () => {
        listening = false;
      },
    };
  }
}
