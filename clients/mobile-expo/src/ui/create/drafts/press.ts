import { PressLegs, type WritePress } from "@/hooks/use-write-press";
import { pressSignIn } from "@/lib/auth/press-sign-in";
import { authService } from "../../auth/session";

/** The sign-in a press was made on, which its Undo must still be. */
export function takePress(): WritePress {
  return {
    signIn: pressSignIn(authService),
    notice: { shows: () => true, hold: () => undefined },
    legs: new PressLegs(),
  };
}
