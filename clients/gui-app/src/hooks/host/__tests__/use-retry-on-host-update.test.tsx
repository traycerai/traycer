import { act, cleanup, render } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { use, type ReactNode } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { resetHostConnectionRegistryForTest } from "@traycer-clients/shared/host-client/host-connection-registry";
import { mockLocalHostEntry } from "@traycer-clients/shared/host-client/mock/mock-host-directory";
import type { DraftsListResponse } from "@traycer/protocol/host/drafts/schemas";
import {
  FakeStreamClient,
  type FakeStreamSession,
} from "@traycer-clients/shared/host-transport/__testing__/fake-stream-client";
import type { HostStreamClientBinding } from "@/hooks/host/use-host-stream-client-for";

const HOST_ID = mockLocalHostEntry.hostId;

// The stream client outlives the row, as `useHostStreamClientFor` keeps it
// across a version change: what retries a stream is the registry's row alone.
vi.mock("@/hooks/host/use-host-directory-entry", () => ({
  useHostDirectoryEntry: () => mockLocalHostEntry,
}));
vi.mock("@/hooks/host/use-host-client-for-host-id", () => ({
  useHostClientForHostId: () => hostClient,
  useHostDirectoryEntryForHostId: () => mockLocalHostEntry,
}));
vi.mock("@/hooks/host/use-host-supports-method", () => ({
  useHostMethodSupport: () => true,
}));
vi.mock("@/hooks/host/use-reactive-host-readiness", () => ({
  useReactiveHostReadiness: () => ({ isReady: true }),
}));
vi.mock("@/hooks/host/use-surface-host-stream-binding", () => ({
  useSurfaceHostStreamBinding: () => use(StreamRuntimeContext),
}));

// Only the draft mirror lists before it subscribes.
const hostClient = vi.hoisted(() => ({
  getRequestContextUserId: () => "mirror-test-account",
  onChange: () => () => undefined,
  requestAsVersion: vi.fn((): Promise<DraftsListResponse> =>
    Promise.resolve({ drafts: [], tombstones: [], snapshotSeq: 0 }),
  ),
}));

const stream = vi.hoisted((): { binding: HostStreamClientBinding | null } => ({
  binding: null,
}));
vi.mock("@/hooks/host/use-host-stream-client-for", () => ({
  useHostStreamClientFor: () => stream.binding?.client ?? null,
  useHostStreamClientBindingFor: () => stream.binding,
}));
vi.mock("@/lib/host/stream-auth-revalidator", () => ({
  useStreamAuthRevalidator: () => null,
}));
vi.mock("@/hooks/auth/use-registered-hosts-query", () => ({
  useRegisteredHosts: () => ({ data: null }),
}));
vi.mock("@/providers/use-runner-host", () => ({
  useRunnerHostOrNull: () => null,
}));

import { installHostRow } from "@/hooks/host/__tests__/installed-host-row";
import { useSimulatorStream } from "@/components/simulator-tile/use-simulator-stream";
import { useHostFileAsset } from "@/hooks/assets/use-file-asset";
import { useDraftMirrorForHost } from "@/hooks/drafts/use-draft-mirror-for-host";
import { useGitListChangedFilesSubscription } from "@/hooks/git/use-git-list-changed-files-subscription";
import { usePrListSubscriptionForClient } from "@/hooks/pr/use-pr-list-subscription";
import { useSandboxEgressEvents } from "@/hooks/sandboxes/use-sandbox-egress-events";
import { useSandboxSetupSubscription } from "@/hooks/sandbox-setup/use-sandbox-setup-subscription";
import { useWorkspaceFileListSubscription } from "@/hooks/workspace/use-workspace-file-list-subscription";
import { useSessionImportScan } from "@/components/session-import/use-session-import-scan";
import { StreamRuntimeContext } from "@/lib/host/stream-runtime-context";
import { usePipOwnedFrame } from "@/lib/browser-view/pip/pip-frame-capture";
import { HIDDEN_PIP_SNAPSHOT } from "@/lib/browser-view/pip/pip-store";
import { useScreencastSession } from "@/lib/browser-view/sessions/use-screencast-session";
import { GlobalResourcesStreamMount } from "@/providers/resources-stream-mount";
import { resourcesRegistry } from "@/stores/resources/resources-registry";
import { draftsCloudScopeId } from "@/lib/drafts/draft-mirror-coordinator";
import { remoteAwareOwnerIdentity } from "@/lib/host/transport-key";
import { useAuthStore } from "@/stores/auth/auth-store";

