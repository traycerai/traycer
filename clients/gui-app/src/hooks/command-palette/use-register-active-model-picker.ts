/**
 * Registers the active composer's model-picker controller for the life of the
 * host component while `enabled`. Mirrors `useRegisterFocusedComposerControls`:
 * the controller is parked in a ref so the picker's per-render handler-identity
 * churn doesn't thrash the registry - the registry always invokes the latest
 * `toggle` / `getSelectionSummary` through the ref. When `enabled` is false
 * (inactive surface, disabled picker, or a non-composer host), the registration
 * lifts automatically.
 */
import { useEffect, useRef } from "react";
import { useSurfacePresence } from "@/components/epic-tabs/surface-presence";
import {
  notifyActiveModelPickerChanged,
  registerActiveModelPicker,
  type ActiveModelPickerController,
} from "@/lib/commands/active-model-picker-registry";

export function useRegisterActiveModelPicker(
  enabled: boolean,
  controller: ActiveModelPickerController,
): void {
  const controllerRef = useRef<ActiveModelPickerController>(controller);
  const presence = useSurfacePresence(enabled);

  useEffect(() => {
    controllerRef.current = controller;
    notifyActiveModelPickerChanged();
  }, [controller]);

  useEffect(
    () =>
      presence.during(() =>
        registerActiveModelPicker({
          toggle: () => controllerRef.current.toggle(),
          openForHarness: (harnessId) =>
            controllerRef.current.openForHarness?.(harnessId),
          getSurfaceKey: () => controllerRef.current.getSurfaceKey?.() ?? null,
          getSelectionSummary: () =>
            controllerRef.current.getSelectionSummary(),
        }),
      ),
    [presence],
  );
}
