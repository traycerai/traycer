import { anyAbortSignal } from "../auth/request-abort";
import {
  hostWithdrawal,
  withHostWithdrawal,
} from "@traycer/protocol/host-transport/dispatch-lifetime";
import { HOST_BINDING_DISPLACED } from "./host-binding-authority-error";
import {
  getLatestContract,
  type VersionedRpcRegistry,
} from "@traycer/protocol/framework/index";
import type { UnaryCallerContract } from "@traycer/protocol/host-transport/remote/rpc-types";
import type {
  HostRequestAuthority,
  RequestOfMethod,
  RequiredHostMethodVersion,
  ResponseOfMethod,
} from "../host-transport/host-messenger";
import type {
  RpcSchedulingMode,
  RpcSchedulingPolicy,
} from "./rpc-scheduling-policy";

export type HostRequestControlFlowReason =
  | "waiter-cancelled"
  | "request-superseded"
  | "authority-superseded"
  | "coordinator-disposed";

/** Expected local request control flow, deliberately distinct from HostRpcError. */
export class HostRequestControlFlowError extends Error {
  readonly reason: HostRequestControlFlowReason;

  constructor(reason: HostRequestControlFlowReason) {
    super(`Host request ${reason.replaceAll("-", " ")}`);
    this.name = "HostRequestControlFlowError";
    this.reason = reason;
  }
}

export function isHostRequestControlFlowError(
  error: unknown,
): error is HostRequestControlFlowError {
  return error instanceof HostRequestControlFlowError;
}

/** Exact GUI authority identity used for latest-tail replacement decisions. */
export interface HostRequestAuthorityDomain {
  readonly bindingToken: object;
  readonly requestContext: object;
}

export interface HostRequestCoordinatorOptions<
  Registry extends VersionedRpcRegistry,
> {
  readonly registry: Registry;
  readonly schedulingPolicy: RpcSchedulingPolicy<Registry>;
}

/** Opaque snapshot of read jobs superseded by one host/context transition. */
export interface HostTransitionAbortSnapshot {
  readonly token: object;
}

export type HostCallerContract =
  | (UnaryCallerContract & {
      readonly requiredHostMethodVersion: RequiredHostMethodVersion | null;
    })
  | { readonly requiredHostMethodVersion: RequiredHostMethodVersion };

interface HostRequestLifetimes {
  readonly context: AbortSignal;
  readonly dispatch: AbortSignal | undefined;
}

export interface HostRequestSubmission<
  Registry extends VersionedRpcRegistry,
  Method extends keyof Registry & string,
> {
  readonly hostId: string;
  readonly userId: string;
  readonly method: Method;
  readonly params: RequestOfMethod<Registry, Method>;
  readonly callerContract?: HostCallerContract;
  readonly copyReadRetryId?: string | undefined;
  readonly authority: HostRequestAuthority;
  readonly authorityDomain: HostRequestAuthorityDomain;
  readonly lifetimes?: HostRequestLifetimes;
  readonly signal: AbortSignal | undefined;
  readonly execute: (
    authority: HostRequestAuthority,
  ) => Promise<ResponseOfMethod<Registry, Method>>;
}

interface HostRequestWaiter<Response> {
  readonly promise: Promise<Response>;
  readonly signal: AbortSignal | undefined;
  settled: boolean;
  resolve(value: Response): void;
  reject(reason: unknown): void;
  detachAbortListener(): void;
}

interface HostRequestJob {
  readonly mode: RpcSchedulingMode;
  readonly releaseOnCancel: boolean;
  readonly requestKey: string;
  readonly authority: HostRequestAuthority;
  readonly authorityDomain: HostRequestAuthorityDomain;
  readonly lifetimes: HostRequestLifetimes | undefined;
  readonly controller: AbortController;
  readonly execute: (authority: HostRequestAuthority) => Promise<unknown>;
  readonly waiters: Set<HostRequestWaiter<never>>;
  started: boolean;
}

interface HostRequestQueue {
  active: HostRequestJob | null;
  readonly queued: HostRequestJob[];
}

interface HostTransitionJobSnapshot {
  readonly key: string;
  readonly queue: HostRequestQueue;
  readonly job: HostRequestJob;
}

