import { useLayoutEffect } from "react";
import { create } from "zustand";
import { useVoiceSessionStore } from "@/stores/voice/voice-session-store";

/**
 * The bars drawing the running call that the person can see now: one in every
 * tile on screen that shows the chat the call was placed from.
 */
const useCallBarsOnScreen = create<{ readonly count: number }>(() => ({
  count: 0,
}));

function addToCount(change: 1 | -1): void {
  useCallBarsOnScreen.setState(({ count }) => ({ count: count + change }));
}

/**
 * Says a call bar is on screen for as long as `onScreen`. A layout effect, so
 * the header's control and the bar trade places in one paint.
 */
export function useReportCallBarOnScreen(onScreen: boolean): void {
  useLayoutEffect(() => {
    if (!onScreen) return undefined;
    addToCount(1);
    return () => addToCount(-1);
  }, [onScreen]);
}

/** Whether a call runs whose bar is nowhere on screen. */
export function useCallOffScreen(): boolean {
  const running = useVoiceSessionStore((state) => state.phase !== "idle");
  const barOnScreen = useCallBarsOnScreen((state) => state.count > 0);
  return running && !barOnScreen;
}
