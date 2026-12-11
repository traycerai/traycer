import { useClipboardCopy } from "@/hooks/ui/use-clipboard-copy";
import { reportableErrorToast } from "@/lib/reportable-error-toast";

const COPIED_RESET_MS = 1600;

function reportCopyError(): void {
  reportableErrorToast("Couldn't copy to clipboard.", undefined, {
    title: "Could not copy to clipboard",
    message: null,
    code: null,
    source: "Clipboard",
  });
}

/**
 * An entry of a bubble's More: copying the bubble's text, with whether a copy
 * just landed.
 */
export interface CourierBubbleMoreEntry {
  readonly kind: "copy-text";
  readonly copied: boolean;
  readonly onCopy: () => void;
}

/** The More entry that copies `text` as plain text. */
export function useCopyTextEntry(text: string): CourierBubbleMoreEntry {
  const { copied, copy } = useClipboardCopy({
    resetMs: COPIED_RESET_MS,
    onSuccess: null,
    onError: reportCopyError,
  });
  return {
    kind: "copy-text",
    copied,
    onCopy: () => {
      copy(text);
    },
  };
}
