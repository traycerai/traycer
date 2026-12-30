import type { CSSProperties, ReactNode } from "react";
import { useMobileQuestionEditingActive } from "@/hooks/ui/use-mobile-question-editing";
import { useNativeKeyboardOpen } from "@/hooks/ui/use-native-keyboard-open";
import { useClockReach, useStatusColumn } from "@/lib/layout/status-column";
import { cn } from "@/lib/utils";
import { useMobileHeaderStore } from "@/stores/layout/mobile-header-store";
import "./mobile-header-controls.css";

/**
 * The phone header's readings and, on the iPhone Duo's rail, the presented
 * task's own controls and New Task under them. The rail is mounted beside the
 * header, not in it, so it stays when the keyboard takes the header's row. It
 * hides only while a question's answer is typed, when just the card shows.
 */
export function MobileHeaderControls(props: {
  readonly tabId: string | null;
  readonly children: ReactNode;
}): ReactNode {
  const rail = useStatusColumn();
  const clockReach = useClockReach();
  const questionEditing = useMobileQuestionEditingActive();
  const keyboard = useNativeKeyboardOpen();
  const setNewTaskSlot = useMobileHeaderStore((state) => state.setNewTaskSlot);
  const setSlot = useMobileHeaderStore((state) => state.setRailSlot);
  if (rail === null) return props.children;
  const strip = rail === "open-upright";
  const side =
    rail === "closed-left" ? "left-0 w-safe-left" : "right-0 w-safe-right";
  return (
    <>
      <div
        hidden={questionEditing}
        style={{ "--clock-reach": clockReach } as CSSProperties}
        data-mobile-status-rail={rail}
        data-mobile-shell-touch-scope=""
        className={cn(
          "no-scrollbar fixed z-20 flex items-center gap-1 pointer-coarse:touch-chrome",
          strip
            ? "flex-row-reverse overflow-x-auto"
            : ["flex-col overflow-y-auto", side],
        )}
      >
        {props.children}
        {props.tabId === null ? null : (
          <div
            key={props.tabId}
            data-tab-id={props.tabId}
            ref={setSlot}
            className={cn(
              "flex shrink-0 items-center gap-1 rounded-xl border bg-canvas shadow-sm empty:hidden",
              strip ? "px-1" : "flex-col p-1",
            )}
          />
        )}
        {strip ? (
          <div
            ref={setNewTaskSlot}
            data-mobile-rail-new-task={rail}
            className="flex shrink-0"
          />
        ) : null}
      </div>
      {/* The keyboard covers a column's foot, so meanwhile it is in the
          sidebar. */}
      {keyboard || strip ? null : (
        <div
          ref={setNewTaskSlot}
          hidden={questionEditing}
          style={{ "--clock-reach": clockReach } as CSSProperties}
          data-mobile-rail-new-task={rail}
          data-mobile-shell-touch-scope=""
          className={cn(
            "fixed bottom-safe-bottom z-20 flex justify-center pb-3",
            side,
          )}
        />
      )}
    </>
  );
}
