import type { ReactNode } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { QueryClientProvider } from "@tanstack/react-query";
import { act, cleanup, render } from "@testing-library/react";
import { MutableBearerLease } from "@traycer-clients/shared/auth/bearer-source";
import { poolEntry } from "@traycer-clients/shared/host-client/__tests__/routing-entry-fixtures";
import { resetHostConnectionRegistryForTest } from "@traycer-clients/shared/host-client/host-connection-registry";
import { HOST_STREAM_REOPEN_INITIAL_BACKOFF_MS } from "@traycer-clients/shared/host-client/host-connection-reconnect-engine";
import { FakeStreamClient } from "@traycer-clients/shared/host-transport/__testing__/fake-stream-client";
import type { IHostStreamClient } from "@traycer-clients/shared/host-transport/host-stream-client";
import { retireAllRemoteSessions } from "@traycer-clients/shared/host-transport/remote/active-remote-sessions";
import {
  mountPoolSessionFixture,
  type ReadyPoolSessionFixture,
} from "@traycer-clients/shared/host-transport/remote/__tests__/ready-session-fixture";
import type { HostStreamRpcRegistry } from "@traycer/protocol/host/registry";
import { createAppQueryClient } from "@/lib/query-client";
import { StreamRuntimeContext } from "@/lib/host/stream-runtime-context";
import { resetWorktreeChangedCoverageForTests } from "@/lib/worktree/worktree-changed-coverage";
import { WorktreeChangedStreamMount } from "@/providers/worktree-changed-stream-mount";

/**
 * The mount's reopen lane over a real stream client, for a computer-only
 * stream (`worktree.changed`). Traycer cloud's client refuses it before
 * sending; asking the same peer again gets the same refusal, so the lane must
 * not retry it on backoff.
 */

let pool: ReadyPoolSessionFixture | null = null;
const queryClient = createAppQueryClient();

afterEach(() => {
  cleanup();
  vi.useRealTimers();
  pool?.close();
  pool = null;
  retireAllRemoteSessions();
  resetHostConnectionRegistryForTest();
  resetWorktreeChangedCoverageForTests();
});

function mountOn(client: IHostStreamClient<HostStreamRpcRegistry>) {
  const tree = (bound: IHostStreamClient<HostStreamRpcRegistry>): ReactNode => (
    <QueryClientProvider client={queryClient}>
      <StreamRuntimeContext.Provider
        value={{ wsStreamClient: bound, hostId: "host-A", retain: null }}
      >
        <WorktreeChangedStreamMount />
      </StreamRuntimeContext.Provider>
    </QueryClientProvider>
  );
  const view = render(tree(client));
  return { rebind: (next: typeof client) => view.rerender(tree(next)) };
}

async function advance(ms: number): Promise<void> {
  await act(async () => {
    await vi.advanceTimersByTimeAsync(ms);
  });
}

describe("<WorktreeChangedStreamMount /> over Traycer cloud's stream client", () => {
  it("does not reopen a stream the cloud refused for needing a computer", async () => {
    vi.useFakeTimers();
    pool = mountPoolSessionFixture({
      entry: poolEntry,
      userId: "user-1",
      bearer: new MutableBearerLease("user-token", "user-1"),
      chatSubscribeVersion: null,
      authPolicy: "durable",
      autoAcknowledge: true,
    });
    const subscribe = vi.spyOn(
      pool.transport.streamClient,
      "subscribeWithParamsProvider",
    );

    mountOn(pool.transport.streamClient);
    await advance(HOST_STREAM_REOPEN_INITIAL_BACKOFF_MS * 20);

    expect(subscribe).toHaveBeenCalledTimes(1);
    expect(pool.peer.subscribeFrames).toEqual([]);
  });

  it("opens the stream once the mount is bound to a computer's client", async () => {
    vi.useFakeTimers();
    pool = mountPoolSessionFixture({
      entry: poolEntry,
      userId: "user-1",
      bearer: new MutableBearerLease("user-token", "user-1"),
      chatSubscribeVersion: null,
      authPolicy: "durable",
      autoAcknowledge: true,
    });
    const computer = new FakeStreamClient(true);

    const mounted = mountOn(pool.transport.streamClient);
    await advance(HOST_STREAM_REOPEN_INITIAL_BACKOFF_MS * 2);
    mounted.rebind(computer);
    await advance(HOST_STREAM_REOPEN_INITIAL_BACKOFF_MS * 2);

    expect(computer.subscribes.map((entry) => entry.method)).toEqual([
      "worktree.changed",
    ]);
  });
});
