import { useState } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { releasedManagedProfileValue } from "@traycer-clients/shared/environment/authn-environment-schemas";
import type { EnvironmentConfigurationItemWriteResponse } from "@traycer/protocol/host/environment/configuration-contracts";
import type { ConfigurationItem } from "@/hooks/environment/team/use-configuration-items-query";
import { refreshConfigurationReads } from "@/hooks/environment/environment-host-list-key";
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
  // The row a write replaced. Its revision is spent, so the write stays pending
  // until the list shows another one, or the read it asked for has settled.
  const [replaced, setReplaced] = useState<{
    readonly key: string;
    readonly revision: ConfigurationItem["revision"];
  } | null>(null);
  const pending =
    put.isPending ||
    (replaced !== null &&
      profiles.some(
        ({ item }) =>
          item.key === replaced.key && item.revision === replaced.revision,
      ));
  const setEnabled = (profileKey: string | null, enabled: boolean): void => {
    if (!canEdit || source.kind !== "pool" || pending) return;
    const item = profiles.find((row) => row.item.key === profileKey)?.item;
    if (item === undefined) return;
    const environmentId = source.environmentId;
    const spent = { key: item.key, revision: item.revision };
    setReplaced(spent);
    // On the promise, not in per-call callbacks: closing the dialog drops those.
    void put
      .mutateAsync({
        environmentId,
        kind: "managed_profile",
        key: item.key,
        os: null,
        value: { ...releasedManagedProfileValue(item.value), enabled },
        revision: item.revision,
        from: null,
      })
      .then(onOutcome)
      .catch(() => undefined)
      .then(() =>
        refreshConfigurationReads(queries, environmentId, [
          "environment.configuration.items",
        ]),
      )
      .finally(() =>
        // A later write may already hold the slot.
        setReplaced((current) => (current === spent ? null : current)),
      );
  };
  return {
    pending,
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
