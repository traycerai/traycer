import {
  useConfigurationItemsQuery,
  type ConfigurationItem,
} from "./use-configuration-items-query";
import { configurationPolicyValueSchema } from "./configuration-item-values";
import { useQueryClient } from "@tanstack/react-query";
import {
  ITEM_READS,
  refreshReadsAfterItemWrite,
} from "@/hooks/environment/revision-rereads";
import { useEnvironmentCloudMutation } from "@/hooks/environment/use-environment-cloud";
import type { ItemsPage } from "@/hooks/environment/use-environment-items-query";
import { noteItemSaved } from "@/lib/environment/revision-reads";
import { environmentMutationKeys } from "@/lib/query-keys";

const PAGE: ItemsPage = { name: "approval-policy", kinds: ["auto_policy"] };

export function useConfigurationPolicyQuery() {
  return useConfigurationItemsQuery(
    PAGE,
    (items: readonly ConfigurationItem[]) => {
      const row = items.find(
        (item) => item.kind === "auto_policy" && item.key === "policy",
      );
      return row === undefined
        ? { body: "", revision: null }
        : {
            body: configurationPolicyValueSchema.parse(row.value).body,
            revision: row.revision,
          };
    },
  );
}

export function useConfigurationPolicyMutation() {
  const queries = useQueryClient();
  return useEnvironmentCloudMutation({
    method: "environment.configuration.policy.put",
    mutationKey: environmentMutationKeys.configurationPolicyPut(),
    errorMessage: "Couldn't save the approval policy.",
    invalidateMethods: [],
    onSuccess: ({ outcome, policyRevision }, request) => {
      const { environmentId } = request;
      // The answer names the last save of the policy, a commit of its own; the
      // text already stored saves nothing and leaves it where the request had it.
      const saved =
        policyRevision !== null &&
        String(policyRevision) !== request.policyVersion;
      noteItemSaved(
        queries,
        { environmentId, kind: "auto_policy" },
        saved ? policyRevision : null,
      );
      void refreshReadsAfterItemWrite(
        queries,
        environmentId,
        outcome === "saved",
        ITEM_READS,
      );
    },
  });
}
