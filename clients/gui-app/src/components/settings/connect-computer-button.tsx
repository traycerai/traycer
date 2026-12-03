import type { ReactNode } from "react";
import { Button } from "@/components/ui/button";
import { useHostBinding } from "@/lib/host";
import { useAddHostDialogStore } from "@/stores/settings/add-host-dialog-store";
import { useSystemTabModalActions } from "@/stores/tabs/use-system-tab-modal";

export function ConnectComputerButton(props: {
  readonly releaseNamedHost: (() => boolean) | undefined;
  readonly size?: "sm";
}): ReactNode {
  const binding = useHostBinding();
  const { openSettings } = useSystemTabModalActions();
  return (
      <Button
        type="button"
        size={props.size}
        variant="outline"
        onClick={() => {
          if (props.releaseNamedHost?.() === false) return;
          const knownHostIds = binding?.directory.knownHostIds() ?? [];
          useAddHostDialogStore.getState().openDialog(knownHostIds);
          openSettings({
            section: null,
            resetToGeneral: false,
            tab: null,
            draft: null,
            hostId: null,
          });
        }}
      >
        Connect a computer
      </Button>
  );
}

