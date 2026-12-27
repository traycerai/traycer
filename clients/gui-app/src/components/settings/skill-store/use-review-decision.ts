import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { toast } from "sonner";
import {
  useSkillSettle,
  type SkillSettlement,
} from "@/hooks/skill-store/use-skill-store-writes";
import { toastFromAuthError } from "@/lib/auth-error-toast";
import type {
  ListedSkill,
  WaitingChange,
} from "@/lib/skill-store/skill-store-answers";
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
  /** The one of the skill's waiting changes that is on screen. */
  readonly change: WaitingChange;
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
  /** Why the last one failed, where it was made in this opening and is about the change on screen. */
  readonly failure: string | null;
} {
  const { opening, onDecided, onUndecided } = input;
  const [failure, setFailure] = useState<{
    readonly opening: number;
    /** The version that was to be approved; null for a decline, which is of all that wait. */
    readonly about: string | null;
    readonly words: string | null;
  } | null>(null);
  const isOpen = useRef(false);
  const pressed = useRef<{
    readonly opening: number;
    readonly about: string | null;
  }>({ opening, about: null });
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
        latest.current === pressed.current.opening &&
        !(error instanceof SkillWriteUnknownError)
      )
        setFailure({ ...pressed.current, words: refusalWords(error, said) });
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
      pressed.current = {
        opening,
        about:
          settlement.choice === "accept" ? settlement.change.version : null,
      };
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
    failure:
      failure?.opening === opening &&
      (failure.about === null || failure.about === input.change.version)
        ? failure.words
        : null,
  };
}
