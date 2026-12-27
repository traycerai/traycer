import { useEffect, type ReactNode } from "react";
import { Dialog as DialogPrimitive } from "radix-ui";
import { SystemTabModalSurface } from "@/components/layout/dialogs/system-tab-modal-host";
import { setSystemTabModalApi } from "@/stores/tabs/system-tab-modal-bridge";
import {
  useSystemModalPromotion,
  useSystemPageBecomesModal,
  useSystemTabModalController,
  type SystemTabModalApi,
} from "@/stores/tabs/use-system-tab-modal";

/**
 * The modal as the host draws it, with the real controller and promotion.
 * `onController` hears each controller the layer publishes to the app.
 */
export function SettingsModalLayer(props: {
  readonly onController: (modal: SystemTabModalApi) => void;
}): ReactNode {
  const { onController } = props;
  useSystemPageBecomesModal();
  const modal = useSystemTabModalController();
  const promote = useSystemModalPromotion(modal.active);
  useEffect(() => {
    setSystemTabModalApi(modal);
    onController(modal);
  }, [modal, onController]);
  return (
    <DialogPrimitive.Root
      open={modal.active !== null}
      onOpenChange={(next) => {
        if (!next) modal.close();
      }}
    >
      {modal.active === null ? null : (
        <SystemTabModalSurface
          active={modal.active}
          editingTheme={false}
          onClose={modal.close}
          onPromote={promote}
        />
      )}
    </DialogPrimitive.Root>
  );
}
