import type { ReactNode } from "react";
import { GENERAL } from "@/components/settings/panels/general-settings.definitions";
import { SettingsRow } from "@/components/settings/settings-row";
import { Switch } from "@/components/ui/switch";
import { trackSettingChanged } from "@/lib/analytics";
import { useAuthStore } from "@/stores/auth/auth-store";
import {
  selectBotConfirmSkipped,
  setBotConfirmSkipped,
  useBotRulesListStore,
  type ConfirmWindow,
} from "@/stores/task-bots/bot-rules-list-store";

const SETTINGS = {
  archive: "askBeforeArchivingBot",
  delete: "askBeforeDeletingBot",
  "inner-worktrees": "askBeforeDeletingInnerWorktrees",
} as const;

/** Whether one window asks first: the way back from "Don't ask again". */
export function AskBeforeRow(props: {
  readonly window: ConfirmWindow;
}): ReactNode {
  const { window } = props;
  const viewerId = useAuthStore(
    (state) => state.contextMetadata?.userId ?? null,
  );
  const skipped = useBotRulesListStore(
    selectBotConfirmSkipped(viewerId ?? "", window),
  );
  const setting = SETTINGS[window];
  const row = GENERAL.definitions[setting];
  return (
    <SettingsRow
      row={row}
      control={
        <Switch
          checked={!skipped}
          disabled={viewerId === null}
          onCheckedChange={(ask) => {
            if (viewerId === null) return;
            trackSettingChanged("general", setting);
            setBotConfirmSkipped(viewerId, window, !ask);
          }}
          aria-label={row.label}
        />
      }
    />
  );
}
