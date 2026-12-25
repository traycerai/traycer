import { useState } from "react";
import type { HostOverrideSummaryHostRead } from "@traycer-clients/shared/environment/host-overrides";
import {
  hostOsOfPlatform,
  type HostOs,
} from "@traycer/protocol/host/environment/host-os";
import type { HostListItem } from "@traycer/protocol/host/host-status";
import { PrimaryButton, toast } from "../../../parts";
import { useSettings } from "../../frame";
import type { HostTarget } from "../access";
import { useCell, useHeld } from "../cell";
import type { Fleet, QueuedHost } from "../fleet";
import { useFleet } from "../inventory";
import {
  itemsForHost,
  itemsOf,
  type ConfigurationItem,
  type Items,
} from "./items";
import type { OverrideAddress } from "./overrides";
import type { SheetWrite, Written } from "./sheet";

/** What says which settings each host of one environment has. */
export interface FieldFacts {
  readonly items: readonly ConfigurationItem[] | null;
  readonly overrides: readonly HostOverrideSummaryHostRead[] | null;
  readonly platforms: HostPlatforms;
}

export interface HostPlatforms {
  readonly summaries:
    | readonly {
        readonly hostId: string;
        readonly hostPlatform: string | null;
      }[]
    | null;
  readonly hosts: readonly Pick<HostListItem, "hostId" | "platform">[] | null;
}

export function osOfHost(
  { summaries, hosts }: HostPlatforms,
  hostId: string,
): HostOs | null {
  const listed = summaries?.find((row) => row.hostId === hostId);
  const host = hosts?.find((row) => row.hostId === hostId);
  return (
    hostOsOfPlatform(listed?.hostPlatform ?? null) ??
    hostOsOfPlatform(host?.platform ?? null)
  );
}

/** The host listed after one, or null when it is the last or not listed. */
export function nextAfter(
  queue: readonly QueuedHost[],
  hostId: string,
): QueuedHost | null {
  const at = queue.findIndex((host) => host.hostId === hostId);
  return at === -1 ? null : (queue[at + 1] ?? null);
}

/** Whether a host has a setting, from its environment or of its own. */
export function hasField(
  { items, overrides, platforms }: FieldFacts,
  hostId: string,
  { kind, key }: OverrideAddress,
): boolean {
  if (kind === "shell") return true;
  const own = overrides?.find((host) => host.hostId === hostId)?.entries ?? [];
  return (
    itemsForHost(items ?? [], "variable", osOfHost(platforms, hostId)).some(
      (item) => item.key === key,
    ) ||
    own.some((entry) => entry.kind === "host_variable" && entry.key === key)
  );
}

function factsNow(
  fleet: Fleet,
  items: Items,
  environmentId: string,
): FieldFacts {
  return {
    items: items.cell.getSnapshot().data,
    overrides: fleet.overrides.of(environmentId).getSnapshot().data,
    platforms: {
      summaries: fleet.summaries.of(environmentId).getSnapshot().data,
      hosts: fleet.hosts.getSnapshot().data,
    },
  };
}

export interface FieldStep {
  readonly environmentId: string;
  readonly target: HostTarget;
  readonly address: OverrideAddress;
  /** Shows the same setting on another host in place of this one. */
  readonly go: (host: QueuedHost) => void;
}

/**
 * Saves, then moves to the same setting on the next host of a narrowed list.
 * That host is settled at the press: the save itself may take this one off the
 * list.
 */
export function SaveAndNext({
  step: { environmentId, target, address, go },
  sheet: { writing, advancing, advance },
  disabled,
  save,
}: {
  step: FieldStep;
  sheet: SheetWrite;
  disabled: boolean;
  save: () => Written;
}) {
  const { computer, back } = useSettings();
  const fleet = useFleet();
  const items = itemsOf(computer, environmentId);
  const facts: FieldFacts = {
    items: useCell(items.cell).data,
    overrides: useCell(fleet.overrides.of(environmentId)).data,
    platforms: {
      summaries: useCell(fleet.summaries.of(environmentId)).data,
      hosts: useCell(fleet.hosts).data,
    },
  };
  const listed = nextAfter(useHeld(fleet.queue), target.hostId);
  const [pressed, setPressed] = useState<QueuedHost | null>(null);
  const offered =
    listed !== null && hasField(facts, listed.hostId, address) ? listed : null;
  const next = advancing ? pressed : offered;
  if (next === null) return null;
  return (
    <PrimaryButton
      kind="secondary"
      label={`Save and next → ${next.name}`}
      busy={advancing}
      disabled={disabled || (writing && !advancing)}
      onPress={() => {
        setPressed(next);
        void advance(save, () => {
          if (
            hasField(
              factsNow(fleet, items, environmentId),
              next.hostId,
              address,
            )
          ) {
            go(next);
            return;
          }
          back();
          toast({
            message: `Saved on ${target.name}. Stayed here because this setting is unavailable on ${next.name}.`,
          });
        });
      }}
    />
  );
}
