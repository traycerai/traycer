import { useRef, useState, type ReactNode } from "react";
import { TriangleAlert } from "lucide-react";
import { TEAM_TRANSFER_DISCLOSURE } from "@traycer/protocol/host/environment/team-transfer-disclosure";
import {
  Popover,
  PopoverContent,
  PopoverTrigger,
} from "@/components/ui/popover";

/**
 * What a team receives with a computer, kept behind a warning mark at the start
 * of the review's "move out later" line. A pointer resting on it, a press or a
 * tap, and Enter or Space each open it; Escape or a press outside closes it.
 * Focus alone never opens it: Radix gives focus back to the mark when it
 * closes, and the dialog may focus the mark first. A hover-opened one leaves
 * focus where it was, on opening and on closing.
 */
export function TeamTransferWarning(): ReactNode {
  const [open, setOpen] = useState(false);
  // Opened by a resting pointer, and closed again when it leaves; a press
  // keeps it open.
  const byHover = useRef(false);
  // How this opening began, still true once the pointer has left: a pointer
  // that only rested on the mark never moved focus, so closing must not move
  // it to the mark either.
  const openedByHover = useRef(false);
  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger asChild>
        <button
          type="button"
          aria-label="Details"
          data-testid="one-plan-move-team-warning"
          className="mr-1.5 inline-flex size-5 shrink-0 translate-y-0.75 items-center justify-center rounded-sm text-warning-foreground outline-none focus-visible:ring-2 focus-visible:ring-ring"
          onPointerEnter={(event) => {
            if (event.pointerType !== "mouse") return;
            byHover.current = true;
            openedByHover.current = true;
            setOpen(true);
          }}
          onPointerLeave={() => {
            if (!byHover.current) return;
            byHover.current = false;
            setOpen(false);
          }}
          onClick={(event) => {
            // A press opens it and keeps it open, never toggles it shut.
            event.preventDefault();
            byHover.current = false;
            openedByHover.current = false;
            setOpen(true);
          }}
        >
          <TriangleAlert className="size-4" aria-hidden />
        </button>
      </PopoverTrigger>
      <PopoverContent
        align="start"
        onOpenAutoFocus={(event) => {
          // A resting pointer reads it; it must not take the keyboard's place.
          if (byHover.current) event.preventDefault();
        }}
        onCloseAutoFocus={(event) => {
          // Radix gives focus to the mark on close; after a hover it was
          // never there, so the control that had it keeps it.
          if (openedByHover.current) event.preventDefault();
        }}
        data-testid="one-plan-move-team-warning-content"
      >
        <ul className="list-disc space-y-2 pl-4 text-ui-sm">
          {TEAM_TRANSFER_DISCLOSURE.map((line) => (
            <li key={line}>{line}</li>
          ))}
        </ul>
      </PopoverContent>
    </Popover>
  );
}
