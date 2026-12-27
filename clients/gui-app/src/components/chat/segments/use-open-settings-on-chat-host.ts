import { useCallback } from "react";
import { useChatAttachmentScope } from "@/components/chat/chat-attachment-scope-context";
import type { TabHostSettingsOpts } from "@/stores/tabs/system-overlay-types";
import { useSystemTabModalActions } from "@/stores/tabs/use-system-tab-modal";

/** Settings on this chat's machine: the rules it names are the ones it applies. */
export function useOpenSettingsOnChatHost(): (
  opts: TabHostSettingsOpts,
) => void {
  const scope = useChatAttachmentScope();
  const { openSettings } = useSystemTabModalActions();
  return useCallback(
    (opts: TabHostSettingsOpts) => {
      if (scope === null) return;
      openSettings({ ...opts, hostId: scope.hostId });
    },
    [openSettings, scope],
  );
}
