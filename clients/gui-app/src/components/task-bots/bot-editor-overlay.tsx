import { useState, type ReactNode } from "react";
import { useBotEditorSheet } from "@/hooks/ui/use-bot-editor-sheet";
import { Dialog, DialogContent, DialogTitle } from "@/components/ui/dialog";
import { Sheet, SheetContent } from "@/components/ui/sheet";
import { cn } from "@/lib/utils";

export function BotEditorOverlay(props: {
  /** A control before the title that is not part of the window's name. */
  readonly leading?: ReactNode;
  readonly title: ReactNode;
  readonly children: ReactNode;
  readonly onOpenAutoFocus?: (event: Event) => void;
  readonly onClose: () => void;
  readonly wide?: boolean;
}): ReactNode {
  const phone = useBotEditorSheet();
  // The targeted visit owns the in-flight Settings action and its return.
  const [openedOnPhone] = useState(phone);
  const sheet = props.wide ? openedOnPhone : phone;
  const change = (open: boolean): void => {
    if (!open) props.onClose();
  };
  const content = (
    <>
      <div className="flex min-w-0 items-center gap-1 pe-8">
        {props.leading}
        <DialogTitle>{props.title}</DialogTitle>
      </div>
      {props.children}
    </>
  );
  if (sheet)
    return (
      <Sheet open onOpenChange={change}>
        <SheetContent
          onOpenAutoFocus={props.onOpenAutoFocus}
          side="bottom"
          // Leaves what it opened over showing above it.
          className="pb-safe-bottom data-[side=bottom]:max-h-[calc(var(--spacing-safe-dvh)-var(--spacing-safe-bottom)-1.75rem)]"
          aria-describedby={undefined}
        >
          <div className="flex min-h-0 min-w-0 flex-col gap-4 p-4">
            {content}
          </div>
        </SheetContent>
      </Sheet>
    );
  return (
    <Dialog open onOpenChange={change}>
      <DialogContent
        onOpenAutoFocus={props.onOpenAutoFocus}
        layout="padded"
        className={cn(props.wide ? "sm:max-w-3xl" : "sm:max-w-md")}
        aria-describedby={undefined}
      >
        {content}
      </DialogContent>
    </Dialog>
  );
}
