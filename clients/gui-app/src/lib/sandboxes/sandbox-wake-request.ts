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
  readonly answerOnceRecorded: boolean;
  readonly current: () => boolean;
  readonly answer: Promise<SandboxLifecycleVerbFetchResult>;
}

/** Pending requests, one per sandbox and capacity-wait choice. */
const requests = new WeakMap<AuthService, Map<string, WakeRequest>>();

function requestKey(sandboxId: string, waitForCapacity: boolean): string {
  return JSON.stringify([sandboxId, waitForCapacity]);
}

/** Whether a request with this capacity-wait choice is unanswered for the sandbox. */
export function sandboxWakeRequestPending(
  auth: AuthService,
  sandboxId: string,
  waitForCapacity: boolean,
): boolean {
  return (
    requests
      .get(auth)
      ?.get(requestKey(sandboxId, waitForCapacity))
      ?.current() === true
  );
}

/**
 * Direct buttons and wake-before-dial can both see the same resting row. A
 * caller joins a pending request only when that request made the same
 * capacity-wait choice: the server queues only a request that opted in. A
 * press that asks the server to answer once the transition is recorded sends
 * its own request when the pending one did not ask for that early answer; a
 * caller that does not ask for the early answer still reuses an early-answer
 * request already in flight.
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
  const {
    auth,
    row,
    verb,
    gesture,
    timeoutMs,
    waitForCapacity,
    answerOnceRecorded,
  } = input;
  const { id: sandboxId, wakeOperationId } = row;
  const active = requests.get(auth) ?? new Map<string, WakeRequest>();
  const key = requestKey(sandboxId, waitForCapacity);
  const previous = active.get(key);
  if (
    previous?.current() &&
    previous.previousOperationId === wakeOperationId &&
    (!answerOnceRecorded || previous.answerOnceRecorded)
  )
    return previous.answer;
  const { isCurrent } = pressSignIn(auth);
  const answer =
    waitForCapacity || answerOnceRecorded
      ? auth.runSandboxVerb(
          sandboxId,
          verb,
          {
            gesture,
            ...(waitForCapacity ? { waitForCapacity: true } : {}),
            ...(answerOnceRecorded
              ? { [SANDBOX_ANSWER_ONCE_RECORDED_KEY]: true }
              : {}),
          },
          timeoutMs,
        )
      : auth.runSandboxVerb(sandboxId, verb, gesture, timeoutMs);
  const request: WakeRequest = {
    answer,
    answerOnceRecorded,
    current: isCurrent,
    previousOperationId: wakeOperationId,
  };
  active.set(key, request);
  requests.set(auth, active);
  const release = (): void => {
    if (active.get(key) === request) active.delete(key);
  };
  void answer.then(release, release);
  return answer;
}
