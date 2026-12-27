import type { StoreApi } from "zustand";
import { isMobileApp } from "@/lib/mobile-app";
import { whenIdle } from "@/lib/when-idle";
import {
  HYDRATION_REQUEST_TIMEOUT_MS,
  type ChatSessionState,
} from "@/stores/chats/chat-session-store";

/** How many bytes of a Focused view's rows are loaded before a scroll asks. */
const FOCUSED_ROWS_AHEAD_MAX_BYTES = 4 * 1024 * 1024;
const FOCUSED_ROWS_AHEAD_MAX_BYTES_ON_PHONE = 1024 * 1024;

/** The read of a chat's older Focused rows, until it is done or gives way. */
export interface OlderFocusedRowsLoad {
  /** Asks for the first page. */
  readonly start: () => void;
  /** Asks for no further page. An answer on its way still loads its rows. */
  readonly stop: () => void;
}

/**
 * Reads the older rows of the Focused view upward, a page at a time and the
 * next one once the answer is in and the thread is idle. `onDone` runs when the
 * whole list is loaded, or as much of it as may be. Rows already loaded are not
 * asked for, so a read that gave way goes on where it was.
 */
export function loadOlderFocusedRows(
  focused: StoreApi<ChatSessionState>,
  onDone: () => void,
): OlderFocusedRowsLoad {
  const limitBytes = isMobileApp()
    ? FOCUSED_ROWS_AHEAD_MAX_BYTES_ON_PHONE
    : FOCUSED_ROWS_AHEAD_MAX_BYTES;
  let cancelIdle: (() => void) | null = null;
  let unanswered: number | undefined;
  let asked = false;
  let stopWatching = (): void => undefined;

  const stop = (): void => {
    stopWatching();
    focused.getState().stopOlderFocusedRows();
    cancelIdle?.();
    cancelIdle = null;
    window.clearTimeout(unanswered);
  };
  const next = (): void => {
    cancelIdle?.();
    cancelIdle = null;
    const read = focused.getState().readOlderFocusedRows(limitBytes, asked);
    if (read === "done") {
      stop();
      onDone();
      return;
    }
    asked ||= read === "asked";
    // No listener is told of an answer that never comes.
    window.clearTimeout(unanswered);
    unanswered = window.setTimeout(next, HYDRATION_REQUEST_TIMEOUT_MS);
  };
  return {
    start: () => {
      stopWatching = focused.subscribe(() => {
        cancelIdle ??= whenIdle(next);
      });
      next();
    },
    stop,
  };
}
