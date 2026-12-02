import { useMemo, type ReactNode } from "react";
import { Monitor } from "lucide-react";
import { HostSwitcher } from "@/components/settings/host-scope/host-switcher";
import { HostScopeConnecting } from "@/components/settings/host-scope/host-scope-gate";
import {
  credentialTargetHostOptions,
  hostTakesCredentials,
  SANDBOX_CREDENTIALS_REFUSED,
} from "@/components/settings/host-scope/host-option-model";
import {
  onboardingHostIsSandbox,
  onboardingHostReadiness,
  type OnboardingHostPicker,
} from "@/components/onboarding/onboarding-host-picker-model";
import { useRegisteredHostsPollLiveness } from "@/hooks/auth/use-registered-hosts-query";
import { cn } from "@/lib/utils";
import "./onboarding-host-picker.css";

/** A device picker for live panels; a single device needs only its name. */
export function OnboardingHostPickerBar(props: {
  readonly picker: OnboardingHostPicker;
  readonly className: string;
}): ReactNode {
  const { scope } = props.picker;
  // The tour signs providers in on the picked host and imports onto it, and a
  // sandbox refuses credentials: it is never offered here.
  const hosts = useMemo(
    () => credentialTargetHostOptions(scope.hosts),
    [scope.hosts],
  );
  // Every host the tour cannot reach, with the word its row would carry if
  // the status column were silent. The row's own status word ("offline",
  // "stopped") speaks first when it has one; this only makes the row inert.
  const refusalByHostId = useMemo(
    (): ReadonlyMap<string, string> =>
      new Map(
        hosts
          .filter((host) => !host.connectable)
          .map((host) => [host.hostId, "unreachable"]),
      ),
    [hosts],
  );
  // The host rows are served by a NON-polling observer; the Settings sidebar
  // is normally what opts a window into the liveness poll. During the tour
  // this bar is the only host-list surface on screen, so it carries the same
  // opt-in for as long as it is up.
  useRegisteredHostsPollLiveness();
  return (
    <header
      data-testid="onboarding-host-picker-bar"
      className={cn(
        "onboarding-host-control flex min-w-0 shrink-0 items-center text-foreground",
        props.className,
      )}
    >
      <Monitor
        aria-hidden="true"
        className="pointer-events-none absolute left-2.5 size-3.5 shrink-0 text-muted-foreground"
      />
      {hosts.length === 1 && hosts[0]?.hostId === scope.hostId ? (
        <span
          data-testid="onboarding-host-name"
          className="min-w-0 break-words py-1.5 pl-8 pr-2.5 text-[0.8125rem]"
        >
          {scope.hostLabel}
        </span>
      ) : (
        <div className="flex min-w-0 flex-1">
          <HostSwitcher
            hosts={hosts}
            // A sandbox scope is never shown as the tour's pick: it is not one
            // of the rows above, and the stages are held until a personal
            // host is chosen.
            selected={
              scope.host !== null && hostTakesCredentials(scope.host)
                ? scope.host
                : null
            }
            activeHostId={scope.activeHostId}
            onSelect={props.picker.onSelectHost}
            // The tour WRITES to the picked host - it imports sessions onto
            // it and configures its providers - so a host with no route is
            // refused here rather than offered as a click that lands on a
            // dead stage. A refusal rather than the `pin` intent, which
            // would gate the same rows: `pin` also drops the ACTIVE tag and
            // the "currently viewing" mark, and the tour has exactly the
            // distinction those carry - following this window's host, or
            // looking at another one - the same way the usage popover does.
            refusalByHostId={refusalByHostId}
            inertExceptHostId={null}
            // No trailing "Manage hosts" row: the tour renders outside the
            // app shell, so the Settings overlay that row would open has no
            // surface to appear on until the tour is over. Managing hosts is
            // Settings' job; the tour only picks among the ones that exist.
            action={null}
            surface="inline"
            intent="view"
            consequence={null}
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
      )}
    </header>
  );
}

/** Keep another device's data hidden while the selected one connects. */
export function OnboardingHostUnavailableNotice(props: {
  readonly picker: OnboardingHostPicker;
  /**
   * A refusal only the STAGE can state - the session-import step's "this host
   * is too old to scan" - or `null` for the scope's own three states. A caller
   * sets it only once the host is otherwise usable, since a host with no
   * client has negotiated nothing to refuse with.
   */
  readonly refusal: string | null;
}): ReactNode {
  const { scope } = props.picker;
  return (
    <div className="flex min-h-0 flex-1 items-center justify-center p-6">
      {onboardingHostReadiness(props.picker) === "connecting" ? (
        <HostScopeConnecting hostName={scope.hostLabel} />
      ) : (
        <div
          role="status"
          data-testid="onboarding-host-unavailable"
          className="flex max-w-[40ch] flex-col items-center gap-2 text-center"
        >
          <p className="text-ui-sm font-medium text-foreground">
            {onboardingNoticeHeadline(props.picker, props.refusal)}
          </p>
          <p className="text-ui-sm text-muted-foreground">
            {onboardingNoticeNextStep(props.picker, props.refusal)}
          </p>
        </div>
      )}
    </div>
  );
}

function onboardingNoticeHeadline(
  picker: OnboardingHostPicker,
  refusal: string | null,
): string {
  const { scope } = picker;
  if (onboardingHostIsSandbox(picker)) return SANDBOX_CREDENTIALS_REFUSED;
  if (refusal !== null) return refusal;
  return scope.status === "vanished"
    ? `${scope.hostLabel} is no longer connected`
    : `Can't reach ${scope.hostLabel}`;
}

function onboardingNoticeNextStep(
  picker: OnboardingHostPicker,
  refusal: string | null,
): string {
  if (onboardingHostIsSandbox(picker)) {
    return "Pick one of your own devices to continue.";
  }
  return refusal === null
    ? "Reconnect this device to continue."
    : `Update Traycer on ${picker.scope.hostLabel}.`;
}
