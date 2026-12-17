import type { QueryClient } from "@tanstack/react-query";
import type { HostClient } from "@traycer-clients/shared/host-client/host-client";
import type {
  RequestOfMethod,
  ResponseOfMethod,
} from "@traycer-clients/shared/host-transport/host-messenger";
import type { HostRpcRegistry } from "@traycer/protocol/host/index";
import { guardHostDispatch } from "@traycer/protocol/host-transport/dispatch-lifetime";
import { v4 as uuidv4 } from "uuid";
import { hostQueryOptions } from "@/hooks/host/use-host-queries";
import { readHostReadiness } from "@/hooks/host/use-reactive-host-readiness";

/**
 * How long a clone's settings-only retry waits on reads for the source chat's
 * run settings, counted once per computer: one deadline from the click for
 * everything asked of the source (its stored tuple, and the account list that
 * identifies its sign-in), and one from the retry for everything asked of the
 * target (its harness catalog and account list, asked together).
 *
 * The retry exists because the history copy could not be served, so these
 * reads are a bonus, never a gate. A healthy computer answers each of them
 * well under a second; one that has not answered after this long is treated
 * as having nothing to say, so a slow or half-dead computer can never hold
 * the clone.
 */
export const CLONE_SETTINGS_READ_BUDGET_MS = 5_000;

export interface CloneReadDeadline {
  readonly signal: AbortSignal;
  readonly expiresAt: number;
}

/**
 * The monotonic expiration bounds acceptance even when the timer task is
 * delayed. The signal ends pending work on expiration or cancellation.
 */
export function cloneReadDeadline(cancel: AbortSignal): CloneReadDeadline {
  const deadline = new AbortController();
  const expiresAt = performance.now() + CLONE_SETTINGS_READ_BUDGET_MS;
  const end = (): void => {
    clearTimeout(timer);
    cancel.removeEventListener("abort", end);
    deadline.abort();
  };
  const timer = setTimeout(end, CLONE_SETTINGS_READ_BUDGET_MS);
  cancel.addEventListener("abort", end);
  if (cancel.aborted) end();
  return { signal: deadline.signal, expiresAt };
}

function beforeCloneReadDeadline(deadline: CloneReadDeadline): boolean {
  return !deadline.signal.aborted && performance.now() < deadline.expiresAt;
}

/**
 * `read`'s answer when it settles before `deadline` ends, else `null`. Never
 * rejects: a failed or late answer is dropped, not surfaced.
 */
export function readBeforeDeadline<T>(
  read: Promise<T>,
  deadline: CloneReadDeadline,
): Promise<T | null> {
  return new Promise<T | null>((resolve) => {
    const onEnd = (): void => resolve(null);
    deadline.signal.addEventListener("abort", onEnd);
    // Handled before the deadline is checked, so a read that rejects after an
    // already-ended deadline settled this never surfaces as unhandled.
    read.then(
      (value) => {
        deadline.signal.removeEventListener("abort", onEnd);
        resolve(beforeCloneReadDeadline(deadline) ? value : null);
      },
      () => {
        deadline.signal.removeEventListener("abort", onEnd);
        resolve(null);
      },
    );
    if (!beforeCloneReadDeadline(deadline)) resolve(null);
  });
}

type CloneHostReadMethod =
  | "epic.getChatRunSettings"
  | "agent.gui.listHarnesses"
  | "providers.list";

interface CloneHostReadInput<Method extends CloneHostReadMethod> {
  readonly client: HostClient<HostRpcRegistry> | null;
  readonly hostId: string;
  readonly method: Method;
  readonly params: RequestOfMethod<HostRpcRegistry, Method>;
  readonly deadline: CloneReadDeadline;
}

export type ReadCloneHostSettings = <Method extends CloneHostReadMethod>(
  input: CloneHostReadInput<Method>,
) => Promise<ResponseOfMethod<HostRpcRegistry, Method> | null>;

/** Each click owns its own Query entries and scheduler jobs. A clone's
 * lifetime and credential guard must apply even if an ordinary read of the
 * same method and params is already queued. */
export function createCloneSettingsReader(
  queryClient: QueryClient,
  viewerUserId: string,
  cancel: AbortSignal,
): ReadCloneHostSettings {
  const cloneId = uuidv4();
  const operationScope = ["clone", viewerUserId, cloneId];
  return async <Method extends CloneHostReadMethod>({
    client,
    hostId,
    method,
    params,
    deadline,
  }: CloneHostReadInput<Method>) => {
    const signal = AbortSignal.any([cancel, deadline.signal]);
    const bound = { ...deadline, signal };
    if (client === null || !beforeCloneReadDeadline(bound)) return null;
    const readiness = readHostReadiness(client);
    if (
      !readiness.canExecute ||
      readiness.hostId !== hostId ||
      readiness.requestContextUserId !== viewerUserId
    )
      return null;
    const isCurrent = (): boolean =>
      beforeCloneReadDeadline(bound) &&
      client.getActiveHostId() === hostId &&
      client.getRequestContextUserId() === viewerUserId;

    const request = {
      method,
      params,
      operationScope,
      copyReadRetryId: cloneId,
      dispatchSignal: guardHostDispatch(signal, isCurrent),
    };
    const options = hostQueryOptions<
      HostRpcRegistry,
      Method,
      ResponseOfMethod<HostRpcRegistry, Method>
    >(
      {
        client,
        requests: [request],
        cacheKeyIdentity: undefined,
        options: { networkMode: "always", poll: false, gcTime: 0 },
        preflight: () => {
          if (!isCurrent()) throw new Error("Clone read is no longer current");
        },
        mapResponse: ({ response }) => response,
      },
      request,
      { readiness, servedByCloud: false },
      queryClient,
    );
    try {
      const answer = await readBeforeDeadline(
        queryClient.fetchQuery({ ...options, retry: false }),
        bound,
      );
      return isCurrent() ? answer : null;
    } finally {
      queryClient.removeQueries({ queryKey: options.queryKey, exact: true });
    }
  };
}
