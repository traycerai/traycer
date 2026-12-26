import { act, cleanup, renderHook } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { useMessageSandboxOnItsWay } from "@/components/composer/use-pending-sandbox-placement";
import { STAGED_NEW_TARGET } from "@/stores/composer/__tests__/staged-sandbox-fixtures";
import { useStagedSandboxStore } from "@/stores/composer/staged-sandbox-store";
import { newConversationSurfaceKey } from "@/stores/host/surface-host-selection-store";

const EPIC = "epic-pending-placement";

beforeEach(() => {
  useStagedSandboxStore.setState({ bySurface: {} });
});

afterEach(() => {
  cleanup();
  useStagedSandboxStore.setState({ bySurface: {} });
});

describe("useMessageSandboxOnItsWay", () => {
  it("answers true while the New bot dialog is creating a new sandbox and false once it moves to handoff", () => {
    const surfaceKey = newConversationSurfaceKey(EPIC);
    const store = useStagedSandboxStore.getState();
    store.stage(surfaceKey, STAGED_NEW_TARGET);

    const { result } = renderHook(() => useMessageSandboxOnItsWay(EPIC));
    expect(result.current).toBe(false);

    act(() => {
      store.begin(surfaceKey, false, 1_000, false);
    });
    expect(result.current).toBe(true);

    act(() => {
      store.report(surfaceKey, { phase: "handoff" });
    });
    expect(result.current).toBe(false);
  });
});
