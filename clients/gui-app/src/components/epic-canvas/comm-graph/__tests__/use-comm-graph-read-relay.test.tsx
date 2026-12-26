import { act, renderHook } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { mockLocalHostEntry } from "@traycer-clients/shared/host-client/mock/mock-host-directory";
import type { HostDirectoryEntry } from "@traycer-clients/shared/host-client/host-directory";
import { useCommGraphReadRelay } from "@/components/epic-canvas/comm-graph/use-comm-graph-read-relay";

const directory = vi.hoisted(
  (): { entries: ReadonlyArray<HostDirectoryEntry> | undefined } => ({
    entries: undefined,
  }),
);

vi.mock("@/hooks/host/use-host-directory-list-query", () => ({
  useHostDirectoryList: () => ({ data: directory.entries }),
}));
vi.mock("@/hooks/host/use-remote-sessions-poll-readiness", () => {
  const none = () => false;
  return { useRemoteSessionsPollReadiness: () => none };
});

const NO_TASK_HOSTS: ReadonlyArray<string> = [];

function host(hostId: string, port: number): HostDirectoryEntry {
  return {
    ...mockLocalHostEntry,
    hostId,
    websocketUrl: `ws://127.0.0.1:${String(port)}/rpc`,
  };
}

/** `host-b` is the tab's host, so it is asked ahead of `host-a`. */
function renderRelay() {
  return renderHook(() => useCommGraphReadRelay(NO_TASK_HOSTS, "host-b"));
}

beforeEach(() => {
  directory.entries = [host("host-a", 4001), host("host-b", 4002)];
});

describe("useCommGraphReadRelay", () => {
  it("moves to the next host on each rejection, then has failed", () => {
    const { result } = renderRelay();
    expect(result.current.relayHostId).toBe("host-b");

    act(() => result.current.reject());
    expect(result.current.relayHostId).toBe("host-a");
    expect(result.current.failed).toBe(false);

    act(() => result.current.reject());
    expect(result.current.relayHostId).toBeNull();
    expect(result.current.failed).toBe(true);
    expect(result.current.missing).toBe(false);
  });

  it("asks a rejected host again only once what it is dialed by changes", () => {
    const { result, rerender } = renderRelay();
    act(() => result.current.reject());

    directory.entries = [host("host-a", 4001), host("host-b", 4002)];
    rerender();
    expect(result.current.relayHostId).toBe("host-a");

    directory.entries = [host("host-a", 4001), host("host-b", 4003)];
    rerender();
    expect(result.current.relayHostId).toBe("host-b");
  });

  it("does not count a failure of the host as it was before it came back", () => {
    const { result, rerender } = renderRelay();
    const rejectEarlier = result.current.reject;

    directory.entries = [host("host-a", 4001), host("host-b", 4003)];
    rerender();
    act(() => rejectEarlier());

    expect(result.current.relayHostId).toBe("host-b");
  });

  it("asks every host again from the first on a retry", () => {
    const { result } = renderRelay();
    act(() => result.current.reject());
    act(() => result.current.reject());

    act(() => result.current.retry());

    expect(result.current.relayHostId).toBe("host-b");
    expect(result.current.failed).toBe(false);
  });

  it("is missing a host only once the directory has answered with none", () => {
    directory.entries = undefined;
    const { result, rerender } = renderRelay();
    expect(result.current).toMatchObject({
      relayHostId: null,
      missing: false,
      failed: false,
    });

    directory.entries = [];
    rerender();
    expect(result.current).toMatchObject({
      relayHostId: null,
      missing: true,
      failed: false,
    });
  });
});
