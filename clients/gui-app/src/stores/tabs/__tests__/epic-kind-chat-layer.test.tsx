import { act, cleanup, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { preloadEpicSurface } from "@/stores/tabs/kinds/epic";
import { hostedChatSurfaces } from "@/stores/tabs/kinds/surface-code";

const layerCode = vi.hoisted(() => Promise.withResolvers<void>());

vi.mock("@/components/epic-tabs/epic-surface", () => ({
  EpicSurface: () => null,
}));
vi.mock(
  "@/components/epic-canvas/surface-host/hosted-chat-surfaces",
  async () => {
    await layerCode.promise;
    return { HostedChatSurfaces: () => <p>chat layer</p> };
  },
);

describe("the task page and the layer that draws its chats", () => {
  afterEach(cleanup);

  // Every road to a task loads it through this one call.
  it("holds the task page back until the layer is there", async () => {
    render(<hostedChatSurfaces.WhenLoaded />);
    let taskPageReady = false;
    const loading = preloadEpicSurface().then(() => {
      taskPageReady = true;
    });
    // The page's own code is here; only the layer's is still on its way.
    await act(async () => {
      await import("@/components/epic-tabs/epic-surface");
    });
    expect(taskPageReady).toBe(false);
    expect(screen.queryByText("chat layer")).toBeNull();

    await act(async () => {
      layerCode.resolve();
      await loading;
    });

    expect(taskPageReady).toBe(true);
    expect(screen.getByText("chat layer")).toBeTruthy();
  });
});