/**
 * Renderer-local coordinator for unary RPCs. It deliberately owns no cache,
 * directory, or transport state: callers capture authority and provide the
 * frozen raw dispatch closure for every submitted job.
 */
export class HostRequestCoordinator<Registry extends VersionedRpcRegistry> {
  private readonly registry: Registry;
  private readonly schedulingPolicy: RpcSchedulingPolicy<Registry>;
  private readonly queues = new Map<string, HostRequestQueue>();
  private readonly transitionSnapshots = new Map<
    object,
    readonly HostTransitionJobSnapshot[]
  >();
  private readonly disposalController = new AbortController();
  private disposed = false;

  constructor(options: HostRequestCoordinatorOptions<Registry>) {
    this.registry = options.registry;
    this.schedulingPolicy = options.schedulingPolicy;
  }

  request<Method extends keyof Registry & string>(
    submission: HostRequestSubmission<Registry, Method>,
  ): Promise<ResponseOfMethod<Registry, Method>> {
    if (this.disposed) {
      return Promise.reject(
        new HostRequestControlFlowError("coordinator-disposed"),
      );
    }

    const keys = this.keysFor(
      submission.method,
      submission.params,
      submission.hostId,
      submission.userId,
      submission.callerContract,
    );
    const key = copyReadQueueKey(
      keys,
      submission.method,
      submission.copyReadRetryId,
    );
    const mode = keys.mode;
    const waiter = createWaiter<ResponseOfMethod<Registry, Method>>(
      submission.signal,
    );
    if (waiter.settled) {
      return waiter.promise;
    }

    const queue = this.queues.get(key) ?? { active: null, queued: [] };
    this.queues.set(key, queue);
    const job = this.selectJob(
      queue,
      mode,
      submission.authorityDomain,
      keys.requestKey,
    );
    if (job !== null) {
      this.attachWaiter(key, queue, job, waiter);
      return waiter.promise;
    }

    const next = this.createJob(mode, submission, keys.requestKey);
    this.attachWaiter(key, queue, next, waiter);
    this.enqueue(queue, next);
    if (mode === "newest") this.replaceActive(key, queue, next);
    this.drain(key, queue);
    return waiter.promise;
  }

  /**
   * Captures the read jobs that existed when a host/context transition began.
   * The caller must later apply this snapshot after cancelling that host's
   * Query scope, so work submitted while cancellation is in flight is spared.
   */
  snapshotHostTransition(hostId: string): HostTransitionAbortSnapshot {
    const prefix = `[${JSON.stringify(hostId)},`;
    return this.snapshotTransition((key) => key.startsWith(prefix));
  }

  /**
   * {@link snapshotHostTransition} for EVERY host this coordinator serves.
   *
   * An identity transition is not a statement about one host: the request
   * context is shared by every requester the client hands out, so work issued
   * under the outgoing credential is stale wherever it was aimed. This is
   * what the per-host snapshot became when the active slot was deleted
   * (redesign D17 / P4.2) - there is no privileged host left to name, and
   * naming one was always the narrower claim.
   */
  snapshotAllTransitions(): HostTransitionAbortSnapshot {
    return this.snapshotTransition(() => true);
  }

  private snapshotTransition(
    matches: (key: string) => boolean,
  ): HostTransitionAbortSnapshot {
    const token = {};
    const jobs: HostTransitionJobSnapshot[] = [];
    for (const [key, queue] of this.queues) {
      if (!matches(key)) {
        continue;
      }
      if (queue.active !== null && queue.active.mode !== "fifo") {
        jobs.push({ key, queue, job: queue.active });
      }
      for (const job of queue.queued) {
        if (job.mode !== "fifo") {
          jobs.push({ key, queue, job });
        }
      }
    }
    this.transitionSnapshots.set(token, jobs);
    return { token };
  }

