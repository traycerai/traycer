import { act, cleanup, renderHook } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { createHostReconnectEngine } from "@traycer-clients/shared/host-client/host-connection-reconnect-engine";
import { useCloudCapabilityRestored } from "@/hooks/host/use-cloud-capability-restored";
import { useAuthStore } from "@/stores/auth/auth-store";

// This suite has no automatic RTL cleanup. Unmount hooks so they cannot
// respond to the next test's store writes.
afterEach(() => {
  cleanup();
  useAuthStore.setState({ status: "signed-out" });
});

describe("useCloudCapabilityRestored", () => {
  it("fires once on the unverified -> signed-in promotion", () => {
    const onRestored = vi.fn();
    act(() => {
      useAuthStore.setState({ status: "unverified" });
    });
    renderHook(() => useCloudCapabilityRestored(onRestored));

    expect(onRestored).not.toHaveBeenCalled();
    act(() => {
      useAuthStore.setState({ status: "signed-in" });
    });
    expect(onRestored).toHaveBeenCalledTimes(1);
  });

  // Clear backoff only on transition to authorized. Resetting on every
  // store write while authorized would defeat rebuild pacing.
  it("stays silent on writes that leave the capability already authorized", () => {
    const onRestored = vi.fn();
    act(() => {
      useAuthStore.setState({ status: "signed-in" });
    });
    renderHook(() => useCloudCapabilityRestored(onRestored));

    act(() => {
      useAuthStore.setState({
        status: "signed-in",
        subscriptionStatus: "FREE",
      });
    });
    act(() => {
      useAuthStore.setState({ status: "signed-in", subscriptionStatus: "PRO" });
    });
    expect(onRestored).not.toHaveBeenCalled();
  });

  it("stays silent on the demotion itself and on transitions that never reach authorized", () => {
    const onRestored = vi.fn();
    act(() => {
      useAuthStore.setState({ status: "signed-in" });
    });
    renderHook(() => useCloudCapabilityRestored(onRestored));

    // Demotion closes remote sessions and can start a backoff streak.
    // Even unverified sessions with local access lack cloud authorization.
    act(() => {
      useAuthStore.setState({ status: "unverified" });
    });
    act(() => {
      useAuthStore.setState({ status: "signed-out" });
    });
    act(() => {
      useAuthStore.setState({ status: "signing-in" });
    });
    expect(onRestored).not.toHaveBeenCalled();
  });

  it("fires again on a second demotion/promotion cycle", () => {
    const onRestored = vi.fn();
    act(() => {
      useAuthStore.setState({ status: "signed-in" });
    });
    renderHook(() => useCloudCapabilityRestored(onRestored));

    act(() => {
      useAuthStore.setState({ status: "unverified" });
    });
    act(() => {
      useAuthStore.setState({ status: "signed-in" });
    });
    expect(onRestored).toHaveBeenCalledTimes(1);

    act(() => {
      useAuthStore.setState({ status: "unverified" });
    });
    act(() => {
      useAuthStore.setState({ status: "signed-in" });
    });
    expect(onRestored).toHaveBeenCalledTimes(2);
  });

  it("drops its subscription on unmount", () => {
    const onRestored = vi.fn();
    act(() => {
      useAuthStore.setState({ status: "unverified" });
    });
    const hook = renderHook(() => useCloudCapabilityRestored(onRestored));
    hook.unmount();

    act(() => {
      useAuthStore.setState({ status: "signed-in" });
    });
    expect(onRestored).not.toHaveBeenCalled();
  });

  // Check the real pacer's next delay after clearing a ceiling streak.
  // A callback alone wouldn't prove the next rebuild can run immediately.
  it("releases a real pacer's ceiling backoff so the rebuild after verification is instant", () => {
    const pacer = createHostReconnectEngine().createRebuildPacer();
    let rebuilds = 0;
    const onRestored = (): void => {
      pacer.clearStreak();
      rebuilds += 1;
    };

    act(() => {
      useAuthStore.setState({ status: "signed-in" });
    });
    renderHook(() => useCloudCapabilityRestored(onRestored));

    // Repeated failures on one endpoint drive its delay to the ceiling.
    act(() => {
      useAuthStore.setState({ status: "unverified" });
    });
    let t = 0;
    pacer.markBuilt(t, "endpoint-a");
    expect(pacer.nextRebuildDelayMs(t)).toBe(0);
    for (const expected of [1_000, 2_000, 4_000, 8_000, 16_000, 30_000]) {
      t += 10;
      pacer.markBuilt(t, "endpoint-a");
      expect(pacer.nextRebuildDelayMs(t)).toBe(expected);
    }

    // Neither a new endpoint nor a long-lived client reset the delay.
    act(() => {
      useAuthStore.setState({ status: "signed-in" });
    });
    expect(rebuilds).toBe(1);
    t += 10;
    pacer.markBuilt(t, "endpoint-a");
    expect(pacer.nextRebuildDelayMs(t)).toBe(0);
  });
});
