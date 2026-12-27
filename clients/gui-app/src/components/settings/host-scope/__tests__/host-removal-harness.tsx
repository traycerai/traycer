import { useState, type ReactNode } from "react";
import { SandboxHeaderActions } from "@/components/hosts/sandbox-card";
import {
  NO_SANDBOX_CONTROLS,
  type SandboxHeaderControls,
} from "@/components/hosts/sandbox-header-controls";
import { useCanEditConfiguration } from "@/components/settings/environment/configuration-source";
import {
  HostRemoval,
  HostRemovalMenuItem,
} from "@/components/settings/host-scope/host-removal";
import { hostRemovalKind } from "@/components/settings/host-scope/host-removal-kind";
import type { HostScope } from "@/components/settings/host-scope/use-host-scope";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { useLocalHostForegroundRun } from "@/hooks/host/use-local-host-foreground-run";
import { useRunnerHost } from "@/providers/use-runner-host";

/** What takes a host away, as its page wires it: the open menu and the confirm. */
export function HostRemovalHarness(props: {
  readonly scope: HostScope;
}): ReactNode {
  const { host, returnToActive } = props.scope;
  const [open, setOpen] = useState(false);
  const canEdit = useCanEditConfiguration();
  const foregroundRun = useLocalHostForegroundRun();
  const kind = hostRemovalKind(host, useRunnerHost().hostManagement !== null);
  if (host === null) return null;
  const menu = (controls: SandboxHeaderControls): ReactNode => (
    <DropdownMenu modal={false} open>
      <DropdownMenuTrigger>More</DropdownMenuTrigger>
      <DropdownMenuContent>
        {controls.destroy}
        {kind === null ? null : (
          <HostRemovalMenuItem
            kind={kind}
            hostName={host.name}
            canEdit={canEdit}
            foregroundRun={foregroundRun}
            onSelect={() => setOpen(true)}
          />
        )}
      </DropdownMenuContent>
    </DropdownMenu>
  );
  return (
    <>
      {host.sandbox === null ? (
        menu(NO_SANDBOX_CONTROLS)
      ) : (
        <SandboxHeaderActions
          sandbox={host.sandbox}
          onDestroyed={returnToActive}
          renderActions={menu}
        />
      )}
      {kind === null ? null : (
        <HostRemoval
          kind={kind}
          host={host}
          hostName={host.name}
          canEdit={canEdit}
          open={open}
          onOpenChange={setOpen}
          onRemoved={returnToActive}
        />
      )}
    </>
  );
}