  /**
   * Settles only the transition snapshot: FIFO commands are never captured,
   * and reads submitted after the transition began cannot be aborted here.
   */
  abortHostTransition(snapshot: HostTransitionAbortSnapshot): void {
    const jobs = this.transitionSnapshots.get(snapshot.token);
    if (jobs === undefined) {
      return;
    }
    this.transitionSnapshots.delete(snapshot.token);
    for (const { key, queue, job } of jobs) {
      if (queue.active === job) {
        this.settleJobControlFlow(job, "authority-superseded");
        job.controller.abort("host-authority-replaced");
      } else if (queue.queued.includes(job)) {
        this.settleJobControlFlow(job, "authority-superseded");
        removeFromArray(queue.queued, job);
      }
      this.removeQueueWhenDrained(key, queue);
    }
  }

  /** Applies the safe transition behavior immediately for direct callers. */
  abortHost(hostId: string): void {
    this.abortHostTransition(this.snapshotHostTransition(hostId));
  }

  /**
   * Cancels one active read after its exact TanStack Query was cancelled.
   * Unlike a host transition, this deliberately frees the current key's raw
   * slot so a just-invalidated latest tail can issue fresh data.
   */
  cancelActiveRead<Method extends keyof Registry & string>(
    hostId: string,
    userId: string,
    method: Method,
    params: RequestOfMethod<Registry, Method>,
  ): void {
    const key = this.keyFor(method, params, hostId, userId);
    const active = this.queues.get(key)?.active;
    if (active === null || active === undefined || active.mode === "fifo") {
      return;
    }
    this.settleJobControlFlow(active, "waiter-cancelled");
    active.controller.abort("query-read-cancelled");
  }

  dispose(): void {
    if (this.disposed) {
      return;
    }
    this.disposed = true;
    this.disposalController.abort("host-request-coordinator-disposed");
    this.transitionSnapshots.clear();
    for (const queue of this.queues.values()) {
      if (queue.active !== null) {
        queue.active.controller.abort("host-request-coordinator-disposed");
        this.settleJobControlFlow(queue.active, "coordinator-disposed");
      }
      this.supersedeQueuedJobs(queue, "coordinator-disposed");
    }
    this.queues.clear();
  }

  /** Exposed for deterministic coordinator tests; no key content is logged. */
  schedulingKeyFor<Method extends keyof Registry & string>(
    hostId: string,
    userId: string,
    method: Method,
    params: RequestOfMethod<Registry, Method>,
  ): string {
    return this.keyFor(method, params, hostId, userId);
  }

  private keyFor<Method extends keyof Registry & string>(
    method: Method,
    params: RequestOfMethod<Registry, Method>,
    hostId: string,
    userId: string,
  ): string {
    return this.keysFor(method, params, hostId, userId, undefined).queueKey;
  }

  private keysFor<Method extends keyof Registry & string>(
    method: Method,
    params: RequestOfMethod<Registry, Method>,
    hostId: string,
    userId: string,
    callerContract: HostCallerContract | undefined,
  ): {
    readonly queueKey: string;
    readonly requestKey: string;
    readonly mode: RpcSchedulingMode;
  } {
    const methodRegistry = this.registry[method];
    const version =
      callerContract !== undefined && "callerVersion" in callerContract
        ? callerContract.callerVersion
        : undefined;
    const contract =
      version === undefined
        ? getLatestContract(methodRegistry, undefined)
        : methodRegistry[version.major]?.versions[version.minor]?.contract;
    if (contract === undefined) {
      throw new Error(
        `Caller contract is unavailable for host method '${method}'`,
      );
    }
    const parsed = contract.requestSchema.parse(params);
    const requestKey = stableWireJson(parsed);
    const mode = this.schedulingPolicy.modeFor(method, params);
    const scope =
      mode === "latest"
        ? this.schedulingPolicy.latestScopeFor?.(method, params)
        : undefined;
    return {
      queueKey: JSON.stringify([
        hostId,
        userId,
        method,
        ...(callerContract !== undefined &&
        ("callerVersion" in callerContract || mode === "join")
          ? [callerContract]
          : []),
        scope === undefined
          ? requestKey
          : { latestScope: stableWireJson(scope) },
      ]),
      requestKey,
      mode,
    };
  }

