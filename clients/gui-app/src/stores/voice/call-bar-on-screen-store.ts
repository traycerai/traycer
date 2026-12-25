import { useLayoutEffect } from "react";
import { create } from "zustand";
import { useVoiceSessionStore } from "@/stores/voice/voice-session-store";

/**
 * What a message box shows of the running call: its whole bar, or on a phone's
 * one row End alone.
 */
export type CallInBox = "bar" | "end";

/**
 * How many boxes the person can see now show the running call, and how much of
 * it: one in every tile on screen that shows the chat the call was placed from.
 */
const useCallBoxesOnScreen = create<Readonly<Record<CallInBox, number>>>(
  () => ({ bar: 0, end: 0 }),
);

function addToCount(shown: CallInBox, change: 1 | -1): void {
  useCallBoxesOnScreen.setState((counts) => ({
    [shown]: counts[shown] + change,
  }));
}

/**
 * Says a box shows this much of the call for as long as it is on screen; `null`
 * while it is not. A layout effect, so the header's control and the bar trade
 * places in one paint.
 */
export function useReportCallInBox(shown: CallInBox | null): void {
  useLayoutEffect(() => {
    if (shown === null) return undefined;
    addToCount(shown, 1);
    return () => addToCount(shown, -1);
  }, [shown]);
}

/** Whether a box the person can see shows any of the running call. */
export function callInBoxOnScreen(): boolean {
  const { bar, end } = useCallBoxesOnScreen.getState();
  return bar + end > 0;
}

export function useCallRunning(): boolean {
  return useVoiceSessionStore((state) => state.phase !== "idle");
}

/** Whether a call runs whose bar is nowhere on screen. */
export function useCallOffScreen(): boolean {
  const running = useCallRunning();
  const barOnScreen = useCallBoxesOnScreen(({ bar }) => bar > 0);
  return running && !barOnScreen;
}

/** Whether a call runs that no box on screen can end. */
export function useCallEndOffScreen(): boolean {
  const offScreen = useCallOffScreen();
  const endOnScreen = useCallBoxesOnScreen(({ end }) => end > 0);
  return offScreen && !endOnScreen;
}
