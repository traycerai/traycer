import { usePressCapturedMutation } from "@/hooks/use-press-captured-mutation";
import {
  onWritePress,
  useWritePress,
  type WritePress,
} from "@/hooks/use-write-press";
import type { UseMutationResult } from "@tanstack/react-query";
import type { StepUpChallengeResponse } from "@traycer/protocol/auth/devices-sessions";
import type {
  RetainedStepUpVerifyResponse,
  StepUpChallengeFetchResult,
  RetainedStepUpVerifyFetchResult,
} from "@traycer-clients/shared/auth/devices-sessions-fetcher";
import type { StepUpPurpose } from "@traycer-clients/shared/auth/step-up-holder";
import { useHostBinding } from "@/lib/host";
import { authMutationKeys } from "@/lib/query-keys";

// The server counts these for everyone behind one network address.
const TOO_MANY_REQUESTS = "Too many requests. Wait a moment and try again.";

function unwrapStepUpChallengeResult(
  result: StepUpChallengeFetchResult,
): StepUpChallengeResponse {
  if (result.kind === "ok") {
    return result.response;
  }
  if (result.kind === "unauthorized") {
    throw new Error("Sign in again to verify this action.");
  }
  if (result.kind === "too-many-requests") {
    throw new Error(TOO_MANY_REQUESTS);
  }
  throw new Error("Couldn't send a verification code. Try again.");
}

function unwrapStepUpVerifyResult(
  result: RetainedStepUpVerifyFetchResult,
): RetainedStepUpVerifyResponse {
  if (result.kind === "ok") {
    return result.response;
  }
  if (result.kind === "invalid") {
    throw new Error("Invalid or expired verification code.");
  }
  if (result.kind === "unauthorized") {
    throw new Error("Sign in again to verify this action.");
  }
  if (result.kind === "too-many-requests") {
    throw new Error(TOO_MANY_REQUESTS);
  }
  throw new Error("Couldn't verify that code. Try again.");
}

export function useAuthRequestStepUpChallenge(): UseMutationResult<
  StepUpChallengeResponse,
  Error,
  StepUpPurpose
> {
  const binding = useHostBinding();
  const press = useWritePress();
  return usePressCapturedMutation(press, {
    mutationKey: authMutationKeys.requestStepUpChallenge(),
    mutationFn: (purpose: StepUpPurpose, write: WritePress) =>
      onWritePress(
        write,
        "stepUp.request",
        "Couldn't send a verification code. Try again.",
        async (): Promise<StepUpChallengeResponse> => {
          if (binding === null) {
            throw new Error("Sign in again to verify this action.");
          }
          return unwrapStepUpChallengeResult(
            await binding.auth.requestStepUpChallenge(purpose),
          );
        },
      ),
  });
}

export function useAuthVerifyStepUpChallenge(
  readCode: () => string,
  clearCodeInput: () => void,
): UseMutationResult<RetainedStepUpVerifyResponse, Error, void> {
  const binding = useHostBinding();
  const press = useWritePress();
  return usePressCapturedMutation(press, {
    mutationKey: authMutationKeys.verifyStepUpChallenge(),
    onSettled: clearCodeInput,
    mutationFn: (_variables: void, write: WritePress) =>
      onWritePress(
        write,
        "stepUp.verify",
        "Couldn't verify that code. Try again.",
        async (): Promise<RetainedStepUpVerifyResponse> => {
          if (binding === null) {
            throw new Error("Sign in again to verify this action.");
          }
          return unwrapStepUpVerifyResult(
            await binding.auth.verifyStepUpChallenge(readCode()),
          );
        },
      ),
  });
}
