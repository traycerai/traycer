import { useState } from "react";
import { SettingsPanelShell } from "@/components/settings/settings-panel-shell";
import { SettingsRow } from "@/components/settings/settings-row";
import { Button } from "@/components/ui/button";
import { MigrationLessonExample } from "@/components/migration-lesson/migration-lesson-example";
import {
  GettingStartedCards,
  MigrationLessonCard,
} from "@/components/onboarding/getting-started-cards";
import { useGettingStartedChecklist } from "@/components/onboarding/getting-started-checklist";
import { useEpicMigrationLessonSettings } from "@/hooks/epic/use-epic-migration-lesson-settings";
import { accountUserId, useAuthStore } from "@/stores/auth/auth-store";
import { useWhatsNewStore } from "@/stores/onboarding/whats-new-store";
import { GETTING_STARTED } from "./getting-started-settings.definitions";

/**
 * The Getting started page: the first steps, what changed in old tasks, and the
 * What's new tour.
 */
export function GettingStartedSettingsPanel() {
  const { entries, complete, guideCount, allDone } =
    useGettingStartedChecklist();
  const userId = useAuthStore(accountUserId);
  const { savedTick, entryHash } = useEpicMigrationLessonSettings();
  // The computer and the person the open example was opened for. With another
  // one, or without the card, it closes and does not come back by itself.
  const [exampleFor, setExampleFor] = useState<string | null>(null);
  const [card, setCard] = useState<HTMLElement | null>(null);
  if (exampleFor !== null && (exampleFor !== entryHash || savedTick === null))
    setExampleFor(null);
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
      {allDone && savedTick === null ? null : (
        <GettingStartedCards entries={allDone ? [] : entries}>
          {savedTick === null ? null : (
            <MigrationLessonCard
              onOpen={(pressed) => {
                setCard(pressed);
                setExampleFor(entryHash);
              }}
            />
          )}
        </GettingStartedCards>
      )}
      {savedTick === null ? null : (
        <MigrationLessonExample
          key={entryHash}
          open={exampleFor !== null}
          savedTick={savedTick}
          returnFocusTo={card}
          onClose={() => {
            setExampleFor(null);
          }}
        />
      )}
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
