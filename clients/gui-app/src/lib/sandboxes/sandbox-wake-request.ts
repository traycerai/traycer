import {
  SANDBOX_ANSWER_ONCE_RECORDED_KEY,
  type SandboxSummary,
  type SandboxVerbGesture,
} from "@traycer/protocol/host/sandbox-control";
import type {
  SandboxLifecycleVerbFetchResult,
  SandboxWakeVerb,
} from "@traycer-clients/shared/host-client/sandbox-control";
import type { AuthService } from "@/lib/auth/auth-service";
import { pressSignIn } from "@/lib/auth/press-sign-in";

interface WakeRequest {
  readonly previousOperationId: string | undefined;
  readonly waitForCapacity: boolean;
  readonly current: () => boolean;
  readonly answer: Promise<SandboxLifecycleVerbFetchResult>;
}

const requests = new WeakMap<AuthService, Map<string, WakeRequest>>();

/**
 * Direct buttons and wake-before-dial can both see the same resting row. A
 * caller joins a pending request only when that request made the same
 * capacity-wait choice: the server queues only a request that opted in.
 */
export function requestSandboxWake(input: {
  readonly auth: AuthService;
  readonly row: Pick<SandboxSummary, "id" | "wakeOperationId">;
  readonly verb: SandboxWakeVerb;
  readonly gesture: SandboxVerbGesture | null;
  readonly timeoutMs: number;
  readonly waitForCapacity: boolean;
  readonly answerOnceRecorded: boolean;
}): Promise<SandboxLifecycleVerbFetchResult> {
  const { auth, row, verb, gesture, timeoutMs, waitForCapacity } = input;
  const { id: sandboxId, wakeOperationId } = row;
  const active = requests.get(auth) ?? new Map<string, WakeRequest>();
  const previous = active.get(sandboxId);
  if (
    previous?.current() &&
    previous.previousOperationId === wakeOperationId &&
    previous.waitForCapacity === waitForCapacity
  )
    return previous.answer;
  const { isCurrent } = pressSignIn(auth);
  const answer =
    waitForCapacity || input.answerOnceRecorded
      ? auth.runSandboxVerb(
          sandboxId,
          verb,
          {
            gesture,
            ...(waitForCapacity ? { waitForCapacity: true } : {}),
            ...(input.answerOnceRecorded
              ? { [SANDBOX_ANSWER_ONCE_RECORDED_KEY]: true }
              : {}),
          },
          timeoutMs,
        )
      : auth.runSandboxVerb(sandboxId, verb, gesture, timeoutMs);
  const request = {
    answer,
    current: isCurrent,
    previousOperationId: wakeOperationId,
    waitForCapacity,
  };
  active.set(sandboxId, request);
  requests.set(auth, active);
  const release = (): void => {
    if (active.get(sandboxId) === request) active.delete(sandboxId);
  };
  void answer.then(release, release);
  return answer;
}