  private selectJob(
    queue: HostRequestQueue,
    mode: RpcSchedulingMode,
    domain: HostRequestAuthorityDomain,
    requestKey: string,
  ): HostRequestJob | null {
    if (mode === "fifo" || mode === "newest") {
      return null;
    }
    if (mode === "latest") {
      const tail = queue.queued[0];
      if (tail === undefined) {
        return null;
      }
      const sameDomain = sameAuthorityDomain(tail.authorityDomain, domain);
      if (sameDomain && tail.requestKey === requestKey) {
        return tail;
      }
      this.settleJobControlFlow(
        tail,
        sameDomain ? "request-superseded" : "authority-superseded",
      );
      queue.queued.length = 0;
      return null;
    }

    // An active job whose own controller was aborted is not joined. Nobody is
    // waiting on it any more - its last waiter detached, or its read was
    // cancelled - and it stays active only until its raw call settles, which
    // a transport that cannot recall a sent request (the remote session) does
    // when the host answers. Attached to it, this request would be handed an
    // answer to a request its caller never made: for `providers.awaitLogin`,
    // the end of the sign-in attempt the caller had just cancelled. It goes
    // behind that job instead: onto the queued tail when there is one, else
    // as a job of its own.
    if (
      queue.active !== null &&
      !queue.active.controller.signal.aborted &&
      sameAuthorityDomain(queue.active.authorityDomain, domain)
    ) {
      return queue.active;
    }
    const tail = queue.queued.at(-1);
    return tail !== undefined &&
      sameAuthorityDomain(tail.authorityDomain, domain)
      ? tail
      : null;
  }

  private createJob<Method extends keyof Registry & string>(
    mode: RpcSchedulingMode,
    submission: HostRequestSubmission<Registry, Method>,
    requestKey: string,
  ): HostRequestJob {
    return {
      mode,
      releaseOnCancel:
        mode === "latest" &&
        this.schedulingPolicy.releaseCancelledLatestRead?.(
          submission.method,
        ) === true,
      requestKey,
      authority: submission.authority,
      authorityDomain: submission.authorityDomain,
      lifetimes: submission.lifetimes,
      controller: new AbortController(),
      execute: submission.execute,
      waiters: new Set(),
      started: false,
    };
  }

  private enqueue(queue: HostRequestQueue, job: HostRequestJob): void {
    queue.queued.push(job);
  }

  /** Gives `next` the active job's place, and its callers of the same sign-in. */
  private replaceActive(
    key: string,
    queue: HostRequestQueue,
    next: HostRequestJob,
  ): void {
    const { active } = queue;
    if (active === null) return;
    if (sameAuthorityDomain(active.authorityDomain, next.authorityDomain)) {
      for (const waiter of active.waiters) {
        // Answered already, by a request that is just ending.
        if (waiter.settled) continue;
        waiter.detachAbortListener();
        this.attachWaiter(key, queue, next, waiter);
      }
      active.waiters.clear();
    } else {
      this.settleJobControlFlow(active, "authority-superseded");
    }
    queue.active = null;
    active.controller.abort("newer-request-sent");
  }

  private attachWaiter<Response>(
    key: string,
    queue: HostRequestQueue,
    job: HostRequestJob,
    waiter: HostRequestWaiter<Response>,
  ): void {
    const erasedWaiter = waiter as HostRequestWaiter<never>;
    job.waiters.add(erasedWaiter);
    if (waiter.signal === undefined) {
      return;
    }
    const abort = (): void => {
      this.settleWaiterControlFlow(erasedWaiter, "waiter-cancelled");
      job.waiters.delete(erasedWaiter);
      if (!job.started && job.waiters.size === 0 && job.mode !== "fifo") {
        removeFromArray(queue.queued, job);
        this.removeQueueWhenDrained(key, queue);
        return;
      }
      if (job.started && job.waiters.size === 0 && job.mode !== "fifo") {
        job.controller.abort("last-cancelable-waiter-detached");
        if (job.releaseOnCancel && queue.active === job) {
          // A sent call may stay pending at the transport until its deadline.
          // Its late completion no longer owns this queue's active slot.
          queue.active = null;
          this.drain(key, queue);
        }
      }
    };
    waiter.signal.addEventListener("abort", abort, { once: true });
    waiter.detachAbortListener = (): void => {
      waiter.signal?.removeEventListener("abort", abort);
    };
    if (waiter.signal.aborted) {
      abort();
    }
  }

