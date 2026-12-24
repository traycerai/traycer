import { useEffect } from "react";
import type { GuiHarnessId } from "@traycer/protocol/host/index";
import {
  openActiveModelPickerForHarness,
  subscribeActiveModelPicker,
} from "@/lib/commands/active-model-picker-registry";
import { newConversationSurfaceKey } from "@/stores/host/surface-host-selection-store";

/**
 * Opens the model picker of the task's New bot box on `harnessId`'s models,
 * once the box has one. `onOpened` is told, so that an ask which outlives the
 * box is not answered again when the box is drawn anew.
 */
export function useAskedModelPicker(
  epicId: string,
  harnessId: GuiHarnessId | undefined,
  onOpened: (() => void) | null,
): void {
  useEffect(() => {
    if (harnessId === undefined) return;
    let opened = false;
    const open = (): void => {
      if (opened) return;
      opened = openActiveModelPickerForHarness(
        harnessId,
        newConversationSurfaceKey(epicId),
      );
      if (opened) onOpened?.();
    };
    open();
    return subscribeActiveModelPicker(open);
  }, [epicId, harnessId, onOpened]);
}
