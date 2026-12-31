import type { ReactNode } from "react";
import type { HostClient } from "@traycer-clients/shared/host-client/host-client";
import type { HostRpcRegistry } from "@/lib/host";
import { HostScopeConnecting } from "@/components/settings/host-scope/host-scope-gate";
import { HostFileEditSnapshotsSection } from "@/components/settings/panels/host-file-edit-snapshots-section";
import { HostImportMigrationSection } from "@/components/settings/panels/host-import-migration-section";
import { HostOverviewTabSections } from "@/components/settings/panels/host-overview-tabs";

/**
 * Overview ▸ Data: what this host keeps on its own disk, and bringing work in.
 */
export interface HostOverviewDataTabProps {
  /** The scope's own client; `null` while the scope cannot reach the host. */
  readonly client: HostClient<HostRpcRegistry> | null;
  readonly hostId: string | null;
  readonly hostName: string;
  /** Connecting the scope, or waiting for an expected host restart. */
  readonly connecting: boolean;
  /** Whether the scope can reach the host, and so whether a read may mount. */
  readonly usable: boolean;
}

export function HostOverviewDataTab(
  props: HostOverviewDataTabProps,
): ReactNode {
  const ready = !props.connecting && props.usable && props.client !== null;
  let fallback: ReactNode = null;
  if (props.connecting) {
    fallback = <HostScopeConnecting hostName={props.hostName} />;
  } else if (!ready) {
    fallback = (
      <p className="text-ui-sm text-muted-foreground">
        These live on {props.hostName}'s disk, so they need a connection to it.
      </p>
    );
  }

  return (
    <>
      {fallback === null ? null : (
        <HostOverviewTabSections>{fallback}</HostOverviewTabSections>
      )}
      {/* Keep snapshot state across same-host disconnects with a null client
          to prevent stale requests. Hiding alone still lets import hooks read
          the ambient host. Mount the import section only when ready so it
          can check that the stream names this host. */}
      <div hidden={!ready}>
        <HostOverviewTabSections>
          {ready ? <HostImportMigrationSection hostId={props.hostId} /> : null}
          <HostFileEditSnapshotsSection
            client={ready ? props.client : null}
            hostId={props.hostId}
            hostName={props.hostName}
            enabled={ready}
          />
        </HostOverviewTabSections>
      </div>
    </>
  );
}
