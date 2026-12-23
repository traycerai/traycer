import { useQueryClient } from "@tanstack/react-query";
import { releasedManagedProfileValue } from "@traycer-clients/shared/environment/authn-environment-schemas";
import type { EnvironmentConfigurationItemWriteResponse } from "@traycer/protocol/host/environment/configuration-contracts";
import type { ConfigurationItem } from "@/hooks/environment/team/use-configuration-items-query";
import { invalidateConfigurationReads } from "@/hooks/environment/environment-host-list-key";
import { useEnvironmentCloudMutation } from "@/hooks/environment/use-environment-cloud";
import { environmentMutationKeys } from "@/lib/query-keys";
import type { AccountProfileRow } from "./account-profile-rows";
import {
  useCanEditConfiguration,
  useConfigurationSource,
  type ConfigurationSource,
} from "./configuration-source";

export interface ConfigurationProfileEnablement {
  readonly pending: boolean;
  readonly disabledReason: string | null;
  readonly setEnabled: (profileKey: string | null, enabled: boolean) => void;
}

export function useConfigurationProfileEnablement(
  profiles: readonly AccountProfileRow<ConfigurationItem>[],
  onOutcome: (result: EnvironmentConfigurationItemWriteResponse) => void,
): ConfigurationProfileEnablement {
  const source = useConfigurationSource();
  const canEdit = useCanEditConfiguration();
  const queries = useQueryClient();
  const put = useEnvironmentCloudMutation({
    method: "environment.configuration.items.put",
    mutationKey: environmentMutationKeys.configurationItemsPut(),
    errorMessage: "Couldn't save these settings.",
    invalidateMethods: [],
  });
  const setEnabled = (profileKey: string | null, enabled: boolean): void => {
    if (!canEdit || source.kind !== "pool" || put.isPending) return;
    const item = profiles.find((row) => row.item.key === profileKey)?.item;
    if (item === undefined) return;
    const environmentId = source.environmentId;
    const reread = (): void =>
      invalidateConfigurationReads(queries, environmentId, [
        "environment.configuration.items",
      ]);
    put.mutate(
      {
        environmentId,
        kind: "managed_profile",
        key: item.key,
        os: null,
        value: { ...releasedManagedProfileValue(item.value), enabled },
        revision: item.revision,
        from: null,
      },
      {
        onSuccess: (result) => {
          onOutcome(result);
          reread();
        },
        onError: reread,
      },
    );
  };
  return {
    pending: put.isPending,
    disabledReason: profileEnablementDisabledReason(canEdit, source),
    setEnabled,
  };
}

function profileEnablementDisabledReason(
  canEdit: boolean,
  source: ConfigurationSource,
): string | null {
  if (canEdit) return null;
  if (source.kind === "pool" && source.transportReadOnly) {
    return "Switch to a Personal computer to change this.";
  }
  return "You have view-only access.";
}
