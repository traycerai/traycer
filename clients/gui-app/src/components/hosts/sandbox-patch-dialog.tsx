import type { ReactNode } from "react";
import type { SandboxSummary } from "@traycer/protocol/host/sandbox-control";
import { AgentSpinningDots } from "@/components/ui/agent-spinning-dots";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";

/** The frame and form of the editors over a sandbox's patch. */

export interface SandboxDialogProps {
  readonly sandbox: SandboxSummary;
  readonly open: boolean;
  readonly onOpenChange: (open: boolean) => void;
  readonly onCloseAutoFocus?: ((event: Event) => void) | undefined;
}

/**
 * The frame of the patch editors. Its form lives inside the dialog's
 * content, which unmounts on close, so each open starts from the row's
 * current values.
 */
export function PatchDialogFrame(
  props: SandboxDialogProps & {
    readonly title: string;
    readonly testId: string;
    readonly pending: boolean;
    readonly children: ReactNode;
  },
): ReactNode {
  return (
    <Dialog
      open={props.open}
      onOpenChange={props.pending ? undefined : props.onOpenChange}
    >
      <DialogContent
        layout="banded"
        className="w-full min-w-0"
        style={{ maxWidth: "min(92vw, 28rem)" }}
        showCloseButton={false}
        onCloseAutoFocus={props.onCloseAutoFocus}
        aria-describedby={undefined}
        data-testid={props.testId}
      >
        <DialogHeader>
          <DialogTitle className="wrap-anywhere">{props.title}</DialogTitle>
        </DialogHeader>
        {props.children}
      </DialogContent>
    </Dialog>
  );
}

export function PatchForm(props: {
  readonly testId: string;
  readonly pending: boolean;
  readonly saveDisabled: boolean;
  readonly onCancel: () => void;
  readonly onSave: () => void;
  readonly children: ReactNode;
}): ReactNode {
  return (
    <form
      className="flex flex-col"
      onSubmit={(event) => {
        event.preventDefault();
        if (!props.saveDisabled && !props.pending) props.onSave();
      }}
    >
      <div className="flex flex-col gap-3 px-5 py-4">{props.children}</div>
      <DialogFooter>
        <Button
          type="button"
          variant="ghost"
          size="sm"
          disabled={props.pending}
          onClick={props.onCancel}
        >
          Cancel
        </Button>
        <Button
          type="submit"
          size="sm"
          disabled={props.pending || props.saveDisabled}
          data-testid={`${props.testId}-save`}
        >
          {props.pending ? (
            <AgentSpinningDots
              className={undefined}
              testId={undefined}
              variant={undefined}
            />
          ) : null}
          Save
        </Button>
      </DialogFooter>
    </form>
  );
}
