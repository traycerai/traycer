import { useCallback, useRef, useState } from "react";
import type { StepUpCredential } from "@/lib/auth/step-up-flow";
import {
  StepUpCanceledError,
  StepUpSignInAgainError,
  type StepUpPromptPurpose,
  type StepUpPromptRequest,
} from "@/lib/auth/step-up-prompt";

/** A page's one `StepUpChallengeDialog`, and the action that waits for it. */
export interface StepUpPrompt {
  /** What the dialog asks now; `null` keeps it closed. */
  readonly request: StepUpPromptRequest | null;
  readonly ask: (purpose: StepUpPromptPurpose) => Promise<StepUpCredential>;
  readonly verified: (credential: StepUpCredential) => void;
  readonly cancel: () => void;
  /** Ends the action without a failure: the website takes it from here. */
  readonly leaveForWebsite: () => void;
}

export function useStepUpPrompt(): StepUpPrompt {
  const idRef = useRef(0);
  const [request, setRequest] = useState<StepUpPromptRequest | null>(null);
  const ask = useCallback(
    (purpose: StepUpPromptPurpose): Promise<StepUpCredential> => {
      idRef.current += 1;
      const id = idRef.current;
      return new Promise((resolve, reject) => {
        setRequest({ id, purpose, resolve, reject });
      });
    },
    [],
  );
  const verified = useCallback(
    (credential: StepUpCredential): void => {
      request?.resolve(credential);
      setRequest(null);
    },
    [request],
  );
  const reject = useCallback(
    (error: Error): void => {
      request?.reject(error);
      setRequest(null);
    },
    [request],
  );
  return {
    request,
    ask,
    verified,
    cancel: () => reject(new StepUpCanceledError()),
    leaveForWebsite: () => reject(new StepUpSignInAgainError()),
  };
}
