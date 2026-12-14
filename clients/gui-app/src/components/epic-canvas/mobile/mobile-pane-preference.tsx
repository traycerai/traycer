import {
  MobilePanePreference,
  type SecondaryPreference,
} from "./use-mobile-pane-focus";
import { useMemo, useState, type ReactNode } from "react";
import { selectMobileTile } from "./mobile-tile-selection";
import { useEpicCanvasStore } from "@/stores/epics/canvas/store";

/** Remember the actual pair, independently of space and session readiness. */
export function MobilePanePreferenceOwner(props: {
  readonly tabId: string;
  readonly children: ReactNode;
}) {
  const [preferred, select] = useState<SecondaryPreference | null>(null);
  const current = useEpicCanvasStore((state) => {
    if (preferred === null) return true;
    const canvas = state.canvasByTabId[props.tabId];
    return (
      canvas !== undefined &&
      state.mobileSecondaryTileByTabId[props.tabId]?.instanceId ===
        preferred.secondary &&
      canvas.tilesByInstanceId[preferred.secondary] !== undefined &&
      selectMobileTile(canvas)?.ref.instanceId === preferred.primary
    );
  });
  if (!current) select(null);
  const value = useMemo(() => ({ preferred, select }), [preferred]);
  return (
    <MobilePanePreference value={value}>{props.children}</MobilePanePreference>
  );
}
