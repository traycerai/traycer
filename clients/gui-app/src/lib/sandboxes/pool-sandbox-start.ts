import type {
  SandboxCreateAccepted,
  SandboxSummary,
} from "@traycer/protocol/host/sandbox-control";
import {
  releaseSandboxAction,
  type SandboxAction,
} from "@traycer-clients/shared/host-client/sandbox-action";
import { fleetConfirmsHostAbsent } from "@traycer-clients/shared/host-selection/selection-authority-contract";
import type { HostDirectoryService } from "@/lib/host";
import { getHostBindingSnapshot } from "@/lib/host/runtime";
import {
  poolWakeObservation,
  toastWakeFailed,
  WAKE_TIMEOUT_MS,
  wakeSandboxOnPickWithNotice,
} from "@/lib/sandboxes/sandbox-wake";
import type { AttributableDurableStreamTransport } from "@/lib/host/durable-stream-transport";
import {
  dialableHostEndpoint,
  hostTransportKey,
} from "@/lib/host/transport-key";
import { useSelectionAuthorityStore } from "@/stores/host/selection-authority-store";
import { useAuthStore } from "@/stores/auth/auth-store";

interface PoolSandboxStart {
  readonly accepted: SandboxCreateAccepted;
  readonly directory: Pick<HostDirectoryService, "findById" | "onChange">;
  readonly current: () => boolean;
  readonly openTransport: (
    hostId: string,
  ) => AttributableDurableStreamTransport;
  readonly onReady: () => void;
}

function ready(hostId: string): boolean {
  return useSelectionAuthorityStore
    .getState()
    .leases.some(
      (lease) => lease.hostId === hostId && lease.status === "ready",
    );
}

/** Losing and regaining the same host during a read still retires that read. */
function watchAttachment(input: PoolSandboxStart) {
  const { hostId } = input.accepted;
  const transport = () => {
    const entry = input.directory.findById(hostId);
    return entry?.hostId === hostId ? hostTransportKey(entry) : null;
  };
  const original = transport();
  let lost = false;
  const current = () => {
    const { attached, fleetMembership } = useSelectionAuthorityStore.getState();
    return (
      !lost &&
      attached &&
      ready(hostId) &&
      !fleetConfirmsHostAbsent(fleetMembership, hostId) &&
      original !== null &&
      transport() === original
    );
  };
  const change = watch<"detached">(
    () => {
      if (current()) return null;
      lost = true;
      return "detached";
    },
    (check) => {
      const unsubscribe = useSelectionAuthorityStore.subscribe(check);
      const subscription = input.directory.onChange(check);
      return () => {
        unsubscribe();
        subscription.dispose();
      };
    },
  );
  return { ...change, current };
}

/** A ready lease can outlive the wake that made the host dialable. */
function captureWakeHandoff(
  input: PoolSandboxStart,
  interrupted: Promise<"sign-in-ended" | (() => void)>,
  expired: () => boolean,
): ((operationId: string | undefined) => Promise<void>) | null {
  const { hostId, sandboxId, sandbox } = input.accepted;
  const auth = getHostBindingSnapshot()?.auth;
  if (auth === undefined) return null;
  const chosen = auth.chosenSignIn();
  const current = () =>
    input.current() &&
    getHostBindingSnapshot()?.auth === auth &&
    auth.signInCurrent(chosen);
  return async (operationId) => {
    if (!current()) return;
    const attachment = watchAttachment(input);
    const action: SandboxAction = {
      sandboxId,
      hostId,
      environmentId: sandbox.environmentId,
      operationId,
      current: () => current() && attachment.current(),
      expired,
    };
    try {
      if (!action.current()) return;
      // Read after the connection wait, outside any list request already in flight.
      const result = await Promise.race([
        auth.listSandboxes().catch(() => null),
        interrupted,
        attachment.answer,
      ]);
      if (!action.current() || typeof result === "string") return;
      if (typeof result === "function") {
        result();
        return;
      }
      if (result?.kind !== "ok" || expired()) {
        toastWakeFailed();
        return;
      }
      const row = result.response.sandboxes.find(
        (item) => item.id === sandboxId,
      );
      if (releaseSandboxAction(action, row)) input.onReady();
    } finally {
      attachment.stop();
    }
  };
}

function watch<T>(
  read: () => T | null,
  subscribe: (check: () => void) => () => void,
): { readonly answer: Promise<T>; readonly stop: () => void } {
  let stop = (): void => undefined;
  const answer = new Promise<T>((resolve) => {
    const check = (): void => {
      const found = read();
      if (found !== null) resolve(found);
    };
    stop = subscribe(check);
    check();
  });
  return { answer, stop };
}

