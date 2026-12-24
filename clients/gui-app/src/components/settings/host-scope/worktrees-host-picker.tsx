/**
 * Docs: see ../SETTINGS.md (Worktrees).
 * Update that file whenever this settings surface changes.
 */
import { useMemo, type ReactNode } from "react";
import { useRegisteredHostsPollLiveness } from "@/hooks/auth/use-registered-hosts-query";
import { useSystemTabModalActions } from "@/stores/tabs/use-system-tab-modal";
import { useHostChoiceRecents } from "./host-choice-recents";
import { NO_HOST_OPTION_REFUSALS } from "./host-option-model";
import type { HostScopeOption } from "./host-scope-model";
import { HostSwitcher } from "./host-switcher";
import type { HostScope } from "./use-host-scope";
import { viewPickerHosts } from "./view-host-choices";

/**
 * Chooses which host's worktrees the page shows. The choice is Settings' own
 * host scope, so Hosts opens on the same host. Nothing is drawn while there is
 * no other host to choose, unless a failed host list may be hiding one: then
 * its menu offers the retry. With no host at all the page's own notice does.
 */
export function WorktreesHostPicker(props: {
  readonly scope: HostScope;
}): ReactNode {
  const { scope } = props;
  const hosts = useMemo(
    () => viewPickerHosts(scope.hosts, scope.hostId),
    [scope.hosts, scope.hostId],
  );
  const hasChoice = hosts.some((host) => host.hostId !== scope.hostId);
  const mayMissHosts = scope.host !== null && scope.listsFailed;
  return hasChoice || mayMissHosts ? (
    <WorktreesHostSwitcher scope={scope} hosts={hosts} />
  ) : null;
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
              tab: "overview",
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
