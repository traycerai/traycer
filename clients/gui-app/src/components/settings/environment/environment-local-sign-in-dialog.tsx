import { useEffect, useState, type ReactNode } from "react";
import type { ProviderId } from "@traycer/protocol/host/provider-schemas";
import { LocalProviderSignInDialog } from "@/components/settings/panels/local-provider-sign-in-dialog";
import {
  useLocalProviderSignInMode,
  type LocalProviderSignInMode,
} from "@/components/settings/panels/use-local-provider-sign-in-mode";
import { useHostClientForHostId } from "@/hooks/host/use-host-client-for-host-id";
import { useRequesterHost } from "@/hooks/host/use-requester-host-id";
import { computerProviderState } from "./environment-provider-accounts";
import type { EnvironmentProviderComputer } from "./use-environment-provider-computers";

export function EnvironmentLocalSignInDialog(props: {
  readonly computers: readonly EnvironmentProviderComputer[];
  readonly request: {
    readonly hostId: string;
    readonly providerId: ProviderId;
  };
  readonly onClose: () => void;
}): ReactNode {
  const { computers, request, onClose } = props;
  const { hostId, providerId } = request;
  const computer = computers.find((row) => row.hostId === hostId);
  const state = computerProviderState(computer, providerId);
  const client = useHostClientForHostId(hostId);
  const availableMode = useLocalProviderSignInMode(
    state,
    hostId,
    useRequesterHost(client)?.kind === "local",
  );
  const openMode =
    computer?.offline === false && state?.localSignIn?.needsSignIn === true
      ? availableMode
      : null;
  const [mode, setMode] = useState<LocalProviderSignInMode | null>(openMode);
  if (mode === null && openMode !== null) setMode(openMode);
  const standingLost =
    mode !== null && (computer === undefined || state === undefined);
  useEffect(() => {
    if (standingLost) onClose();
  }, [standingLost, onClose]);
  if (computer === undefined || state === undefined || mode === null)
    return null;
  return (
    <LocalProviderSignInDialog
      key={`${hostId}:${providerId}`}
      hostId={hostId}
      hostName={computer.name}
      state={state}
      mode={mode}
      canRetry={!computer.offline && availableMode === mode}
      admitScopedStart={null}
      beforeWrite={(requireSignIn, checkingLifetime) =>
        computer.authorizeWrite(providerId, requireSignIn, checkingLifetime)
      }
      onClose={onClose}
    />
  );
}
