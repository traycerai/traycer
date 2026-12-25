import { useEffect, useState } from "react";
import {
  HOST_UPDATE_PENDING_LABEL,
  HOST_UPDATE_SKEW_COPY,
} from "@/lib/host/version-skew-copy";
import { listedSandboxRows } from "@/lib/sandboxes/listed-sandbox-rows";
import { HOST_DESIRED_VERSION_LATEST } from "@traycer/protocol/host/version";
import { Group, Row } from "../../controls";
import { useCell } from "../cell";
import { useFleet, useScopeHosts } from "../inventory";
import {
  hostPolicyWritable,
  resolveHostPolicyWriteRoute,
} from "../reference/host-policy-write-route";
import { useHostWork, usePolicyWrite } from "./work";

/**
 * The way out for a computer too old for this app to talk to: the account
 * holds the request until that computer checks in.
 */
export function HostUpdateNeeded({ hostId }: { hostId: string }) {
  const fleet = useFleet();
  const sandboxes = useCell(fleet.sandboxes);
  const { hosts, refresh } = useScopeHosts();
  const option = hosts.find((host) => host.hostId === hostId) ?? null;
  const route = resolveHostPolicyWriteRoute({
    hostId,
    isTeamSandbox: option?.sandbox?.teamOwned === true,
    listedSandboxes:
      sandboxes.data === null
        ? null
        : listedSandboxRows({ sandboxes: sandboxes.data }),
  });
  const write = usePolicyWrite({ hostId, route, refresh });
  const { work } = useHostWork(hostId);
  const [requested, setRequested] = useState(false);
  const version = option?.version ?? null;
  const [refused] = useState(version);
  const { connections } = fleet;
  useEffect(() => {
    // It checked in on another version, so it may answer this app now.
    if (version !== refused) connections.open(hostId).catch(() => undefined);
  }, [version, refused, connections, hostId]);
  const writable = hostPolicyWritable(route);
  const title = HOST_UPDATE_SKEW_COPY.title;

  if (option?.updateState === "pending")
    return (
      <Group
        title={title}
        footer="Applied on this host’s next check-in — within ~10 minutes, and only when no sessions are running."
      >
        <Row label={HOST_UPDATE_PENDING_LABEL} symbol="clock" />
      </Group>
    );
  return (
    <Group
      title={title}
      footer={
        !writable
          ? route.kind === "denied"
            ? "You don't have permission to update this sandbox."
            : "Couldn't check whether you can update this sandbox."
          : !requested
            ? undefined
            : option?.updateState === "required"
              ? "Update required. The host will update after it checks in and its running work finishes."
              : "Update requested. The host checks for it at its next check-in and waits for running work to finish before updating."
      }
    >
      <Row
        label={HOST_UPDATE_SKEW_COPY.action}
        symbol="arrow.up.circle"
        chevron={false}
        busy={work.policy !== null}
        disabled={!writable}
        onPress={() =>
          void write({
            desiredVersion: HOST_DESIRED_VERSION_LATEST,
            updatePolicy: undefined,
            force: undefined,
          }).then((stored) => {
            if (stored) setRequested(true);
          })
        }
      />
    </Group>
  );
}
