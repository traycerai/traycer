import { act } from "@testing-library/react";
import { SERVES_EVERY_INSTALLED_MAJOR } from "@traycer/protocol/framework/capability-manifest";
import type { SchemaVersion } from "@traycer/protocol/framework/index";
import { buildStreamManifest } from "@traycer/protocol/framework/stream-compat";
import { hostStreamRpcRegistry } from "@traycer/protocol/host/index";
import type { BrowserPeekNode } from "@/components/browser-tile/browser-peek-tile";
import type { BrowserSessionsState } from "@/components/epic-canvas/renderers/browser-sessions-context";
import { browserTabId } from "@/lib/browser-tab-identity";
import {
  sessionInfo,
  tabInfo,
} from "@/lib/browser-view/sessions/__tests__/browser-session-test-kit";
import { useScreencastArmedStore } from "@/stores/screencast-armed-store";
import {
  FakeStreamClient,
  FakeStreamSession,
} from "@traycer-clients/shared/host-transport/__testing__/fake-stream-client";

export { FakeStreamSession, FakeStreamClient };

const currentHostScreencast = buildStreamManifest(
  hostStreamRpcRegistry,
  SERVES_EVERY_INSTALLED_MAJOR,
)["browser.screencast"];

/**
 * The `browser.screencast` line a current host serves, from the manifest the
 * registry gives it, so it moves with every new line; v1.5.4 serves `@2.1`.
 */
export const CURRENT_SCREENCAST_LINE: SchemaVersion = {
  major: currentHostScreencast.major,
  minor: currentHostScreencast.minor,
};

/** A sent pointer frame as its type and the JPEG frame and video epoch it names. */
export function pointerAim(frame: Record<string, unknown>): readonly unknown[] {
  return [frame.type, frame.castSequence, frame.viewportEpoch];
}

/**
 * A stream client whose `browser.screencast` sessions negotiated `line`: the
 * host's line decides what a tile may send it, such as a press the page moved
 * under, which a host refuses from `@2.2` on.
 */
export class ScreencastLineStreamClient extends FakeStreamClient {
  private readonly line: SchemaVersion;

  constructor(autoOpen: boolean, line: SchemaVersion) {
    super(autoOpen);
    this.line = line;
  }

  override subscribe(method: string, params: unknown): FakeStreamSession {
    const session = super.subscribe(method, params);
    if (method === "browser.screencast") {
      session.negotiatedSchemaVersion = this.line;
    }
    return session;
  }

  override subscribeWithParamsProvider(
    method: string,
    paramsProvider: (onWireVersion: SchemaVersion | null) => unknown,
  ): FakeStreamSession {
    const session = super.subscribe(method, paramsProvider(this.line));
    session.negotiatedSchemaVersion = this.line;
    return session;
  }
}

/** The one `BrowserPeekNode` every non-WebRTC suite renders against. */
export const PEEK_NODE: BrowserPeekNode = {
  instanceId: "peek-instance-1",
  hostId: "host-test",
  sessionId: "headless-1",
  tabId: "headless-tab-1",
  initialUrl: "http://localhost:3000",
  runtimeRevision: 1,
};

/**
 * A fresh node per test for the WebRTC suites: the media registry is
 * module-scoped and its entries outlive a test by the release grace, so a
 * shared session id would carry a previous test's round into the next one.
 */
export function makeFreshPeekNode(
  sessionPrefix: string,
): () => BrowserPeekNode {
  let counter = 0;
  return () => {
    counter += 1;
    return {
      instanceId: "peek-instance-1",
      hostId: "host-test",
      sessionId: `${sessionPrefix}-${counter}`,
      tabId: "headless-tab-1",
      initialUrl: "http://localhost:3000",
      runtimeRevision: 1,
    };
  };
}

/** Latest stream session (React StrictMode remount may open more than one). */
export function liveStream(hookState: {
  readonly streamClient: FakeStreamClient | null;
}): FakeStreamSession {
  const stream = hookState.streamClient?.sessions.at(-1);
  if (stream === undefined) {
    throw new Error("expected browser.sessions stream");
  }
  return stream;
}

/** An accepted host `dialogOpened`. Alert, so the prompt field is absent. */
export function emitDialogOpened(
  stream: FakeStreamSession,
  generation: number,
): void {
  act(() => {
    stream.emit(
      {
        kind: "dialogOpened",
        hasBinaryPayload: false,
        generation,
        type: "alert",
        message: "Page dialog",
        defaultValue: "",
      },
      null,
    );
  });
}

/** Releases every screencast-armed owner between tests. */
export function clearScreencastOwner(): void {
  const ownerIds = [...useScreencastArmedStore.getState().owners.keys()];
  for (const ownerId of ownerIds) {
    useScreencastArmedStore.getState().release(ownerId);
  }
}

/** jsdom has no `MediaStream`; only its identity travels to `srcObject`. */
export function fakeMediaStream(id: string): MediaStream {
  const partial: Pick<MediaStream, "id"> = { id };
  return partial as MediaStream;
}

/** Sessions inventory whose peeked tab is bound to `boundWindowId` (`null` is headless). */
export function peekSessions(
  node: BrowserPeekNode,
  boundWindowId: string | null,
): BrowserSessionsState {
  return {
    viewports: {},
    setViewport: () => Promise.resolve(),
    reportViewport: () => undefined,
    hostId: node.hostId,
    lifecycle: "live",
    inventoryReady: true,
    canMaterializeElectron: false,
    remoteDesktopAcceptance: null,
    remoteDesktopPlacementPending: false,
    reopenTabHere: null,
    openTabOnWindow: () => Promise.reject(new Error("not used")),
    prepareOpenTabOnWindow: () => {
      throw new Error("not used");
    },
    connectionGeneration: 1,
    items: [
      sessionInfo({
        sessionId: node.sessionId,
        hostId: node.hostId,
        tabs: [tabInfo({ tabId: node.tabId, boundWindowId })],
      }),
    ],
    errorMessage: null,
    retry: () => undefined,
    openTab: () => Promise.reject(new Error("unused")),
    prepareOpenTab: () => {
      throw new Error("unused");
    },
    closeTab: () => Promise.resolve(),
    attachTab: () => Promise.resolve(),
    moveTab: () => Promise.resolve(),
  };
}

/** A held agent tab between bursts of agent activity. */
export function agentOpenedHeldHereSessions(
  node: BrowserPeekNode,
): BrowserSessionsState {
  return {
    ...peekSessions(node, null),
    supportsNativeBrowserShape: true,
    viewports: {
      [node.tabId]: {
        sessionId: node.sessionId,
        tabId: node.tabId,
        intent: { mode: "fit" },
        applied: null,
        revision: 1,
        source: "user",
        fitOwnerId: JSON.stringify([browserTabId(), node.instanceId]),
        touch: false,
      },
    },
  };
}
