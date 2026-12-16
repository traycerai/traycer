import type { SandboxCreateAccepted } from "@traycer/protocol/host/sandbox-control";
import { sandboxWakeReady } from "@traycer-clients/shared/host-client/sandbox-control";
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
import { dialableHostEndpoint } from "@/lib/host/transport-key";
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

/** A ready lease can outlive the wake that made the host dialable. */
function captureWakeHandoff(
  input: PoolSandboxStart,
  interrupted: Promise<"sign-in-ended" | (() => void)>,
): ((operationId: string) => Promise<void>) | null {
  const { hostId, sandboxId, sandbox } = input.accepted;
  if (sandbox.state === "creating") return null;
  const auth = getHostBindingSnapshot()?.auth;
  if (auth === undefined) return null;
  const chosen = auth.chosenSignIn();
  const current = () =>
    input.current() &&
    getHostBindingSnapshot()?.auth === auth &&
    auth.signInCurrent(chosen);
  return async (operationId) => {
    if (!current()) return;
    // Read after the connection wait, outside any list request already in flight.
    const result = await Promise.race([
      auth.listSandboxes().catch(() => null),
      interrupted,
    ]);
    if (!current() || result === "sign-in-ended") return;
    if (typeof result === "function") {
      result();
      return;
    }
    if (result?.kind !== "ok") return;
    const row = result.response.sandboxes.find((item) => item.id === sandboxId);
    const { fleetMembership } = useSelectionAuthorityStore.getState();
    if (
      row === undefined ||
      row.hostId !== hostId ||
      row.environmentId !== sandbox.environmentId ||
      !sandboxWakeReady(row, operationId) ||
      fleetConfirmsHostAbsent(fleetMembership, hostId) ||
      !ready(hostId) ||
      dialableHostEndpoint(input.directory.findById(hostId))?.hostId !== hostId
    )
      return;
    input.onReady();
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

export async function finishPoolSandboxStart(
  input: PoolSandboxStart,
): Promise<void> {
  const { accepted, directory, current } = input;
  const { hostId, sandbox } = accepted;
  const observation = poolWakeObservation(sandbox);
  if (!current() || !acceptedHostMatches(accepted)) return;
  const budgetMs = Math.max(WAKE_TIMEOUT_MS, sandbox.wakeBudgetMs ?? 0);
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
    const handoff = captureWakeHandoff(input, interrupted);
    let wakeOperationId =
      sandbox.state === "awake" ? sandbox.wakeOperationId : undefined;
    // A repeated create can return a sleeping sandbox. Wake it before
    // waiting for a route, since a sleeping sandbox can have none.
    let wakeRequested = wakeOperationId !== undefined;
    let wakePending = false;
    let recheckRoute = (): void => undefined;
    const listed = watch<"dialable">(
      () => {
        const entry = directory.findById(hostId);
        if (entry === null && observation === null) return null;
        if (!wakeRequested && (observation !== null || !ready(hostId))) {
          const wake = wakeSandboxOnPickWithNotice(
            entry,
            sandbox,
            (show) => {
              if (Date.now() < expiresAt) failure.resolve(show);
            },
            current,
          );
          wakeRequested = wake !== null;
          if (observation !== null && wake === null) {
            failure.resolve(toastWakeFailed);
            return null;
          }
          if (
            wake !== null &&
            (observation !== null || sandbox.capacityWaitSupported === true)
          ) {
            // The wake owns the queue and launch budgets. Only start timing
            // the connection once it confirms the sandbox is awake.
            wakePending = true;
            clearTimeout(timer);
            expiresAt = Infinity;
            void wake.then((outcome) => {
              if (
                !current() ||
                outcome?.kind !== "awake" ||
                (observation === "join" &&
                  sandbox.wakeOperationId !== undefined &&
                  outcome.wakeOperationId !== sandbox.wakeOperationId) ||
                (observation === "check" &&
                  (outcome.wakeOperationId === undefined ||
                    outcome.wakeOperationId === sandbox.wakeOperationId) &&
                  getHostBindingSnapshot()?.auth.supportsCapacityWait() ===
                    true)
              ) {
                failure.resolve(() => undefined);
                return;
              }
              wakeOperationId = outcome.wakeOperationId;
              wakePending = false;
              timer = startTimer();
              recheckRoute();
            });
          }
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
    else if (wakeOperationId === undefined) input.onReady();
    else await handoff?.(wakeOperationId);
  } finally {
    signInEnded.stop();
    clearTimeout(timer);
    transport?.close();
  }
}
