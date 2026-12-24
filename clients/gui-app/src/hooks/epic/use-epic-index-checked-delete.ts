import { useLayoutEffect, useRef } from "react";
import { useMutation } from "@tanstack/react-query";
import type { HostClient } from "@traycer-clients/shared/host-client/host-client";
import {
  isTransientHostRpcFailure,
  mayHaveReachedHost,
  toHostRpcError,
  type HostRpcError,
} from "@traycer-clients/shared/host-transport/host-messenger";
import { DEFAULT_TRANSPORT_RETRY_POLICY } from "@traycer-clients/shared/host-transport/retrying-messenger";
import { guardHostDispatch } from "@traycer/protocol/host-transport/dispatch-lifetime";
import { isTargetAnswer } from "@traycer/protocol/host-transport/remote/rpc-types";
import {
  EPIC_INDEX_DELETE_RECEIPT_RETENTION_MS,
  type EpicIndexDeleteSubtreeRequest,
  type EpicIndexDeleteSubtreeResponse,
} from "@traycer/protocol/host/epic/index-delete";
import {
  dispatchHostMutation,
  type UseHostMutationOptions,
} from "@/hooks/host/use-host-query";
import {
  useWritePress,
  writePressEnded,
  writePressTold,
  type WritePress,
} from "@/hooks/use-write-press";
import type { HostRpcRegistry } from "@/lib/host";
import { hostWriteFailureOutcome } from "@/lib/host/host-write-outcome";
import { mapWithConcurrency } from "@/lib/map-with-concurrency";
import type { ArtifactIndexSession } from "@/stores/epics/artifact-index/artifact-index-session";
import { epicIndexConfirmationOf } from "./use-epic-index-question";
import type { EpicIndexSummaryAuthority } from "./use-epic-index-selection-summary";
import { useEpicSessionHostClient } from "./use-epic-session-host-client";

const DELETE_SUBTREE = "epic.index.deleteSubtree";
const PENDING: EpicIndexDeleteSubtreeResponse = { outcome: "pending" };

interface ReceiptStart {
  readonly wall: number;
  readonly monotonic: number;
}

interface CheckedDelete {
  readonly request: EpicIndexDeleteSubtreeRequest;
  readonly requester: HostClient<HostRpcRegistry>;
  readonly isCurrent: () => boolean;
  firstSend: ReceiptStart | null;
}

type CheckedTarget = Pick<
  EpicIndexDeleteSubtreeRequest,
  "artifactId" | "subtreeToken"
>;

interface CheckedBatch {
  readonly epicId: string;
  readonly hostId: string;
  readonly requester: HostClient<HostRpcRegistry>;
  readonly isCurrent: () => boolean;
  readonly press: WritePress;
  readonly targets: readonly CheckedTarget[];
}

export type EpicIndexCheckedDeleteResult =
  | EpicIndexDeleteSubtreeResponse
  | { readonly outcome: "refused"; readonly error: HostRpcError };

function canSend(attempt: CheckedDelete): boolean {
  if (!attempt.isCurrent()) return false;
  const start = attempt.firstSend;
  return (
    start === null ||
    (Date.now() - start.wall < EPIC_INDEX_DELETE_RECEIPT_RETENTION_MS &&
      performance.now() - start.monotonic <
        EPIC_INDEX_DELETE_RECEIPT_RETENTION_MS)
  );
}

function startReceiptWindow(attempt: CheckedDelete): void {
  attempt.firstSend ??= { wall: Date.now(), monotonic: performance.now() };
}

const dispatchOptions: Omit<
  UseHostMutationOptions<
    HostRpcRegistry,
    typeof DELETE_SUBTREE,
    unknown,
    CheckedDelete
  >,
  "options" | "followSettingsSave"
> = {
  client: (attempt) => attempt.requester,
  method: DELETE_SUBTREE,
  mapVariables: ({ request }) => request,
  dispatchSignalFor: (attempt) =>
    guardHostDispatch(AbortSignal.any([]), () => {
      if (!canSend(attempt)) return false;
      startReceiptWindow(attempt);
      return true;
    }),
};

async function sendCheckedDelete(
  batch: CheckedBatch,
  target: CheckedTarget,
): Promise<EpicIndexCheckedDeleteResult> {
  if (!batch.isCurrent()) return PENDING;
  const attempt: CheckedDelete = {
    request: {
      epicId: batch.epicId,
      artifactId: target.artifactId,
      subtreeToken: target.subtreeToken,
      actionId: crypto.randomUUID(),
    },
    requester: batch.requester,
    isCurrent: batch.isCurrent,
    firstSend: null,
  };
  let awaitingReceipt = false;
  while (canSend(attempt)) {
    try {
      const response = await dispatchHostMutation(dispatchOptions, attempt, {
        write: batch.press,
        settings: null,
      });
      if (!attempt.isCurrent()) return PENDING;
      if (response.outcome !== "pending") return response;
    } catch (cause: unknown) {
      if (!canSend(attempt)) return PENDING;
      const error = toHostRpcError(cause, DELETE_SUBTREE);
      const unknown =
        hostWriteFailureOutcome(error, batch.hostId) === "unknown";
      if (!awaitingReceipt && !unknown) return { outcome: "refused", error };
      // A lost first reply and a transient failure while asking for a known
      // receipt both leave the original action open.
      if (
        !isTransientHostRpcFailure(error) &&
        !mayHaveReachedHost(error) &&
        !(unknown && isTargetAnswer(error))
      )
        return PENDING;
    }
    awaitingReceipt = true;
    startReceiptWindow(attempt);
    await DEFAULT_TRANSPORT_RETRY_POLICY.sleep(
      DEFAULT_TRANSPORT_RETRY_POLICY.maxDelayMs,
    );
  }
  return PENDING;
}

/**
 * One press supplies the account and backend for every root and every receipt
 * ask, including roots that are still waiting for a dispatch slot.
 */
export function useEpicIndexCheckedDelete(session: ArtifactIndexSession) {
  const client = useEpicSessionHostClient();
  const takePress = useWritePress();
  const binding = useRef({ session, client });
  useLayoutEffect(() => {
    binding.current = { session, client };
  }, [session, client]);
  const isCurrent = (authority: EpicIndexSummaryAuthority): boolean =>
    binding.current.session === session &&
    binding.current.client === client &&
    client?.getActiveHostId() === authority.hostId &&
    epicIndexConfirmationOf(session) === authority.confirmation;
  const mutation = useMutation({
    mutationFn: (batch: CheckedBatch) =>
      mapWithConcurrency(batch.targets, 3, (target) =>
        sendCheckedDelete(batch, target),
      ),
    retry: false,
  });
  const deleteSubtrees = (
    authority: EpicIndexSummaryAuthority,
    targets: readonly CheckedTarget[],
  ): {
    readonly results: Promise<EpicIndexCheckedDeleteResult[]>;
    readonly isCurrent: () => boolean;
    readonly mayReport: () => boolean;
  } | null => {
    if (client === null || !isCurrent(authority)) return null;
    const press = takePress();
    const current = () => !writePressEnded(press) && isCurrent(authority);
    return {
      isCurrent: current,
      mayReport: () => writePressTold(press),
      results: mutation.mutateAsync({
        epicId: session.epicId,
        hostId: authority.hostId,
        requester: client.createRequesterForHostId(authority.hostId),
        isCurrent: current,
        press,
        targets,
      }),
    };
  };

  return { deleteSubtrees, isPending: mutation.isPending };
}
