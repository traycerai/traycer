import { useHostSelectionKey } from "@/components/settings/environment/configuration-source";
import { OwnSettingsLabel } from "@/components/settings/environment/host-value-source";
import { ChevronDown } from "lucide-react";
import { openHostSettings } from "@/stores/settings/hosts-page-store";
import type { ResolvedOverrideLandingTarget } from "./environment-host-controls-model";
import type { ReactNode } from "react";
import { Button } from "@/components/ui/button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuLabel,
  DropdownMenuTrigger,
  DropdownMenuSub,
  DropdownMenuSubContent,
  DropdownMenuSubTrigger,
} from "@/components/ui/dropdown-menu";
import { useSettingsEnvironmentPickStore } from "@/stores/settings/settings-environment-pick-store";
import { HostPickerMenuItem } from "./environment-host-controls";
import type { EnvironmentOverrideHost } from "./environment-host-controls-model";

/** A host whose own value differs from the environment's. */
export interface DifferingHost {
  readonly host: EnvironmentOverrideHost;
  /** Its value, shown under its name; "" when the heading already says it. */
  readonly value: string;
}

/**
 * How many hosts have another value than the row shows, opening the list of
 * them. Draws nothing when every host uses the environment's value.
 */
export function HostsDifferMenu(props: {
  readonly inMenu?: boolean;
  readonly mono?: boolean;
  readonly settingName: string;
  readonly heading: string;
  readonly differing: readonly DifferingHost[];
  readonly onOpenHost: (hostId: string) => void;
}): ReactNode {
  const { differing } = props;
  if (differing.length === 0) return null;
  const label =
    differing.length === 1
      ? "1 host has its own"
      : `${differing.length} hosts have their own`;
  const items = differing.map(({ host, value }) => (
    <HostPickerMenuItem
      key={host.hostId}
      host={host}
      osFilter={null}
      fieldSummary={value}
      mono={props.mono === true}
      selected={false}
      onPick={(hostId) => {
        useSettingsEnvironmentPickStore.getState().endFollows();
        props.onOpenHost(hostId);
      }}
    />
  ));
  if (props.inMenu)
    return (
      <DropdownMenuSub>
        <DropdownMenuSubTrigger>
          <OwnSettingsLabel>{label}</OwnSettingsLabel>
        </DropdownMenuSubTrigger>
        <DropdownMenuSubContent>{items}</DropdownMenuSubContent>
      </DropdownMenuSub>
    );
  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <Button
          type="button"
          variant="ghost"
          size="pill"
          aria-label={`${props.settingName}: ${label}`}
          data-testid="hosts-differ-button"
        >
          <OwnSettingsLabel>
            {label}
            <ChevronDown className="size-3" aria-hidden />
          </OwnSettingsLabel>
        </Button>
      </DropdownMenuTrigger>
      <DropdownMenuContent
        align="end"
        className="w-[min(var(--radix-dropdown-menu-content-available-width),16rem)]"
      >
        {props.mono ? null : (
          <DropdownMenuLabel>{props.heading}</DropdownMenuLabel>
        )}
        {items}
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

export function ConnectorHostsMenu(props: {
  readonly inMenu?: boolean;
  readonly hosts: ReadonlyMap<string, EnvironmentOverrideHost>;
  readonly targets: ReadonlyMap<string, ResolvedOverrideLandingTarget>;
  readonly name: string;
}): ReactNode {
  const scopeKey = useHostSelectionKey();
  const differing = [...props.targets].flatMap(([id, target]) => {
    const host = props.hosts.get(id);
    return host === undefined || target.providerId === null
      ? []
      : [{ host, value: "" }];
  });
  return (
    <HostsDifferMenu
      inMenu={props.inMenu === true}
      settingName={props.name}
      heading={props.name}
      differing={differing}
      onOpenHost={(hostId) => {
        const target = props.targets.get(hostId);
        const host = props.hosts.get(hostId);
        if (
          host === undefined ||
          target === undefined ||
          target.providerId === null
        )
          return;
        openHostSettings({
          scopeKey,
          hostName: host.displayName,
          section: "providers",
          hostId,
          hostField: {
            providerId: target.providerId,
            segment: "connectors",
            focusKey: target.focusKey,
            environmentTab: null,
          },
        });
      }}
    />
  );
}