function acceptedHostMatches({
  sandbox,
  hostId,
  sandboxId,
}: SandboxCreateAccepted): boolean {
  return sandbox.id === sandboxId && sandbox.hostId === hostId;
}

/** Fresh Create and an already-running legacy host have no wake to observe. */
function needsOnlyConnection(sandbox: SandboxSummary): boolean {
  return (
    sandbox.wakeOperationId === undefined &&
    sandbox.capacityWait === undefined &&
    !sandbox.frozen &&
    (sandbox.state === "creating" ||
      (sandbox.state === "awake" && sandbox.guestConfigured !== false))
  );
}

export async function finishPoolSandboxStart(
  input: PoolSandboxStart,
): Promise<void> {
  const { accepted, directory, current } = input;
  const { hostId, sandbox } = accepted;
  const observation = poolWakeObservation(sandbox);
  if (!current() || !acceptedHostMatches(accepted)) return;
  const budgetMs = initialWakeBudget(sandbox);
  let expiresAt = Date.now() + budgetMs;
  const failure = Promise.withResolvers<() => void>();
  const startTimer = () =>
    window.setTimeout(() => failure.resolve(toastWakeFailed), budgetMs);
  let timer = startTimer();
  const signInEnded = watch<"sign-in-ended">(
    () => (current() ? null : "sign-in-ended"),
    useAuthStore.subscribe,
  );
  let transport: AttributableDurableStreamTransport | null = null;
  try {
    const interrupted = Promise.race([failure.promise, signInEnded.answer]);
    const connectionOnly = needsOnlyConnection(sandbox);
    const handoff = connectionOnly
      ? null
      : captureWakeHandoff(input, interrupted, () => Date.now() >= expiresAt);
    let wakeOperationId =
      sandbox.state === "awake" ? sandbox.wakeOperationId : undefined;
    // A repeated create can return a sleeping sandbox. Wake it before
    // waiting for a route, since a sleeping sandbox can have none.
    let wakeRequested = connectionOnly || sandbox.state === "awake";
    let wakePending = false;
    let recheckRoute = (): void => undefined;
    const listed = watch<"dialable">(
      () => {
        const entry = directory.findById(hostId);
        if (entry === null && observation === null) return null;
        if (!wakeRequested) {
          const wake = wakeSandboxOnPickWithNotice(
            entry,
            sandbox,
            (show) => {
              if (Date.now() < expiresAt) failure.resolve(show);
            },
            current,
          );
          wakeRequested = true;
          wakePending = true;
          if (wake === null) {
            failure.resolve(toastWakeFailed);
            return null;
          }
          // The wake owns the queue and launch budgets. Only start timing
          // the connection once it confirms the sandbox is awake.
          clearTimeout(timer);
          expiresAt = Infinity;
          void wake.then((outcome) => {
            if (
              !current() ||
              outcome?.kind !== "awake" ||
              (observation === "join" &&
                outcome.wakeOperationId !== sandbox.wakeOperationId) ||
              (observation === "check" &&
                (outcome.wakeOperationId === undefined ||
                  outcome.wakeOperationId === sandbox.wakeOperationId) &&
                getHostBindingSnapshot()?.auth.supportsCapacityWait() === true)
            ) {
              failure.resolve(() => undefined);
              return;
            }
            wakeOperationId = outcome.wakeOperationId;
            wakePending = false;
            expiresAt = Date.now() + budgetMs;
            timer = startTimer();
            recheckRoute();
          });
        }
        return wakePending ||
          entry === null ||
          dialableHostEndpoint(entry) === null
          ? null
          : "dialable";
      },
      (check) => {
        recheckRoute = check;
        const subscription = directory.onChange(check);
        return () => subscription.dispose();
      },
    );
    const route = await Promise.race([listed.answer, interrupted]).finally(
      listed.stop,
    );
    if (route === "sign-in-ended" || !current()) return;
    if (route !== "dialable") {
      route();
      return;
    }

    // Keep a session until the requesting surface can open its own connection.
    if (!ready(hostId)) transport = input.openTransport(hostId);
    const connected = watch<"ready">(
      () => (ready(hostId) ? "ready" : null),
      useSelectionAuthorityStore.subscribe,
    );
    const outcome = await Promise.race([connected.answer, interrupted]).finally(
      connected.stop,
    );
    if (outcome === "sign-in-ended" || !current()) return;
    if (outcome !== "ready") outcome();
    else if (connectionOnly) input.onReady();
    else await handoff?.(wakeOperationId);
  } finally {
    signInEnded.stop();
    clearTimeout(timer);
    transport?.close();
  }
}

function initialWakeBudget(sandbox: SandboxSummary) {
  return Math.max(WAKE_TIMEOUT_MS, sandbox.wakeBudgetMs ?? 0);
}
