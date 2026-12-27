import {
  useEffect,
  useEffectEvent,
  useRef,
  useState,
  type ReactNode,
} from "react";
import { TelegramTicketDialog } from "@/components/task-bots/bot-channels/telegram-ticket-dialog";
import { startNewTask } from "@/components/task-bots/new-conversation-actions";
import { newBotMessage } from "@/lib/new-bot-message";
import { useSettingsPresence } from "@/hooks/settings/use-settings-presence";
import { useRunnerHost } from "@/providers/use-runner-host";
import { useSystemTabModalActions } from "@/stores/tabs/use-system-tab-modal";

/** Opens the places the website names in this app. */
export function ConnectorAppLinkHost(): ReactNode {
  const runner = useRunnerHost();
  const { openSettings } = useSystemTabModalActions();
  // Settings editors own their unsaved work. Keep the latest link until
  // the person closes Settings, even if they move it to a background tab.
  const settings = useSettingsPresence();
  const pending = useRef<string | null>(null);
  const openPending = useEffectEvent(() => {
    if (settings !== "closed" || pending.current === null) return;
    const text = pending.current;
    pending.current = null;
    startNewTask({ replace: false, text });
  });
  useEffect(() => {
    if (settings === "closed") openPending();
  }, [settings]);
  const [ticket, setTicket] = useState<string | null>(null);
  useEffect(() => {
    const links = runner.onConnectorAppLink((link) => {
      switch (link.kind) {
        case "discord-new-bot":
          pending.current = newBotMessage("discord", link.server);
          openPending();
          return;
        case "telegram-ticket":
          setTicket(link.ticket);
          return;
        case "telegram-settings":
          openSettings({
            section: "mcp-servers",
            resetToGeneral: false,
            tab: null,
            draft: null,
            hostId: null,
          });
      }
    });
    return () => links.dispose();
  }, [runner, openSettings]);
  return ticket === null ? null : (
    <TelegramTicketDialog
      key={ticket}
      ticket={ticket}
      onClose={() => setTicket((now) => (now === ticket ? null : now))}
    />
  );
}
