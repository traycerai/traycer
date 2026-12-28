import { useLayoutEffect, useRef, useSyncExternalStore } from "react";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import type { HostClient } from "@traycer-clients/shared/host-client/host-client";
import {
  isTransientHostRpcFailure,
  mayHaveReachedHost,
  toHostRpcError,
  type HostRpcError,
} from "@traycer-clients/shared/host-transport/host-messenger";
import {
  getNegotiatedHostMethods,
  subscribeNegotiatedManifests,
} from "@traycer-clients/shared/host-transport/negotiated-manifest-registry";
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
import { hostQueryKeys } from "@/lib/query-keys";
import { mapWithConcurrency } from "@/lib/map-with-concurrency";
import { isEditableRole } from "@/lib/epic-permissions";
import { useEpicPermissionRole } from "@/lib/epic-selectors";
import { useMaybeOpenEpicHandle } from "@/providers/use-open-epic-handle";
import { actingPermissionRole } from "@/stores/epics/open-epic/task-access";
import type { ArtifactIndexSession } from "@/stores/epics/artifact-index/artifact-index-session";
import { epicIndexConfirmationOf } from "./use-epic-index-question";
import type { EpicIndexSummaryAuthority } from "./use-epic-index-selection-summary";
import { useEpicSessionHostClient } from "./use-epic-session-host-client";
import {
  confirmedPinRow,
  pinRefusesDelete,
  type KnownDeleteRows,
} from "./use-index-delete-refusal";

const DELETE_SUBTREE = "epic.index.deleteSubtree";
const DELETE_ARTIFACT = "epic.deleteArtifact";

type DeleteRoute = "checked" | "legacy";

function deleteRoute(hostId: string): DeleteRoute | null {
  const methods = getNegotiatedHostMethods(hostId);
  if (methods === null) return null;
  return methods.has(DELETE_SUBTREE) ? "checked" : "legacy";
}
const PENDING: EpicIndexDeleteSubtreeResponse = { outcome: "pending" };

interface ReceiptStart {
  readonly wall: number;
  readonly monotonic: number;
}

interface CheckedDelete {
  readonly request: EpicIndexDeleteSubtreeRequest;
  readonly requester: HostClient<HostRpcRegistry>;
  readonly isCurrent: () => boolean;
  readonly mayEdit: () => boolean;
  readonly identityIsCurrent: (() => boolean) | undefined;
  firstSend: ReceiptStart | null;
  /** Set once the computer may have the action, so a send asks for its receipt. */
  awaitingReceipt: boolean;
}

interface CheckedTarget {
  readonly artifactId: EpicIndexDeleteSubtreeRequest["artifactId"];
  readonly subtreeToken: EpicIndexDeleteSubtreeRequest["subtreeToken"];
  /**
   * Read as a checked delete first leaves. Its own effect can end the row, so
   * an ask for its receipt does not read it.
   */
  readonly identityIsCurrent?: () => boolean;
}

interface DeleteBatch {
  readonly route: DeleteRoute;
  readonly epicId: string;
  readonly hostId: string;
  readonly requester: HostClient<HostRpcRegistry>;
  readonly isCurrent: () => boolean;
  /** Only the notice may use a late reply, never a subsequent write or UI update. */
  readonly acceptsLateReceipt: () => boolean;
  /** Read at each dispatch. A reply to a request already sent stands. */
  readonly mayEdit: () => boolean;
  readonly press: WritePress;
  readonly targets: readonly {
    readonly target: CheckedTarget;
    readonly pinIsCurrent: () => boolean;
  }[];
}

export type EpicIndexCheckedDeleteResult =
  | EpicIndexDeleteSubtreeResponse
  | { readonly outcome: "deleted" }
  | { readonly outcome: "acknowledged" }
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
      if (
        !canSend(attempt) ||
        !attempt.mayEdit() ||
        (!attempt.awaitingReceipt && attempt.identityIsCurrent?.() === false)
      )
        return false;
      startReceiptWindow(attempt);
      return true;
    }),
};

/** The first failure may end the action. A lost reply keeps its receipt open. */
function checkedDeleteFailure(
  cause: unknown,
  hostId: string,
  attempt: CheckedDelete,
): EpicIndexCheckedDeleteResult | null {
  if (!canSend(attempt)) return PENDING;
  const error = toHostRpcError(cause, DELETE_SUBTREE);
  const outcome = hostWriteFailureOutcome(error, hostId);
  const unknown = outcome === "unknown";
  if (!attempt.awaitingReceipt && !unknown) {
    return outcome === "not-sent" && !attempt.mayEdit()
      ? { outcome: "changed" }
      : { outcome: "refused", error };
  }
  if (
    isTransientHostRpcFailure(error) ||
    mayHaveReachedHost(error) ||
    (unknown && isTargetAnswer(error))
  ) {
    return null;
  }
  return PENDING;
}

