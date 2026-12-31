import type { CourierBubbleMoreEntry } from "@/components/courier/courier-bubble-actions";
import { useCourierActionPlacement } from "@/components/courier/use-courier-action-room";
import { useCourierTouchLine } from "@/components/courier/use-courier-touch-line";
import { useClipboardCopy } from "@/hooks/ui/use-clipboard-copy";
import { toast } from "sonner";
import { reportableErrorToast } from "@/lib/reportable-error-toast";

const COPIED_RESET_MS = 1600;

export function reportCopyError(): void {
  reportableErrorToast("Couldn't copy to clipboard.", undefined, {
    title: "Could not copy to clipboard",
    message: null,
    code: null,
    source: "Clipboard",
  });
}

function toastCopied(): void {
  toast.success("Copied");
}

/**
 * What a copy from a bubble's actions says once it lands: on a touch screen
 * and in the menu behind the three dots the actions close as it is taken, so a
 * toast says it; elsewhere the button itself shows a check.
 */
export function useCourierCopiedToast(): (() => void) | null {
  const touch = useCourierTouchLine();
  const placement = useCourierActionPlacement();
  return touch || placement === "dots" ? toastCopied : null;
}

/** The More entry that copies `text` as plain text. */
export function useCopyTextEntry(text: string): CourierBubbleMoreEntry {
  const { copied, copy } = useClipboardCopy({
    resetMs: COPIED_RESET_MS,
    onSuccess: useCourierCopiedToast(),
    onError: reportCopyError,
  });
  return {
    kind: "copy-text",
    // Plain text is on the clipboard at the press.
    copying: false,
    copied,
    onCopy: () => {
      copy(text);
    },
  };
}
