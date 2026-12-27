import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { toast } from "sonner";
import {
  useSkillSettle,
  type SkillSettlement,
} from "@/hooks/skill-store/use-skill-store-writes";
import { toastFromAuthError } from "@/lib/auth-error-toast";
import type { ListedSkill } from "@/lib/skill-store/skill-store-answers";
import { SkillWriteUnknownError } from "@/lib/skill-store/skill-write";
import { refusalWords } from "./refusal-words";

/**
 * The decision on the review on screen. What comes of it is told in its window:
 * a notice would lie over the buttons, the next review's too, and take the next
 * press. Only once the window is closed, or something was opened over it since
 * the press, is it a notice.
 */
export function useReviewDecision(input: {
  readonly environmentId: string;
  readonly skill: ListedSkill;
  /** The page's latest opening. */
  readonly opening: number;
  /** It landed: `said` is what there is to say of it. */
  readonly onDecided: (said: string) => void;
  /** It came too late, so nothing was written, or nobody knows whether it landed. */
  readonly onUndecided: () => void;
}): {
  readonly choose: (settlement: SkillSettlement) => void;
  /** The choice that is on its way; null for none. */
  readonly pending: SkillSettlement["choice"] | null;
  /** Why the last one failed that was made in this opening. */
  readonly failure: string | null;
} {
  const { opening, onDecided, onUndecided } = input;
  const [failure, setFailure] = useState<{
    readonly opening: number;
    readonly words: string | null;
  } | null>(null);
  const isOpen = useRef(false);
  const pressedIn = useRef(opening);
  const latest = useRef(opening);
  useLayoutEffect(() => {
    latest.current = opening;
  }, [opening]);
  // From the store's answer until the lists are read again, and the window moves on.
  const untold = useRef<string | null>(null);
  useEffect(() => {
    isOpen.current = true;
    return () => {
      isOpen.current = false;
      if (untold.current !== null) toast.success(untold.current);
      untold.current = null;
    };
  }, []);
  const settle = useSkillSettle(input.environmentId, input.skill, {
    showFailure: (error, said) => {
      if (
        isOpen.current &&
        latest.current === pressedIn.current &&
        !(error instanceof SkillWriteUnknownError)
      )
        setFailure({
          opening: pressedIn.current,
          words: refusalWords(error, said),
        });
      else toastFromAuthError(error, said);
    },
    showDone: (said) => {
      if (isOpen.current) untold.current = said;
      else toast.success(said);
    },
  });
  return {
    choose: (settlement) => {
      setFailure(null);
      pressedIn.current = opening;
      settle.mutate(settlement, {
        onSuccess: () => {
          const said = untold.current;
          untold.current = null;
          if (said === null) onUndecided();
          else onDecided(said);
        },
        onError: (error) => {
          if (error instanceof SkillWriteUnknownError) onUndecided();
        },
      });
    },
    pending: settle.isPending ? settle.variables.choice : null,
    failure: failure?.opening === opening ? failure.words : null,
  };
}
