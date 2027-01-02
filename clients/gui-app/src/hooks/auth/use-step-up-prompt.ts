import { useCallback, useEffect, useRef, useState } from "react";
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
  /** Ends as a cancel once the page is gone, also when it is asked later. */
  readonly ask: (purpose: StepUpPromptPurpose) => Promise<StepUpCredential>;
  readonly verified: (credential: StepUpCredential) => void;
  readonly cancel: () => void;
  /** Ends the action without a failure: the website takes it from here. */
  readonly leaveForWebsite: () => void;
}

export function useStepUpPrompt(): StepUpPrompt {
  const idRef = useRef(0);
  const openRef = useRef(false);
  const waitingRef = useRef<StepUpPromptRequest | null>(null);
  const [request, setRequest] = useState<StepUpPromptRequest | null>(null);
  const ask = useCallback(
    (purpose: StepUpPromptPurpose): Promise<StepUpCredential> => {
      if (!openRef.current) return Promise.reject(new StepUpCanceledError());
      idRef.current += 1;
      const id = idRef.current;
      return new Promise((resolve, reject) => {
        waitingRef.current = { id, purpose, resolve, reject };
        setRequest(waitingRef.current);
      });
    },
    [],
  );
  const settle = useCallback(
    (answer: (waiting: StepUpPromptRequest) => void): void => {
      const waiting = waitingRef.current;
      waitingRef.current = null;
      setRequest(null);
      if (waiting !== null) answer(waiting);
    },
    [],
  );
  const verified = useCallback(
    (credential: StepUpCredential): void =>
      settle((waiting) => waiting.resolve(credential)),
    [settle],
  );
  const cancel = useCallback(
    (): void => settle((waiting) => waiting.reject(new StepUpCanceledError())),
    [settle],
  );
  const leaveForWebsite = useCallback(
    (): void =>
      settle((waiting) => waiting.reject(new StepUpSignInAgainError())),
    [settle],
  );
  useEffect(() => {
    openRef.current = true;
    return () => {
      openRef.current = false;
      cancel();
    };
  }, [cancel]);
  return { request, ask, verified, cancel, leaveForWebsite };
}
