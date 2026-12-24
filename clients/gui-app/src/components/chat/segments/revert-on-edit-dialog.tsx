import { useRef, type ReactNode } from "react";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Kbd } from "@/components/ui/kbd";
import { ShortcutHint } from "@/components/ui/shortcut-hint";
import { formatChordForDisplay } from "@/lib/keybindings/chord";
import { isInputMethodKey } from "@/lib/keybindings/plain-enter";
import { RevertArtifactsCheckbox } from "./revert-artifacts-checkbox";

interface RevertOnEditDialogProps {
  readonly open: boolean;
  readonly onOpenChange: (open: boolean) => void;
  /**
   * "Also undo artifacts", held by the owner beside `open`, which checks it
   * again each time the question opens.
   */
  readonly revertArtifacts: boolean;
  readonly onRevertArtifactsChange: (revertArtifacts: boolean) => void;
  readonly onRevert: (revertArtifacts: boolean) => void;
  readonly onDontRevert: () => void;
  /**
   * `null` when the transcript below the edit point is not fully hydrated and
   * the artifacts in scope therefore cannot be counted from this side. The
   * opt-out still renders, without a number.
   */
  readonly artifactCount: number | null;
  /**
   * Items parked in the message queue. The edit neither clears them nor
   * changes when they run, so the dialog names them to avoid surprise. The
   * copy deliberately says "when the queue next runs" rather than "after this
   * turn": a queue paused by an errored turn holds its items individually
   * paused, which blocks the host's auto-resume, so those messages wait for
   * the user to resume rather than following the replacement turn.
   */
  readonly queuedCount: number;
}

/**
 * Shown when the owner submits an edit to a previous message that has file
 * edits below it. Both choices send the message and clear later ones; "Send
 * and undo files" also puts those files back to before the edited message.
 * Enter sends and keeps the files, Shift+Enter sends and undoes them, and Esc
 * cancels - matching the key hints in the footer, wherever the focus is: Enter
 * on "Send and undo files" keeps them too, and only Space or a click presses
 * it. Cancel is the exception, and takes both Enters as a cancel. Each action
 * closes the dialog synchronously (the composer/message list reflects the
 * result), so there is no in-dialog pending state.
 */
export function RevertOnEditDialog(props: RevertOnEditDialogProps): ReactNode {
  const {
    artifactCount,
    onDontRevert,
    onOpenChange,
    onRevert,
    open,
    queuedCount,
    revertArtifacts,
  } = props;
  const cancelRef = useRef<HTMLButtonElement>(null);
  const keepRef = useRef<HTMLButtonElement>(null);
  // A closed question plays out its exit animation still mounted, focus and
  // keys included: nothing in it may confirm or keep anything once it closed.
  const whileOpen = (act: () => void): void => {
    if (open) act();
  };
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent
        layout="banded"
        className="flex w-full min-w-0 flex-col overflow-hidden"
        style={{ maxWidth: "min(92vw, 34rem)" }}
        showCloseButton={false}
        data-testid="revert-on-edit-dialog"
        onOpenAutoFocus={(event) => {
          event.preventDefault();
          keepRef.current?.focus();
        }}
        onKeyDown={(event) => {
          if (event.key !== "Enter") return;
          const composing = isInputMethodKey(event.nativeEvent);
          if (event.target === cancelRef.current && !composing) return;
          event.preventDefault();
          // A key still held from before the question opened answers nothing.
          if (composing || event.repeat) return;
          whileOpen(() => {
            if (!event.shiftKey) {
              onDontRevert();
              return;
            }
            if (event.ctrlKey || event.metaKey || event.altKey) return;
            onRevert(revertArtifacts);
          });
        }}
      >
        <DialogHeader className="space-y-1">
          <DialogTitle>Send the edited message?</DialogTitle>
        </DialogHeader>
        <div className="-m-1 min-h-0 space-y-3 overflow-y-auto px-6 py-5">
          <DialogDescription>
            The messages after this one are cleared. File changes made since
            then can be undone or kept.
            {queuedCount > 0
              ? ` ${queuedCount} queued ${queuedCount === 1 ? "message stays" : "messages stay"} queued and will send after the edited message when the queue next runs.`
              : null}
          </DialogDescription>

          {artifactCount === null || artifactCount > 0 ? (
            <RevertArtifactsCheckbox
              count={artifactCount}
              checked={revertArtifacts}
              onCheckedChange={props.onRevertArtifactsChange}
              disabled={false}
            />
          ) : null}
        </div>

        <DialogFooter className="mt-2">
          <Button
            ref={cancelRef}
            type="button"
            variant="ghost"
            size="sm"
            onClick={() => {
              onOpenChange(false);
            }}
          >
            Cancel
            <ShortcutHint>
              <Kbd>{formatChordForDisplay("escape")}</Kbd>
            </ShortcutHint>
          </Button>
          <Button
            ref={keepRef}
            type="button"
            size="sm"
            onClick={() => {
              whileOpen(onDontRevert);
            }}
            data-testid="revert-on-edit-keep"
          >
            Send and keep files
            <ShortcutHint>
              <Kbd>{formatChordForDisplay("enter")}</Kbd>
            </ShortcutHint>
          </Button>
          <Button
            type="button"
            variant="destructive"
            size="sm"
            onClick={() => {
              whileOpen(() => {
                onRevert(revertArtifacts);
              });
            }}
            data-testid="revert-on-edit-confirm"
          >
            Send and undo files
            <ShortcutHint>
              <Kbd>{formatChordForDisplay("shift+enter")}</Kbd>
            </ShortcutHint>
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
