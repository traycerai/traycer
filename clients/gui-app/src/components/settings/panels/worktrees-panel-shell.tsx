/**
 * Docs: see ../SETTINGS.md (Worktrees).
 * Update that file whenever this settings surface changes.
 */
import { useMemo, type ReactNode } from "react";
import { SettingsPanelShell } from "@/components/settings/settings-panel-shell";
import { useRegisteredHostsPollLiveness } from "@/hooks/auth/use-registered-hosts-query";
import { useSystemTabModalActions } from "@/stores/tabs/use-system-tab-modal";
import { useHostChoiceRecents } from "@/components/settings/host-scope/host-choice-recents";
import { NO_HOST_OPTION_REFUSALS } from "@/components/settings/host-scope/host-option-model";
import type { HostScopeOption } from "@/components/settings/host-scope/host-scope-model";
import { HostSwitcher } from "@/components/settings/host-scope/host-switcher";
import type { HostScope } from "@/components/settings/host-scope/use-host-scope";
import { viewPickerHosts } from "@/components/settings/host-scope/view-host-choices";

/**
 * The picker names the host when present. Repeating the name in the
 * description would let its length push the picker onto a second line.
 */
export function WorktreesPanelShell(props: {
  readonly children: ReactNode;
  readonly scope: HostScope;
}): ReactNode {
  const { scope } = props;
  const hosts = useMemo(
    () => viewPickerHosts(scope.hosts, scope.hostId),
    [scope.hosts, scope.hostId],
  );
  const hasChoice = hosts.some((host) => host.hostId !== scope.hostId);
  // A failed list may hide another choice. With no host, the page offers retry.
  const mayMissHosts = scope.host !== null && scope.listsFailed;
  const showPicker = hasChoice || mayMissHosts;
  return (
    <SettingsPanelShell
      title="Worktrees"
      description={
        showPicker || scope.host === null
          ? "Worktrees Traycer created on the selected host."
          : `Worktrees Traycer created on ${scope.host.name}.`
      }
      headerAction={
        showPicker ? (
          <WorktreesHostSwitcher scope={scope} hosts={hosts} />
        ) : undefined
      }
      fillHeight
      growWithContent
      bodyClassName="relative rounded-none border-none bg-transparent"
    >
      {props.children}
    </SettingsPanelShell>
  );
}

function WorktreesHostSwitcher(props: {
  readonly scope: HostScope;
  readonly hosts: readonly HostScopeOption[];
}): ReactNode {
  const { scope, hosts } = props;
  const { recentIds, recordAccepted } = useHostChoiceRecents(
    "settings-worktrees",
    hosts,
  );
  const { openSettings } = useSystemTabModalActions();
  useRegisteredHostsPollLiveness();
  return (
    <div
      className="w-[clamp(11rem,22vw,17rem)] max-w-full"
      data-testid="worktrees-host-picker"
    >
      <HostSwitcher
        hosts={hosts}
        selected={scope.host}
        readHostAtDispatch={scope.readHostAtDispatch}
        onSelect={scope.setHostId}
        onAccepted={recordAccepted}
        recentIds={recentIds}
        refusalByHostId={NO_HOST_OPTION_REFUSALS}
        inertExceptHostId={null}
        action={{
          kind: "manage-hosts",
          onSelect: () =>
            openSettings({
              section: "host",
              resetToGeneral: false,
              tab: null,
              draft: null,
              hostId: null,
            }),
        }}
        surface="field"
        intent="view"
        consequence={{ heading: "Show worktrees on", hint: "" }}
        disabled={false}
        isLoading={scope.isLoading}
        listsFailed={scope.listsFailed}
        accountHasHost={scope.accountHasRegisteredHost}
        onRetryLists={scope.retryLists}
        updateViewForHost={null}
        composer={null}
        environmentLabelForHost={null}
      />
    </div>
  );
}
