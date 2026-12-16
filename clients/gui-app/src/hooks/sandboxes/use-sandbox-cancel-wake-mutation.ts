import {
  sandboxCapacityWait,
  type SandboxCancelWakeFetchResult,
} from "@traycer-clients/shared/host-client/sandbox-control";
import { useQueryClient } from "@tanstack/react-query";
import { createContext, useContext } from "react";
import { toast } from "sonner";
import {
  SANDBOX_CAPACITY_WAIT_CANCELLED,
  SANDBOX_REFUSAL_CODE_NOT_FOUND,
  SANDBOX_REFUSAL_CODE_TRANSITION_CONFLICT,
  type SandboxListResponse,
  type SandboxSummary,
} from "@traycer/protocol/host/sandbox-control";
import { usePressCapturedMutation } from "@/hooks/use-press-captured-mutation";
import {
  sandboxListQueryOptions,
  sandboxListReadSequence,
} from "@/hooks/sandboxes/use-sandbox-list-query";
import { SandboxOperationError } from "@/hooks/sandboxes/sandbox-failure-copy";
import { pressSignIn, type PressSignIn } from "@/lib/auth/press-sign-in";
import { useHostBinding } from "@/lib/host";
import { sandboxMutationKeys, sandboxQueryKeys } from "@/lib/query-keys";
import { useAuthStore } from "@/stores/auth/auth-store";

/** Only Details can display a wait newer than the list it opened over. */
export const SandboxWaitListBoundary = createContext<number | null>(null);

/** A conflict can mean that the wake started or that another operation won. */
function reportCancellation(
  row: SandboxSummary | undefined,
  operationId: string,
): void {
  if (row?.wakeOperationId === undefined) {
    toast.warning("Couldn't confirm whether the wait was cancelled.");
    return;
  }
  if (row.wakeOperationId !== operationId) {
    toast.warning("Another wake replaced this wait.");
    return;
  }
  if (row.capacityWait !== undefined)
    throw new Error("The sandbox is still waiting for capacity.");
  switch (row.state) {
    case "awake":
      toast.warning("The sandbox is already awake. It was too late to cancel.");
      return;
    case "starting":
    case "resuming":
      toast.warning("The sandbox is starting. It was too late to cancel.");
      return;
    case "released":
    case "stopped":
    case "suspended":
      if (
        row.failureCode === SANDBOX_CAPACITY_WAIT_CANCELLED ||
        (row.failureCode === null &&
          row.operation?.state === row.state &&
          row.operation.outcomeDetail === SANDBOX_CAPACITY_WAIT_CANCELLED)
      ) {
        toast.success("Capacity wait cancelled.");
        return;
      }
  }
  toast.warning("Couldn't confirm whether the wait was cancelled.");
}

/** A cancel belongs to the displayed operation, even if a new wake replaces it. */
export function useSandboxCancelWake(
  sandboxId: string,
  operationId: string,
  userId: string | null,
) {
  const client = useQueryClient();
  const binding = useHostBinding();
  const boundary = useContext(SandboxWaitListBoundary);
  return usePressCapturedMutation<void, Error, void, PressSignIn | null>(
    () => (binding === null ? null : pressSignIn(binding.auth)),
    {
      mutationKey: sandboxMutationKeys.cancelWake(
        userId,
        sandboxId,
        operationId,
      ),
      retry: false,
      mutationFn: async (_variables: void, press) => {
        if (binding === null || press === null || userId === null) return;
        const { auth } = binding;
        const current = (): boolean => {
          const viewer = useAuthStore.getState();
          return (
            press.isCurrent() &&
            viewer.status === "signed-in" &&
            viewer.contextMetadata?.userId === userId
          );
        };
        if (!current() || !auth.supportsCapacityWait()) return;
        const queryKey = sandboxQueryKeys.list(auth, userId);
        const refresh = () =>
          client.fetchQuery({
            ...sandboxListQueryOptions(auth, userId, true),
            staleTime: 0,
            retry: false,
          });
        const cached = () =>
          client.getQueryData<SandboxListResponse | null>(queryKey);
        const listedRow = (list: SandboxListResponse | null | undefined) =>
          list?.sandboxes.find((entry) => entry.id === sandboxId);
        const listedWait = (): string | undefined => {
          const list = cached();
          if (list === null || list === undefined) return undefined;
          const row = listedRow(list);
          if (row === undefined) return undefined;
          const id = sandboxCapacityWait(row)?.operationId;
          if (
            id !== operationId &&
            boundary !== null &&
            (sandboxListReadSequence(list) ?? 0) <= boundary
          )
            return undefined;
          return id;
        };
        const stillQueued = (): boolean =>
          current() && listedWait() === operationId;
        // Details can show a newer wait than the cached row. Retire reads
        // started before the displayed operation and verify its exact ID.
        const verifyWait = async (): Promise<boolean> => {
          await client.cancelQueries({ queryKey, exact: true });
          if (!current()) return false;
          if (listedWait() === undefined) await refresh();
          if (!current()) return false;
          const latest = listedWait();
          if (latest === undefined)
            throw new Error("The wait is no longer listed.");
          if (latest !== operationId) {
            // The replacement mounts a new button, so an error on the
            // original button would disappear with it.
            toast.warning("A different wait is active. Nothing was cancelled.");
            return false;
          }
          return true;
        };
        const replaced = (): boolean => {
          const id = listedRow(cached())?.wakeOperationId;
          return id !== undefined && id !== operationId;
        };
        const confirm = async (): Promise<void> => {
          // A button can disappear on the fresh answer. Report the outcome
          // from the press itself, even when its query has no observers left.
          const answer = await refresh().catch((error: unknown) => {
            if (stillQueued()) throw error;
            return undefined;
          });
          if (!current()) return;
          const latest = cached();
          const row =
            answer === latest || replaced() ? listedRow(latest) : undefined;
          reportCancellation(row, operationId);
        };
        const finish = async (result: SandboxCancelWakeFetchResult) => {
          if (!current()) return;
          // Never cancel or replace a read belonging to the next wake.
          if (!replaced())
            await client.cancelQueries({ queryKey, exact: true });
          if (!current()) return;
          const conflict =
            result.kind === "refused" &&
            result.code === SANDBOX_REFUSAL_CODE_TRANSITION_CONFLICT;
          if (!conflict && replaced()) {
            if (result.kind === "ok")
              reportCancellation(listedRow(cached()), operationId);
            return;
          }
          void binding.directory.refresh();
          if (result.kind !== "ok" && !conflict) {
            await client.invalidateQueries({ queryKey, exact: true });
            if (!current() || replaced()) return;
            if (
              result.kind === "refused" &&
              result.code === SANDBOX_REFUSAL_CODE_NOT_FOUND
            ) {
              toast.warning("This sandbox is no longer available.");
              return;
            }
            throw new SandboxOperationError(result);
          }
          await confirm();
        };
        if (listedWait() !== operationId && !(await verifyWait())) return;
        if (!stillQueued()) return;
        const result = await auth.cancelSandboxWake(sandboxId, operationId);
        await finish(result);
      },
    },
  );
}
