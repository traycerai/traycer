import type { ReactNode } from "react";
import { GENERAL } from "@/components/settings/panels/general-settings.definitions";
import { SettingsRow } from "@/components/settings/settings-row";
import { MutedAgentSpinner } from "@/components/ui/agent-spinning-dots";
import { Switch } from "@/components/ui/switch";
import {
  useEpicMigrationLessonSettings,
  useSaveMigrationLessonTick,
} from "@/hooks/epic/use-epic-migration-lesson-settings";
import { trackSettingChanged } from "@/lib/analytics";

/**
 * "Auto-close on done in the future" of the migration lesson, as a setting.
 * Nothing for a person without a migrated task.
 */
export function CloseMigrationWindowRow(): ReactNode {
  const { savedTick } = useEpicMigrationLessonSettings();
  const save = useSaveMigrationLessonTick("toast");
  if (savedTick === null) return null;
  const row = GENERAL.definitions.closeMigrationWindowWhenDone;
  return (
    <SettingsRow
      row={row}
      control={
        <div className="flex items-center gap-2">
          {save.isPending ? <MutedAgentSpinner /> : null}
          <Switch
            checked={(save.isPending ? save.variables : savedTick) === "on"}
            disabled={save.isPending}
            onCheckedChange={(close) => {
              trackSettingChanged("general", "closeMigrationWindowWhenDone");
              save.mutate(close ? "on" : "off");
            }}
            aria-label={row.label}
          />
        </div>
      }
    />
  );
}
