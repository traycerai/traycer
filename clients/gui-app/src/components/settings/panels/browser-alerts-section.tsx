import type { ReactNode } from "react";
import type { BrowserPermissionState } from "@traycer-clients/shared/platform/runner-host";
import { ALERTS } from "@/components/settings/panels/alerts-settings.definitions";
import { SettingsRow } from "@/components/settings/settings-row";
import { AgentSpinningDots } from "@/components/ui/agent-spinning-dots";
import { Button } from "@/components/ui/button";
import { useBrowserPermissionQuery } from "@/hooks/runner/use-browser-permission-query";
import { useBrowserPermissionRequestMutation } from "@/hooks/runner/use-browser-permission-request-mutation";
import { useSettingsAvailabilityContext } from "@/hooks/settings/use-settings-availability-context";

const STATE_DESCRIPTIONS: Readonly<Record<BrowserPermissionState, string>> = {
  prompt:
    "Show an alert when Traycer is not in front. A Traycer tab must stay open.",
  granted: "On while a Traycer tab is open.",
  denied:
    "Blocked. Allow notifications for this site in your browser's settings.",
  unsupported: "This browser can't show alerts.",
};

/**
 * The website's one place to turn the browser's alerts on. The gate is the
 * only thing rendered above the row, whose hooks need a runner host.
 */
export function BrowserAlertsSection(): ReactNode {
  const availability = useSettingsAvailabilityContext();
  if (!ALERTS.definitions.browserAlerts.availableWhen(availability)) {
    return null;
  }
  return <BrowserAlertsRow />;
}

function BrowserAlertsRow(): ReactNode {
  const permission = useBrowserPermissionQuery();
  const request = useBrowserPermissionRequestMutation();
  // A browser whose permission cannot be read cannot show an alert either.
  const state = permission.isError ? "unsupported" : permission.data;
  return (
    <SettingsRow
      row={ALERTS.definitions.browserAlerts}
      status={state === undefined ? "Checking…" : STATE_DESCRIPTIONS[state]}
      control={
        state === "prompt" ? (
          <Button
            type="button"
            variant="default"
            size="sm"
            disabled={request.isPending}
            onClick={() => request.mutate()}
          >
            {request.isPending ? (
              <AgentSpinningDots
                className={undefined}
                testId="browser-alerts-request-spinner"
                variant={undefined}
              />
            ) : null}
            Turn on
          </Button>
        ) : null
      }
    />
  );
}
