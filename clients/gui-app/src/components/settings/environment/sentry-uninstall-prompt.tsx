import type { ReactNode } from "react";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogFooter,
  DialogTitle,
} from "@/components/ui/dialog";
import { useOpenLink } from "@/lib/links/open-link";

/**
 * Shown once after a successful Sentry Disconnect whose answer carried the
 * server-built organization integration page. Closing it changes nothing.
 */
export function SentryUninstallPrompt(props: {
  readonly url: string;
  readonly onClose: () => void;
}): ReactNode {
  const openLink = useOpenLink();
  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open) props.onClose();
      }}
    >
      <DialogContent aria-describedby={undefined}>
        <DialogTitle className="text-ui-sm font-normal">
          Uninstall Traycer in Sentry to connect this organization again.
        </DialogTitle>
        <DialogFooter>
          <Button
            type="button"
            onClick={() => {
              props.onClose();
              void openLink(props.url, "account", null);
            }}
          >
            Open Sentry
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
