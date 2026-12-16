import { useEffect, useState, type ReactNode } from "react";
import { AMBIENT_PROFILE_ID_SENTINEL } from "@traycer/protocol/host/agent/shared";
import { providerSupportsManagedProfiles } from "@traycer/protocol/host/provider-profile-inheritance";
import type { ProviderId } from "@traycer/protocol/host/provider-schemas";
import { AccentDot } from "@/components/providers/accent-dot";
import { LocalProviderSignInDialog } from "@/components/settings/panels/local-provider-sign-in-dialog";
import {
  useLocalProviderSignInMode,
  type LocalProviderSignInMode,
} from "@/components/settings/panels/use-local-provider-sign-in-mode";
import { Button } from "@/components/ui/button";
import {
  DropdownMenuCheckboxItem,
  DropdownMenuGroup,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
} from "@/components/ui/dropdown-menu";
import { Switch } from "@/components/ui/switch";
import { useHostClientForHostId } from "@/hooks/host/use-host-client-for-host-id";
import { useHostSupportsMethod } from "@/hooks/host/use-host-supports-method";
import { useProvidersSetProfileEnabledForClient } from "@/hooks/providers/use-providers-set-profile-enabled-mutation";
import {
  computerProviderState,
  localSignInName,
  type ComputerProviderState,
  type LocalSignInRow,
} from "./environment-provider-accounts";
import type { EnvironmentProviderComputer } from "./use-environment-provider-computers";

export interface EnvironmentAccountDropdown {
  readonly accountDetails: ReadonlyMap<string, string>;
  readonly localSignIns: ReactNode;
  readonly standaloneLocalSignIns: ReactNode;
}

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
    client?.getActiveHost()?.kind === "local",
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

export function EnvironmentLocalSignIns(props: {
  readonly rows: readonly LocalSignInRow[];
  readonly canEdit: boolean;
  readonly inMenu: boolean;
  readonly onSignIn: (hostId: string) => void;
}): ReactNode {
  if (props.rows.length === 0) return null;
  const rows = props.rows.map((row) => (
    <EnvironmentLocalSignInRow
      key={row.computer.hostId}
      row={row}
      canEdit={props.canEdit}
      inMenu={props.inMenu}
      onSignIn={props.onSignIn}
    />
  ));
  return props.inMenu ? (
    <>
      <DropdownMenuSeparator />
      <DropdownMenuGroup aria-label="Local sign-ins">
        <DropdownMenuLabel>Local sign-ins</DropdownMenuLabel>
        {rows}
      </DropdownMenuGroup>
    </>
  ) : (
    <section
      aria-label="Local sign-ins"
      className="flex min-w-0 flex-col gap-2"
    >
      <h2 className="text-ui-sm font-medium">Local sign-ins</h2>
      {rows}
    </section>
  );
}

function EnvironmentLocalSignInRow(props: {
  readonly row: LocalSignInRow;
  readonly canEdit: boolean;
  readonly inMenu: boolean;
  readonly onSignIn: (hostId: string) => void;
}): ReactNode {
  const { row, canEdit, inMenu } = props;
  const { computer, state, profile } = row;
  const client = useHostClientForHostId(computer.hostId);
  const mode = useLocalProviderSignInMode(
    state,
    computer.hostId,
    client?.getActiveHost()?.kind === "local",
  );
  const supportsToggle = useHostSupportsMethod(
    computer.hostId,
    "providers.setProfileEnabled",
  );
  const authorizeWrite = computer.authorizeWrite;
  const setEnabled = useProvidersSetProfileEnabledForClient(
    client,
    state.providerId,
    authorizeWrite === null
      ? undefined
      : () => authorizeWrite(state.providerId, false, undefined),
  );
  const enabled = state.localSignIn?.status !== "disabled";
  const toggle =
    profile !== null &&
    canEdit &&
    localSignInToggleAvailable(state, supportsToggle || computer.offline);
  const toggleDisabled = setEnabled.isPending || computer.offline;
  const setLocalEnabled = (next: boolean): void => {
    if (toggleDisabled) return;
    setEnabled.mutate({
      providerId: state.providerId,
      profileId: AMBIENT_PROFILE_ID_SENTINEL,
      enabled: next,
    });
  };
  const signIn = profile === null && canEdit && mode !== null;
  const title = `Sign in on ${computer.name}`;
  const label = <LocalSignInLabel row={row} enabled={enabled} />;
  if (inMenu) {
    if (toggle) {
      return (
        <DropdownMenuCheckboxItem
          aria-label={`Allow agents to use the local sign-in on ${computer.name}`}
          checked={enabled}
          disabled={toggleDisabled}
          onSelect={(event) => event.preventDefault()}
          onCheckedChange={setLocalEnabled}
        >
          {label}
        </DropdownMenuCheckboxItem>
      );
    }
    if (signIn) {
      return (
        <DropdownMenuItem
          className="flex-wrap"
          disabled={computer.offline}
          onSelect={() => props.onSignIn(computer.hostId)}
        >
          {label}
          <span className="max-w-full shrink-0 wrap-anywhere text-ui-xs">
            {title}
          </span>
        </DropdownMenuItem>
      );
    }
  }
  return (
    <div className="flex min-w-0 flex-wrap items-center gap-2 px-2 py-1.5 text-ui-sm">
      {label}
      {toggle ? (
        <Switch
          aria-label={`Allow agents to use the local sign-in on ${computer.name}`}
          checked={enabled}
          disabled={toggleDisabled}
          onCheckedChange={setLocalEnabled}
        />
      ) : null}
      {signIn ? (
        <Button
          type="button"
          variant="outline"
          size="sm"
          className="h-auto min-h-7 max-w-full whitespace-normal"
          disabled={computer.offline}
          onClick={() => props.onSignIn(computer.hostId)}
        >
          <span className="min-w-0 py-0.5 wrap-anywhere">{title}</span>
        </Button>
      ) : null}
    </div>
  );
}

function localSignInToggleAvailable(
  state: ComputerProviderState,
  supportsToggle: boolean,
): boolean {
  if (!supportsToggle || !providerSupportsManagedProfiles(state.providerId))
    return false;
  // The host allows clearing a saved disablement without a managed profile.
  if (state.localSignIn?.status === "disabled") return true;
  // Only a row backed by this computer's registry can establish Off support.
  return state.profiles.some(
    (profile) => profile.kind === "managed" && profile.recordVersion === 1,
  );
}

function LocalSignInLabel(props: {
  readonly row: LocalSignInRow;
  readonly enabled: boolean;
}): ReactNode {
  const { row, enabled } = props;
  const { computer, profile } = row;
  return (
    <span className="flex min-w-0 flex-auto items-center gap-2">
      {profile === null ? null : (
        <AccentDot
          profileId={profile.profileId}
          accentColor={profile.accentColor}
          label={null}
          variant="inline"
          size="default"
          className={undefined}
        />
      )}
      <span className="flex min-w-0 flex-1 flex-col text-left">
        <span className="wrap-anywhere">{localSignInName(row)}</span>
        <span className="wrap-anywhere text-ui-xs text-muted-foreground">
          {computer.name}
          {computer.offline ? " · Offline" : ""}
          {enabled ? "" : " · Off"}
        </span>
      </span>
    </span>
  );
}