  private drain(key: string, queue: HostRequestQueue): void {
    if (this.disposed || queue.active !== null) {
      return;
    }
    const job = queue.queued.shift();
    if (job === undefined) {
      this.removeQueueWhenDrained(key, queue);
      return;
    }
    queue.active = job;
    job.started = true;
    // Only a dispatched job needs listeners. Joined and discarded submissions
    // never attach, and the job's finally releases even long-lived sources.
    const combined = combineAbortSignals(
      job.authority.abortSignal,
      [
        job.lifetimes?.context,
        this.disposalController.signal,
        job.controller.signal,
      ],
      job.lifetimes?.dispatch,
    );
    const authority: HostRequestAuthority = {
      ...job.authority,
      abortSignal: combined.signal,
    };
    const fail = (error: unknown): void => {
      for (const waiter of job.waiters) {
        this.settleWaiterError(waiter, error);
      }
    };
    const finish = (): void => {
      combined.dispose();
      job.waiters.clear();
      if (queue.active === job) {
        queue.active = null;
        this.drain(key, queue);
      }
    };
    let execution: Promise<unknown>;
    try {
      execution = job.execute(authority);
    } catch (error) {
      // A dispatch guard can throw before there is a promise to observe.
      fail(error);
      finish();
      return;
    }
    void execution
      .then((value) => {
        for (const waiter of job.waiters) {
          this.settleWaiterSuccess(waiter, value as never);
        }
      })
      .catch(fail)
      .finally(finish);
  }

  private settleJobControlFlow(
    job: HostRequestJob,
    reason: HostRequestControlFlowReason,
  ): void {
    for (const waiter of job.waiters) {
      this.settleWaiterControlFlow(waiter, reason);
    }
    job.waiters.clear();
  }

  private supersedeQueuedJobs(
    queue: HostRequestQueue,
    reason: HostRequestControlFlowReason,
  ): void {
    for (const job of queue.queued) {
      this.settleJobControlFlow(job, reason);
    }
    queue.queued.length = 0;
  }

  private settleWaiterSuccess(
    waiter: HostRequestWaiter<never>,
    value: never,
  ): void {
    if (waiter.settled) {
      return;
    }
    waiter.settled = true;
    waiter.detachAbortListener();
    waiter.resolve(value);
  }

  private settleWaiterError(
    waiter: HostRequestWaiter<never>,
    error: unknown,
  ): void {
    if (waiter.settled) {
      return;
    }
    waiter.settled = true;
    waiter.detachAbortListener();
    waiter.reject(error);
  }

  private settleWaiterControlFlow(
    waiter: HostRequestWaiter<never>,
    reason: HostRequestControlFlowReason,
  ): void {
    this.settleWaiterError(waiter, new HostRequestControlFlowError(reason));
  }

  private removeQueueWhenDrained(key: string, queue: HostRequestQueue): void {
    if (queue.active === null && queue.queued.length === 0) {
      this.queues.delete(key);
    }
  }
}

// A stalled copy can outlive its retry, and a clone's reads have their own
// dispatch guard and deadline. Keep the authority prefix for host transitions
// and leave writes on their original queue.
function copyReadQueueKey(
  keys: { readonly mode: RpcSchedulingMode; readonly queueKey: string },
  method: string,
  retryId: string | undefined,
): string {
  if (retryId === undefined || keys.mode !== "latest") return keys.queueKey;
  switch (method) {
    case "epic.resolveCloudChatHead":
    case "epic.readCloudChatPart":
    case "epic.listCloudChatPayloads":
    case "epic.chatReplicaRead":
    case "epic.getChatRunSettings":
    case "agent.gui.listHarnesses":
    case "providers.list":
      return `${keys.queueKey}:${retryId}`;
    default:
      return keys.queueKey;
  }
}

function createWaiter<Response>(
  signal: AbortSignal | undefined,
): HostRequestWaiter<Response> {
  let resolvePromise: (value: Response) => void = () => undefined;
  let rejectPromise: (reason: unknown) => void = () => undefined;
  const waiter: HostRequestWaiter<Response> = {
    promise: new Promise<Response>((resolve, reject) => {
      resolvePromise = resolve;
      rejectPromise = reject;
    }),
    signal,
    settled: false,
    resolve: (value) => resolvePromise(value),
    reject: (reason) => rejectPromise(reason),
    detachAbortListener: () => undefined,
  };
  if (signal?.aborted) {
    waiter.settled = true;
    waiter.reject(new HostRequestControlFlowError("waiter-cancelled"));
  }
  return waiter;
}