const SCOPE = { kind: "epic", epicId: "epic-1" } as const;
const ignore = (): void => undefined;

function BrowserTile(): ReactNode {
  useScreencastSession({
    captureArea: null,
    client: stream.binding?.client ?? null,
    scope: SCOPE,
    hostId: HOST_ID,
    sessionId: "session-1",
    tabId: "tab-1",
    viewerId: "viewer-1",
    visible: true,
    onRequestNewTab: null,
    onRequestCloseTab: null,
    captureDormantSnapshot: ignore,
    onStreamStarted: ignore,
    onStreamStopped: ignore,
  });
  return null;
}

const PIP_SNAPSHOT = {
  ...HIDDEN_PIP_SNAPSHOT,
  target: {
    hostId: HOST_ID,
    sessionId: "session-1",
    tabId: "tab-1",
    selectionId: "selection-1",
    origin: "agent",
  },
} as const;

function PictureInPicture(): ReactNode {
  usePipOwnedFrame("epic-1", PIP_SNAPSHOT);
  return null;
}

function SimulatorTile(): ReactNode {
  useSimulatorStream({
    client: stream.binding?.client ?? null,
    epicId: "epic-1",
    simulatorId: "simulator-1",
    platform: "ios",
    visible: true,
    hostId: HOST_ID,
  });
  return null;
}

function PullRequestList(): ReactNode {
  usePrListSubscriptionForClient({
    hostId: HOST_ID,
    epicId: "epic-1",
    mode: "background",
    enabled: true,
    client: stream.binding?.client ?? null,
  });
  return null;
}

function GitPanel(): ReactNode {
  useGitListChangedFilesSubscription({
    hostId: HOST_ID,
    runningDir: "/work",
    ignoreWhitespace: false,
    enabled: true,
  });
  return null;
}

function FileTree(): ReactNode {
  useWorkspaceFileListSubscription({
    epicId: "epic-1",
    hostId: HOST_ID,
    workspacePath: "/work",
    enabled: true,
    streamClient: undefined,
    expandedPathsOverride: null,
    onPrunedOverride: null,
  });
  return null;
}

function SandboxSetup(): ReactNode {
  useSandboxSetupSubscription(HOST_ID, "epic-1", true);
  return null;
}

function SandboxEgress(): ReactNode {
  useSandboxEgressEvents(HOST_ID);
  return null;
}

function SessionImport(): ReactNode {
  useSessionImportScan(true);
  return null;
}

function DraftMirror(): ReactNode {
  useDraftMirrorForHost(HOST_ID);
  return null;
}

const ASSET_REQUEST = {
  method: "workspace",
  workspacePath: "/work",
  filePath: "shot.png",
} as const;

function FilePreview(): ReactNode {
  useHostFileAsset({
    hostId: HOST_ID,
    request: ASSET_REQUEST,
    focused: true,
    refreshKey: 0,
  });
  return null;
}

function ResourceMonitor(): ReactNode {
  return <GlobalResourcesStreamMount interactive={false} />;
}

interface MountedReader {
  readonly sessions: readonly FakeStreamSession[];
  /** The host closes the stream as one its version does not serve. */
  readonly refuse: () => void;
  readonly refuseAndReport: (version: string) => void;
  readonly hostReports: (version: string | null) => void;
  readonly setReaders: (keys: readonly number[]) => void;
}

