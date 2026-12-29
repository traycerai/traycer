import type { ReactNode } from "react";
import { toast } from "sonner";
import { GENERAL } from "@/components/settings/panels/general-settings.definitions";
import { SettingsRow } from "@/components/settings/settings-row";
import { Switch } from "@/components/ui/switch";
import {
  useEpicMigrationLessonSettings,
  useSaveMigrationLessonTick,
} from "@/hooks/epic/use-epic-migration-lesson-settings";
import { trackSettingChanged } from "@/lib/analytics";
import { toastFromHostError } from "@/lib/host-error-toast";

const NOT_SAVED = "Couldn't save. Try again.";

/**
 * "Close when done in other tasks" of the migration lesson, as a setting.
 * Nothing for a person without a migrated task.
 */
export function CloseMigrationWindowRow(): ReactNode {
  const { savedTick } = useEpicMigrationLessonSettings();
  const save = useSaveMigrationLessonTick();
  if (savedTick === null) return null;
  const row = GENERAL.definitions.closeMigrationWindowWhenDone;
  return (
    <SettingsRow
      row={row}
      control={
        <Switch
          checked={(save.isPending ? save.variables : savedTick) === "on"}
          disabled={save.isPending}
          onCheckedChange={(close) => {
            trackSettingChanged("general", "closeMigrationWindowWhenDone");
            save.mutate(close ? "on" : "off", {
              onSuccess: (answer) => {
                if (answer.outcome === "refused") toast.error(NOT_SAVED);
              },
              onError: (error) => toastFromHostError(error, NOT_SAVED),
            });
          }}
          aria-label={row.label}
        />
      }
    />
  );
}
