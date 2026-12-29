import type { ReactNode } from "react";
import { Button } from "@/components/ui/button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuLabel,
  DropdownMenuTrigger,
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
  readonly settingName: string;
  readonly heading: string;
  readonly differing: readonly DifferingHost[];
  readonly onOpenHost: (hostId: string) => void;
}): ReactNode {
  const { differing } = props;
  if (differing.length === 0) return null;
  const label =
    differing.length === 1
      ? "1 host differs"
      : `${differing.length} hosts differ`;
  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <Button
          type="button"
          variant="warning"
          size="pill"
          aria-label={`${props.settingName}: ${label}`}
          data-testid="hosts-differ-button"
        >
          {label}
        </Button>
      </DropdownMenuTrigger>
      <DropdownMenuContent
        align="end"
        className="w-[min(var(--radix-dropdown-menu-content-available-width),16rem)]"
      >
        <DropdownMenuLabel>{props.heading}</DropdownMenuLabel>
        {differing.map(({ host, value }) => (
          <HostPickerMenuItem
            key={host.hostId}
            host={host}
            osFilter={null}
            fieldSummary={value}
            selected={false}
            onPick={(hostId) => {
              useSettingsEnvironmentPickStore.getState().endFollows();
              props.onOpenHost(hostId);
            }}
          />
        ))}
      </DropdownMenuContent>
    </DropdownMenu>
  );
}
