import type { ReactElement } from "react";
import {
  Popover,
  PopoverContent,
  PopoverTrigger,
} from "@/components/ui/popover";

/**
 * An open dialog the keyboard's barrier blocks for: a popover's content, a
 * `role="dialog"`, rendered by the real primitive so it registers as a dialog
 * surface. Non-modal, so a key the barrier failed to hold back could still
 * move focus out to whatever it targets.
 */
export function OpenDialogSurface(): ReactElement {
  return (
    <Popover open>
      <PopoverTrigger>Open</PopoverTrigger>
      <PopoverContent>Blocking</PopoverContent>
    </Popover>
  );
}
