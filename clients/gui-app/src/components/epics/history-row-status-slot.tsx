import { useCallback, type ReactNode } from "react";
import {
  StatusGlyphFocusContext,
  useStatusGlyphFocusHold,
} from "@/components/notifications/status-glyph-focus";
import { ROW_TARGET_SELECTOR } from "@/components/epics/use-history-list-keyboard-nav";

/**
 * Holds one of a row's status marks above the row's own target: the mark keeps
 * its tooltip, and a press on it still presses the row.
 */
export function HistoryRowStatusSlot(props: {
  readonly id: string | undefined;
  readonly rowFocusSession: number | null;
  readonly children: ReactNode;
}): ReactNode {
  const focusHold = useStatusGlyphFocusHold(props.rowFocusSession);
  const forwardClickToRow = useCallback(
    (event: React.MouseEvent<HTMLSpanElement>) => {
      if (event.type === "auxclick" && event.button !== 1) return;
      const target = event.currentTarget
        .closest("li")
        ?.querySelector<HTMLElement>(ROW_TARGET_SELECTOR);
      if (target === null || target === undefined) return;
      event.preventDefault();
      event.stopPropagation();
      target.dispatchEvent(
        new MouseEvent(event.type, {
          bubbles: true,
          cancelable: true,
          button: event.button,
          ctrlKey: event.ctrlKey,
          metaKey: event.metaKey,
          shiftKey: event.shiftKey,
          altKey: event.altKey,
        }),
      );
    },
    [],
  );
  return (
    <StatusGlyphFocusContext.Provider value={focusHold}>
      <span
        id={props.id}
        role="presentation"
        className="pointer-events-auto inline-flex shrink-0 items-center empty:hidden"
        data-testid="epics-list-row-status-slot"
        onClick={forwardClickToRow}
        onAuxClick={forwardClickToRow}
      >
        {props.children}
      </span>
    </StatusGlyphFocusContext.Provider>
  );
}
