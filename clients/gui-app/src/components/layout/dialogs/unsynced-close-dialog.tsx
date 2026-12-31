import { useRef } from "react";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
interface UnsyncedCloseDialogProps {
  readonly open: boolean;
  readonly mode: "reload-window" | "close-window";
  readonly onWait: () => void;
  readonly onDiscard: () => void;
}

export function UnsyncedCloseDialog(props: UnsyncedCloseDialogProps) {
  const keepOpenRef = useRef<HTMLButtonElement | null>(null);
  const { onDiscard, onWait, open } = props;
  const reload = props.mode === "reload-window";
  const closeWindow = props.mode === "close-window";

  return (
    <Dialog
      open={open}
      onOpenChange={(next) => {
        if (!next) onWait();
      }}
    >
      <DialogContent
        {...(closeWindow ? { "aria-describedby": undefined } : {})}
        data-testid={
          reload ? "window-reload-unsynced-dialog" : "epic-tab-unsynced-dialog"
        }
        onOpenAutoFocus={(event) => {
          // A destructive confirmation must not open focused on its
          // destructive control. Radix's `FocusScope` focuses the first
          // tabbable descendant, and this footer's DOM order puts the
          // destructive "Close anyway" first, which is what puts the safe
          // action rightmost on `sm:` per the layout convention; without
          // this, measured in real Chrome:
          //
          //   FOCUS_ON_OPEN = epic-tab-unsynced-discard
          //   TAB_ORDER     = discard > wait > close-x
          //
          // `__tests__/unsynced-close-dialog.test.tsx` pins both the focus
          // and the DOM order it compensates for.
          //
          // Focus is moved rather than the footer reordered - reordering would
          // trade a keyboard hazard for a visual-convention break. Fails safe:
          // with nothing to focus, Radix's own default runs rather than being
          // prevented and stranding focus outside the trap.
          const safe = keepOpenRef.current;
          if (safe === null) return;
          event.preventDefault();
          safe.focus();
        }}
      >
        <DialogHeader>
          <DialogTitle>You have unsynced changes.</DialogTitle>
          {reload ? (
            <DialogDescription>
              They'll be discarded if you reload this window now.
            </DialogDescription>
          ) : null}
        </DialogHeader>
        <DialogFooter>
          <Button
            type="button"
            variant="destructive"
            onClick={onDiscard}
            data-testid={
              closeWindow
                ? "quit-intercept-discard"
                : "epic-tab-unsynced-discard"
            }
          >
            {reload ? "Reload anyway" : "Close anyway"}
          </Button>
          <Button
            type="button"
            variant="default"
            onClick={onWait}
            data-testid="epic-tab-unsynced-wait"
            ref={keepOpenRef}
          >
            Keep open
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
