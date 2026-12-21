import { useQueryClient } from "@tanstack/react-query";
import type { EnvironmentConfigurationGuideSetResponse } from "@traycer/protocol/host/environment/configuration-contracts";
import { guardHostDispatch } from "@traycer/protocol/host-transport/dispatch-lifetime";
import {
  useCanEditConfigurationNow,
  useLiveFlag,
} from "@/components/settings/environment/configuration-source";
import { invalidateConfigurationReads } from "@/hooks/environment/environment-host-list-key";
import { useHostQuery } from "@/hooks/host/use-host-query";
import { useHostScopedMutationForClient } from "@/hooks/host/use-host-scoped-mutation";
import { readHostMethodSupport } from "@/hooks/host/use-host-supports-method";
import { cloudVerdictPreflight } from "@/lib/host/cloud-verdict-preflight";
import { environmentMutationKeys } from "@/lib/query-keys";
import {
  authorizesCloudCapability,
  useAuthStore,
} from "@/stores/auth/auth-store";
import type { TeamViewingHost } from "./use-team-viewing-host";

export interface GuideTarget {
  readonly client: NonNullable<TeamViewingHost["client"]>;
  readonly environmentId: string;
  readonly viewerId: string;
}

export function useConfigurationGuideQuery(target: GuideTarget) {
  const authorized = useAuthStore((state) =>
    authorizesCloudCapability(state.status),
  );
  return useHostQuery({
    cacheKeyIdentity: [target.viewerId],
    client: target.client,
    method: "environment.configuration.guide.get",
    params: { environmentId: target.environmentId },
    preflight: cloudVerdictPreflight("environment.configuration.guide.get"),
    options: { poll: true, enabled: target.viewerId.length > 0 && authorized },
  });
}

type GuideSubmission = {
  readonly onAnswer: (result: EnvironmentConfigurationGuideSetResponse) => void;
  readonly text: string;
  outcome: "unknown" | "confirmed" | "refused";
};

export function useConfigurationGuideMutations(
  target: GuideTarget,
  {
    entryHash,
    onSubmitted,
    onSaveAnswer,
    onReset,
  }: {
    readonly entryHash: string;
    readonly onSubmitted: (text: string, confirmed: boolean) => void;
    readonly onSaveAnswer: GuideSubmission["onAnswer"];
    readonly onReset: () => void;
  },
) {
  const queries = useQueryClient();
  const mayEdit = useCanEditConfigurationNow();
  const mounted = useLiveFlag(true);
  const admit =
    (
      method:
        | "environment.configuration.guide.set"
        | "environment.configuration.guide.reset",
    ) =>
    () =>
      Promise.resolve({
        // FIFO can hold a second write past a seat change or a new handshake.
        signal: guardHostDispatch(
          AbortSignal.any([]),
          () =>
            mayEdit() &&
            authorizesCloudCapability(useAuthStore.getState().status) &&
            readHostMethodSupport(target.client.getActiveHostId(), method) ===
              true,
        ),
        release: () => {},
      });
  const reread = (): void =>
    invalidateConfigurationReads(queries, target.environmentId, [
      "environment.configuration.guide.get",
    ]);
  const refreshSave = async (submission: GuideSubmission): Promise<void> => {
    if (submission.outcome !== "refused") {
      // Finish cancelling any pre-write poll before the next successful GET
      // can settle this submission, including when the Set reply was lost.
      await queries.getQueryCache().get(entryHash)?.cancel({ revert: true });
      onSubmitted(submission.text, submission.outcome === "confirmed");
    }
    reread();
  };
  const set = useHostScopedMutationForClient(target.client, {
    method: "environment.configuration.guide.set",
    mutationKey: environmentMutationKeys.configurationGuideSet(),
    errorMessage: () => (mounted() ? "Couldn't save the guide." : null),
    invalidateMethods: [],
    admitDispatch: admit("environment.configuration.guide.set"),
    // Switching computers detaches the observer. The mutation still owns
    // the answer for the edit that sent this request.
    captureContext: ({ text }): GuideSubmission => ({
      text,
      outcome: "unknown",
      onAnswer: onSaveAnswer,
    }),
    onSuccess: (result, _variables, _host, submission) => {
      submission.outcome = result.outcome === "set" ? "confirmed" : "refused";
      submission.onAnswer(result);
    },
    onSettled: (_host, submission) => {
      void refreshSave(submission);
    },
  });
  const reset = useHostScopedMutationForClient(target.client, {
    method: "environment.configuration.guide.reset",
    mutationKey: environmentMutationKeys.configurationGuideReset(),
    errorMessage: () => (mounted() ? "Couldn't reset the guide." : null),
    invalidateMethods: [],
    admitDispatch: admit("environment.configuration.guide.reset"),
    // Losing permission unmounts the editor even after a Reset was sent.
    captureContext: () => onReset,
    onSuccess: (result, _variables, _host, clearDraft) => {
      if (result.outcome === "reset") clearDraft();
    },
    onSettled: reread,
  });
  return { set, reset };
}
