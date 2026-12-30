import { useMoveSheetStore } from "@/stores/settings/move-sheet-store";
import { useOnePlanMoveStore } from "@/stores/settings/one-plan-move-store";

export function useMoveSheetOpen(): boolean {
  const sheetOpen = useMoveSheetStore((state) => state.target !== null);
  const onePlanOpen = useOnePlanMoveStore((state) => state.request !== null);
  return sheetOpen || onePlanOpen;
}
