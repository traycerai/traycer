import { useEffect } from "react";
import { focusedChatAddress } from "@/lib/composer/focused-chat-address";
import {
  bindStartupKeysToAccount,
  dropStartupKeys,
  dropStartupKeysUnless,
} from "@/lib/composer/startup-keys";
import { useAuthStore } from "@/stores/auth/auth-store";
import { useEpicCanvasStore } from "@/stores/epics/canvas/store";
import { useTabsStore } from "@/stores/tabs/store";

/**
 * Ends what text typed while the window was starting can be delivered to
 * (`lib/composer/startup-keys.ts`): the window signing out or showing the
 * sign-in surface, another account, or the window focusing anything but the
 * chat it restored. Outside the host gate, so it holds while the gate does.
 */
export function StartupKeysBridge(props: { readonly admitted: boolean }): null {
  const { admitted } = props;
  const userId = useAuthStore((state) => state.profile?.userId ?? null);
  useEffect(() => {
    if (!admitted) {
      dropStartupKeys();
      return;
    }
    if (userId !== null) bindStartupKeysToAccount(userId);
  }, [admitted, userId]);
  useEffect(() => {
    const check = (): void => {
      dropStartupKeysUnless(focusedChatAddress());
    };
    const stopTabs = useTabsStore.subscribe(check);
    const stopCanvas = useEpicCanvasStore.subscribe(check);
    return () => {
      stopTabs();
      stopCanvas();
    };
  }, []);
  return null;
}
