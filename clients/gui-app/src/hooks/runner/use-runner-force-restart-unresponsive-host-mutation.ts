import {
  useMutation,
  useQueryClient,
  type UseMutationResult,
} from "@tanstack/react-query";
import type {
  HostRestartRequestResult,
  LocalHostUnresponsiveOffer,
} from "@traycer-clients/shared/platform/runner-host";
import { useRunnerHost } from "@/providers/use-runner-host";
import { runnerMutationKeys, runnerQueryKeys } from "@/lib/query-keys";
import {
  handleHostRestartFailure,
  useLocalStartTarget,
  type HostStartTarget,
} from "@/stores/host/host-start-failure";
import { toastHostRestartDeclined } from "@/lib/host-restart-toast";

// The force restart offered for an unresponsive host, naming the offer. The
// shell restarts only while that offer is still out and the host it was made
// for is still the published one and still not answering; otherwise it resolves `declined`,
// shown like any other declined restart. Failures toast as in
// `useRunnerRequestHostRespawn`.
export function useRunnerForceRestartUnresponsiveHost(): UseMutationResult<
  HostRestartRequestResult,
  Error,
  LocalHostUnresponsiveOffer,
  HostStartTarget
> {
  const runnerHost = useRunnerHost();
  const readTarget = useLocalStartTarget();
  const queryClient = useQueryClient();
  const traycerCli = runnerHost.traycerCli;
  return useMutation<
    HostRestartRequestResult,
    Error,
    LocalHostUnresponsiveOffer,
    HostStartTarget
  >({
    mutationKey: runnerMutationKeys.forceRestartUnresponsiveHost(),
    onMutate: () => readTarget(),
    mutationFn: (offer) => runnerHost.forceRestartUnresponsiveHost(offer),
    onSuccess: (result) => {
      if (result.kind === "declined") {
        toastHostRestartDeclined(result.message);
        return;
      }
      if (traycerCli === null) return;
      void queryClient.invalidateQueries({
        queryKey: runnerQueryKeys.traycerHostStatus(traycerCli),
      });
    },
    onError: (err, _offer, target) =>
      handleHostRestartFailure(
        runnerHost.hostManagement,
        target ?? readTarget(),
        err,
      ),
  });
}
