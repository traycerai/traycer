import { useSubmittedSecretInput } from "@/hooks/use-submitted-secret-input";
import { useQueryClient } from "@tanstack/react-query";
import { usePressCapturedMutation } from "@/hooks/use-press-captured-mutation";
import {
  sendOnPress,
  useWritePress,
  type WritePress,
} from "@/hooks/use-write-press";
import { useState, type ReactNode } from "react";
import { AppliedProviderItemDetails } from "@/components/settings/environment/applied-provider-item-details";
import { providerIdToGuiHarnessId } from "@/lib/provider-ordering";
import { PROVIDER_DISPLAY_NAMES } from "@traycer/protocol/host/provider-schemas";
import type { ProviderCliState } from "@traycer/protocol/host/provider-schemas";
import { MutedAgentSpinner } from "@/components/ui/agent-spinning-dots";
import { useProvidersSetEnvOverride } from "@/hooks/providers/use-providers-set-env-override-mutation";
import { useProvidersDeleteEnvOverride } from "@/hooks/providers/use-providers-delete-env-override-mutation";
import { keptVariableRow } from "@/hooks/providers/kept-provider-changes";
import { isSaveKept, keptProviderSaves } from "@/lib/environment/kept-saves";
import { usePersonalRowNotes } from "@/components/settings/personal/personal-page-context";
import { queryKeys } from "@/lib/query-keys";
import { useHostBinding } from "@/lib/host";
import { EnvOverrideEditor } from "./env-override-editor";
import { envNamePlaceholder } from "./provider-env-name-placeholder";
import { PROVIDER_ENV_TAB_SUBTITLE } from "./provider-env-subtitle";
import { useCloudChatViewerId } from "@/hooks/chats/use-cloud-chat-queries";
import { useConfigurationKey } from "@/components/settings/environment/use-configuration-key";
import { toastFromHostError } from "@/lib/host-error-toast";
import { SettingsSaveSignInEndedError } from "@/lib/environment/settings-save-follow";

type ProviderId = ProviderCliState["providerId"];

function reportRefusedLeg<T>(
  write: WritePress,
  method: string,
  fallback: string,
  send: () => Promise<T>,
): Promise<T> {
  let started = false;
  return sendOnPress(write, method, null, () => {
    started = true;
    return send();
  }).catch((error: unknown) => {
    if (!started && error instanceof SettingsSaveSignInEndedError)
      toastFromHostError(error, fallback);
    throw error;
  });
}

export function ProviderEnvOverridesSection(props: {
  readonly providerId: ProviderId;
  readonly overrides: readonly {
    readonly key: string;
    readonly value: string | null;
  }[];
  /**
   * Still required from the provider row. The Env line no longer changes
   * with it: every scope uses {@link PROVIDER_ENV_TAB_SUBTITLE}.
   */
  readonly envOverrideScope: ProviderCliState["nativeCapabilities"]["envOverrideScope"];
}) {
  const { providerId, overrides } = props;
  const providerName = PROVIDER_DISPLAY_NAMES[providerId];
  const queryClient = useQueryClient();
  const hostClient = useHostBinding()?.hostClient ?? null;
  // Join the mutation's invalidation fetch. Completion also covers reads whose
  // values are unchanged by structural sharing or supersede the submitted value.
  const rereadOverrides = (
    hostId: string | null,
    savedKey: string,
  ): Promise<void> =>
    hostId === null ||
    isSaveKept(keptProviderSaves, hostId, keptVariableRow(providerId, savedKey))
      ? Promise.resolve()
      : queryClient.refetchQueries(
          { queryKey: queryKeys.hostMethodScope(hostId, "providers.list") },
          { cancelRefetch: false, throwOnError: true },
        );
  const viewerId = useCloudChatViewerId();
  const configurationKey = useConfigurationKey();
  const submittedValue = useSubmittedSecretInput<string | null>(
    "Provider variable input is unavailable.",
  );
  const setOverride = useProvidersSetEnvOverride(
    submittedValue.read,
    submittedValue.clear,
    false,
  );
  const deleteOverride = useProvidersDeleteEnvOverride();
  // A rename's delete follows its set on the same press.
  const press = useWritePress();
  const commitOverride = usePressCapturedMutation<
    void,
    Error,
    { readonly oldKey: string; readonly newKey: string },
    WritePress
  >(press, {
    onSettled: submittedValue.clear,
    mutationFn: async (entry, write) => {
      await reportRefusedLeg(
        write,
        "providers.setEnvOverride",
        "Couldn't save the variable.",
        () =>
          setOverride.mutateAsync({
            providerId,
            key: entry.newKey,
            executableWriteGrant: null,
          }),
      );
      if (entry.oldKey.length > 0 && entry.oldKey !== entry.newKey) {
        await reportRefusedLeg(
          write,
          "providers.deleteEnvOverride",
          "Couldn't remove the variable.",
          () => deleteOverride.mutateAsync({ providerId, key: entry.oldKey }),
        );
      }
    },
  });
  const disabled =
    setOverride.isPending ||
    deleteOverride.isPending ||
    commitOverride.isPending;
  // The overrides re-read after a write: `disabled` ends with the write, and
  // the spinner stays until the re-read lands.
  const [saving, setSaving] = useState(false);
  const rowNotes = new Map<string, ReactNode>();
  for (const [key] of usePersonalRowNotes({
    kind: "env_override",
    keyPrefix: `${providerIdToGuiHarnessId(providerId)}:`,
  }))
    rowNotes.set(key, "Pending");

  // A rename is set-new → delete-old so a failed delete leaves a harmless
  // duplicate rather than a lost value.
  const onCommit = async (
    oldKey: string,
    newKey: string,
    value: string | null,
  ): Promise<void> => {
    const hostId = hostClient?.getActiveHostId() ?? null;
    submittedValue.set(value);
    setSaving(true);
    try {
      await commitOverride.mutateAsync({ oldKey, newKey });
      await rereadOverrides(hostId, newKey);
    } finally {
      setSaving(false);
    }
  };
  const onDelete = async (key: string): Promise<void> => {
    const hostId = hostClient?.getActiveHostId() ?? null;
    setSaving(true);
    try {
      await deleteOverride.mutateAsync({ providerId, key });
      await rereadOverrides(hostId, key);
    } finally {
      setSaving(false);
    }
  };

  return (
    <div className="mt-3 flex flex-col gap-3 rounded-lg border border-border/60 p-3">
      <div className="flex items-start justify-between gap-2">
        <div className="min-w-0">
          <div className="text-ui-sm font-medium text-foreground">
            Variables
          </div>
          <ProviderEnvSubtitleLine />
        </div>
        {saving || disabled ? <MutedAgentSpinner /> : null}
      </div>
      <EnvOverrideEditor
        onFreshAddOpenChange={undefined}
        key={JSON.stringify([viewerId, configurationKey, providerId])}
        rowNotes={rowNotes}
        overrides={overrides}
        disabled={disabled}
        namePlaceholder={envNamePlaceholder(providerId)}
        emptyLabel={`No variables for ${providerName}.`}
        staleRefusal={null}
        renderDetails={(key) => (
          <AppliedProviderItemDetails
            kind="env_override"
            itemKey={`${providerIdToGuiHarnessId(providerId)}:${key}`}
            title={key}
          />
        )}
        onCommit={onCommit}
        onDelete={onDelete}
      />
    </div>
  );
}

/** The Env tab's one line. Reach does not change it. */
function ProviderEnvSubtitleLine(): ReactNode {
  return (
    <p className="text-ui-xs text-muted-foreground">
      {PROVIDER_ENV_TAB_SUBTITLE}
    </p>
  );
}
