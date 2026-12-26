import { act, renderHook } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { mockLocalHostEntry } from "@traycer-clients/shared/host-client/mock/mock-host-directory";
import type { HostDirectoryEntry } from "@traycer-clients/shared/host-client/host-directory";
import {
  useCommGraphReadRelay,
  type CommGraphReadAttempt,
  type CommGraphReadRelay,
} from "@/components/epic-canvas/comm-graph/use-comm-graph-read-relay";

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

const HOST_A = host("host-a", 4001);
const HOST_B = host("host-b", 4002);

/** `host-b` is the tab's host, so it is asked ahead of `host-a`. */
function renderRelay() {
  return renderHook(() => useCommGraphReadRelay(NO_TASK_HOSTS, "host-b"));
}

interface Relay {
  readonly current: CommGraphReadRelay;
}

function askedHost(result: Relay): string | null {
  return result.current.attempt?.hostId ?? null;
}

function attemptOf(result: Relay): CommGraphReadAttempt {
  const { attempt } = result.current;
  if (attempt === null) throw new Error("no host is being asked");
  return attempt;
}

function failTurn(result: Relay): void {
  act(() => attemptOf(result).fail());
}

beforeEach(() => {
  directory.entries = [HOST_A, HOST_B];
});

describe("useCommGraphReadRelay", () => {
  it("moves to the next host on each failure, then has failed", () => {
    const { result, rerender } = renderRelay();
    expect(askedHost(result)).toBe("host-b");

    failTurn(result);
    expect(askedHost(result)).toBe("host-a");
    expect(result.current.failed).toBe(false);

    failTurn(result);
    expect(result.current).toEqual({
      attempt: null,
      missing: false,
      failed: true,
    });

    directory.entries = [host("host-a", 4001), host("host-b", 4002)];
    rerender();
    expect(result.current).toEqual({
      attempt: null,
      missing: false,
      failed: true,
    });
  });

  it("asks a failed host again once it has left and come back, and no other", () => {
    const { result, rerender } = renderRelay();
    failTurn(result);
    failTurn(result);

    directory.entries = [HOST_A];
    rerender();
    expect(result.current.failed).toBe(true);

    directory.entries = [HOST_A, HOST_B];
    rerender();
    expect(askedHost(result)).toBe("host-b");

    failTurn(result);
    expect(result.current.attempt).toBeNull();
    expect(result.current.failed).toBe(true);
  });

  it.each([
    { changed: "version", entry: { ...HOST_B, version: "9.9.9" } },
    { changed: "address", entry: host("host-b", 4003) },
  ])("asks a failed host again once its $changed changes", ({ entry }) => {
    const { result, rerender } = renderRelay();
    failTurn(result);
    failTurn(result);

    directory.entries = [HOST_A, entry];
    rerender();
    expect(askedHost(result)).toBe("host-b");

    failTurn(result);
    expect(result.current.failed).toBe(true);
  });

  it("ignores a failure of the host as it was dialed before", () => {
    const { result, rerender } = renderRelay();
    const earlier = attemptOf(result);

    directory.entries = [HOST_A, host("host-b", 4003)];
    rerender();
    const moved = attemptOf(result);
    expect(moved).not.toBe(earlier);
    // Dialed as it was at first, which a failure then would be held against.
    directory.entries = [HOST_A, HOST_B];
    rerender();
    const back = attemptOf(result);
    act(() => earlier.fail());

    expect(result.current.attempt).toBe(back);
    expect(back.hostId).toBe("host-b");
  });

  it("ignores a second failure of a turn", () => {
    const { result } = renderRelay();
    const first = attemptOf(result);
    act(() => first.fail());
    const held = attemptOf(result);

    act(() => first.fail());

    expect(result.current.attempt).toBe(held);
    expect(held.hostId).toBe("host-a");
  });

  it("leaves the turn with its host when one joins ahead of it", () => {
    directory.entries = [HOST_A];
    const { result, rerender } = renderRelay();
    const held = attemptOf(result);

    directory.entries = [HOST_A, HOST_B];
    rerender();

    expect(result.current.attempt).toBe(held);
    expect(held.hostId).toBe("host-a");
  });

  it("asks the next host when the one being asked leaves", () => {
    const { result, rerender } = renderRelay();

    directory.entries = [HOST_A];
    rerender();

    expect(askedHost(result)).toBe("host-a");
    expect(result.current.failed).toBe(false);
  });

  it("is missing a host only once the directory has answered with none", () => {
    directory.entries = undefined;
    const { result, rerender } = renderRelay();
    expect(result.current).toEqual({
      attempt: null,
      missing: false,
      failed: false,
    });

    directory.entries = [];
    rerender();
    expect(result.current).toEqual({
      attempt: null,
      missing: true,
      failed: false,
    });
  });
});