function stableWireJson(value: unknown): string {
  return JSON.stringify(normalizeWireValue(value, new Set()));
}

function normalizeWireValue(value: unknown, ancestors: Set<object>): unknown {
  if (
    value === null ||
    typeof value === "string" ||
    typeof value === "boolean"
  ) {
    return value;
  }
  if (typeof value === "number") {
    if (!Number.isFinite(value)) {
      throw new TypeError(
        "Host request params must contain finite JSON numbers",
      );
    }
    return value;
  }
  if (value === undefined) {
    return undefined;
  }
  if (
    typeof value === "bigint" ||
    typeof value === "function" ||
    typeof value === "symbol"
  ) {
    throw new TypeError("Host request params must be JSON wire values");
  }
  if (typeof value !== "object") {
    throw new TypeError("Host request params must be JSON wire values");
  }
  if (ancestors.has(value)) {
    throw new TypeError("Host request params cannot contain cycles");
  }
  ancestors.add(value);
  try {
    if (Array.isArray(value)) {
      return value.map((entry) => {
        const normalized = normalizeWireValue(entry, ancestors);
        return normalized === undefined ? null : normalized;
      });
    }
    if (
      Object.getPrototypeOf(value) !== Object.prototype &&
      Object.getPrototypeOf(value) !== null
    ) {
      throw new TypeError(
        "Host request params must contain plain JSON objects",
      );
    }
    return Object.fromEntries(
      Object.keys(value)
        .sort()
        .flatMap((key) => {
          const normalized = normalizeWireValue(
            Reflect.get(value, key),
            ancestors,
          );
          return normalized === undefined ? [] : [[key, normalized]];
        }),
    );
  } finally {
    ancestors.delete(value);
  }
}

function sameAuthorityDomain(
  left: HostRequestAuthorityDomain,
  right: HostRequestAuthorityDomain,
): boolean {
  return (
    left.bindingToken === right.bindingToken &&
    left.requestContext === right.requestContext
  );
}

function removeFromArray<Value>(values: Value[], value: Value): void {
  const index = values.indexOf(value);
  if (index !== -1) {
    values.splice(index, 1);
  }
}

function combineAbortSignals(
  binding: AbortSignal,
  cancellations: readonly (AbortSignal | undefined)[],
  dispatch: AbortSignal | undefined,
): {
  readonly signal: AbortSignal;
  dispose(): void;
} {
  const controller = new AbortController();
  const signals = [binding, ...cancellations];
  // A cancelled transport may stay pending until its deadline. Once a
  // source wins, the others no longer need to retain this job's listeners.
  function dispose(): void {
    dispatch?.removeEventListener("abort", abortDispatch);
    for (const signal of signals) {
      signal?.removeEventListener("abort", abort);
    }
  }
  function abort(): void {
    // AbortSignal keeps the first reason. Preserve later cancellation
    // independently when a route change is the first thing to stop dispatch.
    const withdrawal = hostWithdrawal(binding);
    if (binding.reason === HOST_BINDING_DISPLACED && withdrawal) {
      const remaining = [withdrawal, ...cancellations, dispatch].filter(
        (signal) => signal !== undefined,
      );
      withHostWithdrawal(controller.signal, anyAbortSignal(remaining));
    }
    dispose();
    // A queued caller can receive the reason directly. Keep its AbortError.
    controller.abort();
  }
  // Dispatch cancellation carries the caller's own reason.
  function abortDispatch(): void {
    dispose();
    controller.abort(dispatch?.reason);
  }
  for (const signal of signals) {
    if (signal === undefined) continue;
    if (signal.aborted) {
      abort();
      break;
    }
    signal.addEventListener("abort", abort, { once: true });
  }
  if (dispatch !== undefined && !controller.signal.aborted) {
    if (dispatch.aborted) abortDispatch();
    else dispatch.addEventListener("abort", abortDispatch, { once: true });
  }
  return { signal: controller.signal, dispose };
}
