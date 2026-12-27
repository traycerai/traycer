import type { ReactNode, Ref } from "react";
import { useHostChoiceRecents } from "@/components/settings/host-scope/host-choice-recents";
import { NO_HOST_OPTION_REFUSALS } from "@/components/settings/host-scope/host-option-model";
import type { HostScopeOption } from "@/components/settings/host-scope/host-scope-model";
import { HostSwitcher } from "@/components/settings/host-scope/host-switcher";
import type { HostScope } from "@/components/settings/host-scope/use-host-scope";
import { useRegisteredHostsPollLiveness } from "@/hooks/auth/use-registered-hosts-query";
import { useSystemTabModalActions } from "@/stores/tabs/use-system-tab-modal";

/** Which computer's folders the Installed tab lists. */
export function InstalledComputerPicker(props: {
  readonly ref: Ref<HTMLDivElement>;
  readonly scope: HostScope;
  readonly hosts: readonly HostScopeOption[];
}): ReactNode {
  const { ref, scope, hosts } = props;
  const { recentIds, recordAccepted } = useHostChoiceRecents(
    "settings-installed-skills",
    hosts,
  );
  const { openSettings } = useSystemTabModalActions();
  useRegisteredHostsPollLiveness();
  return (
    <div ref={ref} className="w-[clamp(11rem,22vw,17rem)] max-w-full">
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
        surface="toolbar"
        intent="view"
        consequence={{ heading: "Show skills on", hint: "" }}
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
