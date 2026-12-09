import type { ChosenSignIn } from "@/lib/auth/auth-service";
import { useAuthStore } from "@/stores/auth/auth-store";

/** The part of a host binding a press reads: the sign-in it was pressed on. */
export interface EndablePressBinding {
  readonly auth: {
    readonly chosenSignIn: () => ChosenSignIn;
    readonly signInCurrent: (chosen: ChosenSignIn) => boolean;
  };
  /** Ends every press made so far, the same account staying on its page. */
  readonly endOnSameAccount: () => void;
  /** Ends every press made so far, another account now on the page. */
  readonly endOnAnotherAccount: () => void;
}

/**
 * A sign-in whose end a test chooses, with `user-a` on the page. A press made
 * on it shows its notice after `endOnSameAccount` and hides it after
 * `endOnAnotherAccount`, through the real notice.
 */
export function createEndablePressBinding(): EndablePressBinding {
  useAuthStore.setState({
    status: "signed-in",
    contextMetadata: { userId: "user-a", username: "user-a" },
  });
  let era = 0;
  return {
    auth: {
      chosenSignIn: () => ({
        identityGeneration: era,
        accountGeneration: era,
        sessionFamily: null,
        userId: "user-a",
      }),
      signInCurrent: (chosen) => chosen.identityGeneration === era,
    },
    endOnSameAccount: () => {
      era += 1;
    },
    endOnAnotherAccount: () => {
      era += 1;
      useAuthStore.setState({
        contextMetadata: { userId: "user-b", username: "user-b" },
      });
    },
  };
}
