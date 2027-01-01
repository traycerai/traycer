import { describe, expect, it, vi } from "vitest";
import { renderHook } from "@testing-library/react";

/**
 * THE CANVAS FOLLOWS ITS EPIC, NOT ITS WINDOW.
 *
 * Check the shared hook because a host switch can leave the previous
 * session on screen. Using the window host then sends canvas operations
 * to a different host from the one serving the data.
 */
interface CanvasHostFixture {
  session: string | null;
  effective: string | null;
}

// Typed through `vi.hoisted`'s parameter rather than with an inline assertion:
// eslint's `--fix` strips an assertion it reads as redundant on the literal,
// and the `null` cases below then fail to compile.
const hosts = vi.hoisted<CanvasHostFixture>(() => ({
  session: "host-session",
  effective: "host-effective",
}));

vi.mock("@/hooks/epic/use-epic-session-host-id", () => ({
  useEpicSessionHostId: () => hosts.session,
}));

vi.mock("@/hooks/host/use-effective-host-id", () => ({
  useEffectiveHostId: () => hosts.effective,
  useDerivedEffectiveHostId: () => hosts.effective,
}));

import { useCanvasHostId } from "@/components/epic-canvas/hooks/use-canvas-host-id";

describe("useCanvasHostId", () => {
  it("answers the Epic session's host while it differs from the effective one", () => {
    hosts.session = "host-session";
    hosts.effective = "host-effective";

    const { result } = renderHook(() => useCanvasHostId());

    expect(result.current).toBe("host-session");
  });

  it("falls back to the effective host where there is no Epic session", () => {
    // Null represents a caller outside an Epic session.
    hosts.session = null;
    hosts.effective = "host-effective";

    const { result } = renderHook(() => useCanvasHostId());

    expect(result.current).toBe("host-effective");
  });
});
