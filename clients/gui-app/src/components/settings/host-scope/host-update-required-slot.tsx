import type { ReactNode } from "react";
import type { HostScopeOption } from "@/components/settings/host-scope/host-scope-model";
import {
  MINIMUM_HOST_VERSION,
  hostDirectoryEntryNeedsUpdate,
} from "@traycer-clients/shared/host-client/minimum-host-version";
import { useHostDirectoryEntry } from "@/hooks/host/use-host-directory-entry";
import { hostAppVersionFromDirectoryEntry } from "@/lib/host/version-skew-copy";
import { olderHostUpdateVariant } from "@/lib/host/window-narration";
import { ClientUpdateRequiredAction } from "@/components/host/client-update-required-action";
import { HostUpdateRequiredAction } from "@/components/settings/host-scope/host-update-required-action";
import { useHostLease } from "@/hooks/host/use-host-lease";

/** An incompatible host can be updated without its RPC connection. */
export function HostUpdateRequiredSlot(props: {
  readonly host: HostScopeOption;
}): ReactNode {
  const lease = useHostLease(props.host.hostId);
  const entry = useHostDirectoryEntry(props.host.hostId);
  let detail =
    lease?.dead?.reason === "incompatible" ? lease.dead.detail : null;
  if (
    props.host.health.state === "update-required" &&
    detail !== null &&
    detail.clientCompatibility !== null
  ) {
    return (
      <ClientUpdateRequiredAction requirement={detail.clientCompatibility} />
    );
  }
  if (
    entry !== null &&
    hostDirectoryEntryNeedsUpdate(entry, MINIMUM_HOST_VERSION)
  ) {
    detail = olderHostUpdateVariant(
      props.host.hostId,
      true,
      hostAppVersionFromDirectoryEntry(entry),
    ).detail;
  } else if (props.host.health.state !== "update-required") {
    return null;
  }
  if (detail === null) return null;
  return (
    <HostUpdateRequiredAction
      hostId={props.host.hostId}
      detail={detail}
      testId="host-scope-update-host"
    />
  );
}
