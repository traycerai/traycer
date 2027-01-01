import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { QueryClient } from "@tanstack/react-query";
import { HostClient } from "@traycer-clients/shared/host-client/host-client";
import { mockRemoteHostEntry } from "@traycer-clients/shared/host-client/mock/mock-host-directory";
import { MockHostMessenger } from "@traycer-clients/shared/host-client/mock/mock-host-messenger";
import { createRequestContextFixture } from "@traycer-clients/shared/test-fixtures/request-context";
import { hostRpcRegistry, type HostRpcRegistry } from "@traycer/protocol/host";
import { createHostQueryInvalidator } from "@/lib/host/query-invalidator";
import { readArtifactTitle } from "@/lib/notifications/read-artifact-title";

/** Past the time the first read waits for others. */
const SENT_MS = 100;

/** A pool that titles every artifact by its id, but for `missing`. */
function titlePool() {
  const queryClient = new QueryClient();
  let requestSeq = 0;
  const messenger = new MockHostMessenger<HostRpcRegistry>({
    registry: hostRpcRegistry,
    requestId: () => `titles-${++requestSeq}`,
    handlers: {
      "epic.getArtifactTitles": ({ artifacts }) => ({
        titles: artifacts
          .filter(({ artifactId }) => artifactId !== "missing")
          .map((artifact) => ({
            ...artifact,
            title: `Title of ${artifact.artifactId}`,
          })),
      }),
    },
  });
  const spine = new HostClient<HostRpcRegistry>({
    registry: hostRpcRegistry,
    invalidator: createHostQueryInvalidator(queryClient),
    findHostById: () => mockRemoteHostEntry,
    messenger,
  });
  spine.setRequestContext(
    createRequestContextFixture({ origin: "renderer", bearerToken: "token" }),
  );
  const client = spine.createRequester(mockRemoteHostEntry);
  return {
    messenger,
    read: (artifactId: string, signal: AbortSignal) =>
      readArtifactTitle(
        queryClient,
        client,
        { epicId: "epic-1", artifactId },
        signal,
      ),
  };
}

function ref(artifactId: string) {
  return { epicId: "epic-1", artifactId };
}

beforeEach(() => {
  vi.useFakeTimers();
});

afterEach(() => {
  vi.useRealTimers();
});

describe("readArtifactTitle", () => {
  it("asks for 51 artifacts in calls of 50 and 1 and gives each its own title", async () => {
    const pool = titlePool();
    const ids = [
      "missing",
      ...Array.from({ length: 50 }, (_, at) => `doc-${at}`),
    ];

    const answers = Promise.all(
      ids.map((id) => pool.read(id, new AbortController().signal)),
    );
    await vi.advanceTimersByTimeAsync(SENT_MS);

    expect(pool.messenger.calls.map((call) => call.params)).toEqual([
      { artifacts: ids.slice(0, 50).map(ref) },
      { artifacts: ids.slice(50).map(ref) },
    ]);
    expect(await answers).toEqual([
      null,
      ...ids.slice(1).map((id) => `Title of ${id}`),
    ]);
  });

  it("cancels a call only once every read in it is cancelled", async () => {
    const pool = titlePool();
    const first = new AbortController();
    const second = new AbortController();
    const answers = Promise.allSettled([
      pool.read("doc-1", first.signal),
      pool.read("doc-2", second.signal),
    ]);
    // Sent, and not yet answered: the handler answers a turn later.
    vi.advanceTimersByTime(SENT_MS);
    const [call] = pool.messenger.calls;

    first.abort();
    expect(call.authority.abortSignal.aborted).toBe(false);
    second.abort();
    expect(call.authority.abortSignal.aborted).toBe(true);

    expect((await answers).map((answer) => answer.status)).toEqual([
      "rejected",
      "rejected",
    ]);
  });

  it("does not ask for a read cancelled before the call is sent", async () => {
    const pool = titlePool();
    const cancelled = new AbortController();
    void pool.read("doc-1", cancelled.signal);
    const kept = pool.read("doc-2", new AbortController().signal);

    cancelled.abort();
    await vi.advanceTimersByTimeAsync(SENT_MS);

    expect(pool.messenger.calls.map((call) => call.params)).toEqual([
      { artifacts: [ref("doc-2")] },
    ]);
    expect(await kept).toBe("Title of doc-2");
  });
});
