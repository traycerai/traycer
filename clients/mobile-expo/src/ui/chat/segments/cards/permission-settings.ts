import type { SettingsRuleDraft } from "@/stores/tabs/system-overlay-types";
import { localRowCohort } from "@/components/settings/environment/local-row-cohort";
import { armSettingsOpenIntent } from "@/stores/tabs/settings-open-intent-store";
import { useNavigator } from "../../../shell/navigator";
import { useTranscript } from "../context";
import { usePlacement } from "./place";

interface Place {
  readonly tab: string | null;
  readonly draft: SettingsRuleDraft | null;
}

/** Settings › Permissions of the chat's computer. */
export function usePermissionSettings() {
  const hostId = useTranscript().computer.remote?.hostId ?? null;
  const navigator = useNavigator();
  const { own } = usePlacement(true);
  return {
    /** Its judge and rules are this person's to change. */
    ownRules: own !== null && localRowCohort(own.status).kind === "local",
    open: ({ tab, draft }: Place) => {
      armSettingsOpenIntent({
        section: "permissions",
        tab,
        draft,
        hostId,
        resetToGeneral: false,
      });
      navigator.openSettings("permissions");
    },
  };
}
