import { useEffect } from "react";
import { useRunnerHostOrNull } from "@/providers/use-runner-host";
import {
  getSystemTabModalApi,
  useSystemModalsAvailable,
} from "@/stores/tabs/system-tab-modal-bridge";

/**
 * Opens Settings at Webhook when the app was opened at its address. The shell
 * keeps an early one, so this listens only once Settings can open.
 */
export function WebhookLinkBridge(): null {
  const links = useRunnerHostOrNull()?.webhookLinks ?? null;
  const ready = useSystemModalsAvailable();
  useEffect(() => {
    if (links === null || !ready) return;
    const subscription = links.onOpened(() => {
      getSystemTabModalApi()?.openSettings({
        section: "mcp-servers",
        tab: "webhook",
        draft: null,
        hostId: null,
        resetToGeneral: false,
      });
    });
    return () => {
      subscription.dispose();
    };
  }, [links, ready]);
  return null;
}
