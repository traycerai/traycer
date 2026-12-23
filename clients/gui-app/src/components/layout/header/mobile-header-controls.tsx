import type { ReactNode } from "react";
import { useMobileStripForm } from "@/components/layout/tabs/mobile-strip-form-context";
import { useNativeKeyboardOpen } from "@/hooks/ui/use-native-keyboard-open";
import { useStatusColumn } from "@/lib/layout/status-column";
import { useMobileHeaderStore } from "@/stores/layout/mobile-header-store";
import "./mobile-header-controls.css";

export function MobileHeaderControls(props: {
  readonly tabId: string | null;
  readonly children: ReactNode;
}): ReactNode {
  const column = useStatusColumn();
  const keyboard = useNativeKeyboardOpen();
  const setNotificationSlot = useMobileHeaderStore(
    (state) => state.setNotificationSlot,
  );
  const setNewTaskSlot = useMobileHeaderStore((state) => state.setNewTaskSlot);
  const setSlot = useMobileHeaderStore((state) => state.setRailSlot);
  const rail = column && !keyboard;
  // A hidden sidebar's own bell is off screen, so its bell stays in the header
  // row while the keyboard takes the rail away.
  const bellHere = useMobileStripForm() === "hidden" || rail;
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
      {bellHere ? <div ref={setNotificationSlot} className="contents" /> : null}
      {rail && props.tabId !== null ? (
        <div
          key={props.tabId}
          data-tab-id={props.tabId}
          ref={setSlot}
          className="flex flex-col items-center gap-1 rounded-xl border bg-canvas p-1 shadow-sm empty:hidden"
        />
      ) : null}
      {rail ? (
        <div
          ref={setNewTaskSlot}
          data-mobile-rail-new-task=""
          className="fixed right-0 bottom-safe-bottom flex w-safe-right justify-center pb-3"
        />
      ) : null}
    </div>
  );
}
