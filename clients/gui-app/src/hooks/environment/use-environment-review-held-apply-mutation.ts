import { useQueryClient } from "@tanstack/react-query";
import {
  applyReviewChoice,
  type ReviewChoiceOutcome,
  type ReviewHeldEntry,
} from "@traycer-clients/shared/environment/environment-review";
import type { HostRpcError } from "@traycer-clients/shared/host-transport/host-messenger";
import type { HeldApplyChoice } from "@/components/settings/move/retrospective-copy";
import { usePersonalEnvironment } from "@/hooks/environment/use-addressed-environment";
import {
  invalidateEnvironmentReads,
  onPressedSignIn,
  useCloudSavePress,
  useEnvironmentHandOver,
  type PressedCloudSave,
} from "@/hooks/environment/use-environment-cloud";
import { hostClientUnavailableError } from "@/hooks/host/use-host-query";
import { usePressCapturedMutation } from "@/hooks/use-press-captured-mutation";
import { environmentCloudHostError } from "@/lib/environment/environment-cloud-calls";
import { cloudVerdictPreflight } from "@/lib/host/cloud-verdict-preflight";
import { toastFromHostError } from "@/lib/host-error-toast";
import { withHostQueryErrorBoundary } from "@/lib/query/host-query-error-boundary";
import { environmentMutationKeys } from "@/lib/query-keys";

// The app's own call to authn; no host method of this name.
const METHOD = "environment.review.applyChoice";

/** Either answer leaves the row in the review; the reread draws it. */
export function useEnvironmentReviewHeldApplyMutation(
  entries: readonly ReviewHeldEntry[],
) {
  const queryClient = useQueryClient();
  const press = useCloudSavePress();
  const handOver = useEnvironmentHandOver();
  const { environmentId } = usePersonalEnvironment(true);
  return usePressCapturedMutation<
    ReviewChoiceOutcome,
    HostRpcError,
    { readonly heldId: string; readonly choice: HeldApplyChoice },
    PressedCloudSave
  >(() => press(null), {
    mutationKey: environmentMutationKeys.reviewApplyChoice(),
    mutationFn: ({ heldId, choice }, pressed) =>
      onPressedSignIn(pressed, METHOD, null, (cloud) =>
        withHostQueryErrorBoundary(
          METHOD,
          async (): Promise<ReviewChoiceOutcome> => {
            cloudVerdictPreflight(METHOD)();
            if (cloud === null || environmentId === null)
              throw hostClientUnavailableError(METHOD);
            const entry = entries.find((row) => row.entryId === heldId);
            if (entry === undefined) return { outcome: "gone" };
            try {
              const applied = await applyReviewChoice(
                cloud,
                environmentId,
                entry,
                choice,
              );
              await handOver(environmentId);
              return applied;
            } catch (error) {
              throw environmentCloudHostError(METHOD, error);
            }
          },
        ),
      ),
    onSettled: () => {
      void invalidateEnvironmentReads(queryClient, ["environment.review"]);
    },
    onError: (error) => {
      toastFromHostError(error, "Couldn't apply that choice.");
    },
  });
}
