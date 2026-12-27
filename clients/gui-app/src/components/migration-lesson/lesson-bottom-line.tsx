import { useId, type ReactNode } from "react";
import { AgentSpinningDots } from "@/components/ui/agent-spinning-dots";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { DialogFooter } from "@/components/ui/dialog";
import { Label } from "@/components/ui/label";
import { keepNoticesAbove } from "@/components/ui/notice-clearance";
import { useIsMobileViewport } from "@/hooks/ui/use-mobile-viewport";
import { useOpenLink } from "@/lib/links/open-link";

const LEARN_MORE_URL = "https://docs.traycer.ai/panels/agents";

// The window zooms into place. Its animation ends on the dialog, and the
// transform changes the footer’s position without resizing it.
function keepMigrationButtonsClear(footer: HTMLDivElement | null) {
  if (footer === null) return;
  const dialog = footer.closest('[data-slot="dialog-content"]');
  let release = keepNoticesAbove(footer);
  function placed(event: Event): void {
    if (event.target !== dialog) return;
    release?.();
    release = keepNoticesAbove(footer);
  }
  dialog?.addEventListener("animationend", placed);
  return () => {
    dialog?.removeEventListener("animationend", placed);
    release?.();
  };
}

export function MigrationFooter(props: {
  readonly children: ReactNode;
}): ReactNode {
  const isPhone = useIsMobileViewport();
  return (
    // On a phone the window scrolls as a whole, under this line.
    <div
      className={
        isPhone
          ? "sticky bottom-0 z-10 mt-auto shrink-0 bg-popover"
          : "contents"
      }
    >
      <DialogFooter
        ref={keepMigrationButtonsClear}
        className="flex-row flex-wrap items-center justify-end"
      >
        {props.children}
      </DialogFooter>
    </div>
  );
}

/** The bottom line of the lesson: its box, "Learn more" and the button. */
export function LessonBottomLine(props: {
  readonly boxLabel: string;
  readonly checked: boolean;
  readonly onCheckedChange: (checked: boolean) => void;
  readonly saving: boolean;
  readonly failed: boolean;
  readonly buttonLabel: string;
  readonly onPress: () => void;
  /** A way out beside the button, `null` for none. */
  readonly onClose: (() => void) | null;
}): ReactNode {
  const openLink = useOpenLink();
  const isPhone = useIsMobileViewport();
  const boxId = useId();
  return (
    <MigrationFooter>
      <div className="mr-auto flex flex-wrap items-center gap-x-4 gap-y-1 max-sm:basis-full">
        <Label htmlFor={boxId} variant="option">
          <Checkbox
            id={boxId}
            checked={props.checked}
            disabled={props.saving}
            onCheckedChange={(checked) => {
              props.onCheckedChange(checked === true);
            }}
          />
          {props.boxLabel}
        </Label>
        {props.failed ? (
          <p role="alert" className="text-destructive">
            Couldn't save. Try again.
          </p>
        ) : null}
      </div>
      <Button variant="ghost" asChild>
        <a
          href={LEARN_MORE_URL}
          onClick={(event) => {
            event.preventDefault();
            void openLink(LEARN_MORE_URL, "docs", null);
          }}
        >
          Learn more
        </a>
      </Button>
      {props.onClose === null ? null : (
        <Button variant="outline" onClick={props.onClose}>
          Close
        </Button>
      )}
      <Button
        disabled={props.saving}
        onClick={props.onPress}
        className={isPhone ? "grow" : undefined}
      >
        {props.saving ? (
          <AgentSpinningDots
            className={undefined}
            testId={undefined}
            variant={undefined}
          />
        ) : null}
        {props.buttonLabel}
      </Button>
    </MigrationFooter>
  );
}
