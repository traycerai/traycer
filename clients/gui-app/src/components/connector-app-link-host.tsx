import { useEffect, useState, type ReactNode } from "react";
import { TelegramTicketDialog } from "@/components/task-bots/bot-channels/telegram-ticket-dialog";
import { useRunnerHost } from "@/providers/use-runner-host";
import { useSystemTabModalActions } from "@/stores/tabs/use-system-tab-modal";

/** Opens the places the website names in this app. */
export function ConnectorAppLinkHost(): ReactNode {
  const runner = useRunnerHost();
  const { openSettings } = useSystemTabModalActions();
  const [ticket, setTicket] = useState<string | null>(null);
  useEffect(() => {
    const links = runner.onConnectorAppLink((link) => {
      switch (link.kind) {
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
