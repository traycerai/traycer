import { useCallback } from "react";
import { useHostBinding } from "@/lib/host";
import { useAddHostDialogStore } from "@/stores/settings/add-host-dialog-store";
import { useSystemTabModalActions } from "@/stores/tabs/use-system-tab-modal";

/**
 * What "Connect a computer" does wherever it stands - the button, a palette
 * row, a notice's action: opens Add a computer over Settings.
 */
export function useOpenConnectComputer(): () => void {
  const binding = useHostBinding();
  const { openSettings } = useSystemTabModalActions();
  return useCallback(() => {
    useAddHostDialogStore
      .getState()
      .openDialog(binding?.directory.knownHostIds() ?? []);
    openSettings({
      section: null,
      resetToGeneral: false,
      tab: null,
      draft: null,
      hostId: null,
    });
  }, [binding, openSettings]);
}
