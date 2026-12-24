import { useCallback, useMemo, useRef, useState, type RefObject } from "react";

/** Picking a chart, or the whole dashboard, to ask an agent about. */
export interface DashboardSelection {
  readonly selecting: boolean;
  /** Begun by asking about the whole dashboard, not by picking. */
  readonly asksWhole: boolean;
  /** The control that began it, which gets the focus back. */
  readonly tool: RefObject<HTMLButtonElement | null>;
  readonly begin: (asksWhole: boolean) => void;
  readonly cancel: () => void;
}

export function useDashboardSelection(): DashboardSelection {
  const [mode, setMode] = useState<"pick" | "whole" | null>(null);
  const tool = useRef<HTMLButtonElement>(null);
  const begin = useCallback((asksWhole: boolean) => {
    setMode(asksWhole ? "whole" : "pick");
  }, []);
  const cancel = useCallback(() => {
    setMode(null);
    tool.current?.focus();
  }, []);
  return useMemo(
    () => ({
      selecting: mode !== null,
      asksWhole: mode === "whole",
      tool,
      begin,
      cancel,
    }),
    [begin, cancel, mode],
  );
}
