import { useMemo } from "react";
import {
  buildShortHostIds,
  formatLocalRowSubtitle,
  type LocalEnvironmentRowItem,
} from "@/components/settings/environments/environments-page-model";
import type { LocalPickerRow } from "@/components/settings/environment/environment-picker-model";
import {
  formatPlatform,
  type HostScopeOption,
} from "@/components/settings/host-scope/host-scope-model";
import type { Environment } from "../../environments";

const ONLINE = new Set(["online", "reported-reachable", "restarting"]);

/** The computers that keep their own settings, as the page's rows. */
export function useLocalItems(
  hosts: readonly HostScopeOption[],
  rows: readonly LocalPickerRow[],
): readonly LocalEnvironmentRowItem[] {
  return useMemo(() => {
    const byId = new Map(hosts.map((host) => [host.hostId, host]));
    const shortIds = buildShortHostIds(
      hosts.map(({ hostId, name }) => ({ hostId, name })),
    );
    return rows.map((pickerRow) => {
      const host = byId.get(pickerRow.hostId);
      const isOnline = host !== undefined && ONLINE.has(host.health.state);
      const platform = host?.platform ?? null;
      const id = shortIds.get(pickerRow.hostId);
      return {
        hostId: pickerRow.hostId,
        name: pickerRow.name,
        shortId: id?.shortId ?? pickerRow.hostId.slice(0, 4),
        isDuplicateName: id?.isDuplicateName ?? false,
        platformLabel: formatPlatform(platform),
        isThisMac: false,
        isOnline,
        canUpdate: host?.updateState === "available" && isOnline,
        pickerRow,
        subtitle: formatLocalRowSubtitle({ platform, isOnline, pickerRow }),
      };
    });
  }, [hosts, rows]);
}

export function localItemEnvironment(
  item: LocalEnvironmentRowItem,
): Environment {
  return {
    id: item.hostId,
    label: item.name,
    kind: "local",
    role: "owner",
    hostId: item.hostId,
  };
}
