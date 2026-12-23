import { useSyncExternalStore, type ReactNode } from "react";
import { useNativeKeyboardOpen } from "@/hooks/ui/use-native-keyboard-open";
import { getMobileAppPlatform } from "@/lib/mobile-app";
import {
  readSafeAreaInsets,
  subscribeToSafeAreaInsets,
} from "@/lib/safe-area-insets";
import { useMobileHeaderStore } from "@/stores/layout/mobile-header-store";
import "./mobile-header-controls.css";

// The open Duo's landscape status column is 84pt on the right. Never
// put controls in a conventional phone's landscape camera inset.
function hasStatusColumn(): boolean {
  if (getMobileAppPlatform() !== "ios") return false;
  const { left, right, top } = readSafeAreaInsets();
  const { clientWidth, clientHeight } = document.documentElement;
  return (
    left === 0 &&
    top === 0 &&
    right === 84 &&
    clientWidth > clientHeight &&
    clientHeight >= 600
  );
}

export function MobileHeaderControls(props: {
  readonly tabId: string | null;
  readonly children: ReactNode;
}): ReactNode {
  const column = useSyncExternalStore(
    subscribeToSafeAreaInsets,
    hasStatusColumn,
  );
  const keyboard = useNativeKeyboardOpen();
  const setNotificationSlot = useMobileHeaderStore(
    (state) => state.setNotificationSlot,
  );
  const setSlot = useMobileHeaderStore((state) => state.setRailSlot);
  const rail = column && !keyboard;
  return (
    <div
      data-mobile-status-rail={rail ? "" : undefined}
      className={
        rail
          ? "fixed right-0 flex w-safe-right flex-col items-center gap-1"
          : "contents"
      }
    >
      {props.children}
      {rail ? <div ref={setNotificationSlot} className="contents" /> : null}
      {rail && props.tabId !== null ? (
        <div
          key={props.tabId}
          data-tab-id={props.tabId}
          ref={setSlot}
          className="flex flex-col items-center gap-1 rounded-xl border bg-canvas p-1 shadow-sm empty:hidden"
        />
      ) : null}
    </div>
  );
}
