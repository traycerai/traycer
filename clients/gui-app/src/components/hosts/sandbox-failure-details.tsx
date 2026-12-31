import type { ReactNode } from "react";
import { Button } from "@/components/ui/button";
import { DETAILS } from "@/lib/sandboxes/sandbox-strings";
import { useSystemTabModalApiPublished } from "@/stores/tabs/system-tab-modal-bridge";

/** A failure's Details, drawn only while Settings can open on the page it leads to. */
export function SandboxFailureDetails(props: {
  readonly onDetails: (() => void) | null;
}): ReactNode {
  // A send's receipt can outlive the app shell that opens Settings.
  const settingsCanOpen = useSystemTabModalApiPublished();
  if (props.onDetails === null || !settingsCanOpen) return null;
  return (
    <Button
      type="button"
      variant="link"
      size="inline-xs"
      onClick={props.onDetails}
    >
      {DETAILS}
    </Button>
  );
}
