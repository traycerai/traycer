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
 * And whether the modal over a task's chat is up, with the call in its own
 * title row.
 */
const useCallOnScreen = create<Readonly<Record<CallInBox | "modal", number>>>(
  () => ({ bar: 0, end: 0, modal: 0 }),
);

function useCountOnScreen(shown: CallInBox | "modal" | null): void {
  useLayoutEffect(() => {
    if (shown === null) return undefined;
    const add = (change: 1 | -1): void =>
      useCallOnScreen.setState((counts) => ({
        [shown]: counts[shown] + change,
      }));
    add(1);
    return () => add(-1);
  }, [shown]);
}

/**
 * Says a box shows this much of the call for as long as it is on screen; `null`
 * while it is not. A layout effect, so the header's control and the bar trade
 * places in one paint.
 */
export function useReportCallInBox(shown: CallInBox | null): void {
  useCountOnScreen(shown);
}

/** Says the modal is on screen for as long as the caller is mounted. */
export function useReportCallInModal(): void {
  useCountOnScreen("modal");
}

/** Whether a box the person can see shows any of the running call. */
export function callInBoxOnScreen(): boolean {
  const { bar, end } = useCallOnScreen.getState();
  return bar + end > 0;
}

export function useCallRunning(): boolean {
  return useVoiceSessionStore((state) => state.phase !== "idle");
}

/** Whether a call runs whose bar is nowhere on screen. */
export function useCallBarOffScreen(): boolean {
  const running = useCallRunning();
  const barOnScreen = useCallOnScreen(({ bar }) => bar > 0);
  return running && !barOnScreen;
}

/** Whether a call runs that neither a bar on screen nor the modal shows. */
export function useCallOffScreen(): boolean {
  const barOffScreen = useCallBarOffScreen();
  const inModal = useCallOnScreen(({ modal }) => modal > 0);
  return barOffScreen && !inModal;
}

/** Whether a call runs that no box on screen can end. */
export function useCallEndOffScreen(): boolean {
  const offScreen = useCallOffScreen();
  const endOnScreen = useCallOnScreen(({ end }) => end > 0);
  return offScreen && !endOnScreen;
}
