import { useEffect, useRef } from "react";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import {
  epicHasUnsyncedEdits,
  getOpenEpicRegistry,
} from "@/lib/registries/epic-session-registry";

interface UnsyncedCloseDialogProps {
  readonly open: boolean;
  readonly epicId: string | null;
  readonly mode?: "reload-window" | "close-window";
  readonly onWait: () => void;
  readonly onDiscard: () => void;
}

function discardCopy(mode: UnsyncedCloseDialogProps["mode"]): {
  description: string;
  action: string;
} {
  if (mode === "close-window")
    return {
      description: "Closing this window discards its unsynced changes.",
      action: "Discard changes and close",
    };
  if (mode === "reload-window")
    return {
      description: "They'll be discarded if you reload this window now.",
      action: "Discard changes and reload",
    };
  return {
    description:
      "They'll be discarded if you close the tab now. Keep it open and they'll sync as soon as the connection returns.",
    action: "Discard changes and close tab",
  };
}

export function UnsyncedCloseDialog(props: UnsyncedCloseDialogProps) {
  const keepOpenRef = useRef<HTMLButtonElement | null>(null);
  const { onDiscard, onWait, open, epicId } = props;
  const reload = props.mode === "reload-window";
  const closeWindow = props.mode === "close-window";
  const copy = discardCopy(props.mode);

  useEffect(() => {
    if (epicId === null) return;
    const registry = getOpenEpicRegistry();
    const check = () => {
      if (!epicHasUnsyncedEdits(epicId)) {
        onWait();
      }
    };
    const unsubscribe = registry.subscribe(check);
    check();
    return () => {
      unsubscribe();
    };
  }, [epicId, onWait]);

  return (
    <Dialog
      open={open}
      onOpenChange={(next) => {
        if (!next) onWait();
      }}
    >
      <DialogContent
        data-testid={
          reload ? "window-reload-unsynced-dialog" : "epic-tab-unsynced-dialog"
        }
        onOpenAutoFocus={(event) => {
          // A destructive confirmation must not open focused on its
          // destructive control. Radix's `FocusScope` focuses the first
          // tabbable descendant, and this footer's DOM order puts the
          // destructive "Discard changes and close tab" first, which is what puts the safe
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
          <DialogTitle>
            {reload || closeWindow
              ? "You have unsynced changes."
              : "You have unsynced changes for this task."}
          </DialogTitle>
          <DialogDescription>{copy.description}</DialogDescription>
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
            {copy.action}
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
