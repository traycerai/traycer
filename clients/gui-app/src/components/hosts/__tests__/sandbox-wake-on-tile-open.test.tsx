import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, render } from "@testing-library/react";
import type { SandboxVerbGesture } from "@traycer/protocol/host/sandbox-control";
import type { NestedFocusProvenance } from "@/lib/epic-nested-focus-navigation";

const mocks = vi.hoisted(() => ({
  opened: true,
  hasRuntime: true,
  wake: vi.fn<
    (
      hostId: string,
      gesture: SandboxVerbGesture | null,
      provenance: NestedFocusProvenance,
    ) => void
  >(),
}));

vi.mock("@/hooks/sandboxes/use-sandbox-wake-on-tile-open", () => ({
  useSandboxWakeForOpenedTile: (
    hostId: string,
    gesture: SandboxVerbGesture | null,
    provenance: NestedFocusProvenance,
  ) => mocks.wake(hostId, gesture, provenance),
}));
vi.mock(
  "@/lib/canvas/tile-open/tile-open-provenance",
  async (importOriginal) => ({
    ...(await importOriginal<
      typeof import("@/lib/canvas/tile-open/tile-open-provenance")
    >()),
    useTileOpenProvenance: () => (mocks.opened ? "user" : null),
  }),
);
vi.mock("@/lib/host", () => ({
  useHostBinding: () => (mocks.hasRuntime ? {} : null),
}));

import { markTileWakeSatisfied } from "@/lib/canvas/tile-open/tile-open-provenance";
import { SandboxWakeOnTileOpen } from "@/components/hosts/sandbox-wake-on-tile-open";

beforeEach(() => {
  mocks.opened = true;
  mocks.hasRuntime = true;
  mocks.wake.mockClear();
});
afterEach(cleanup);

describe("<SandboxWakeOnTileOpen />", () => {
  it("mounts the wake for the tile's host when the tile was opened and a host runtime is above it", () => {
    const { container } = render(
      <SandboxWakeOnTileOpen
        hostId="host-sbx-1"
        instanceId="tile-1"
        gesture={null}
      />,
    );

    expect(mocks.wake).toHaveBeenCalledWith("host-sbx-1", null, "user");
    expect(container.innerHTML).toBe("");
  });

  it("hands the wake the gesture the tile gives it", () => {
    render(
      <SandboxWakeOnTileOpen
        hostId="host-sbx-1"
        instanceId="tile-1"
        gesture="open-terminal"
      />,
    );

    expect(mocks.wake).toHaveBeenCalledWith(
      "host-sbx-1",
      "open-terminal",
      "user",
    );
  });

  it("renders nothing and never calls the wake with no host runtime above the tile", () => {
    mocks.hasRuntime = false;
    const { container } = render(
      <SandboxWakeOnTileOpen
        hostId="host-sbx-1"
        instanceId="tile-1"
        gesture={null}
      />,
    );

    expect(mocks.wake).not.toHaveBeenCalled();
    expect(container.innerHTML).toBe("");
  });

  it("never wakes again on mount for a tile whose wake an earlier press already satisfied", () => {
    markTileWakeSatisfied("tile-satisfied");
    render(
      <SandboxWakeOnTileOpen
        hostId="host-sbx-1"
        instanceId="tile-satisfied"
        gesture={null}
      />,
    );

    expect(mocks.wake).not.toHaveBeenCalled();
  });

  it("never calls the wake for a tile a layout restored, runtime or not", () => {
    mocks.opened = false;
    render(
      <SandboxWakeOnTileOpen
        hostId="host-sbx-1"
        instanceId="tile-1"
        gesture={null}
      />,
    );

    expect(mocks.wake).not.toHaveBeenCalled();
  });
});
