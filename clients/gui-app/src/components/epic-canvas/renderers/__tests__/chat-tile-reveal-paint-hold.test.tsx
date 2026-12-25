import { act, renderHook } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { ChatTranscriptLayoutHandle } from "@/components/chat/chat-messages";
import {
  REVEAL_PAINT_HOLD_CAP_MS,
  useChatTileRevealPaintHold,
} from "@/components/epic-canvas/renderers/chat-tile-reveal-paint-hold";
import {
  isTileSurfacePaintHeld,
  resetTileSurfaceEnvironmentRegistryForTesting,
} from "@/components/epic-canvas/surface-host/tile-surface-environment-registry";
import { appLogger } from "@/lib/logger";

const FRAME_MS = 16;

function renderHold(layout: ChatTranscriptLayoutHandle): void {
  renderHook(() =>
    useChatTileRevealPaintHold({
      instanceId: "chat-1",
      epicId: "epic-1",
      chatId: "chat-1",
      visible: true,
      reveal: { behind: true },
      layoutHandleRef: { current: layout },
    }),
  );
}

describe("useChatTileRevealPaintHold", () => {
  beforeEach(() => {
    resetTileSurfaceEnvironmentRegistryForTesting();
    vi.useFakeTimers();
  });

  afterEach(() => {
    vi.restoreAllMocks();
    vi.useRealTimers();
  });

  it("releases a hold the transcript never answers at the first frame past the cap, and logs it", async () => {
    const debug = vi.spyOn(appLogger, "debug").mockImplementation(() => {});
    renderHold({
      whenLaidOut: () => new Promise(() => {}),
      placeForOtherView: () => null,
    });
    expect(isTileSurfacePaintHeld("chat-1")).toBe(true);

    await act(async () => {
      await vi.advanceTimersByTimeAsync(REVEAL_PAINT_HOLD_CAP_MS - 1);
    });
    expect(isTileSurfacePaintHeld("chat-1")).toBe(true);
    expect(debug).not.toHaveBeenCalled();

    await act(async () => {
      await vi.advanceTimersByTimeAsync(FRAME_MS);
    });
    expect(isTileSurfacePaintHeld("chat-1")).toBe(false);
    expect(debug).toHaveBeenCalledTimes(1);
  });

  it("lets the transcript's answer in the cap's own frame release the hold without the cap firing", async () => {
    const debug = vi.spyOn(appLogger, "debug").mockImplementation(() => {});
    const layout: ChatTranscriptLayoutHandle = {
      whenLaidOut: () =>
        new Promise((resolve) => {
          const startedAt = performance.now();
          const check = (): void => {
            if (performance.now() - startedAt >= REVEAL_PAINT_HOLD_CAP_MS) {
              resolve("laid-out");
              return;
            }
            requestAnimationFrame(check);
          };
          requestAnimationFrame(check);
        }),
      placeForOtherView: () => null,
    };
    renderHold(layout);

    await act(async () => {
      await vi.advanceTimersByTimeAsync(REVEAL_PAINT_HOLD_CAP_MS - 1);
    });
    expect(isTileSurfacePaintHeld("chat-1")).toBe(true);

    await act(async () => {
      await vi.advanceTimersByTimeAsync(FRAME_MS);
    });
    expect(isTileSurfacePaintHeld("chat-1")).toBe(false);
    expect(debug).not.toHaveBeenCalled();
  });
});
