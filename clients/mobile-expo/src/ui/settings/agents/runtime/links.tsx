import { useEffect } from "react";
import {
  settleUsageBotSettings,
  useBotSettingsDialogStore,
} from "@/components/task-bots/bot-settings-dialog-store";
import { setSystemTabModalApi } from "@/stores/tabs/system-tab-modal-bridge";
import { useSystemTabModalActions } from "@/stores/tabs/use-system-tab-modal";
import { useNavigator } from "../../../shell/navigator";
import { openBotSettings } from "../../../task/settings";
import { useSettings } from "../../frame";

/** Lets the reference app's pages open settings pages and bots here. */
export function SettingsLinks() {
  const { computer, close } = useSettings();
  const { openSettings, setSection } = useSystemTabModalActions();
  const go = useNavigator();
  useEffect(() => {
    // Nothing counts as laid over the app, as on a phone in the reference, so
    // every link runs `openSettings` whole: the tab, computer and draft it
    // names reach the page.
    setSystemTabModalApi({
      active: null,
      openSettings,
      openHistory: () => go.openHistory(),
      close,
      setSection,
      isOverlayActive: () => false,
    });
    return () => setSystemTabModalApi(null);
  }, [go, close, openSettings, setSection]);
  useEffect(
    () =>
      // Settling the request at once keeps the page from opening the bot's task
      // first, which its settings do not need here.
      useBotSettingsDialogStore.subscribe(({ pendingUsage }) => {
        if (pendingUsage === null) return;
        settleUsageBotSettings(pendingUsage, null);
        const { taskId, botChatId } = pendingUsage.bot;
        openBotSettings(
          go,
          computer,
          { id: taskId, title: "" },
          botChatId,
          pendingUsage.initialTab,
        );
      }),
    [go, computer],
  );
  return null;
}
