import { useRef } from "react";
import { useQueryClient } from "@tanstack/react-query";
import type { EnvironmentCloud } from "@traycer-clients/shared/environment/environment-cloud";
import { releasedManagedProfileValue } from "@traycer-clients/shared/environment/authn-environment-schemas";
import type { EnvironmentConfigurationItemWriteResponse } from "@traycer/protocol/host/environment/configuration-contracts";
import type { ProviderProfile } from "@traycer/protocol/host/provider-schemas";
import type { HostRpcError } from "@traycer-clients/shared/host-transport/host-messenger";
import type { ConfigurationItem } from "@/hooks/environment/team/use-configuration-items-query";
import { configurationProviderItemsKey } from "@/hooks/environment/team/use-provider-items-query";
import {
  ITEM_READS,
  refreshReadsAfterItemWrite,
} from "@/hooks/environment/revision-rereads";
import { noteItemSaved } from "@/lib/environment/revision-reads";
import {
  useEnvironmentCloud,
  useEnvironmentCloudMutation,
} from "@/hooks/environment/use-environment-cloud";
import { useCloudProviderKeyScope } from "@/hooks/providers/use-cloud-provider-api-key-query";
import {
  answeredSince,
  useQueryAnswers,
  type QueryAnswers,
} from "@/hooks/use-query-answers";
import { mayHaveLanded } from "@/lib/environment/environment-cloud-calls";
import { toastFromHostError } from "@/lib/host-error-toast";
import { environmentMutationKeys } from "@/lib/query-keys";
import type { AccountProfileRow } from "./account-profile-rows";
import { configurationProfile } from "./configuration-profile";
import {
  useCanEditConfiguration,
  useConfigurationSource,
  type ConfigurationSource,
} from "./configuration-source";
import { useRowSwitches, type RowSaved } from "./use-row-switches";

export interface ConfigurationProfileEnablement {
  /** An item's profile, its switch where the person left it. */
  readonly profileOf: (item: ConfigurationItem) => ProviderProfile;
  /** An item as its switch last saved it, which a save over it must quote. */
  readonly savedItem: (item: ConfigurationItem) => ConfigurationItem;
  /** Whether the item is still being written, or read after it. */
  readonly saving: (profileKey: string) => boolean;
  readonly disabledReason: string | null;
  readonly setEnabled: (profileKey: string | null, enabled: boolean) => void;
}

/** The revision a save left, null when its answer named none. */
interface SavedRevision {
  readonly revision: number | null;
}

export function useConfigurationProfileEnablement(
  profiles: readonly AccountProfileRow<ConfigurationItem>[],
  onOutcome: (result: EnvironmentConfigurationItemWriteResponse) => void,
): ConfigurationProfileEnablement {
  const source = useConfigurationSource();
  const canEdit = useCanEditConfiguration();
  const queries = useQueryClient();
  const cloudSource = useEnvironmentCloud();
  // The sign-in of the press being sent: one that waited is not on the newest.
  const origin = useRef<EnvironmentCloud | null>(null);
  const put = useEnvironmentCloudMutation({
    method: "environment.configuration.items.put",
    mutationKey: environmentMutationKeys.configurationItemsPut(),
    errorMessage: null,
    invalidateMethods: [],
    takeOrigin: () => origin.current,
  });
  const { environmentId, viewerId, identityGeneration } =
    useCloudProviderKeyScope();
  const itemsKey = configurationProviderItemsKey(environmentId, viewerId);
  const items = useQueryAnswers(itemsKey);
  const drawn = (key: string | null): ConfigurationItem | undefined =>
    profiles.find((row) => row.item.key === key)?.item;
  const listed = (key: string): ConfigurationItem | undefined =>
    queries
      .getQueryData<readonly ConfigurationItem[]>(itemsKey)
      ?.find((item) => item.kind === "managed_profile" && item.key === key);
  const switches = useRowSwitches<SavedRevision, QueryAnswers>(
    `${viewerId}:${identityGeneration}`,
    // The page above draws `profiles` in its own render, which can come after
    // the one that counts the list's answer.
    (asked, key) => answeredSince(items, asked) && drawn(key) === listed(key),
  );
  const setEnabled = (profileKey: string | null, enabled: boolean): void => {
    if (!canEdit || source.kind !== "pool") return;
    const pressed = drawn(profileKey);
    if (pressed === undefined) return;
    const { key } = pressed;
    const cloud = cloudSource === null ? null : cloudSource();
    let stored = false;
    const send = async (
      left: SavedRevision | null,
    ): Promise<SavedRevision | null> => {
      if (cloud !== null && !cloud.onOriginSignIn()) return null;
      origin.current = cloud;
      // As the list reads now: a press that waited for it goes over its answer.
      // One after an edit the list doesn't have yet goes over the edit.
      const now = listed(key);
      const item =
        now === undefined || now.revision < pressed.revision ? pressed : now;
      const write = {
        environmentId,
        kind: "managed_profile" as const,
        key,
        os: null,
        value: { ...releasedManagedProfileValue(item.value), enabled },
        revision: Math.max(item.revision, left?.revision ?? 0),
        from: null,
      };
      const result = await put.mutateAsync(write);
      noteItemSaved(queries, write, result.movedTo);
      stored = result.outcome === "saved";
      onOutcome(result);
      return result.outcome === "saved" ? { revision: result.revision } : null;
    };
    switches.press(key, {
      enabled,
      send: (left) =>
        send(left).catch((error: HostRpcError) => {
          toastFromHostError(
            error,
            mayHaveLanded(error)
              ? "Couldn't confirm this change was saved."
              : "Couldn't save these settings.",
          );
          return null;
        }),
      reread: () =>
        items.ask(() =>
          refreshReadsAfterItemWrite(
            queries,
            environmentId,
            stored,
            ITEM_READS,
          ),
        ),
    });
  };
  return {
    profileOf: (item) => {
      const profile = configurationProfile(item);
      return {
        ...profile,
        enabled: switches.shown(item.key) ?? profile.enabled,
      };
    },
    savedItem: (item) => itemAsSaved(item, switches.saved(item.key)),
    saving: switches.saving,
    disabledReason: profileEnablementDisabledReason(canEdit, source),
    setEnabled,
  };
}

function itemAsSaved(
  item: ConfigurationItem,
  saved: RowSaved<SavedRevision> | null,
): ConfigurationItem {
  const revision = saved?.left.revision ?? 0;
  if (saved === null || revision <= item.revision) return item;
  return {
    ...item,
    revision,
    value: {
      ...releasedManagedProfileValue(item.value),
      enabled: saved.enabled,
    },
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
