import { act, renderHook } from "@testing-library/react";
import { expect, it, vi } from "vitest";
import type { ReactNode } from "react";
import { TabBodySelectedContext } from "../../canvas/tab-body-selected-context";
import { useChatTileLoadWait } from "../use-chat-tile-load-wait";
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
      unmount();
    } finally {
      handle.dispose();
      vi.useRealTimers();
    }
  },
);
