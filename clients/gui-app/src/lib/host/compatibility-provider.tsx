import { useState, type ReactNode } from "react";
import { useDerivedEffectiveHostId } from "@/hooks/host/use-effective-host-id";
import { useHostClientForHostId } from "@/hooks/host/use-host-client-for-host-id";
import { useHostDirectoryList } from "@/hooks/host/use-host-directory-list-query";
import { useHostLeases } from "@/hooks/host/use-host-lease";
import {
  HostCompatibilityContext,
  useHostCompatibilityAuthorityReport,
  useHostCompatibilityProbe,
  useHostCompatibilityProbeForClient,
  useHostStatusReprobeOnRepoint,
  useHostStatusReprobeOnRowVersionChange,
} from "@/lib/host/compatibility-state";

export function HostCompatibilityProvider(props: {
  readonly children: ReactNode;
}): ReactNode {
  const effectiveHostId = useDerivedEffectiveHostId();
  const compatibility = useHostCompatibilityProbe();
  // Report selection evidence outside render to avoid StrictMode duplicates.
  useHostCompatibilityAuthorityReport(compatibility, effectiveHostId);
  // The keyed probe cannot see the pointer move between hosts.
  useHostStatusReprobeOnRepoint(effectiveHostId);
  // Watch non-effective hosts marked dead for incompatibility. Selection
  // can skip them, so probe each separately when a new version is visible.
  const leases = useHostLeases();
  const directory = useHostDirectoryList();
  const rows = directory.data ?? [];
  const recoveryHosts = leases.flatMap((lease) => {
    if (lease.hostId === effectiveHostId) return [];
    if (lease.status !== "dead" || lease.dead.reason !== "incompatible") {
      return [];
    }
    return [
      {
        hostId: lease.hostId,
        version:
          rows.find((row) => row.hostId === lease.hostId)?.version ?? null,
        condemnedVersion: lease.dead.detail.hostVersion,
      },
    ];
  });
  return (
    <HostCompatibilityContext.Provider value={compatibility}>
      {recoveryHosts.map((host) => (
        <IncompatibleHostRecoveryProbe
          key={host.hostId}
          hostId={host.hostId}
          version={host.version}
          condemnedVersion={host.condemnedVersion}
        />
      ))}
      {props.children}
    </HostCompatibilityContext.Provider>
  );
}

/** A changing number of hosts requires separate components for hook order. */
function IncompatibleHostRecoveryProbe(props: {
  readonly hostId: string;
  readonly version: string | null;
  readonly condemnedVersion: string | null;
}): ReactNode {
  const client = useHostClientForHostId(props.hostId);
  // Avoid probing a rejected build twice. With no rejected version to
  // compare against, wait for a known version different from mount time.
  // A null client gates dispatch.
  const [baselineVersion] = useState<string | null>(props.version);
  const armed =
    props.version !== null &&
    (props.condemnedVersion !== null
      ? props.version !== props.condemnedVersion
      : props.version !== baselineVersion);
  const compatibility = useHostCompatibilityProbeForClient(
    armed ? client : null,
    props.hostId,
  );
  useHostCompatibilityAuthorityReport(compatibility, props.hostId);
  useHostStatusReprobeOnRowVersionChange(props.hostId, props.version);
  return null;
}
