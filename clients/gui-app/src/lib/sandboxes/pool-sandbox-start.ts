import { toast } from "sonner";
import type {
  SandboxCreateAccepted,
  SandboxSummary,
} from "@traycer/protocol/host/sandbox-control";
import type { HostDirectoryService } from "@/lib/host";
import { sandboxFailedChatLine } from "@/lib/sandboxes/sandbox-row-lines";
import {
  toastWakeFailed,
  wakeBudgetMs,
  wakeSandboxOnPickWithNotice,
} from "@/lib/sandboxes/sandbox-wake";
import type { AttributableDurableStreamTransport } from "@/lib/host/durable-stream-transport";
import { dialableHostEndpoint } from "@/lib/host/transport-key";
import { useSelectionAuthorityStore } from "@/stores/host/selection-authority-store";
import { useAuthStore } from "@/stores/auth/auth-store";

const CREATING_POLL_INTERVAL_MS = 2_000;

interface PoolSandboxStart {
  readonly accepted: SandboxCreateAccepted;
  /** Reads the created sandbox's row; `undefined` when no answer holds it. */
  readonly readRow: () => Promise<SandboxSummary | undefined>;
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

/** The answer can come while the sandbox is still being created. */
function watchFailedCreate(
  answered: SandboxSummary,
  readRow: () => Promise<SandboxSummary | undefined>,
): { readonly answer: Promise<SandboxSummary>; readonly stop: () => void } {
  const failed = Promise.withResolvers<SandboxSummary>();
  let stopped = false;
  let timer: number | undefined;
  const check = (row: SandboxSummary | undefined): void => {
    if (stopped) return;
    if (row?.state === "failed") failed.resolve(row);
    else if (row === undefined || row.state === "creating")
      timer = window.setTimeout(() => {
        void readRow().then(check);
      }, CREATING_POLL_INTERVAL_MS);
  };
  check(answered);
  return {
    answer: failed.promise,
    stop: () => {
      stopped = true;
      clearTimeout(timer);
    },
  };
}

export async function finishPoolSandboxStart(
  input: PoolSandboxStart,
): Promise<void> {
  const { accepted, directory, current } = input;
  const { hostId, sandbox } = accepted;
  const budgetMs = wakeBudgetMs(sandbox);
  let expiresAt = Date.now() + budgetMs;
  const failure = Promise.withResolvers<() => void>();
  const startTimer = () =>
    window.setTimeout(() => failure.resolve(toastWakeFailed), budgetMs);
  let timer = startTimer();
  // A failed create never gets a route, so only its row can end this wait.
  const failedCreate = watchFailedCreate(sandbox, input.readRow);
  void failedCreate.answer.then((row) => {
    failure.resolve(() => toast.error(sandboxFailedChatLine(row)));
  });
  const signInEnded = watch<"sign-in-ended">(
    () => (current() ? null : "sign-in-ended"),
    useAuthStore.subscribe,
  );
  let transport: AttributableDurableStreamTransport | null = null;
  try {
    // A repeated create can return a sleeping sandbox. Wake it before
    // waiting for a route, since a sleeping sandbox can have none.
    let wakeRequested = false;
    let wakePending = false;
    let recheckRoute = (): void => undefined;
    const listed = watch<"dialable">(
      () => {
        const entry = directory.findById(hostId);
        if (entry === null) return null;
        if (!wakeRequested && !ready(hostId)) {
          const wake = wakeSandboxOnPickWithNotice(
            entry,
            sandbox,
            (show) => {
              if (Date.now() < expiresAt) failure.resolve(show);
            },
            current,
          );
          wakeRequested = wake !== null;
          if (wake !== null && sandbox.capacityWaitSupported === true) {
            // The wake owns the queue and launch budgets. Only start timing
            // the connection once it confirms the sandbox is awake.
            wakePending = true;
            clearTimeout(timer);
            expiresAt = Infinity;
            void wake.then((outcome) => {
              if (!current() || outcome?.kind !== "awake") {
                failure.resolve(() => undefined);
                return;
              }
              wakePending = false;
              timer = startTimer();
              recheckRoute();
            });
          }
        }
        return wakePending || dialableHostEndpoint(entry) === null
          ? null
          : "dialable";
      },
      (check) => {
        recheckRoute = check;
        const subscription = directory.onChange(check);
        return () => subscription.dispose();
      },
    );
    const route = await Promise.race([
      listed.answer,
      failure.promise,
      signInEnded.answer,
    ]).finally(listed.stop);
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
    const outcome = await Promise.race([
      connected.answer,
      failure.promise,
      signInEnded.answer,
    ]).finally(connected.stop);
    if (outcome === "sign-in-ended" || !current()) return;
    if (outcome === "ready") input.onReady();
    else outcome();
  } finally {
    signInEnded.stop();
    failedCreate.stop();
    clearTimeout(timer);
    transport?.close();
  }
}
