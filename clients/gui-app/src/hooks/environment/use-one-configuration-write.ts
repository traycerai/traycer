import { useCallback } from "react";
import type {
  UseMutateAsyncFunction,
  UseMutateFunction,
  UseMutationResult,
} from "@tanstack/react-query";
import { useWriteSlot } from "@/hooks/use-write-slot";

/**
 * One configuration write at a time, claimed synchronously before
 * `usePressCapturedMutation` resets its observer. A second press while the
 * slot is held rejects without touching that observer, so it cannot send a
 * second CAS PUT. Rendered `isPending` is not the guard.
 */
export function useOneConfigurationWrite<
  TData,
  TError extends Error,
  TVariables,
  TContext,
>(
  inner: UseMutationResult<TData, TError, TVariables, TContext>,
  failedText: string,
): UseMutationResult<TData, TError, TVariables, TContext> {
  const slot = useWriteSlot<"write">();
  const send = inner.mutateAsync;
  const take = slot.take;
  const mutateAsync = useCallback<
    UseMutateAsyncFunction<TData, TError, TVariables, TContext>
  >(
    (variables, perCall) => {
      const release = take("write");
      if (release === null) return Promise.reject(new Error(failedText));
      return send(variables, perCall).finally(release);
    },
    [failedText, send, take],
  );
  const mutate = useCallback<
    UseMutateFunction<TData, TError, TVariables, TContext>
  >(
    (variables, perCall) => {
      void mutateAsync(variables, perCall).catch(() => undefined);
    },
    [mutateAsync],
  );
  return { ...inner, mutate, mutateAsync };
}
