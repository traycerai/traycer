import { act } from "@testing-library/react";
import { SERVES_EVERY_INSTALLED_MAJOR } from "@traycer/protocol/framework/capability-manifest";
import type { SchemaVersion } from "@traycer/protocol/framework/index";
import { buildStreamManifest } from "@traycer/protocol/framework/stream-compat";
import { hostStreamRpcRegistry } from "@traycer/protocol/host/index";
import type { BrowserPeekNode } from "@/components/browser-tile/browser-peek-tile";
import type {
  MediaPeer,
  MediaPeerHandlers,
} from "@/lib/browser-view/tiles/webrtc-media-registry";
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

/**
 * Shared `beforeEach`-populated state behind the tile's hook mocks below.
 * Every suite owns its own instance via `vi.hoisted` (module state is
 * per-test-file), then wires it into the mock factories here.
 */
export interface PeekHookState {
  streamClient: FakeStreamClient | null;
  visible: boolean;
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

export function tabHostIdModule(): { useTabHostId: () => string } {
  return { useTabHostId: () => "host-test" };
}

export function hostDirectoryEntryModule(): {
  useHostDirectoryEntry: () => { hostId: string; label: string };
} {
  return {
    useHostDirectoryEntry: () => ({ hostId: "host-test", label: "Studio Mac" }),
  };
}

/**
 * `useHostDirectoryEntry` above answers no `kind`, so
 * `use-screencast-session.ts`'s `hostIsMac` derivation falls through to this
 * hook to look up the bound host's platform. Mocked to a deterministic empty
 * result (no registered hosts) rather than left to the real TanStack Query
 * hook, which needs `useHostBinding`/`useAuthStore` wiring this fixture does
 * not provide - `data: null` here is what an unmocked call would ALSO
 * resolve to once its disabled-while-signed-out query settles, but pinning
 * it explicitly keeps `hostIsMac` at its "platform unknown" `null` on the
 * very first render, deterministically, for every suite that mounts a peek
 * tile through this fixture.
 */
export function registeredHostsModule(): {
  useRegisteredHosts: () => { data: null };
} {
  return { useRegisteredHosts: () => ({ data: null }) };
}

export function hostStreamClientForModule(hookState: PeekHookState): {
  useHostStreamClientFor: () => FakeStreamClient | null;
} {
  return { useHostStreamClientFor: () => hookState.streamClient };
}

/**
 * Stub for `useRunnerOpenExternalLink`. The real hook is a react-query
 * mutation, and a peek tree that reaches it has no host wiring for that
 * mutation.
 */
export function runnerOpenExternalLinkModule(): {
  useRunnerOpenExternalLink: () => {
    isPending: boolean;
    mutate: (url: string) => void;
  };
} {
  return {
    useRunnerOpenExternalLink: () => ({
      isPending: false,
      mutate: (_url: string) => {},
    }),
  };
}

export function streamAuthRevalidatorModule(): {
  useStreamAuthRevalidator: () => null;
} {
  return { useStreamAuthRevalidator: () => null };
}

export function epicNestedFocusNavigationModule(): {
  useEpicNestedFocusNavigation: () => (
    epicId: string,
    tabId: string,
    prepare: () => unknown,
  ) => unknown;
} {
  return {
    useEpicNestedFocusNavigation:
      () =>
      (_epicId: string, _tabId: string, prepare: () => unknown): unknown =>
        prepare(),
  };
}

/** Releases every screencast-armed owner between tests. */
export function clearScreencastOwner(): void {
  const ownerIds = [...useScreencastArmedStore.getState().owners.keys()];
  for (const ownerId of ownerIds) {
    useScreencastArmedStore.getState().release(ownerId);
  }
}

/**
 * The `createBrowserMediaPeer` fake shared by every suite that drives the
 * video plane through the real `webrtc-media-registry`: jsdom has no
 * `RTCPeerConnection`, so only the peer connection is stood in, through the
 * registry's own `createPeer` seam. Gathering finishes before the answer
 * settles - the A12 batching mechanics are `webrtc-media-registry.test.ts`'s
 * to pin, not this fake's.
 */
export function createFakeMediaPeer(
  peers: Array<{ readonly handlers: MediaPeerHandlers; closed: boolean }>,
): (handlers: MediaPeerHandlers) => MediaPeer {
  return (handlers) => {
    const peer = { handlers, closed: false };
    peers.push(peer);
    return {
      answerOffer: (sdp) => {
        handlers.onIceGatheringComplete();
        return Promise.resolve(`answer-for:${sdp}`);
      },
      addRemoteCandidate: () => Promise.resolve(),
      getStats: () => Promise.resolve(new Map()),
      close: () => {
        peer.closed = true;
      },
    };
  };
}

/** Wraps {@link createFakeMediaPeer} as a `vi.mock` factory for the registry module. */
export function fakeMediaPeerModule(
  peers: Array<{ readonly handlers: MediaPeerHandlers; closed: boolean }>,
): (
  original: () => Promise<
    typeof import("@/lib/browser-view/tiles/webrtc-media-registry")
  >,
) => Promise<typeof import("@/lib/browser-view/tiles/webrtc-media-registry")> {
  return async (original) => {
    const actual = await original();
    return { ...actual, createBrowserMediaPeer: createFakeMediaPeer(peers) };
  };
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
  releaseTab: NonNullable<BrowserSessionsState["releaseTab"]>,
): BrowserSessionsState {
  return {
    ...peekSessions(node, null),
    supportsNativeBrowserShape: true,
    releaseTab,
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
