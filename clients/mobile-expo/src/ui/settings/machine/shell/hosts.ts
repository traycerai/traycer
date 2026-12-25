import { useMemo } from "react";
import type { HostOverrideKind } from "@traycer-clients/shared/environment/host-overrides";
import { isAllOs } from "@traycer-clients/shared/environment/configuration-item-os";
import type { EnvironmentOs } from "@traycer/protocol/host/environment-schemas";
import {
  hostOsOfPlatform,
  type HostOs,
} from "@traycer/protocol/host/environment/host-os";
import type { HostListRowItem } from "@/components/settings/hosts/hosts-page-model";
import { useSettings } from "../../frame";
import { useCell } from "../cell";
import { useFleet, useInventory } from "../inventory";
import type { ConfigurationItem } from "./items";

export const osLabels: Readonly<Record<EnvironmentOs, string>> = {
  any: "All operating systems",
  linux: "Linux",
  macos: "macOS",
  windows: "Windows",
};

export interface MemberHost {
  readonly row: HostListRowItem;
  readonly os: HostOs | null;
}

export interface Members {
  readonly hosts: readonly MemberHost[];
  /** "Used by 3 of 4 hosts", or null until the hosts and their differences are read. */
  readonly usedBy: (
    kind: HostOverrideKind,
    key: string,
    os: EnvironmentOs | null,
    items: readonly ConfigurationItem[],
  ) => string | null;
}

/** As the reference counts them: "Used by both hosts", "Used by 3 of 4 hosts". */
export function usedByLabel(total: number, differing: number): string {
  if (differing > 0) return `Used by ${total - differing} of ${total} hosts`;
  if (total === 1) return "Used by 1 host";
  return total === 2 ? "Used by both hosts" : `Used by all ${total} hosts`;
}

/** The hosts of the environment the pages show, and which of them differ from it. */
export function useMembers(): Members {
  const { environments } = useSettings();
  const fleet = useFleet();
  const inventory = useInventory(environments.pick);
  const { environmentId, envHosts, state } = inventory;
  const listed = useCell(
    environmentId === null ? null : fleet.summaries.of(environmentId),
  ).data;
  const differing = useCell(
    environmentId === null ? null : fleet.overrides.of(environmentId),
  ).data;
  return useMemo(() => {
    const platforms = new Map(
      (listed ?? []).map((row) => [row.hostId, row.hostPlatform]),
    );
    const hosts = envHosts.map((row) => ({
      row,
      os: hostOsOfPlatform(platforms.get(row.hostId) ?? null),
    }));
    return {
      hosts,
      usedBy(kind, key, os, items) {
        if (state !== "ready" || differing === null) return null;
        // A row for one system wins over the shared row on that system's hosts.
        const specific = new Set(
          items
            .filter((item) => item.kind === kind && item.key === key)
            .map((item) => item.os),
        );
        const reached = new Set(
          hosts
            .filter((host) =>
              isAllOs(os)
                ? host.os === null || !specific.has(host.os)
                : host.os === os,
            )
            .map((host) => host.row.hostId),
        );
        if (reached.size === 0) return null;
        const own = differing.filter(
          (host) =>
            reached.has(host.hostId) &&
            host.entries.some(
              (entry) =>
                entry.kind === kind &&
                entry.key === key &&
                entry.effectiveEnvOs === (os ?? "any"),
            ),
        );
        return usedByLabel(reached.size, own.length);
      },
    };
  }, [envHosts, listed, differing, state]);
}
