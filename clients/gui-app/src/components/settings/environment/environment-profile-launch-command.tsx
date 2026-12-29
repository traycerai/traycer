import { hostOsOfPlatform } from "@traycer/protocol/host/environment/host-os";
import { useState, type ReactNode } from "react";
import { ChevronDown, Monitor } from "lucide-react";
import type {
  ProviderId,
  ProviderProfile,
} from "@traycer/protocol/host/provider-schemas";
import { ProfileLaunchCommandBlock } from "@/components/settings/panels/profile-edit-dialog-sections";
import { Button } from "@/components/ui/button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuRadioGroup,
  DropdownMenuRadioItem,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { useReactiveLocalHostId } from "@/hooks/host/use-reactive-local-host-id";
import {
  computerProviderState,
  matchedHostProfileForRow,
} from "./environment-provider-accounts";
import { thisComputerLabel } from "@/components/settings/host-scope/this-computer-label";
import type { EnvironmentProviderComputer } from "./use-environment-provider-computers";

interface LaunchCommandHost {
  readonly platform: string | null;
  readonly hostId: string;
  readonly name: string;
  /** Null while Traycer is not connected to the host. */
  readonly launchCommand: NonNullable<ProviderProfile["launchCommand"]> | null;
}

/**
 * The profile's terminal command, which names a directory on one host. The
 * picker changes only which host's command shows.
 */
export function EnvironmentProfileLaunchCommand(props: {
  readonly providerId: ProviderId;
  readonly rowKey: string;
  readonly profileRowsById: ReadonlyMap<string, string>;
  readonly computers: readonly EnvironmentProviderComputer[];
}): ReactNode {
  const localHostId = useReactiveLocalHostId();
  const [pickedHostId, setPickedHostId] = useState<string | null>(null);
  const hosts = launchCommandHosts(props);
  const ready = hosts.filter((host) => host.launchCommand !== null);
  const shown =
    ready.find((host) => host.hostId === pickedHostId) ??
    ready.find((host) => host.hostId === localHostId) ??
    ready.at(0);
  if (shown === undefined) return null;
  return (
    <ProfileLaunchCommandBlock
      providerId={props.providerId}
      launchCommand={shown.launchCommand}
      hostName={shown.name}
      hostPicker={
        hosts.length === 1 ? null : (
          <LaunchCommandHostPicker
            hosts={hosts}
            shown={shown}
            localHostId={localHostId}
            onPick={setPickedHostId}
          />
        )
      }
    />
  );
}

function launchCommandHosts(input: {
  readonly providerId: ProviderId;
  readonly rowKey: string;
  readonly profileRowsById: ReadonlyMap<string, string>;
  readonly computers: readonly EnvironmentProviderComputer[];
}): readonly LaunchCommandHost[] {
  return input.computers.flatMap((computer): readonly LaunchCommandHost[] => {
    const { hostId, name, platform } = computer;
    if (computer.offline)
      return [{ hostId, name, platform, launchCommand: null }];
    const launchCommand =
      matchedHostProfileForRow(
        computerProviderState(computer, input.providerId),
        input.rowKey,
        input.profileRowsById,
      )?.launchCommand ?? null;
    return launchCommand === null
      ? []
      : [{ hostId, name, platform, launchCommand }];
  });
}

function LaunchCommandHostPicker(props: {
  readonly hosts: readonly LaunchCommandHost[];
  readonly shown: LaunchCommandHost;
  readonly localHostId: string | null;
  readonly onPick: (hostId: string) => void;
}): ReactNode {
  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <Button
          type="button"
          size="sm"
          variant="outline"
          aria-label={`Host: ${props.shown.name}`}
          className="min-w-0 max-w-1/2 shrink-0"
        >
          <Monitor aria-hidden />
          <span className="min-w-0 truncate">{props.shown.name}</span>
          <ChevronDown aria-hidden />
        </Button>
      </DropdownMenuTrigger>
      <DropdownMenuContent
        align="end"
        className="w-max max-w-[min(80vw,20rem)]"
      >
        <DropdownMenuRadioGroup
          value={props.shown.hostId}
          onValueChange={props.onPick}
        >
          {props.hosts.map((host) => (
            <DropdownMenuRadioItem
              key={host.hostId}
              value={host.hostId}
              disabled={host.launchCommand === null}
            >
              <span className="min-w-0 flex-1 truncate">{host.name}</span>
              <LaunchCommandHostNote
                connected={host.launchCommand !== null}
                local={host.hostId === props.localHostId}
                platform={host.platform}
              />
            </DropdownMenuRadioItem>
          ))}
        </DropdownMenuRadioGroup>
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

function LaunchCommandHostNote(props: {
  readonly connected: boolean;
  readonly platform: string | null;
  readonly local: boolean;
}): ReactNode {
  if (props.connected && !props.local) return null;
  return (
    <span className="shrink-0 text-ui-xs text-muted-foreground">
      {props.connected
        ? thisComputerLabel(hostOsOfPlatform(props.platform))
        : "Not connected"}
    </span>
  );
}
