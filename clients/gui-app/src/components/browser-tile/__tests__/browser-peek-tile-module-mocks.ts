import type {
  MediaPeer,
  MediaPeerHandlers,
} from "@/lib/browser-view/tiles/webrtc-media-registry";
import type { FakeStreamClient } from "@traycer-clients/shared/host-transport/__testing__/fake-stream-client";

/*
 * The peek tile suites' `vi.mock` factories. They import types only, and a
 * suite imports this file before any app module: a factory runs while the
 * first module that reaches the mocked one loads, and must be there by then.
 */

/**
 * Shared `beforeEach`-populated state behind the tile's hook mocks below.
 * Every suite owns its own instance via `vi.hoisted` (module state is
 * per-test-file), then wires it into the mock factories here.
 */
export interface PeekHookState {
  streamClient: FakeStreamClient | null;
  visible: boolean;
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
