import { useState } from "react";

/**
 * A press that reads again. It is busy only for its own read, so a poll of the
 * same answer never takes the button away.
 */
export function useReadAgainPress(readAgain: () => Promise<unknown>): {
  readonly press: () => void;
  readonly working: boolean;
  /** A press has come back, and what it read still fails. */
  readonly failedAgain: boolean;
} {
  const [presses, setPresses] = useState<"none" | "working" | "back">("none");
  return {
    press: () => {
      setPresses("working");
      void readAgain().finally(() => setPresses("back"));
    },
    working: presses === "working",
    failedAgain: presses === "back",
  };
}
