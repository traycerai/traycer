import { act, cleanup, renderHook } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { startColdDirectory } from "@/lib/host/test-support/cold-directory";
import { clearHostKeyPinStore } from "@traycer-clients/shared/host-client/host-key-pin";
import type { HostDirectoryService } from "@/lib/host/host-directory-service";

const directoryRef = vi.hoisted((): { value: HostDirectoryService | null } => ({
  value: null,
}));

vi.mock("@/lib/host", () => ({
  useHostBinding: () =>
    directoryRef.value === null ? null : { directory: directoryRef.value },
}));

import {
  __resetAgentActivityStoreForTests,
  __setHostAgentActivityHealthForTests,
} from "@/stores/agent-activity-store";
import { useAccountActivityCoverage } from "@/hooks/agent/use-account-activity-coverage";

const HOST_A = "host-a";

describe("useAccountActivityCoverage", () => {
  afterEach(() => {
    cleanup();
    directoryRef.value?.dispose();
    directoryRef.value = null;
    clearHostKeyPinStore();
    __resetAgentActivityStoreForTests();
  });

  it("reads indeterminate with no binding at all - a shell before its runtime resolves, or an unmounted host", () => {
    const { result } = renderHook(() => useAccountActivityCoverage());
    expect(result.current).toBe("indeterminate");
  });

  it("waits for complete coverage even when every known host reports activity", async () => {
    // Individual frames for every known ID still cannot cover an incomplete list.
    for (const id of [HOST_A, "blocked"]) {
      __setHostAgentActivityHealthForTests(id, {
        connectionStatus: "open",
        servedBy: "local",
        cloudSyncStatus: null,
        stateFrameSeenThisEpoch: true,
      });
    }
    const { directory, listing } = await startColdDirectory(HOST_A, "blocked");
    directoryRef.value = directory;

    const { result } = renderHook(() => useAccountActivityCoverage());
    expect(result.current).toBe("indeterminate");

    listing.removeBlocked();
    await act(async () => {
      await directory.refresh();
    });

    expect(result.current).toBe("covered");
  });
});
