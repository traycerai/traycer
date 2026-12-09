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

/** The sign-in, Personal environment and review rows the choice was pressed on. */
interface PressedHeldApply {
  readonly pressed: PressedCloudSave;
  readonly environmentId: string | null;
  readonly entries: readonly ReviewHeldEntry[];
}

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
    PressedHeldApply
  >(() => ({ pressed: press(null), environmentId, entries }), {
    mutationKey: environmentMutationKeys.reviewApplyChoice(),
    mutationFn: ({ heldId, choice }, captured) =>
      onPressedSignIn(captured.pressed, METHOD, null, (cloud) =>
        withHostQueryErrorBoundary(
          METHOD,
          async (): Promise<ReviewChoiceOutcome> => {
            cloudVerdictPreflight(METHOD)();
            const applyIn = captured.environmentId;
            if (cloud === null || applyIn === null)
              throw hostClientUnavailableError(METHOD);
            const entry = captured.entries.find(
              (row) => row.entryId === heldId,
            );
            if (entry === undefined) return { outcome: "gone" };
            try {
              const applied = await applyReviewChoice(
                cloud,
                applyIn,
                entry,
                choice,
              );
              await handOver(applyIn);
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
