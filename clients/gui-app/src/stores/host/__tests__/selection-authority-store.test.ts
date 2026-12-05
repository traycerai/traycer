import { describe, expect, it } from "vitest";
import { fleetHost } from "@traycer-clients/shared/host-selection/__tests__/selection-authority-harness";
import { EFFECTIVE_HOST_POST_SESSION_CEILING_MS } from "@traycer-clients/shared/host-selection/selection-authority-engine";
import { mountTestSelectionAuthority } from "@/lib/host/test-support/selection-authority-fixture";
import { useSelectionAuthorityStore } from "@/stores/host/selection-authority-store";

describe("useSelectionAuthorityStore - awaitedHostIds", () => {
  it("carries the awaited computers of the authority's snapshot and clears on reset", () => {
    const authority = mountTestSelectionAuthority({
      hosts: [fleetHost("host-a", "remote"), fleetHost("host-b", "remote")],
      savedPick: "host-a",
      readyComputers: ["host-a", "host-b"],
      pool: "disabled",
    });
    authority.loseSession("host-a");
    authority.advance(EFFECTIVE_HOST_POST_SESSION_CEILING_MS);
    expect(useSelectionAuthorityStore.getState().effectiveHostId).toBe(
      "host-b",
    );
    expect(useSelectionAuthorityStore.getState().awaitedHostIds).toEqual([
      "host-a",
    ]);

    useSelectionAuthorityStore.getState().reset();
    expect(useSelectionAuthorityStore.getState().awaitedHostIds).toEqual([]);
  });
});
