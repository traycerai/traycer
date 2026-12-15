import { useMemo, type ReactNode } from "react";
import { useRegisteredHostsPollLiveness } from "@/hooks/auth/use-registered-hosts-query";
import { useSystemTabModalActions } from "@/stores/tabs/use-system-tab-modal";
import { carryViewedHostIntoSettingsScope } from "./carry-viewed-host-into-settings";
import { useHostChoiceRecents } from "./host-choice-recents";
import { viewPickerHosts } from "./view-host-choices";
import { NO_HOST_OPTION_REFUSALS } from "./host-option-model";
import type { HostScopeOption } from "./host-scope-model";
import { HostSwitcher } from "./host-switcher";
import type { HostScope } from "./use-host-scope";

interface MonitorHostPickerProps {
  readonly scope: HostScope;
  readonly selected: HostScopeOption | null;
  readonly onClose: () => void;
  readonly testId: string;
  readonly singleHost: ReactNode;
}

export function MonitorHostPicker({
  singleHost,
  ...props
}: MonitorHostPickerProps): ReactNode {
  const { scope, selected } = props;
  const selectedId = selected?.hostId ?? null;
  const hosts = useMemo(
    () => viewPickerHosts(scope.hosts, selectedId, false),
    [scope.hosts, selectedId],
  );
  const hasChoice = hosts.some((host) => host.hostId !== selectedId);
  const needsRecovery =
    scope.vanishedHostId !== null ||
    scope.listsFailed ||
    (hosts.length === 0 && scope.isLoading);
  return hasChoice || needsRecovery ? (
    <MonitorHostPickerRow {...props} hosts={hosts} />
  ) : (
    singleHost
  );
}

function MonitorHostPickerRow(
  props: Omit<MonitorHostPickerProps, "singleHost"> & {
    readonly hosts: readonly HostScopeOption[];
  },
): ReactNode {
  const { scope, selected, hosts } = props;
  const { recentIds, recordAccepted } = useHostChoiceRecents("monitor", hosts);
  const { openSettings } = useSystemTabModalActions();
  useRegisteredHostsPollLiveness();
  return (
    <div
      className="flex shrink-0 items-center border-b"
      data-testid={props.testId}
    >
      <HostSwitcher
        hosts={hosts}
        selected={selected}
        readHostAtDispatch={scope.readHostAtDispatch}
        activeHostId={scope.activeHostId}
        onSelect={scope.setHostId}
        onAccepted={recordAccepted}
        recentIds={recentIds}
        refusalByHostId={NO_HOST_OPTION_REFUSALS}
        inertExceptHostId={null}
        action={{
          kind: "manage-hosts",
          onSelect: () => {
            props.onClose();
            carryViewedHostIntoSettingsScope(selected?.hostId ?? null);
            openSettings({
              section: "host",
              resetToGeneral: false,
              tab: "updates",
              draft: null,
              hostId: null,
            });
          },
        }}
        surface="panel-header"
        intent="view"
        consequence={{ heading: "Monitor a host", hint: "" }}
        disabled={false}
        isLoading={scope.isLoading}
        listsFailed={scope.listsFailed}
        accountHasHost={false}
        onRetryLists={scope.retryLists}
        updateViewForHost={null}
        composer={null}
        environmentLabelForHost={null}
      />
    </div>
  );
}
