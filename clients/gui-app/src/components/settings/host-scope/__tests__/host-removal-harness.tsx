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
import {
  hostRemovalKinds,
  type HostRemovalKind,
} from "@/components/settings/host-scope/host-removal-kind";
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
  const [openKind, setOpenKind] = useState<HostRemovalKind | null>(null);
  const canEdit = useCanEditConfiguration();
  const foregroundRun = useLocalHostForegroundRun();
  const kinds = hostRemovalKinds(host, useRunnerHost().hostManagement !== null);
  if (host === null) return null;
  const menu = (controls: SandboxHeaderControls): ReactNode => (
    <DropdownMenu modal={false} open>
      <DropdownMenuTrigger>More</DropdownMenuTrigger>
      <DropdownMenuContent>
        {controls.destroy}
        {kinds.map((kind) => (
          <HostRemovalMenuItem
            key={kind}
            kind={kind}
            hostName={host.name}
            canEdit={canEdit}
            foregroundRun={foregroundRun}
            onSelect={() => setOpenKind(kind)}
          />
        ))}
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
      {kinds.map((kind) => (
        <HostRemoval
          key={kind}
          kind={kind}
          host={host}
          hostName={host.name}
          canEdit={canEdit}
          open={openKind === kind}
          onOpenChange={(open) => setOpenKind(open ? kind : null)}
          onRemoved={returnToActive}
        />
      ))}
    </>
  );
}
