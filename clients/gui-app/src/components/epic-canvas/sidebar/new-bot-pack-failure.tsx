import { useState, type ComponentProps } from "react";
import type { HostClient } from "@traycer-clients/shared/host-client/host-client";
import type { HostRpcRegistry, GuiHarnessId } from "@traycer/protocol/host";
import { ComposerHostNotice } from "@/components/home/composer/composer-host-notice";
import {
  providerPackPreparingLabel,
  providerPackRetryable,
  type ProviderPackPreparing,
  type NewBotPack,
} from "@/components/providers/provider-pack-readiness";
import { useHostMethodSchemaVersion } from "@/hooks/host/use-host-supports-method";
import { useProvidersEnsurePackForClient } from "@/hooks/providers/use-providers-ensure-pack-mutation";
import {
  providerDisplayName,
  guiHarnessIdToProviderId,
} from "@/lib/provider-ordering";

export function NewBotNotice({
  client,
  hostId,
  harnessId,
  pack,
  onPackDismiss,
  ...notice
}: Partial<ComponentProps<typeof ComposerHostNotice>> & {
  readonly client: HostClient<HostRpcRegistry> | null;
  readonly hostId: string | null;
  readonly harnessId: GuiHarnessId;
  readonly pack: NewBotPack | null;
  readonly onPackDismiss?: () => void;
}) {
  if (
    pack?.pending &&
    pack.preparing?.kind === "error" &&
    pack.pack !== null &&
    !notice.pendingNotice &&
    !notice.notice
  )
    return (
      <NewBotPackFailure
        key={JSON.stringify([
          hostId,
          harnessId,
          pack.pack,
          pack.preparing.reason,
          pack.preparing.retryAtMs,
        ])}
        onPackDismiss={onPackDismiss}
        client={client}
        hostId={hostId}
        harnessId={harnessId}
        status={pack.preparing}
        pack={pack.pack}
      />
    );
  return notice.onDismiss !== undefined ? (
    <ComposerHostNotice
      {...notice}
      notice={notice.notice ?? null}
      onDismiss={notice.onDismiss}
    />
  ) : null;
}

function NewBotPackFailure(props: {
  readonly client: HostClient<HostRpcRegistry> | null;
  readonly hostId: string | null;
  readonly harnessId: GuiHarnessId;
  readonly status: ProviderPackPreparing;
  readonly pack: string;
  readonly onPackDismiss: (() => void) | undefined;
}) {
  const { client, hostId, harnessId, status, pack } = props;
  const [dismissed, dismiss] = useState(false);
  const version = useHostMethodSchemaVersion(hostId, "providers.ensurePack");
  const retry = useProvidersEnsurePackForClient(client, undefined);
  const providerId = guiHarnessIdToProviderId(harnessId);
  if (dismissed || providerId === null) return null;
  const allowed =
    providerPackRetryable(status) &&
    version !== null &&
    (version.major > 1 || (version.major === 1 && version.minor >= 1));
  return (
    <ComposerHostNotice
      notice={{
        kind: "refused",
        message: providerPackPreparingLabel(
          status,
          providerDisplayName(providerId),
        ),
        pending: retry.isPending,
        action: allowed
          ? {
              label: "Retry",
              onAction: () => retry.mutate({ providerId, pack }),
            }
          : null,
      }}
      onDismiss={props.onPackDismiss ?? (() => dismiss(true))}
    />
  );
}
