import { useCallback } from "react";
import type { UseQueryResult } from "@tanstack/react-query";
import {
  harnessIdOfOverride,
  listMcpServerNames,
  overrideKeyName,
  readHostOverridesSummary,
  type HostOverrideKind,
  type HostOverrideSummaryHostRead,
} from "@traycer-clients/shared/environment/host-overrides";
import { providerIdOfHarness } from "@traycer/protocol/host/environment/item-identity";
import {
  answerAsIs,
  useHostOverrideCloudRead,
} from "@/hooks/environment/use-host-overrides-query";
import { useSkillListQuery } from "@/hooks/skill-store/use-skill-store-reads";
import { hostOverrideQueryKeys } from "@/lib/query-keys/host-override-keys";
import {
  providerDisplayName,
  providerOrderRank,
} from "@/lib/provider-ordering";
import type {
  HostPageTab,
  HostProviderSegment,
} from "@/stores/settings/hosts-page-store";

export interface HostOverrideSummaryEntry {
  readonly kind: string;
  readonly key: string;
  readonly harnessId: string | null;
  /** Which host tab this difference is shown and counted on. */
  readonly tab: HostPageTab;
  readonly segment: HostProviderSegment | null;
  /** The words for the Overview list, e.g. "Codex · docs-search · Added". */
  readonly label: string;
}

export interface HostOverrideSummaryHost {
  readonly hostId: string;
  readonly entries: readonly HostOverrideSummaryEntry[];
}

interface KindPlace {
  readonly tab: HostPageTab;
  readonly segment: HostProviderSegment | null;
  /** The row's name in the Overview list. */
  readonly name: (key: string) => string;
  /** The host added it rather than changing the environment's value. */
  readonly added: boolean;
}

const named = (kind: HostOverrideKind) => (key: string) =>
  overrideKeyName(kind, key);

/** Each kind's place on a host, in the host tabs' and segments' order. */
const KIND_PLACES: Readonly<Record<HostOverrideKind, KindPlace>> = {
  cli_path: {
    tab: "providers",
    segment: "cli",
    name: () => "CLI path",
    added: false,
  },
  provider_options: {
    tab: "providers",
    segment: "cli",
    name: () => "CLI & Args",
    added: false,
  },
  env_override: {
    tab: "providers",
    segment: "env",
    name: named("env_override"),
    added: false,
  },
  host_env_override: {
    tab: "providers",
    segment: "env",
    name: named("host_env_override"),
    added: true,
  },
  provider_auto_judge: {
    tab: "providers",
    segment: "permissions",
    name: () => "Permissions",
    added: false,
  },
  model_provider_config: {
    tab: "providers",
    segment: "model-providers",
    name: named("model_provider_config"),
    added: false,
  },
  mcp_server_toggle: {
    tab: "providers",
    segment: "connectors",
    name: named("mcp_server_toggle"),
    added: false,
  },
  host_mcp_server: {
    tab: "providers",
    segment: "connectors",
    name: named("host_mcp_server"),
    added: true,
  },
  skill_provider_toggle: {
    tab: "providers",
    segment: "skills",
    name: (key) => {
      const name = overrideKeyName("skill_provider_toggle", key);
      return name.startsWith("builtin:") ? name.slice("builtin:".length) : name;
    },
    added: false,
  },
  host_skill: {
    tab: "providers",
    segment: "skills",
    name: named("host_skill"),
    added: true,
  },
  variable: {
    tab: "variables",
    segment: null,
    name: (key) => key,
    added: false,
  },
  host_variable: {
    tab: "variables",
    segment: null,
    name: (key) => key,
    added: true,
  },
  shell: { tab: "variables", segment: null, name: () => "Shell", added: false },
};

const KIND_ORDER: readonly HostOverrideKind[] = [
  "cli_path",
  "provider_options",
  "env_override",
  "host_env_override",
  "provider_auto_judge",
  "model_provider_config",
  "mcp_server_toggle",
  "host_mcp_server",
  "skill_provider_toggle",
  "host_skill",
  "variable",
  "host_variable",
  "shell",
];

/**
 * Names authn's summary cannot carry: a connector and a Skill Store skill are
 * keyed by id. An id with no name known falls back to the key's own words.
 */
export interface HostOverrideNames {
  readonly connectorName: (mcpServerId: string) => string | null;
  readonly skillName: (skillId: string) => string | null;
}

function providerLabelOf(harnessId: string | null): string | null {
  if (harnessId === null) return null;
  const providerId = providerIdOfHarness(harnessId);
  return providerId === null ? harnessId : providerDisplayName(providerId);
}

function providerRankOf(harnessId: string | null): number {
  if (harnessId === null) return Number.MAX_SAFE_INTEGER;
  const providerId = providerIdOfHarness(harnessId);
  return providerId === null
    ? Number.MAX_SAFE_INTEGER - 1
    : providerOrderRank(providerId);
}

