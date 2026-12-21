import { useQueryClient } from "@tanstack/react-query";
import { useCanEditConfigurationNow } from "@/components/settings/environment/configuration-source";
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

export function useConfigurationGuideMutations(target: GuideTarget) {
  const queries = useQueryClient();
  const mayEdit = useCanEditConfigurationNow();
  const checkWrite = (
    method:
      | "environment.configuration.guide.set"
      | "environment.configuration.guide.reset",
  ): void => {
    cloudVerdictPreflight(method)();
    if (
      !mayEdit() ||
      readHostMethodSupport(target.client.getActiveHostId(), method) !== true
    )
      throw new Error("This guide can no longer be edited here.");
  };
  const reread = (): void =>
    invalidateConfigurationReads(queries, target.environmentId, [
      "environment.configuration.guide.get",
    ]);
  const set = useHostScopedMutationForClient(target.client, {
    method: "environment.configuration.guide.set",
    mutationKey: environmentMutationKeys.configurationGuideSet(),
    errorMessage: "Couldn't save the guide.",
    invalidateMethods: [],
    prepareRequest: (request) => {
      checkWrite("environment.configuration.guide.set");
      return Promise.resolve(request);
    },
    onSettled: reread,
  });
  const reset = useHostScopedMutationForClient(target.client, {
    method: "environment.configuration.guide.reset",
    mutationKey: environmentMutationKeys.configurationGuideReset(),
    errorMessage: "Couldn't reset the guide.",
    invalidateMethods: [],
    prepareRequest: (request) => {
      checkWrite("environment.configuration.guide.reset");
      return Promise.resolve(request);
    },
    onSettled: reread,
  });
  return { set, reset };
}
