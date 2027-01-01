import type { SchemaVersion } from "@traycer/protocol/framework/versioned-stream-rpc";
import { AUTHENTICATED_USER_FIXTURE_ID } from "@traycer-clients/shared/test-fixtures/authenticated-user";
import type { ReactNode } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, render, waitFor } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import type { IStreamSession } from "@traycer-clients/shared/host-transport/i-stream-session";
import {
  hostStreamRpcRegistry,
  type HostStreamRpcRegistry,
} from "@traycer/protocol/host/registry";
import {
  WsStreamClient,
  type ParamsOf,
} from "@traycer-clients/shared/host-transport/ws-stream-client";
import { StreamRuntimeContext } from "@/lib/host/stream-runtime-context";
import { TabHostProvider } from "@/components/epic-canvas/tab-host-provider";
import { makeGitBundleDiffTile } from "@/lib/git/git-diff-tile";
import { DEFAULT_DIFF_VIEWER_PREFERENCES } from "@/lib/diff/diff-viewer-preferences";
import { useSettingsStore } from "@/stores/settings/settings-store";
import { __resetSubscriptionsForTesting } from "@/hooks/git/use-git-list-changed-files-subscription";

// The no-menu open surfaces read the install probe; none of this suite's claims
// depend on it, so it stays "still in flight".
vi.mock("@/hooks/editor/use-editor-availability-query", () => ({
  useEditorAvailability: () => ({ data: undefined }),
}));

vi.mock("@/hooks/editor/use-no-editor-installed-notice", () => ({
  useNoEditorInstalledNotice: () => vi.fn(),
}));

// Follow the ambient stream binding here. The tile provides the binding
// for its host so subscriptions cannot drift to another host.
// These tiles resolve the user's default open target, which asks whether the
// tile's host is the LOCAL one before it may offer Finder. That read wants the
// host runtime, which this suite does not mount; `null` is the honest answer
// here and simply leaves Finder unoffered.
vi.mock("@/hooks/host/use-host-directory-entry", () => ({
  useHostDirectoryEntry: () => null,
}));

vi.mock("@/hooks/host/use-surface-host-stream-binding", async () => {
  const { use } = await import("react");
  const { StreamRuntimeContext } =
    await import("@/lib/host/stream-runtime-context");
  return { useSurfaceHostStreamBinding: () => use(StreamRuntimeContext) };
});

vi.mock("@/hooks/host/use-addressable-host-id", () => ({
  useAddressableHostId: () => "host-A",
}));

vi.mock("@/hooks/agent/use-host-reachability", () => ({
  useHostReachability: () => ({
    status: "reachable",
    hostLabel: "Host A",
  }),
  resolvedHostLabel: (r: { status: string; hostLabel: string | null }) =>
    r.status === "checking" ? null : r.hostLabel,
}));

vi.mock("react-virtuoso", () => ({
  Virtuoso: () => <div data-testid="virtuoso" />,
}));

// The host runtime is absent in this suite.
vi.mock("@/hooks/host/use-tab-host-client", () => ({
  useTabHostClient: () => null,
}));

// editor.openPaths resolves paths on the tab's host.
vi.mock("@/hooks/editor/use-editor-open-mutation", () => ({
  useEditorOpenForClient: () => ({
    mutate: vi.fn(),
    isPending: false,
  }),
}));

vi.mock("@/hooks/git/use-git-refresh-worktree-status", () => ({
  useGitRefreshWorktreeStatus: () => ({
    mutateAsync: vi.fn(() => Promise.resolve()),
  }),
}));

import { GitDiffTile } from "../git-diff-tile";
import { NO_TRANSPORT_EVIDENCE } from "@traycer-clients/shared/host-selection/transport-evidence";
import { TEST_CLIENT_IDENTITY } from "@traycer-clients/shared/test-fixtures/client-identity";

/**
 * A stream session that just tracks whether it has been closed. Unlike the
 * shared-session fixture used by the subscription hook's own tests, this
 * mock hands back a brand-new session on every `subscribe()` call (matching
 * production `WsStreamClient` behavior) so re-activation after teardown is
 * observably a fresh, open session rather than a stale closed one.
 */
