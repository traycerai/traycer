import { useDragToDismissKeyboard } from "@/components/layout/shell/use-drag-to-dismiss-keyboard";

/** The phone app's tap-to-dismiss, mounted beside the control as the shell mounts it. */
export function TapToDismissKeyboard(): null {
  useDragToDismissKeyboard();
  return null;
}
