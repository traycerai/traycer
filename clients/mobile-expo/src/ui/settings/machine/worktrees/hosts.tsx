import { useMemo } from "react";
import type { HostScopeOption } from "@/components/settings/host-scope/host-scope-model";
import type { HostTarget } from "../access";
import { useSettings } from "../../frame";
import { Choice, Group, Row } from "../../controls";
import { useHeld } from "../cell";
import { useFleet, useScopeHosts } from "../inventory";

const places = ["personal", "sandbox", "team", "agent-sandbox"] as const;
type Place = (typeof places)[number];

const UNNAMED = "Computer";

/** Where a host is listed, or null when it is not offered. */
export function placeOf(host: HostScopeOption): Place | null {
  const { sandbox, entry, health } = host;
  if (health.state === "removed" || entry?.kind === "pool") return null;
  const team = host.item?.owner?.kind === "team";
  if (sandbox === null) return team ? "team" : "personal";
  const { state, summary } = sandbox;
  if (state === "destroyed" || summary === null) return null;
  if (summary.kind === "automation" || summary.setupBuild === true) return null;
  if (summary.burst) return "agent-sandbox";
  return team ? "team" : "sandbox";
}

export function hostsToOffer(
  hosts: readonly HostScopeOption[],
  shown: string | null,
): readonly HostScopeOption[] {
  const placed = hosts.flatMap((host) => {
    const place = placeOf(host);
    if (place === null) return host.hostId === shown ? [{ host, at: 0 }] : [];
    return [{ host, at: places.indexOf(place) }];
  });
  return placed
    .toSorted((left, right) => left.at - right.at)
    .map(({ host }) => host);
}

export interface HostChoice {
  /** Null in the sample. */
  readonly target: HostTarget | null;
  readonly hosts: readonly HostScopeOption[];
  readonly failed: boolean;
  readonly refresh: () => Promise<void>;
  readonly choose: (hostId: string) => void;
}

/**
 * The computer whose worktrees show: the one the host sections share, or the
 * connected one while none is picked or the pick has left the account.
 */
export function useHostChoice(): HostChoice {
  const { remote, hostName } = useSettings();
  const { hosts, state, refresh } = useScopeHosts();
  const { viewed } = useFleet();
  const picked = useHeld(viewed);
  const own = remote?.hostId ?? null;
  const gone =
    state === "ready" && !hosts.some((host) => host.hostId === picked);
  const hostId = picked === null || gone ? own : picked;
  const offered = useMemo(() => hostsToOffer(hosts, hostId), [hosts, hostId]);
  const shown = offered.find((host) => host.hostId === hostId);
  return {
    target:
      hostId === null
        ? null
        : {
            hostId,
            name: shown?.name ?? (hostId === own ? hostName : UNNAMED),
            away: hostId !== own && shown !== undefined && !shown.connectable,
          },
    hosts: offered,
    failed: state === "failed",
    refresh,
    choose: viewed.set,
  };
}

function nameOf(hosts: readonly HostScopeOption[], hostId: string): string {
  const host = hosts.find((other) => other.hostId === hostId);
  if (host === undefined) return UNNAMED;
  const twins = hosts.filter((other) => other.name === host.name);
  return twins.length > 1 ? `${host.name} · ${hostId.slice(0, 6)}` : host.name;
}

export function HostRow({ choice }: { choice: HostChoice }) {
  const { target, hosts, failed, refresh, choose } = choice;
  if (target === null) return null;
  if (failed)
    return (
      <Row
        label="Couldn’t load hosts."
        detail="Try again"
        symbol="arrow.clockwise"
        chevron={false}
        onPress={() => void refresh()}
      />
    );
  if (hosts.length < 2) return null;
  return (
    <Choice
      label="Show worktrees on"
      options={hosts.map((host) => host.hostId)}
      value={target.hostId}
      display={(hostId) => nameOf(hosts, hostId)}
      onChange={choose}
    />
  );
}

/** The picker on its own, for a computer whose worktrees can't show. */
export function HostGroup({ choice }: { choice: HostChoice }) {
  return choice.failed || choice.hosts.length > 1 ? (
    <Group>
      <HostRow choice={choice} />
    </Group>
  ) : null;
}