function entryName(
  kind: HostOverrideKind,
  key: string,
  names: HostOverrideNames,
): string {
  const name = KIND_PLACES[kind].name(key);
  if (kind === "mcp_server_toggle") return names.connectorName(name) ?? name;
  if (kind === "skill_provider_toggle" && name.startsWith("store:")) {
    const skillId = name.slice("store:".length);
    return names.skillName(skillId) ?? skillId;
  }
  return name;
}

/** authn's summary as the Hosts page counts and lists it, in tab order. */
export function hostOverrideSummaryOf(
  hosts: readonly HostOverrideSummaryHostRead[],
  names: HostOverrideNames,
): readonly HostOverrideSummaryHost[] {
  return hosts.map((host) => ({
    hostId: host.hostId,
    entries: host.entries
      .map((entry) => {
        const place = KIND_PLACES[entry.kind];
        const harnessId = harnessIdOfOverride(entry.kind, entry.key);
        const label = [
          providerLabelOf(harnessId),
          entryName(entry.kind, entry.key, names),
          place.added ? "Added" : null,
        ]
          .filter((word) => word !== null)
          .join(" · ");
        return {
          sort: [
            place.tab === "providers" ? 0 : 1,
            providerRankOf(harnessId),
            KIND_ORDER.indexOf(entry.kind),
          ],
          entry: {
            kind: entry.kind,
            key: overrideKeyName(entry.kind, entry.key),
            harnessId,
            tab: place.tab,
            segment: place.segment,
            label,
          },
        };
      })
      .toSorted((a, b) => {
        for (let i = 0; i < a.sort.length; i += 1) {
          const diff = (a.sort[i] ?? 0) - (b.sort[i] ?? 0);
          if (diff !== 0) return diff;
        }
        return a.entry.label.localeCompare(b.entry.label);
      })
      .map(({ entry }) => entry),
  }));
}

/**
 * authn's summary as it answered, with each per-OS entry's `effectiveEnvOs`,
 * for the environment pages' `Differs on … ›`. One read of authn, never a
 * host: zero dials and zero sandbox wakes, whatever the number of hosts.
 */
export function useHostOverridesSummaryReadQuery(args: {
  readonly environmentId: string | null;
  readonly enabled: boolean;
}): UseQueryResult<readonly HostOverrideSummaryHostRead[]> {
  const { environmentId } = args;
  return useHostOverrideCloudRead({
    queryKey: (viewerId) =>
      hostOverrideQueryKeys.summary(environmentId ?? "", viewerId),
    read:
      environmentId === null
        ? null
        : (cloud) => readHostOverridesSummary(cloud, environmentId),
    select: answerAsIs,
    enabled: args.enabled,
  });
}

function needsConnectorNames(
  hosts: readonly HostOverrideSummaryHostRead[] | undefined,
): boolean {
  return (hosts ?? []).some((host) =>
    host.entries.some((entry) => entry.kind === "mcp_server_toggle"),
  );
}

function needsSkillNames(
  hosts: readonly HostOverrideSummaryHostRead[] | undefined,
): boolean {
  return (hosts ?? []).some((host) =>
    host.entries.some(
      (entry) =>
        entry.kind === "skill_provider_toggle" &&
        overrideKeyName(entry.kind, entry.key).startsWith("store:"),
    ),
  );
}

/**
 * Every host that differs from its environment and what in, for the Hosts
 * page. A connector's and a Store skill's name are read only when a host
 * differs in one.
 */
export function useHostOverridesSummaryQuery(args: {
  readonly environmentId: string | null;
  readonly enabled: boolean;
}): UseQueryResult<readonly HostOverrideSummaryHost[]> {
  const { environmentId } = args;
  const raw = useHostOverridesSummaryReadQuery(args);
  const connectors = useHostOverrideCloudRead({
    queryKey: (viewerId) =>
      hostOverrideQueryKeys.connectorNames(environmentId ?? "", viewerId),
    read:
      environmentId === null
        ? null
        : (cloud) => listMcpServerNames(cloud, environmentId),
    select: answerAsIs,
    enabled: args.enabled && needsConnectorNames(raw.data),
  });
  const skills = useSkillListQuery(
    args.enabled && needsSkillNames(raw.data) ? environmentId : null,
  );
  const connectorList = connectors.data;
  const skillList = skills.data?.skills;
  const select = useCallback(
    (hosts: readonly HostOverrideSummaryHostRead[]) =>
      hostOverrideSummaryOf(hosts, {
        connectorName: (id) =>
          connectorList?.find((server) => server.id === id)?.name ?? null,
        skillName: (id) => {
          const skill = skillList?.find((listed) => listed.skillId === id);
          return skill?.inUse?.name ?? skill?.builtIn?.name ?? null;
        },
      }),
    [connectorList, skillList],
  );
  return useHostOverrideCloudRead({
    queryKey: (viewerId) =>
      hostOverrideQueryKeys.summary(environmentId ?? "", viewerId),
    read:
      environmentId === null
        ? null
        : (cloud) => readHostOverridesSummary(cloud, environmentId),
    select,
    enabled: args.enabled,
  });
}
