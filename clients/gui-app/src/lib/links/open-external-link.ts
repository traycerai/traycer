import { use, useCallback } from "react";
import { usePressCapturedMutation } from "@/hooks/use-press-captured-mutation";
import { useSubmittedSecretInput } from "@/hooks/use-submitted-secret-input";
import { RunnerHostContext } from "@/providers/runner-host-context";
import { runnerMutationKeys } from "@/lib/query-keys/runner-mutation-keys";
import { toastFromRunnerError } from "@/lib/runner-error-toast";

const UNAVAILABLE = "The desktop link opener is unavailable.";

// An authorization URL can carry state. Give each call its own one-use
// handoff before TanStack yields, leaving the cached variables empty.
function handoff(url: string) {
  let held: string | null = url;
  return () => {
    const value = held;
    held = null;
    if (value === null) throw new Error(UNAVAILABLE);
    return value;
  };
}

/**
 * The desktop bridge - the only door out of the app (A2, A5, A6).
 *
 * A RunnerHost request, so it is a TanStack Query mutation like every other
 * one (gui-app AGENTS.md, "Backend calls -> TanStack Query"): the key lives in
 * `runnerMutationKeys`, the failure toast is `onError`, and `isPending` is
 * what a link surface disables on while an OS handoff is outstanding - the job
 * the hand-rolled `useLinkOpenInFlight` guard used to do.
 */
export function useOpenExternalLink() {
  const runnerHost = use(RunnerHostContext);
  const { set, read } = useSubmittedSecretInput<() => string>(UNAVAILABLE);
  const mutation = usePressCapturedMutation<void, Error, void, () => string>(
    read,
    {
      mutationKey: runnerMutationKeys.openExternalLink(),
      retry: false,
      mutationFn: async (_input, take) => {
        const url = take();
        if (runnerHost === null) {
          throw new Error(UNAVAILABLE);
        }
        await runnerHost.openExternalLink(url);
      },
      onError: (error) => {
        toastFromRunnerError(error, "Couldn't open link");
      },
    },
  );
  const { mutateAsync: send } = mutation;
  const mutateAsync = useCallback(
    (url: string) => {
      set(handoff(url));
      return send();
    },
    [send, set],
  );
  const mutate = useCallback(
    (url: string) => {
      void mutateAsync(url).catch(() => undefined);
    },
    [mutateAsync],
  );
  return { ...mutation, mutate, mutateAsync };
}