class MockStreamSession implements IStreamSession {
  closed = false;
  onServerFrame(): void {
    // No frames are emitted in this test; gating is observed purely through
    // subscribe/close call counts.
  }
  onStatusChange(): void {
    // Not exercised here.
  }
  sendClientFrame(): void {
    // Not exercised here.
  }
  /** Never negotiates: this fake exercises no version-dependent path. */
  getNegotiatedSchemaVersion(): SchemaVersion | null {
    return null;
  }

  hasSentOpenRequest(): boolean {
    return false;
  }
  requestReconnect(): void {
    // Not exercised here.
  }
  close(): void {
    this.closed = true;
  }
}

class MockWsStreamClient extends WsStreamClient<HostStreamRpcRegistry> {
  readonly sessions: MockStreamSession[] = [];

  constructor() {
    super({
      clientIdentity: TEST_CLIENT_IDENTITY,
      registry: hostStreamRpcRegistry,
      // This endpoint resolves no host, so there is none to name.
      hostId: null,
      endpoint: () => null,
      bearer: () => null,
      userId: AUTHENTICATED_USER_FIXTURE_ID,
      auth: null,
      clock: null,
      hostCredentialMint: null,
      onHostCredentialState: null,
      evidence: NO_TRANSPORT_EVIDENCE,
      webSocketFactory: {
        create: () => {
          throw new Error("MockWsStreamClient should not open a websocket");
        },
      },
      dialTimeoutMs: 1_000,
      openAckTimeoutMs: 1_000,
      pingIntervalMs: 25_000,
      pongTimeoutMs: 50_000,
      initialBackoffMs: 10,
      maxBackoffMs: 1_000,
    });
  }

  override subscribe<Method extends keyof HostStreamRpcRegistry & string>(
    _method: Method,
    _params: ParamsOf<HostStreamRpcRegistry, Method>,
  ): IStreamSession {
    const session = new MockStreamSession();
    this.sessions.push(session);
    return session;
  }
}

const NODE = makeGitBundleDiffTile({
  hostId: "host-A",
  runningDir: "/work/repo",
  bundleGroup: "changes",
  repositoryContext: null,
});

describe("<GitDiffTile /> subscription active-gating", () => {
  let queryClient: QueryClient;
  let client: MockWsStreamClient;

  beforeEach(() => {
    __resetSubscriptionsForTesting();
    queryClient = new QueryClient({
      defaultOptions: {
        queries: { retry: false },
      },
    });
    client = new MockWsStreamClient();
    useSettingsStore.setState({
      diffViewerPreferences: DEFAULT_DIFF_VIEWER_PREFERENCES,
    });
  });

  afterEach(() => {
    cleanup();
    __resetSubscriptionsForTesting();
    vi.restoreAllMocks();
  });

  it("opens the git status stream on activation and releases it on deactivation", async () => {
    const rendered = render(tileElement(queryClient, client, false));
    expect(client.sessions).toHaveLength(0);

    rendered.rerender(tileElement(queryClient, client, true));

    await waitFor(() => {
      expect(client.sessions).toHaveLength(1);
    });
    const firstSession = client.sessions[0];
    expect(firstSession.closed).toBe(false);

    rendered.rerender(tileElement(queryClient, client, false));

    await waitFor(() => {
      expect(firstSession.closed).toBe(true);
    });
    expect(client.sessions).toHaveLength(1);

    rendered.rerender(tileElement(queryClient, client, true));

    await waitFor(() => {
      expect(client.sessions).toHaveLength(2);
    });
    const secondSession = client.sessions[1];
    expect(secondSession.closed).toBe(false);
  });
});

function tileElement(
  queryClient: QueryClient,
  wsStreamClient: MockWsStreamClient,
  isActive: boolean,
): ReactNode {
  return (
    <QueryClientProvider client={queryClient}>
      <StreamRuntimeContext.Provider
        value={{ wsStreamClient, hostId: null, retain: null }}
      >
        <TabHostProvider hostId="host-A">
          <GitDiffTile
            node={NODE}
            viewTabId="view-1"
            tileId={NODE.id}
            isActive={isActive}
          />
        </TabHostProvider>
      </StreamRuntimeContext.Provider>
    </QueryClientProvider>
  );
}
