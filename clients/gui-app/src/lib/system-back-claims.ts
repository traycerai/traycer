import { createContext, use, useEffect, useEffectEvent } from "react";

/**
 * What the phone's Back answers inside the screen before it leaves it
 * (`use-system-back.ts`): a remote page's text selection, an unsent comment,
 * the previous page of an artifact. Whatever shows one claims Back here with
 * the step it takes; the most recent claim answers.
 */
interface SystemBackClaim {
  readonly step: () => void;
  /** Asked as Back is pressed: whether it is for the part that claims it. */
  readonly takesBack: () => boolean;
}

const claims: SystemBackClaim[] = [];

/** Claims Back until the returned release runs. */
function claimSystemBack(claim: SystemBackClaim): () => void {
  claims.push(claim);
  return () => {
    const index = claims.lastIndexOf(claim);
    if (index >= 0) claims.splice(index, 1);
  };
}

/** Takes the most recent claimed step; false when nothing claims Back. */
export function answerClaimedSystemBack(): boolean {
  const claim = claims.findLast(({ takesBack }) => takesBack());
  if (claim === undefined) return false;
  claim.step();
  return true;
}

/**
 * Whether Back is for this part of the screen, asked as it is pressed: of two
 * tiles side by side, it is for the one the person is in.
 */
export const TakesSystemBackContext = createContext<() => boolean>(() => true);

/** Claims Back for as long as `active`. */
export function useSystemBackClaim(active: boolean, step: () => void): void {
  const takesBack = useEffectEvent(use(TakesSystemBackContext));
  const takeStep = useEffectEvent(step);
  useEffect(() => {
    if (!active) return undefined;
    return claimSystemBack({
      step: () => takeStep(),
      takesBack: () => takesBack(),
    });
  }, [active]);
}
