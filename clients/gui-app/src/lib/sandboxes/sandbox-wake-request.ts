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
  readonly current: () => boolean;
  readonly answer: Promise<SandboxLifecycleVerbFetchResult>;
}

interface WakeRequestSlot {
  early: WakeRequest | null;
  full: WakeRequest | null;
}

/** Pending requests, per sandbox and capacity-wait choice. */
const requests = new WeakMap<AuthService, Map<string, WakeRequestSlot>>();

function requestKey(sandboxId: string, waitForCapacity: boolean): string {
  return JSON.stringify([sandboxId, waitForCapacity]);
}

function matchingRequest(
  request: WakeRequest | null,
  wakeOperationId: string | undefined,
): WakeRequest | null {
  return request !== null &&
    request.current() &&
    request.previousOperationId === wakeOperationId
    ? request
    : null;
}

/** Whether a request with this capacity-wait choice is unanswered for the sandbox. */
export function sandboxWakeRequestPending(
  auth: AuthService,
  sandboxId: string,
  waitForCapacity: boolean,
): boolean {
  const slot = requests.get(auth)?.get(requestKey(sandboxId, waitForCapacity));
  return (
    slot !== undefined &&
    (slot.early?.current() === true || slot.full?.current() === true)
  );
}

/**
 * Direct buttons and wake-before-dial can both see the same resting row. A
 * caller joins a pending request only when that request made the same
 * capacity-wait choice: the server queues only a request that opted in. A
 * press that asks the server to answer once the transition is recorded sends
 * its own request when the pending one did not ask for that early answer,
 * without replacing that pending request; a caller that does not ask for the
 * early answer reuses an early-answer request already in flight or the pending
 * non-early request.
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
  const active = requests.get(auth) ?? new Map<string, WakeRequestSlot>();
  const key = requestKey(sandboxId, waitForCapacity);
  const existing = active.get(key);
  const early = matchingRequest(existing?.early ?? null, wakeOperationId);
  const shared = answerOnceRecorded
    ? early
    : (early ?? matchingRequest(existing?.full ?? null, wakeOperationId));
  if (shared !== null) return shared.answer;
  const { isCurrent } = pressSignIn(auth);
  const answer = sendWakeRequest(auth, sandboxId, verb, {
    gesture,
    timeoutMs,
    waitForCapacity,
    answerOnceRecorded,
  });
  const request: WakeRequest = {
    answer,
    current: isCurrent,
    previousOperationId: wakeOperationId,
  };
  const slot: WakeRequestSlot = existing ?? { early: null, full: null };
  if (answerOnceRecorded) slot.early = request;
  else slot.full = request;
  active.set(key, slot);
  requests.set(auth, active);
  const release = (): void => {
    releaseWakeSlot(active, key, slot, request);
  };
  void answer.then(release, release);
  return answer;
}

function sendWakeRequest(
  auth: AuthService,
  sandboxId: string,
  verb: SandboxWakeVerb,
  options: {
    readonly gesture: SandboxVerbGesture | null;
    readonly timeoutMs: number;
    readonly waitForCapacity: boolean;
    readonly answerOnceRecorded: boolean;
  },
): Promise<SandboxLifecycleVerbFetchResult> {
  const { gesture, timeoutMs, waitForCapacity, answerOnceRecorded } = options;
  if (!waitForCapacity && !answerOnceRecorded) {
    return auth.runSandboxVerb(sandboxId, verb, gesture, timeoutMs);
  }
  return auth.runSandboxVerb(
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
  );
}

function releaseWakeSlot(
  active: Map<string, WakeRequestSlot>,
  key: string,
  slot: WakeRequestSlot,
  request: WakeRequest,
): void {
  if (slot.early === request) slot.early = null;
  if (slot.full === request) slot.full = null;
  if (slot.early === null && slot.full === null && active.get(key) === slot) {
    active.delete(key);
  }
}
