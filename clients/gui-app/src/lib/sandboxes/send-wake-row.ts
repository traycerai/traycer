import type { QueryClient } from "@tanstack/react-query";
import type {
  SandboxSummary,
  SandboxListResponse,
} from "@traycer/protocol/host/sandbox-control";
import {
  publishReadySandboxRow,
  type SandboxRowReadAuth,
  type SandboxSingleRowAnswer,
} from "@/hooks/sandboxes/use-sandbox-list-query";
import * as setup from "@/hooks/sandboxes/use-sandbox-setup-held";
import { sandboxQueryKeys } from "@/lib/query-keys";
import { signedInUserId } from "./sandbox-account-fence";
import { isDocumentVisible } from "@/lib/dom/document-visibility";
import { holdConnectedDoorbell } from "@/lib/host/connected-doorbell";
import { ringHoldsFor } from "@/hooks/host/use-cloud-recovery-ring";

interface ReadyTarget {
  readonly boundary: number;
  readonly sandboxId: string;
  readonly hostId: string;
  /** Only a new Create has no wake operation. */
  readonly operationId: string | null;
  readonly transition: number;
}

interface ReadyWait extends ReadyTarget {
  readonly current: boolean;
  readonly visible: boolean;
  readonly signedIn: boolean;
  readonly idle: boolean;
  readonly unchanged: boolean;
  readonly sequence: number;
  readonly latest: number;
  readonly deadline: number;
}

export function tryAcceptReadyRow(
  row: SandboxSummary,
  wait: ReadyWait,
  now: number,
): boolean {
  return [
    wait.current,
    wait.visible,
    wait.signedIn,
    wait.idle,
    wait.unchanged,
    now < wait.deadline,
    wait.sequence >= wait.boundary,
    wait.sequence === wait.latest,
    row.id === wait.sandboxId,
    row.hostId === wait.hostId,
    (row.wakeOperationId ?? null) === wait.operationId,
    row.lastTransitionAt >= wait.transition,
    row.state === "awake",
    row.phase === "ready",
    row.guestConfigured === true,
    !row.frozen,
    row.failureCode === null,
    row.guestConfigFailureReason === null,
    !row.capacityWait,
    !row.rateLimit,
  ].every(Boolean);
}

export interface ReadyAnswer {
  readonly answer: SandboxSingleRowAnswer;
  readonly trigger: "probe" | "recovered";
}

interface ReadyListener extends ReadyTarget {
  readonly client: QueryClient;
  readonly auth: SandboxRowReadAuth;
  readonly userId: string | null;
  readonly current: () => boolean;
  readonly deadline: number;
  readonly accept: (result: ReadyAnswer) => void;
}

const pending = new WeakMap<QueryClient, Set<string>>();

/** Coalesce competing signals without joining or superseding an ordinary
 * query. A caller can't use a reply dispatched before its own signal. */
function single(input: ReadyListener, hash: string) {
  const { client, auth, sandboxId } = input;
  if (!auth.getSandbox) return null;
  const reads = pending.get(client) ?? new Set<string>();
  if (reads.has(hash)) return null;
  pending.set(client, reads);
  reads.add(hash);
  const boundary = setup.sandboxListReadBoundary();
  return {
    boundary,
    sentAt: Date.now(),
    result: auth
      .getSandbox(sandboxId)
      .then((reply) => (reply.kind === "ok" ? reply.sandbox : null))
      .catch(() => null)
      .finally(() => {
        reads.delete(hash);
      }),
  };
}

export function watchSendWakeRow(
  input: ReadyListener,
  mode: "wake" | "create" | "timed",
) {
  const { client, auth, userId, sandboxId, hostId } = input;
  const key = sandboxQueryKeys.row(auth, userId, sandboxId);
  const listKey = sandboxQueryKeys.list(auth, userId);
  const { queryHash } = client.defaultQueryOptions({ queryKey: key });
  const lifetime = setup.captureSandboxSetupLifetime();
  const signedIn = () => lifetime() && signedInUserId() === userId;
  const inactive = (queryKey: readonly unknown[]) =>
    (client.getQueryState(queryKey)?.fetchStatus ?? "idle") === "idle";
  const idle = () => inactive(key) && inactive(listKey);
  let closed = false;
  let queued = false;

  const current = () => !closed && input.current();
  const canStart = () =>
    current() &&
    isDocumentVisible() &&
    signedIn() &&
    idle() &&
    performance.now() < input.deadline;
  async function read(trigger: ReadyAnswer["trigger"]) {
    if (!canStart()) return;
    const previous = client.getQueryData<SandboxSingleRowAnswer | null>(key);
    const list = client.getQueryData<SandboxListResponse | null>(listKey);
    const request = single(input, queryHash);
    if (!request) return;
    const row = await request.result;

    if (!row) return;
    const listed = list?.sandboxes.find((item) => item.id === sandboxId);
    const wait: ReadyWait = {
      ...input,
      current: current(),
      signedIn: signedIn(),
      visible: isDocumentVisible(),
      idle: idle(),
      unchanged:
        client.getQueryData(key) === previous &&
        client.getQueryData(listKey) === list,
      transition: Math.max(
        input.transition,
        previous?.row?.lastTransitionAt ?? 0,
        listed?.lastTransitionAt ?? 0,
      ),
      sequence: request.boundary,
      boundary: input.boundary,
      latest: setup.sandboxListReadBoundary(),
    };
    if (!tryAcceptReadyRow(row, wait, performance.now())) return;
    closed = true;
    const answer = {
      kind: "row",
      row,
      sequence: setup.nextListRead(),
      sentAt: request.sentAt,
    } as const;
    // Claim the pause before publishing a setup stamp can wake its
    // ordinary listener. Promise continuations see both caches updated.
    input.accept({ trigger, answer });
    publishReadySandboxRow(client, key, listKey, answer);
  }
  function ring() {
    if (queued || closed || !isDocumentVisible()) return;
    queued = true;
    queueMicrotask(() => {
      queued = false;
      void read("recovered");
    });
  }
  const off =
    mode === "wake"
      ? holdConnectedDoorbell(client, hostId, ring)
      : ringHoldsFor(client).watch(hostId, ring);
  const timer =
    mode === "timed" ? window.setTimeout(() => void read("probe"), 400) : null;
  return () => {
    closed = true;
    if (timer !== null) clearTimeout(timer);
    off();
  };
}
