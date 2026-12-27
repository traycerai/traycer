/**
 * Docs: see ../SETTINGS.md (Host ▸ Overview ▸ Stays on).
 * Update that file whenever this settings surface changes.
 */
import type { ReactNode } from "react";
import { Moon } from "lucide-react";
import { SandboxStaysOn } from "@/components/hosts/sandbox-card";
import { sandboxIdleRuleKnown } from "@/components/hosts/sandbox-card-model";
import type { HostScopeSandbox } from "@/components/settings/host-scope/host-scope-model";
import { GENERAL } from "@/components/settings/panels/general-settings.definitions";
import { HOST_OVERVIEW } from "@/components/settings/panels/host-overview.definitions";
import { HostOverviewRow } from "@/components/settings/panels/host-overview-row";
import { Button } from "@/components/ui/button";
import { useRunnerHostLifecycleQuery } from "@/hooks/runner/use-runner-host-lifecycle-query";
import { hostStaysOnLine } from "@/lib/host/host-lifecycle-copy";
import { navigateToSettingsAnchor } from "@/lib/settings-navigation";

/**
 * How long the host stays on: a sandbox's idle rule, or what quitting Traycer
 * does to this computer's host. Another computer does not say, so it has none.
 */
export function HostStaysOnRow(props: {
  readonly isLocalMachine: boolean;
  readonly sandbox: HostScopeSandbox | null;
}): ReactNode {
  if (props.sandbox !== null) {
    return !sandboxIdleRuleKnown(props.sandbox) ? null : (
      <StaysOnRow>
        <SandboxStaysOn sandbox={props.sandbox} />
      </StaysOnRow>
    );
  }
  return props.isLocalMachine ? <LocalStaysOnRow /> : null;
}

function LocalStaysOnRow(): ReactNode {
  const view = useRunnerHostLifecycleQuery().data;
  const line = view === undefined ? null : hostStaysOnLine(view);
  if (line === null) return null;
  return (
    <StaysOnRow>
      <span className="min-w-0 wrap-anywhere">{line}</span>
      <Button
        type="button"
        variant="outline"
        size="sm"
        aria-label="Change how long it stays on"
        onClick={() =>
          navigateToSettingsAnchor(
            "general",
            GENERAL.definitions.hostLifecycle.anchor,
          )
        }
      >
        Change
      </Button>
    </StaysOnRow>
  );
}

function StaysOnRow(props: { readonly children: ReactNode }): ReactNode {
  return (
    <div data-testid="host-overview-stays-on">
      <HostOverviewRow
        row={HOST_OVERVIEW.definitions.staysOnRow}
        icon={
          <Moon className="size-4 shrink-0 text-muted-foreground" aria-hidden />
        }
      >
        {props.children}
      </HostOverviewRow>
    </div>
  );
}
