import { SettingsPanelShell } from "@/components/settings/settings-panel-shell";
import { SettingsRow } from "@/components/settings/settings-row";
import { Button } from "@/components/ui/button";
import { GettingStartedCards } from "@/components/onboarding/getting-started-cards";
import { useGettingStartedChecklist } from "@/components/onboarding/getting-started-checklist";
import { accountUserId, useAuthStore } from "@/stores/auth/auth-store";
import { useWhatsNewStore } from "@/stores/onboarding/whats-new-store";
import { GETTING_STARTED } from "./getting-started-settings.definitions";

/** The Getting started page: the first steps, and the What's new tour. */
export function GettingStartedSettingsPanel() {
  const { entries, complete, guideCount, allDone } =
    useGettingStartedChecklist();
  const userId = useAuthStore(accountUserId);
  return (
    <SettingsPanelShell
      title={GETTING_STARTED.page.label}
      description={GETTING_STARTED.page.description}
      bodyClassName="overflow-visible rounded-none border-0 bg-transparent"
      headerAction={
        allDone ? null : (
          <span
            className="text-ui-xs tabular-nums text-muted-foreground"
            role="status"
          >
            {complete} of {guideCount} complete
          </span>
        )
      }
    >
      {allDone ? null : <GettingStartedCards entries={entries} />}
      <SettingsRow
        row={GETTING_STARTED.definitions.tour}
        control={
          <Button
            variant="outline"
            size="sm"
            onClick={() => useWhatsNewStore.getState().openAgain(userId)}
          >
            Open the tour
          </Button>
        }
      />
    </SettingsPanelShell>
  );
}
