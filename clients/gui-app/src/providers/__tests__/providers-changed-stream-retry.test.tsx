import { act, cleanup, render } from "@testing-library/react";
import { useContext } from "react";
import { QueryClientProvider, QueryObserver } from "@tanstack/react-query";
import { expect, it, vi } from "vitest";
import { buildStreamManifest } from "@traycer/protocol/framework/stream-compat";
import { SERVES_EVERY_INSTALLED_MAJOR } from "@traycer/protocol/framework/capability-manifest";
import { hostStreamRpcRegistry } from "@traycer/protocol/host/registry";
import {
  hostConnectionRefCountForTest,
  resetHostConnectionRegistryForTest,
} from "@traycer-clients/shared/host-client/host-connection-registry";
import { mockLocalHostEntry } from "@traycer-clients/shared/host-client/mock/mock-host-directory";
import {
  completeHandshake,
  makeStubSocketFactory,
  makeStubSocketStreamClient,
  subscribeFrame,
} from "@traycer-clients/shared/host-transport/__testing__/stub-stream-socket";
import { StreamRuntimeContext } from "@/lib/host/stream-runtime-context";
import { createAppQueryClient } from "@/lib/query-client";
import { hostQueryKeys } from "@/lib/query-keys";
vi.mock("@/hooks/host/use-surface-host-stream-binding", () => ({
  useSurfaceHostStreamBinding: () => useContext(StreamRuntimeContext),
}));
import {
  ProvidersChangedDefaultHostMount,
  ProvidersChangedStreamMount,
} from "@/providers/providers-changed-stream-mount";

it("keeps one subscription after a cold compatible handshake and catches up once", async () => {
  vi.useFakeTimers();
  const { factory, sockets } = makeStubSocketFactory();
  const client = makeStubSocketStreamClient(factory);
  const { hostId } = mockLocalHostEntry;
  const queryClient = createAppQueryClient();
  const readProviders = vi.fn(() => ({ providers: [], native: null }));
  const queryKey = hostQueryKeys.methodScope(hostId, "providers.list");
  const observer = new QueryObserver(queryClient, {
    queryKey,
    queryFn: readProviders,
  });
  const unsubscribe = observer.subscribe(() => undefined);
  // Settled before the stream opens: a catch-up would otherwise join this
  // first read and no count could tell one catch-up from none.
  await queryClient.getQueryCache().find({ queryKey, exact: true })?.promise;

  try {
    render(
      <QueryClientProvider client={queryClient}>
        <StreamRuntimeContext
          value={{ wsStreamClient: client, hostId, retain: null }}
        >
          <ProvidersChangedDefaultHostMount />
          <ProvidersChangedStreamMount />
        </StreamRuntimeContext>
      </QueryClientProvider>,
    );
    await vi.waitFor(() => expect(sockets).toHaveLength(1));
    completeHandshake(sockets[0]);
    await vi.waitFor(() => expect(readProviders).toHaveBeenCalledTimes(2));
    expect(subscribeFrame(sockets[0])).toMatchObject({
      kind: "subscribe",
      method: "providers.changed",
    });
    await vi.advanceTimersByTimeAsync(5_000);
    expect(readProviders).toHaveBeenCalledTimes(2);
    expect(sockets).toHaveLength(1);
  } finally {
    unsubscribe();
    cleanup();
    client.close("test-done");
    resetHostConnectionRegistryForTest();
    vi.useRealTimers();
  }
});

it("retries a refused providers stream on a host version change while its sibling stays open", async () => {
  vi.useFakeTimers();
  const { factory, sockets } = makeStubSocketFactory();
  const client = makeStubSocketStreamClient(factory);
  const { hostId } = mockLocalHostEntry;
  const siblingStatus = vi.fn();

  try {
    const sibling = client.subscribe("worktree.changed", {});
    sibling.onStatusChange((status) => {
      siblingStatus(status);
    });
    await vi.waitFor(() => expect(sockets).toHaveLength(1));
    completeHandshake(sockets[0]);
    expect(siblingStatus).toHaveBeenLastCalledWith("open");
    siblingStatus.mockClear();

    render(
      <QueryClientProvider client={createAppQueryClient()}>
        <StreamRuntimeContext
          value={{ wsStreamClient: client, hostId, retain: null }}
        >
          <ProvidersChangedDefaultHostMount />
          <ProvidersChangedStreamMount />
        </StreamRuntimeContext>
      </QueryClientProvider>,
    );
    await vi.waitFor(() => expect(sockets).toHaveLength(2));
    const manifest = buildStreamManifest(
      hostStreamRpcRegistry,
      SERVES_EVERY_INSTALLED_MAJOR,
    );
    act(() => {
      const refused = sockets[1];
      refused.fireOpen();
      refused.fireText({
        kind: "openAck",
        manifest: { ...manifest, "providers.changed": { major: 99, minor: 0 } },
      });
      expect(JSON.parse(refused.textSent[1])).toMatchObject({
        kind: "fatalError",
        details: { code: "INCOMPATIBLE" },
      });
    });
    // The support gate disposed the reopen lane along with the refused stream.
    expect(hostConnectionRefCountForTest(hostId)).toBe(0);

    act(() => client.noteHostMayHaveRestarted("host-version-change"));

    await vi.waitFor(() => expect(sockets).toHaveLength(3));
    act(() => {
      completeHandshake(sockets[2]);
      expect(subscribeFrame(sockets[2])).toMatchObject({
        kind: "subscribe",
        method: "providers.changed",
      });
    });
    expect(siblingStatus).not.toHaveBeenCalled();
  } finally {
    cleanup();
    client.close("test-done");
    resetHostConnectionRegistryForTest();
    vi.useRealTimers();
  }
});
