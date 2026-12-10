import { cleanup, renderHook } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import { mountTestSelectionAuthority } from "@/lib/host/test-support/selection-authority-fixture";
import { usePoolWithoutComputer } from "@/lib/host/serving-decision";
import { useSelectionAuthorityStore } from "@/stores/host/selection-authority-store";

afterEach(() => {
  cleanup();
  useSelectionAuthorityStore.getState().reset();
});

describe("usePoolWithoutComputer", () => {
  it("is true when the pool serves with no retained computer", () => {
    mountTestSelectionAuthority({ hosts: [] });
    const { result } = renderHook(() => usePoolWithoutComputer());
    expect(result.current).toBe(true);
  });

  it("is false when the pool serves while a computer remains the saved pick", () => {
    mountTestSelectionAuthority({
      hosts: [
        {
          hostId: "computer-1",
          kind: "remote",
          teamOwned: false,
          route: "relay",
        },
      ],
      savedPick: "computer-1",
    });
    expect(useSelectionAuthorityStore.getState().servingPeer).toEqual({
      kind: "pool",
    });
    expect(useSelectionAuthorityStore.getState().effectiveHostId).toBe(
      "computer-1",
    );
    const { result } = renderHook(() => usePoolWithoutComputer());
    expect(result.current).toBe(false);
  });

  it("is false when a computer serves", () => {
    mountTestSelectionAuthority({
      hosts: [
        {
          hostId: "computer-1",
          kind: "remote",
          teamOwned: false,
          route: "relay",
        },
      ],
      readyComputers: ["computer-1"],
    });
    const { result } = renderHook(() => usePoolWithoutComputer());
    expect(result.current).toBe(false);
  });

  it("is false when no peer serves", () => {
    mountTestSelectionAuthority({ hosts: [], pool: "disabled" });
    const { result } = renderHook(() => usePoolWithoutComputer());
    expect(result.current).toBe(false);
  });
});
