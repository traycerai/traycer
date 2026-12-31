import { useEffect } from "react";
import { act, cleanup, render } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type {
  HostLeaseDeadState,
  HostLeaseSnapshot,
  SelectionIncompatibility,
} from "@traycer-clients/shared/host-selection/selection-authority-contract";
import { useSelectionAuthorityStore } from "@/stores/host/selection-authority-store";
import { useHostLease } from "../use-host-lease";

// Compare committed render counts across each publish. React can render
// more than once on mount, so absolute totals are unreliable.
let renderCount = 0;
let lastLease: HostLeaseSnapshot | null = null;

/**
 * Record every commit in an effect. React Compiler forbids module writes
 * during render, and these tests need no count of discarded renders.
 */
function HostALeaseProbe(): null {
  const lease = useHostLease("host-a");
  useEffect(() => {
    renderCount += 1;
    lastLease = lease;
  });
  return null;
}

function publish(leases: readonly HostLeaseSnapshot[]): void {
  act(() => {
    useSelectionAuthorityStore.getState().applyKernelSnapshot({
      attached: true,
      targetHostId: "host-a",
      effectiveHostId: "host-a",
      servingPeer: { kind: "computer", hostId: "host-a" },
      noPeerPresentation: null,
      leases,
      selectionRevision: 1,
    });
  });
}

beforeEach(() => {
  renderCount = 0;
  lastLease = null;
});

afterEach(() => {
  cleanup();
  useSelectionAuthorityStore.getState().reset();
});

describe("useHostLease selects by value, not by lease-object identity", () => {
  // First rule out a constant or unsubscribed hook. It would also ignore B.
  it("re-renders host A's consumer when host A's own verdict moves (connecting -> ready), reading the new value", () => {
    publish([{ hostId: "host-a", status: "connecting", dead: null }]);
    render(<HostALeaseProbe />);
    expect(lastLease).toEqual({
      hostId: "host-a",
      status: "connecting",
      dead: null,
    });
    const afterMount = renderCount;

    publish([{ hostId: "host-a", status: "ready", dead: null }]);

    const hostAOwnVerdictMoveDelta = renderCount - afterMount;
    expect(hostAOwnVerdictMoveDelta).toBeGreaterThan(0);
    expect(lastLease).toEqual({
      hostId: "host-a",
      status: "ready",
      dead: null,
    });
  });

  // The kernel rebuilds the fleet on every publish. Keep A's value equal
  // but allocate a new object to expose reference-based comparison.
  it("does NOT re-render host A's consumer when only host B's lease changed", () => {
    const first: readonly HostLeaseSnapshot[] = [
      { hostId: "host-a", status: "ready", dead: null },
      { hostId: "host-b", status: "connecting", dead: null },
    ];
    publish(first);
    render(<HostALeaseProbe />);
    const beforeSecondPublish = renderCount;

    const second: readonly HostLeaseSnapshot[] = [
      { hostId: "host-a", status: "ready", dead: null }, // fresh object, equal value
      { hostId: "host-b", status: "ready", dead: null }, // genuinely changed
    ];
    publish(second);

    // Reusing A's object would bypass the comparison under test.
    expect(second[0]).not.toBe(first[0]);

    const hostAUnrelatedPublishRerenderDelta =
      renderCount - beforeSecondPublish;
    expect(hostAUnrelatedPublishRerenderDelta).toBe(0);
  });

  it("compares dead.detail by value, distinguishing leaseEquals from a shallow compare", () => {
    const detail1: SelectionIncompatibility = {
      code: "protocol-major-behind",
      hostVersion: "1.2.3",
      minSupportedVersion: "1.3.0",
      clientCompatibility: null,
    };
    const dead1: HostLeaseDeadState = {
      reason: "incompatible",
      detail: detail1,
    };
    const first: HostLeaseSnapshot = {
      hostId: "host-a",
      status: "dead",
      dead: dead1,
    };
    publish([first]);
    render(<HostALeaseProbe />);
    const beforeEqualRepublish = renderCount;

    // Fresh nested objects with equal fields expose shallow comparison.
    const detail2: SelectionIncompatibility = {
      code: "protocol-major-behind",
      hostVersion: "1.2.3",
      minSupportedVersion: "1.3.0",
      clientCompatibility: null,
    };
    const dead2: HostLeaseDeadState = {
      reason: "incompatible",
      detail: detail2,
    };
    const second: HostLeaseSnapshot = {
      hostId: "host-a",
      status: "dead",
      dead: dead2,
    };
    expect(dead2).not.toBe(dead1);
    expect(detail2).not.toBe(detail1);
    publish([second]);

    const equalValuedDeadDetailRerenderDelta =
      renderCount - beforeEqualRepublish;
    expect(equalValuedDeadDetailRerenderDelta).toBe(0);

    // A changed detail must still trigger a render.
    const beforeChangedRepublish = renderCount;
    const detail3: SelectionIncompatibility = {
      code: "protocol-major-behind",
      hostVersion: "1.9.9",
      minSupportedVersion: "1.3.0",
      clientCompatibility: null,
    };
    const third: HostLeaseSnapshot = {
      hostId: "host-a",
      status: "dead",
      dead: { reason: "incompatible", detail: detail3 },
    };
    publish([third]);

    const changedDeadDetailRerenderDelta = renderCount - beforeChangedRepublish;
    expect(changedDeadDetailRerenderDelta).toBeGreaterThan(0);
    expect(lastLease).toEqual(third);
  });
});