/** `readers` surfaces on one stream: a retry must open one, not one each. */
async function mount(
  Reader: () => ReactNode,
  readers: number,
  authUserId: string | undefined,
): Promise<MountedReader> {
  const client = new FakeStreamClient(false);
  client.methodSupport = "supported";
  if (Reader === DraftMirror) {
    const requestUserId = hostClient.getRequestContextUserId();
    const userId = authUserId ?? requestUserId;
    useAuthStore.setState({
      status: "signed-in",
      contextMetadata: { userId, username: userId },
    });
  }
  stream.binding = {
    client,
    transportKey:
      Reader === DraftMirror
        ? remoteAwareOwnerIdentity(
            mockLocalHostEntry,
            hostClient.getRequestContextUserId(),
          )
        : "transport-1",
    pin: ignore,
    unpin: ignore,
  };
  const host = installHostRow({ ...mockLocalHostEntry, version: "1.0.0" });
  const queryClient = new QueryClient();
  const tree = (keys: readonly number[]) => (
    <QueryClientProvider client={queryClient}>
      <StreamRuntimeContext
        value={{ wsStreamClient: client, hostId: HOST_ID, retain: null }}
      >
        {keys.map((key) => (
          <Reader key={key} />
        ))}
      </StreamRuntimeContext>
    </QueryClientProvider>
  );
  const view = render(
    tree(Array.from({ length: readers }, (_, index) => index)),
  );
  if (Reader !== DraftMirror || authUserId === undefined) {
    await vi.waitFor(() => expect(client.sessions).not.toHaveLength(0));
  }
  const refuse = (): void =>
    client.sessions[0].emitIncompatible(
      client.subscribes[0].method,
      "the host is too old",
    );
  const report = (version: string | null): void =>
    host.report(version === null ? null : { ...mockLocalHostEntry, version });
  return {
    sessions: client.sessions,
    refuse: () => act(refuse),
    refuseAndReport: (version) =>
      act(() => {
        refuse();
        report(version);
      }),
    hostReports: (version) => act(() => report(version)),
    setReaders: (keys) => view.rerender(tree(keys)),
  };
}

