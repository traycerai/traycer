import type { ReactNode } from "react";
import {
  Dialog,
  DialogContent,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { TYPED_PHONE_SHEET_CLASSES } from "@/components/ui/phone-sheet";
import { cn } from "@/lib/utils";

/** A window about GitLab's projects. On a phone it is a bottom sheet. */
export function GitlabProjectsWindow(props: {
  readonly title: string;
  /** The button pressed, where focus returns. */
  readonly opener: HTMLButtonElement;
  /** A save is on its way, and closing would hide how it ends. */
  readonly busy: boolean;
  readonly onClose: () => void;
  readonly children: ReactNode;
}): ReactNode {
  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open && !props.busy) props.onClose();
      }}
    >
      <DialogContent
        className={cn("flex flex-col sm:max-w-md", TYPED_PHONE_SHEET_CLASSES)}
        data-phone-sheet=""
        showCloseButton={false}
        returnFocusTo={props.opener}
        aria-describedby={undefined}
      >
        <DialogHeader>
          <DialogTitle>{props.title}</DialogTitle>
        </DialogHeader>
        {props.children}
      </DialogContent>
    </Dialog>
  );
}

/** Its buttons, side by side also on a phone. */
export function GitlabProjectsWindowFooter(props: {
  readonly children: ReactNode;
}): ReactNode {
  return (
    <DialogFooter className="max-sm:flex-row max-[28rem]:rounded-b-none max-[28rem]:pb-safe-bottom-gutter max-sm:*:min-h-11 max-sm:*:flex-1">
      {props.children}
    </DialogFooter>
  );
}
