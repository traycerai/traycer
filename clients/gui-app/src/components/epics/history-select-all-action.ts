import type { HistorySelectionBarProps } from "@/components/epics/history-selection-bar";

/** What the one Select all button offers now, in its order of precedence. */
export function historySelectAllAction(
  selection: Pick<
    HistorySelectionBarProps,
    | "isSelectAllPending"
    | "isSelectAllIncomplete"
    | "allSelected"
    | "canSelect"
    | "onSelectAll"
    | "onStopSelectAll"
    | "onDeselectAll"
  >,
): {
  readonly kind: "stop" | "retry" | "deselect" | "select";
  readonly label: string;
  readonly disabled: boolean;
  readonly onPress: () => void;
} {
  if (selection.isSelectAllPending) {
    return {
      kind: "stop",
      label: "Stop",
      disabled: false,
      onPress: selection.onStopSelectAll,
    };
  }
  const disabled = !selection.canSelect;
  if (selection.isSelectAllIncomplete) {
    return {
      kind: "retry",
      label: "Try again",
      disabled,
      onPress: selection.onSelectAll,
    };
  }
  return selection.allSelected
    ? {
        kind: "deselect",
        label: "Deselect all",
        disabled: false,
        onPress: selection.onDeselectAll,
      }
    : {
        kind: "select",
        label: "Select all",
        disabled,
        onPress: selection.onSelectAll,
      };
}
