import { useState, type ReactElement } from "react";
import { Button } from "@/components/ui/button";
import {
  Sheet,
  SheetContent,
  SheetDescription,
  SheetFooter,
  SheetHeader,
  SheetTitle,
} from "@/components/ui/sheet";
import type { ScreencastDialog } from "@/lib/browser-view/sessions/screencast-controller";
import { cn } from "@/lib/utils";
import { useOpenEpicDraftGuard } from "@/lib/epics/use-epic-draft-guard";

/**
 * One dialog body, two containers: a bottom sheet where a finger has to reach
 * the buttons, the tile-local `<dialog>` otherwise. A backdrop dismiss has no
 * button to read intent from - an alert has only one action (OK), so the
 * dismiss is that; confirm/prompt read it as Cancel, exactly as Escape does
 * for `window.confirm()`/`window.prompt()` on a real page.
 */
export function BrowserDialogOverlay(props: {
  readonly dialog: Pick<
    ScreencastDialog,
    "generation" | "type" | "message" | "defaultValue"
  >;
  readonly sheet: boolean;
  readonly onCloseAutoFocus: ((event: Event) => void) | undefined;
  /** The longest answer the dialog's route accepts, `null` when unbounded. */
  readonly promptAnswerMaxChars: number | null;
  /** Enter in a prompt's field answers OK. */
  readonly acceptOnEnter: boolean;
  readonly onRespond: (
    generation: number,
    accept: boolean,
    promptText: string | null,
  ) => void;
}) {
  const maxChars = props.promptAnswerMaxChars;
  const bounded = (text: string): string =>
    maxChars === null ? text : text.slice(0, maxChars);
  const [promptText, setPromptText] = useState(() =>
    bounded(props.dialog.defaultValue),
  );
  useOpenEpicDraftGuard(promptText !== bounded(props.dialog.defaultValue));
  const isAlert = props.dialog.type === "alert";
  const isPrompt = props.dialog.type === "prompt";
  let title = "Confirm";
  if (isAlert) title = "Alert";
  else if (isPrompt) title = "Prompt";
  const respond = (accept: boolean): void => {
    props.onRespond(
      props.dialog.generation,
      accept,
      // Bounded again here: the route can turn out to be native after the
      // answer was typed, and the answer sent is what the route must take.
      accept && isPrompt ? bounded(promptText) : null,
    );
  };
  const promptInput = (className: string): ReactElement | null =>
    isPrompt ? (
      <input
        aria-label="Prompt response"
        className={cn(
          "rounded border border-input bg-background px-3 py-2 text-ui-sm outline-none focus-visible:ring-2 focus-visible:ring-ring",
          className,
        )}
        value={bounded(promptText)}
        {...(maxChars === null ? {} : { maxLength: maxChars })}
        onChange={(event) => setPromptText(bounded(event.currentTarget.value))}
        onKeyDown={(event) => {
          if (!props.acceptOnEnter || event.key !== "Enter") return;
          if (event.nativeEvent.isComposing) return;
          event.preventDefault();
          respond(true);
        }}
      />
    ) : null;
  const actions = (
    <>
      {isAlert ? null : (
        <Button type="button" variant="ghost" onClick={() => respond(false)}>
          Cancel
        </Button>
      )}
      <Button type="button" onClick={() => respond(true)}>
        OK
      </Button>
    </>
  );

  if (props.sheet) {
    return (
      <Sheet
        open
        onOpenChange={(open) => {
          if (open) return;
          respond(isAlert);
        }}
      >
        <SheetContent
          side="bottom"
          showCloseButton={false}
          onCloseAutoFocus={props.onCloseAutoFocus}
          className="pb-safe-bottom"
        >
          <SheetHeader>
            <SheetTitle>{title}</SheetTitle>
            <SheetDescription className="whitespace-pre-wrap break-words text-foreground">
              {props.dialog.message}
            </SheetDescription>
          </SheetHeader>
          {promptInput("mx-4 w-auto")}
          <SheetFooter className="flex-row justify-end">{actions}</SheetFooter>
        </SheetContent>
      </Sheet>
    );
  }
  return (
    <dialog
      open
      aria-label={`${props.dialog.type} dialog`}
      aria-modal="true"
      className="absolute inset-0 z-10 m-0 flex h-full max-h-none w-full max-w-none items-center justify-center border-0 bg-background/60 p-4 text-foreground"
    >
      {/* No taller than the page in view: a long message scrolls, and the
          field and buttons stay where they can be reached. */}
      <div className="flex max-h-full w-full max-w-md flex-col rounded-md border border-border bg-popover p-4 text-popover-foreground shadow-lg">
        <div className="shrink-0 text-ui-base font-medium">{title}</div>
        <div className="mt-2 min-h-0 overflow-y-auto whitespace-pre-wrap break-words text-ui-sm">
          {props.dialog.message}
        </div>
        {promptInput("mt-3 w-full shrink-0")}
        <div className="mt-4 flex shrink-0 justify-end gap-2">{actions}</div>
      </div>
    </dialog>
  );
}
