import { useLayoutEffect, useState } from "react";
import type { SchemaVersion } from "@traycer/protocol/framework/index";
import { createRendererContextFixture } from "@traycer-clients/shared/test-fixtures/request-context";
import { BrowserPeekTile } from "@/components/browser-tile/browser-peek-tile";
import {
  CURRENT_SCREENCAST_LINE,
  type FakeStreamSession,
  peekSessions,
  ScreencastLineStreamClient,
} from "@/components/browser-tile/__tests__/browser-peek-tile-stream-fixture";
import { useBrowserViewerId } from "@/components/browser-tile/use-browser-viewer-id";
import { TabHostContext } from "@/components/epic-canvas/hooks/use-tab-host-id";
import {
  BrowserSessionsContext,
  type BrowserSessionsState,
} from "@/components/epic-canvas/renderers/browser-sessions-context";
import {
  sessionInfo,
  tabInfo,
} from "@/lib/browser-view/sessions/__tests__/browser-session-test-kit";
import { useHostBinding } from "@/lib/host";
import { acquireHostStreamClient } from "@/lib/host/host-stream-client-cache";
import { FixtureProviders } from "./chat-tree-fixture-providers";
import {
  createFixtureMessengerFactory,
  createFixtureRunnerHost,
  mountFixturePage,
} from "./chat-tree-fixture-session";
import "@/lib/theme-applier";
import "@/index.css";
import { createPageQueryClient } from "./page-query-client";

const tab = tabInfo({ url: "https://example.com/" });
const session = sessionInfo({ openedBy: "user", tabs: [tab] });
const node = {
  instanceId: "peek",
  hostId: session.hostId,
  sessionId: session.sessionId,
  tabId: tab.tabId,
  initialUrl: tab.url,
  runtimeRevision: session.runtime.revision,
};
const size = { width: 800, height: 600 };
const websocketUrl = "ws://127.0.0.1:9/rpc";
const runnerHost = createFixtureRunnerHost();
runnerHost.setLocalHost({
  hostId: node.hostId,
  websocketUrl,
  version: "2.0.0",
  pid: 1,
  systemHostName: "fixture",
  displayName: "fixture",
  availability: "available",
});
const queryClient = createPageQueryClient();
const messengerFactory = createFixtureMessengerFactory({
  requestIdPrefix: "peek",
  extra: {},
});

// A decoded frame lets the real tile hold its picture through a connection loss.
class PictureStream extends ScreencastLineStreamClient {
  override subscribeWithParamsProvider(
    method: string,
    provider: (version: SchemaVersion | null) => unknown,
  ): FakeStreamSession {
    const stream = super.subscribeWithParamsProvider(method, provider);
    if (method === "browser.screencast") {
      const canvas = document.createElement("canvas");
      canvas.width = size.width;
      canvas.height = size.height;
      const jpeg = canvas.toDataURL("image/jpeg").split(",")[1];
      if (!jpeg) throw new Error("Missing fixture frame");
      const bytes = Uint8Array.from(atob(jpeg), (c) => c.charCodeAt(0));
      queueMicrotask(() => {
        stream.emit(
          {
            kind: "started",
            hasBinaryPayload: false,
            frameWidth: size.width,
            frameHeight: size.height,
            deviceScaleFactor: 1,
          },
          null,
        );
        stream.emit(
          {
            kind: "frame",
            hasBinaryPayload: true,
            sequence: 1,
            metadata: {
              offsetTop: 0,
              pageScaleFactor: 1,
              deviceWidth: size.width,
              deviceHeight: size.height,
              scrollOffsetX: 0,
              scrollOffsetY: 0,
              timestamp: 1,
            },
          },
          bytes,
        );
      });
    }
    return stream;
  }
}

export function Pane() {
  const binding = useHostBinding();
  const viewer = useBrowserViewerId(node.instanceId);
  const [offer, setOffer] = useState(false);
  const [lost, setLost] = useState(false);
  useLayoutEffect(() => {
    const context = createRendererContextFixture({});
    const lease = acquireHostStreamClient(
      {
        kind: "local",
        hostId: node.hostId,
        userId: context.identity.userId,
        websocketUrl,
        publicKey: "",
        pqPublicKey: null,
        registrationRevision: null,
        grant: null,
        authnBaseUrl: runnerHost.authnBaseUrl,
        authRecovery: "revalidate",
      },
      () => new PictureStream(true, CURRENT_SCREENCAST_LINE),
    );
    binding?.hostClient.setRequestContext(context);
    return () => lease?.release();
  }, [binding]);
  const sessions: BrowserSessionsState = {
    ...peekSessions(node, null),
    items: [session],
    supportsNativeBrowserShape: true,
    canMaterializeElectron: true,
    remoteDesktopAcceptance: {
      desktopWindowId: "window-1",
      accepted: true,
      refusalReason: null,
    },
    reopenTabHere: offer
      ? () => Promise.resolve({ ok: false, reason: "no_runtime" })
      : null,
    viewports: {
      [tab.tabId]: {
        sessionId: session.sessionId,
        tabId: tab.tabId,
        intent: { mode: "fixed", ...size },
        applied: { ...size, dpr: 1 },
        revision: 1,
        source: "user",
        fitOwnerId: viewer,
        touch: false,
      },
    },
  };
  return (
    <div className="flex h-full flex-col">
      <div>
        <button type="button" onClick={() => setOffer(!offer)}>
          {offer ? "Clear offer" : "Show offer"}
        </button>
        <button type="button" onClick={() => setLost(!lost)}>
          {lost ? "Reconnect" : "Disconnect"}
        </button>
      </div>
      <div className="min-h-0 flex-1">
        <BrowserSessionsContext value={sessions}>
          <BrowserPeekTile
            scope={session.scope}
            node={node}
            visible
            hostUnreachable={lost}
            onConvertToPip={null}
            onRequestNewTab={null}
            onRequestCloseTab={null}
            completeMeans="ended"
          />
        </BrowserSessionsContext>
      </div>
    </div>
  );
}

mountFixturePage(() => (
  <FixtureProviders
    queryClient={queryClient}
    runnerHost={runnerHost}
    messengerFactory={messengerFactory}
  >
    <TabHostContext value={node.hostId}>
      <Pane />
    </TabHostContext>
  </FixtureProviders>
));