describe("useRetryOnHostUpdate, through the streams that keep their client across a host update", () => {
  afterEach(() => {
    cleanup();
    useAuthStore.setState(useAuthStore.getInitialState());
    resetHostConnectionRegistryForTest();
    stream.binding = null;
    hostClient.requestAsVersion.mockReset();
  });

  const READERS = [
    { name: "a browser tile", Reader: BrowserTile, readers: 1 },
    { name: "picture in picture", Reader: PictureInPicture, readers: 1 },
    { name: "a simulator tile", Reader: SimulatorTile, readers: 1 },
    { name: "a file preview", Reader: FilePreview, readers: 1 },
    { name: "a pull request list", Reader: PullRequestList, readers: 2 },
    { name: "the Git panel", Reader: GitPanel, readers: 2 },
    { name: "a file tree", Reader: FileTree, readers: 2 },
    { name: "a sandbox's setup", Reader: SandboxSetup, readers: 2 },
    { name: "a sandbox's network events", Reader: SandboxEgress, readers: 1 },
    { name: "a session import scan", Reader: SessionImport, readers: 1 },
    { name: "a draft mirror", Reader: DraftMirror, readers: 2 },
    { name: "the resource monitor", Reader: ResourceMonitor, readers: 1 },
  ] as const;

  it.each(READERS)(
    "opens the stream again for $name once the host that refused it reports another version",
    async ({ Reader, readers }) => {
      const reader = await mount(Reader, readers, undefined);
      expect(reader.sessions).toHaveLength(1);
      const listings = hostClient.requestAsVersion.mock.calls.length;
      reader.refuse();
      reader.hostReports("1.0.0");
      // Gone and back as it was: the same host.
      reader.hostReports(null);
      reader.hostReports("1.0.0");
      expect(reader.sessions).toHaveLength(1);
      expect(hostClient.requestAsVersion.mock.calls.length).toBe(listings);

      reader.hostReports("2.0.0");

      await vi.waitFor(() => expect(reader.sessions).toHaveLength(2));
      expect(reader.sessions[1].closed).toBe(false);
    },
  );

  it("retries a draft mirror when its close and the host version commit together", async () => {
    const reader = await mount(DraftMirror, 2, undefined);
    act(() => reader.sessions[0].emitStatus("open"));

    reader.refuseAndReport("2.0.0");

    await vi.waitFor(() => expect(reader.sessions).toHaveLength(2));
    expect(reader.sessions[1].closed).toBe(false);
  });

  it("does not open a draft mirror for a different signed-in account", async () => {
    const reader = await mount(DraftMirror, 1, "other-synthetic-owner");

    expect(reader.sessions).toEqual([]);
    expect(hostClient.requestAsVersion).not.toHaveBeenCalled();
  });

  it.each(["application completion", "terminal close"])(
    "retries picture in picture after a version change followed by %s",
    async (stop) => {
      const reader = await mount(PictureInPicture, 1, undefined);
      const session = reader.sessions[0];
      act(() => session.emitStatus("open"));
      reader.hostReports("2.0.0");
      act(() => session.emitStatus("reconnecting"));
      expect(reader.sessions).toEqual([session]);

      if (stop === "application completion") {
        act(() =>
          session.emit({ kind: "complete", hasBinaryPayload: false }, null),
        );
      } else {
        reader.refuse();
      }

      expect(reader.sessions).toHaveLength(2);
      expect(reader.sessions[1].closed).toBe(false);
    },
  );

  it("retries a draft mirror shared by two readers when it stops after a version change", async () => {
    const reader = await mount(DraftMirror, 2, undefined);
    const session = reader.sessions[0];
    act(() => session.emitStatus("open"));
    reader.hostReports("2.0.0");
    expect(reader.sessions).toEqual([session]);

    await act(() => Promise.resolve().then(reader.refuse));

    expect(reader.sessions).toHaveLength(2);
    expect(reader.sessions[1].closed).toBe(false);
  });

  it.each([0, 1])(
    "replaces the shared draft mirror after a late join and keeps it when reader %i leaves",
    async (leavingReader) => {
      const reader = await mount(DraftMirror, 1, undefined);
      const original = reader.sessions[0];
      act(() => original.emitStatus("open"));
      reader.hostReports("2.0.0");
      reader.setReaders([0, 1]);
      expect(reader.sessions).toEqual([original]);

      await act(() => Promise.resolve().then(reader.refuse));

      expect(reader.sessions).toHaveLength(2);
      expect(original.closed).toBe(true);
      const replacement = reader.sessions[1];
      expect(replacement.closed).toBe(false);

      reader.hostReports("3.0.0");
      reader.setReaders([1 - leavingReader]);
      expect(reader.sessions).toEqual([original, replacement]);
      expect(replacement.closed).toBe(false);

      reader.setReaders([]);
      expect(replacement.closed).toBe(true);
    },
  );

  it("keeps the replacement mirror's scope when a retired mirror finishes listing", async () => {
    hostClient.requestAsVersion.mockResolvedValueOnce({
      drafts: [],
      tombstones: [],
      snapshotSeq: 0,
      scopeId: "initial-scope",
    });
    const reader = await mount(DraftMirror, 1, undefined);
    const original = reader.sessions[0];
    act(() => original.emitStatus("open"));
    const oldListing = Promise.withResolvers<DraftsListResponse>();
    hostClient.requestAsVersion.mockReturnValueOnce(oldListing.promise);
    act(() => {
      original.emitStatus("reconnecting");
      original.emitStatus("open");
    });
    expect(hostClient.requestAsVersion).toHaveBeenCalledTimes(2);

    reader.hostReports("2.0.0");
    hostClient.requestAsVersion.mockResolvedValueOnce({
      drafts: [],
      tombstones: [],
      snapshotSeq: 0,
      scopeId: "replacement-scope",
    });
    await act(() => Promise.resolve().then(reader.refuse));
    expect(reader.sessions).toHaveLength(2);
    expect(draftsCloudScopeId(HOST_ID)).toBe("replacement-scope");

    await act(() => {
      oldListing.resolve({
        drafts: [],
        tombstones: [],
        snapshotSeq: 0,
        scopeId: "retired-scope",
      });
      return oldListing.promise;
    });

    expect(draftsCloudScopeId(HOST_ID)).toBe("replacement-scope");
  });

  it.each(READERS)(
    "leaves a live stream of $name alone when the host reports another version",
    async ({ Reader, readers }) => {
      const reader = await mount(Reader, readers, undefined);
      act(() => reader.sessions[0].emitStatus("open"));
      const listings = hostClient.requestAsVersion.mock.calls.length;

      reader.hostReports("2.0.0");
      act(() => reader.sessions[0].emitStatus("reconnecting"));
      reader.hostReports("3.0.0");

      expect(reader.sessions).toHaveLength(1);
      expect(hostClient.requestAsVersion.mock.calls.length).toBe(listings);
      expect(reader.sessions[0].closed).toBe(false);
    },
  );

  it("keeps the resource monitor's open stream when it negotiated an epic-only version", async () => {
    const reader = await mount(ResourceMonitor, 1, undefined);
    const session = reader.sessions[0];
    session.negotiatedSchemaVersion = { major: 1, minor: 0 };
    act(() => session.emitStatus("open"));
    expect(resourcesRegistry.getGlobalScopeSupport(HOST_ID)).toBe(
      "unsupported",
    );

    reader.hostReports("2.0.0");

    expect(reader.sessions).toEqual([session]);
    expect(session.closed).toBe(false);
  });
});
