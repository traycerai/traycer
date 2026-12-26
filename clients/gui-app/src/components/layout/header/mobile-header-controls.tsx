import type { ReactNode } from "react";
import { useNativeKeyboardOpen } from "@/hooks/ui/use-native-keyboard-open";
import { useStatusColumn } from "@/lib/layout/status-column";
import { cn } from "@/lib/utils";
import { useMobileHeaderStore } from "@/stores/layout/mobile-header-store";
import "./mobile-header-controls.css";

export function MobileHeaderControls(props: {
  readonly tabId: string | null;
  readonly children: ReactNode;
}): ReactNode {
  const column = useStatusColumn();
  const keyboard = useNativeKeyboardOpen();
  const setNotificationSlot = useMobileHeaderStore(
    (state) => state.setRailNotificationSlot,
  );
  const setNewTaskSlot = useMobileHeaderStore((state) => state.setNewTaskSlot);
  const setSlot = useMobileHeaderStore((state) => state.setRailSlot);
  const rail = keyboard ? null : column;
  const side =
    rail === "closed-left" ? "left-0 w-safe-left" : "right-0 w-safe-right";
  return (
    <div
      data-mobile-status-rail={rail ?? undefined}
      className={
        rail === null
          ? "contents"
          : cn("fixed flex flex-col items-center gap-1", side)
      }
    >
      {rail === null ? null : (
        <div ref={setNotificationSlot} className="contents" />
      )}
      {props.children}
      {rail !== null && props.tabId !== null ? (
        <div
          key={props.tabId}
          data-tab-id={props.tabId}
          ref={setSlot}
          className="flex flex-col items-center gap-1 rounded-xl border bg-canvas p-1 shadow-sm empty:hidden"
        />
      ) : null}
      {rail === null ? null : (
        <div
          ref={setNewTaskSlot}
          data-mobile-rail-new-task=""
          className={cn(
            "fixed bottom-safe-bottom flex justify-center pb-3",
            side,
          )}
        />
      )}
    </div>
  );
}
