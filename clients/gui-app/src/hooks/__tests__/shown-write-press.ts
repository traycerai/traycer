import { PressLegs, type WritePress } from "@/hooks/use-write-press";

/** A press with no sign-in to end, whose notice shows; fresh legs each call. */
export function shownWritePress(): WritePress {
  return {
    signIn: null,
    notice: { shows: () => true, hold: () => undefined },
    legs: new PressLegs(),
  };
}