async function sendCheckedDelete(
  batch: DeleteBatch,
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
    mayEdit: batch.mayEdit,
    identityIsCurrent: target.identityIsCurrent,
    firstSend: null,
    awaitingReceipt: false,
  };
  while (canSend(attempt)) {
    // A refused dispatch would otherwise be asked again until the receipt ends.
    if (attempt.awaitingReceipt && !attempt.mayEdit()) return PENDING;
    try {
      const response = await dispatchHostMutation(dispatchOptions, attempt, {
        write: batch.press,
        settings: null,
      });
      if (!attempt.isCurrent())
        return response.outcome === "deleted" && batch.acceptsLateReceipt()
          ? { outcome: "acknowledged" }
          : PENDING;
      if (response.outcome !== "pending") return response;
    } catch (cause: unknown) {
      const terminal = checkedDeleteFailure(cause, batch.hostId, attempt);
      if (terminal !== null) return terminal;
    }
    attempt.awaitingReceipt = true;
    startReceiptWindow(attempt);
    await DEFAULT_TRANSPORT_RETRY_POLICY.sleep(
      DEFAULT_TRANSPORT_RETRY_POLICY.maxDelayMs,
    );
  }
  return PENDING;
}

interface LegacyDelete {
  readonly batch: DeleteBatch;
  readonly artifactId: string;
  readonly idempotencyKey: string;
  readonly pinIsCurrent: () => boolean;
}

const legacyDispatchOptions: Omit<
  UseHostMutationOptions<
    HostRpcRegistry,
    typeof DELETE_ARTIFACT,
    unknown,
    LegacyDelete
  >,
  "options" | "followSettingsSave"
> = {
  client: (attempt) => attempt.batch.requester,
  method: DELETE_ARTIFACT,
  mapVariables: ({ batch, artifactId }) => ({
    epicId: batch.epicId,
    artifactId,
  }),
  idempotencyKey: (attempt) => attempt.idempotencyKey,
  dispatchSignalFor: ({ batch, pinIsCurrent }) =>
    guardHostDispatch(
      AbortSignal.any([]),
      () => batch.isCurrent() && pinIsCurrent(),
    ),
};

async function sendLegacyDelete(
  batch: DeleteBatch,
  artifactId: string,
  pinIsCurrent: () => boolean,
): Promise<EpicIndexCheckedDeleteResult> {
  if (!batch.isCurrent()) return PENDING;
  if (!pinIsCurrent()) return { outcome: "changed" };
  try {
    const response = await dispatchHostMutation(
      legacyDispatchOptions,
      { batch, artifactId, pinIsCurrent, idempotencyKey: crypto.randomUUID() },
      { write: batch.press, settings: null },
    );
    if (!batch.isCurrent())
      return response.deleted && batch.acceptsLateReceipt()
        ? { outcome: "acknowledged" }
        : PENDING;
    return response.deleted ? { outcome: "deleted" } : { outcome: "notLive" };
  } catch (cause: unknown) {
    if (!batch.isCurrent()) return PENDING;
    const error = toHostRpcError(cause, DELETE_ARTIFACT);
    const outcome = hostWriteFailureOutcome(error, batch.hostId);
    if (outcome === "unknown") return PENDING;
    if (!pinIsCurrent() && outcome === "not-sent")
      return { outcome: "changed" };
    return { outcome: "refused", error };
  }
}

/**
 * A summary supplies a root ID. An answered pin can withdraw that evidence
 * when it contradicts the picked row, and one still unanswered in the present
 * confirmation cannot. A root that was not picked by its row is held to what
 * its pin answers at the press.
 */
function legacyPinGuard(
  session: ArtifactIndexSession,
  artifactId: string,
  picked: KnownDeleteRows,
): () => boolean {
  const row = picked.get(artifactId) ?? confirmedPinRow(session, artifactId);
  return () => !pinRefusesDelete(session, artifactId, row);
}

/**
 * One press supplies the account and backend for every root and every receipt
 * ask, including roots that are still waiting for a dispatch slot.
 */
