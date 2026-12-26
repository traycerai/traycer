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
      hasOther: true,
    });

    directory.entries = [host("host-a", 4001), host("host-b", 4002)];
    rerender();
    expect(result.current.failed).toBe(true);
  });

  it.each([
    { change: "leaves and comes back", between: [HOST_A] },
    {
      change: "changes its version",
      between: [HOST_A, { ...HOST_B, version: "9.9.9" }],
    },
    {
      change: "changes its address",
      between: [HOST_A, host("host-b", 4003)],
    },
  ])("does not ask a failed host again when it $change", ({ between }) => {
    const { result, rerender } = renderRelay();
    failTurn(result);
    failTurn(result);

    directory.entries = between;
    rerender();
    expect(result.current.failed).toBe(true);
    directory.entries = [HOST_A, HOST_B];
    rerender();

    expect(result.current.attempt).toBeNull();
    expect(result.current.failed).toBe(true);
  });

  it("ends failed when the first host leaves and returns during the next one's turn", () => {
    const { result, rerender } = renderRelay();
    failTurn(result);

    directory.entries = [HOST_A];
    rerender();
    directory.entries = [HOST_A, HOST_B];
    rerender();
    expect(askedHost(result)).toBe("host-a");
    failTurn(result);

    expect(result.current.attempt).toBeNull();
    expect(result.current.failed).toBe(true);
  });

  it("ends failed when both hosts leave and return in turn", () => {
    const { result, rerender } = renderRelay();
    failTurn(result);

    directory.entries = [HOST_A];
    rerender();
    directory.entries = [HOST_A, HOST_B];
    rerender();
    directory.entries = [HOST_B];
    rerender();
    directory.entries = [HOST_A, HOST_B];
    rerender();
    expect(askedHost(result)).toBe("host-a");
    failTurn(result);

    expect(result.current.failed).toBe(true);
  });

  it("holds a failure against a host that is away when the last one fails", () => {
    const { result, rerender } = renderRelay();
    failTurn(result);
    directory.entries = [HOST_A];
    rerender();
    failTurn(result);

    directory.entries = [HOST_A, HOST_B];
    rerender();

    expect(result.current.attempt).toBeNull();
    expect(result.current.failed).toBe(true);
  });

  it("gives every failed host another turn once a page is served", () => {
    const { result } = renderRelay();
    failTurn(result);
    const held = attemptOf(result);

    act(() => held.served());
    expect(result.current.attempt).toBe(held);
    failTurn(result);

    expect(askedHost(result)).toBe("host-b");
    expect(result.current.failed).toBe(false);
  });

  it("gives no host another turn for a page served in a turn that is over", () => {
    const { result } = renderRelay();
    const over = attemptOf(result);
    failTurn(result);

    act(() => over.served());
    failTurn(result);

    expect(result.current.attempt).toBeNull();
    expect(result.current.failed).toBe(true);
  });

  it("has another host only when more than the one being asked can relay", () => {
    directory.entries = [HOST_A];
    const { result, rerender } = renderRelay();
    expect(result.current.hasOther).toBe(false);

    directory.entries = [HOST_A, HOST_B];
    rerender();
    expect(result.current.hasOther).toBe(true);

    directory.entries = [HOST_B];
    rerender();
    expect(result.current.hasOther).toBe(false);
  });

  it("still has another host once that one has failed", () => {
    const { result } = renderRelay();

    failTurn(result);

    expect(askedHost(result)).toBe("host-a");
    expect(result.current.hasOther).toBe(true);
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
      hasOther: false,
    });

    directory.entries = [];
    rerender();
    expect(result.current).toEqual({
      attempt: null,
      missing: true,
      failed: false,
      hasOther: false,
    });
  });
});
