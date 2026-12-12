import { act, renderHook } from "@testing-library/react";
import { expect, it, vi } from "vitest";
import type { ReactNode } from "react";
import { TabBodySelectedContext } from "../../canvas/tab-body-selected-context";
import {
  useChatLoadDeadline,
  useChatTileLoadWait,
} from "../use-chat-tile-load-wait";
import {
  CHAT_ID,
  EPIC_ID,
  createHarness,
  emitSnapshot,
} from "./chat-tile-test-support";

it.each([false, true])(
  "dates a hidden warm reload across a missing handle frame (%s)",
  (gap) => {
    vi.useFakeTimers();
    const { handle, callbacks } = createHarness();
    let visible = true;
    let acquired = true;
    try {
      emitSnapshot(callbacks(), [], []);
      const { result, rerender, unmount } = renderHook(
        () =>
          useChatTileLoadWait({
            identity: {
              instanceId: "warm-reader",
              epicId: EPIC_ID,
              chatId: CHAT_ID,
              hostId: "host-a",
            },
            viewTabId: "warm-tab",
            handle: acquired ? handle : null,
            snapshotLoaded: acquired && handle.store.getState().snapshotLoaded,
          }),
        {
          wrapper: ({ children }: { children: ReactNode }) => (
            <TabBodySelectedContext value={visible}>
              {children}
            </TabBodySelectedContext>
          ),
        },
      );
      expect(result.current.wait).toBeNull();
      visible = false;
      rerender();
      const startedAt = Date.now();
      act(() => handle.store.getState().retry());
      vi.setSystemTime(startedAt + 70_000);
      visible = true;
      if (gap) {
        acquired = false;
        rerender();
        acquired = true;
      }
      rerender();
      expect(result.current.wait?.startedAt).toBe(startedAt);
      expect(result.current.wait?.attemptsBefore).toBe(0);
      const clickedAt = Date.now();
      act(() => result.current.restartWait(0));
      rerender();
      expect(result.current.wait?.startedAt).toBe(clickedAt);
      expect(result.current.wait?.inheritsStreak).toBe(false);
      unmount();
    } finally {
      handle.dispose();
      vi.useRealTimers();
    }
  },
);

it.each([120_000, -120_000])(
  "inherits the refusal's elapsed clock across a wall-clock correction (%s)",
  (wallCorrection) => {
    vi.useFakeTimers({
      toFake: ["performance", "Date", "setTimeout", "clearTimeout"],
    });
    const { handle, callbacks } = createHarness();
    try {
      const firstWallAt = Date.now();
      const firstElapsedAt = performance.now();
      act(() => {
        callbacks().onConnectionStatus(
          "reconnecting",
          null,
          {
            code: "CHAT_OPEN_FAILED",
            reason: "CHAT_OPEN_FAILED: host refused to open this chat",
            incompatibleMethods: null,
            upgradeGuidance: null,
            retryable: true,
          },
          null,
        );
      });
      const retries = handle.store.getState().preSnapshotRetries;
      expect(retries?.count).toBe(1);
      expect(retries?.firstElapsedAt).toBe(firstElapsedAt);

      vi.setSystemTime(firstWallAt + wallCorrection);
      act(() => {
        vi.advanceTimersByTime(15_000);
      });

      const wrapper = ({ children }: { readonly children: ReactNode }) => (
        <TabBodySelectedContext value>{children}</TabBodySelectedContext>
      );
      const { result, unmount } = renderHook(
        () => {
          const { wait } = useChatTileLoadWait({
            identity: {
              instanceId: `corrected-clock-${wallCorrection}`,
              epicId: EPIC_ID,
              chatId: CHAT_ID,
              hostId: "host-a",
            },
            viewTabId: "corrected-clock-tab",
            handle,
            snapshotLoaded: false,
          });
          return {
            wait,
            expired: useChatLoadDeadline(
              wait,
              handle.store.getState().preSnapshotRetries,
              60_000,
            ),
          };
        },
        { wrapper },
      );

      expect(result.current.wait?.elapsedStart).toBe(firstElapsedAt);
      expect(result.current.expired).toBe(false);
      act(() => {
        vi.advanceTimersByTime(44_999);
      });
      expect(result.current.expired).toBe(false);
      act(() => {
        vi.advanceTimersByTime(1);
      });
      expect(result.current.expired).toBe(true);
      unmount();
    } finally {
      handle.dispose();
      vi.useRealTimers();
    }
  },
);