export function useEpicIndexCheckedDelete(session: ArtifactIndexSession) {
  const client = useEpicSessionHostClient();
  const handle = useMaybeOpenEpicHandle();
  const canEdit = isEditableRole(useEpicPermissionRole());
  const mayEdit = (): boolean =>
    handle !== null &&
    isEditableRole(actingPermissionRole(handle.store.getState()));
  const takePress = useWritePress();
  const negotiatedRoute = useSyncExternalStore(
    subscribeNegotiatedManifests,
    () => {
      const hostId = client?.getActiveHostId() ?? null;
      return hostId === null ? null : deleteRoute(hostId);
    },
  );
  const queryClient = useQueryClient();
  const binding = useRef<{
    session: ArtifactIndexSession;
    client: typeof client;
  } | null>(null);
  useLayoutEffect(() => {
    binding.current = { session, client };
    return () => {
      binding.current = null;
    };
  }, [session, client]);
  const isCurrent = (authority: EpicIndexSummaryAuthority): boolean =>
    binding.current?.session === session &&
    binding.current.client === client &&
    client?.getActiveHostId() === authority.hostId &&
    epicIndexConfirmationOf(session) === authority.confirmation;
  const mutation = useMutation({
    mutationFn: (batch: DeleteBatch) =>
      mapWithConcurrency(batch.targets, 3, ({ target, pinIsCurrent }) =>
        batch.route === "checked"
          ? sendCheckedDelete(batch, target)
          : sendLegacyDelete(batch, target.artifactId, pinIsCurrent),
      ),
    onSuccess: (results, batch) => {
      if (
        batch.route === "legacy" &&
        results.some(
          (result) =>
            result.outcome === "deleted" || result.outcome === "acknowledged",
        )
      ) {
        void queryClient.invalidateQueries({
          queryKey: hostQueryKeys.methodScope(
            batch.hostId,
            "epic.deletedArtifacts.list",
          ),
        });
      }
    },
    retry: false,
  });
  const deleteSubtrees = (
    authority: EpicIndexSummaryAuthority,
    targets: readonly CheckedTarget[],
    /** The rows the person picked, for a delete that carries no token. */
    picked: KnownDeleteRows,
    legacySelectionIsCurrent: () => boolean,
  ): {
    readonly results: Promise<EpicIndexCheckedDeleteResult[]>;
    /** Only a checked delete's `notLive` proves the artifact is gone. */
    readonly checked: boolean;
    readonly isCurrent: () => boolean;
    readonly mayReport: () => boolean;
  } | null => {
    if (client === null || !mayEdit() || !isCurrent(authority)) return null;
    const route = deleteRoute(authority.hostId);
    if (route === null) return null;
    // The checked write validates the confirmed snapshot's subtree tokens.
    // The legacy write needs the original selection to remain current.
    const selectionAllowsDispatch = () =>
      route === "checked" || legacySelectionIsCurrent();
    if (!selectionAllowsDispatch()) return null;
    const authorityEpoch = session.store.getState().authorityEpoch;
    const press = takePress();
    const current = () =>
      !writePressEnded(press) &&
      isCurrent(authority) &&
      selectionAllowsDispatch() &&
      deleteRoute(authority.hostId) === route;
    return {
      checked: route === "checked",
      isCurrent: current,
      mayReport: () => writePressTold(press),
      results: mutation.mutateAsync({
        route,
        epicId: session.epicId,
        hostId: authority.hostId,
        requester: client.createRequesterForHostId(authority.hostId),
        isCurrent: current,
        // The delete can remove its own row and refresh the index before the reply.
        // Accept only the receipt. Dispatch and UI effects still require the binding.
        acceptsLateReceipt: () => {
          const index = session.store.getState();
          return (
            (binding.current === null ||
              (binding.current.session === session &&
                binding.current.client === client)) &&
            !writePressEnded(press) &&
            client.getActiveHostId() === authority.hostId &&
            index.indexConfirmed &&
            index.authorityEpoch === authorityEpoch &&
            deleteRoute(authority.hostId) === route
          );
        },
        mayEdit,
        press,
        targets: targets.map((target) => {
          const pinIsCurrent = legacyPinGuard(
            session,
            target.artifactId,
            picked,
          );
          return { target, pinIsCurrent: () => mayEdit() && pinIsCurrent() };
        }),
      }),
    };
  };

  return {
    deleteSubtrees,
    canDelete: canEdit && negotiatedRoute !== null,
    requiresCurrentSelection: negotiatedRoute === "legacy",
    isPending: mutation.isPending,
  };
}
