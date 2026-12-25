import { useEffect, type ReactNode } from "react";
import { ActivityIndicator } from "react-native";
import { HOST_UPDATE_REQUIRED_DETAIL } from "@/components/settings/host-scope/host-health";
import { unreachableNoticeTitle } from "@/components/settings/host-scope/host-scope-status";
import { useAppearance } from "../../appearance";
import { Group, Note, Row, type Remote } from "../controls";
import { useSettings } from "../frame";
import { HostUpdateNeeded } from "./hosts/too-old";
import { useConnections, useFleet, useScopeHosts } from "./inventory";
import type { Connection } from "./fleet";

export interface HostTarget {
  readonly hostId: string;
  readonly name: string;
  /** The account lists it away: nothing dials it, so the page says so. */
  readonly away: boolean;
}

/** Opens `target`, and keeps it open for the account's other pages. */
export function useConnection(target: HostTarget | null): Connection | null {
  const { connections } = useFleet();
  const held = useConnections();
  const hostId = target === null || target.away ? null : target.hostId;
  const connection = hostId === null ? null : (held.get(hostId) ?? null);
  const unopened = hostId !== null && connection === null;
  useEffect(() => {
    if (!unopened || hostId === null) return;
    connections.open(hostId).catch(() => undefined);
  }, [unopened, hostId, connections]);
  return connection;
}

export function HostUnreachable({ target }: { target: HostTarget }) {
  const { connections } = useFleet();
  const { hosts } = useScopeHosts();
  const health = hosts.find(({ hostId }) => hostId === target.hostId)?.health;
  if (health?.state === "update-required")
    return (
      <>
        <Note>{HOST_UPDATE_REQUIRED_DETAIL}</Note>
        <HostUpdateNeeded hostId={target.hostId} />
      </>
    );
  return (
    <Group
      footer={
        target.away
          ? "This host is in your account, but this app has no connection to it right now."
          : "No connection is available to this host."
      }
    >
      <Row
        label={unreachableNoticeTitle(target)}
        detail={target.away ? undefined : "Try again"}
        symbol="wifi.slash"
        chevron={false}
        onPress={
          target.away
            ? undefined
            : () => void connections.open(target.hostId).catch(() => undefined)
        }
      />
    </Group>
  );
}

/**
 * What only the computer itself can answer: `children` once it is connected,
 * and the reference's away and unreachable states until then.
 */
export function HostGate({
  target,
  children,
}: {
  target: HostTarget;
  children: (remote: Remote) => ReactNode;
}) {
  const { colors } = useAppearance();
  const { remote } = useSettings();
  const connection = useConnection(target);
  if (remote === null)
    return <Note>Sample mode has no computer to ask about this.</Note>;
  if (connection?.phase === "ready") return <>{children(connection.remote)}</>;
  if (target.away || connection?.phase === "failed")
    return <HostUnreachable target={target} />;
  return (
    <ActivityIndicator
      style={{ padding: 24 }}
      accessibilityLabel={`Connecting to ${target.name}`}
      color={colors.muted}
    />
  );
}
