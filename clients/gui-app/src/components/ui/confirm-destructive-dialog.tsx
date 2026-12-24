import { useRef, type ReactNode, type RefObject } from "react";
import { AlertTriangle } from "lucide-react";
import { AgentSpinningDots } from "@/components/ui/agent-spinning-dots";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogTitle,
} from "@/components/ui/dialog";
import { focusReturnTarget } from "@/components/ui/overlay-focus-return";
import { cn } from "@/lib/utils";

export interface ConfirmDestructiveDialogProps {
  children?: ReactNode;
  /** Let navigation closes retain destination focus instead of restoring the opener. */
  onCloseAutoFocus?: (event: Event) => void;
  onFocusReturnComplete?: () => void;
  /**
   * The control whose activation opened the dialog, from a caller that
   * handled the activation. Without one, the opener is the element focused as
   * the dialog opens, which is not the control where a press does not focus
   * it (a tap or click on a button in WebKit).
   */
  returnFocusTo?: HTMLElement | null;
  onPresent?: () => void;
  open: boolean;
  onOpenChange: (open: boolean) => void;
  title: string;
  /**
   * Text, or text with an inline link; it reads as one paragraph.
   *
   * `null` with no cascade summary, no blocked reason to show and no children
   * is a question its title asks in full: the dialog is then the title and
   * the buttons, with no paragraph and nothing naming one as its description.
   */
  description: ReactNode;
  /** Optional cascade summary inlined into the description. Omit when no descendants. */
  cascadeSummary: string | null;
  /**
   * What the cascade sentence says the summary is nested under: one row is
   * "nested under it", a selection of rows is "nested under them".
   *
   * Omitted means "it", which every caller deleting a single target is. Only a
   * caller that can delete several at once passes the other, and it passes the
   * word rather than a count because the word is all the sentence needs.
   */
  cascadeNestedUnder?: "it" | "them";
  /** Label for the destructive action button (e.g. "Delete" or "Remove"). */
  actionLabel: string;
  /**
   * "danger", when omitted: something is lost. "neutral" is for an action that
   * can be taken back, such as an archive, so the red mark stays a warning.
   */
  tone?: "danger" | "neutral";
  isPending: boolean;
  /**
   * Keep Cancel, Escape and the overlay live while `isPending`, with Cancel
   * relabelled "Close". Only the confirm button stays inert.
   *
   * Opt-in, and off by default, because the lock is load-bearing for many
   * callers: their `onOpenChange(false)` clears the target the running
   * mutation was armed against, or resets a retry key, and some do not
   * disable their opener while pending. Turn it on only for a caller whose
   * action runs to completion on its own once dispatched, whose close handler
   * clears nothing the mutation still needs, and whose opener is disabled
   * while pending - typically a long-running host call that would otherwise
   * hold a modal over the app until it settles.
   */
  dismissableWhilePending?: boolean;
  /**
   * An action of the children's own is running, which shows its own progress:
   * the confirm button is inert beside it, and Cancel only closes.
   */
  childActionPending?: boolean;
  /**
   * Where the focus starts, each time the dialog is drawn: a pane that loses
   * and regains focus draws it again. "cancel", when omitted, whatever buttons
   * the children hold. "content" is for a caller whose children hold the field
   * to type in.
   */
  initialFocus?: "cancel" | "content";
  /** For a caller whose children take away the control that had the focus. */
  cancelRef?: RefObject<HTMLButtonElement | null>;
  /**
   * Why this action cannot be performed at all, or `null` when it can.
   *
   * Disables confirm and renders the reason. Deliberately not optional: a
   * caller that can be blocked and a caller that never is must both say so,
   * because the failure of the omitted case is an enabled destructive button.
   *
   * An EMPTY reason disables confirm without a sentence: a typed
   * confirmation that has not been typed yet is not a refusal to explain.
   *
   * For a MULTI-target action the reason must name the blocking targets. A
   * refusal that does not say which row to deselect turns a clean refusal into
   * a dead end - the whole reason refusing beats partially succeeding is that
   * the user can act on it.
   */
  blockedReason: string | null;
  onConfirm: () => void;
}

/** Whether the dialog has nothing to draw between its title and its buttons. */
function asksInTitleAlone(props: ConfirmDestructiveDialogProps): boolean {
  return (
    props.description === null &&
    props.cascadeSummary === null &&
    (props.blockedReason === null || props.blockedReason.length === 0) &&
    (props.children === undefined || props.children === null)
  );
}

/** What the question adds under its title. */
function ConfirmBody(props: ConfirmDestructiveDialogProps): ReactNode {
  const { description, cascadeSummary, blockedReason } = props;
  return (
    <div className="min-h-0 overflow-y-auto">
      <div className="space-y-1.5 px-5 pt-1.5 pb-5">
        <DialogDescription className="wrap-anywhere">
          {description}
        </DialogDescription>
        {cascadeSummary !== null ? (
          <p
            className="text-ui-sm leading-relaxed text-muted-foreground"
            data-testid="confirm-cascade-meta"
          >
            This will also delete{" "}
            <span className="font-medium text-foreground">
              {cascadeSummary}
            </span>{" "}
            nested under {props.cascadeNestedUnder ?? "it"}.
          </p>
        ) : null}
        {blockedReason !== null && blockedReason.length > 0 ? (
          <p
            className="text-ui-sm leading-relaxed font-medium text-destructive wrap-anywhere"
            data-testid="confirm-blocked-reason"
          >
            {blockedReason}
          </p>
        ) : null}
      </div>
      {props.children}
    </div>
  );
}

export function ConfirmDestructiveDialog(props: ConfirmDestructiveDialogProps) {
  const {
    open,
    onOpenChange,
    title,
    actionLabel,
    isPending,
    blockedReason,
    onConfirm,
  } = props;
  const danger = props.tone !== "neutral";
  const closeLocked = isPending && props.dismissableWhilePending !== true;
  const titleOnly = asksInTitleAlone(props);
  const acting = isPending || props.childActionPending === true;

  /**
   * The control the dialog was opened FROM, so Escape and Cancel have somewhere
   * to return the keyboard to.
   *
   * Every caller of this component opens it by setting `open`, from a button
   * rendered outside the dialog's own root - none renders a `DialogTrigger`. So
   * Radix's modal content, which composes its own close handler that calls
   * `preventDefault()` and then focuses `triggerRef.current`, was focusing
   * `null`; and because it had prevented the default, the FocusScope's generic
   * "restore what was focused before" was skipped too. Escape and Cancel
   * therefore dropped focus on `document.body` - a keyboard user was returned
   * to the top of the page after dismissing a dialog they had opened
   * deliberately, and a screen-reader user was told nothing.
   *
   * A caller that handled the activation names the control (`returnFocusTo`).
   * Otherwise it is captured in `onOpenAutoFocus` rather than in an effect
   * because that is the one moment the opener is still the active element:
   * Radix's FocusScope dispatches it after reading `document.activeElement`
   * and before moving focus into the dialog, and a parent effect would run
   * only after the child scope had already taken it.
   */
  const openerRef = useRef<HTMLElement | null>(null);
  const ownCancelRef = useRef<HTMLButtonElement | null>(null);
  const cancelRef = props.cancelRef ?? ownCancelRef;

  return (
    <Dialog open={open} onOpenChange={closeLocked ? undefined : onOpenChange}>
      <DialogContent
        layout="banded"
        showCloseButton={false}
        className="flex w-[min(92vw,28rem)] flex-col sm:max-w-md"
        data-testid="confirm-destructive-dialog"
        returnFocusTo={props.returnFocusTo}
        onOpenAutoFocus={(event) => {
          const active = props.returnFocusTo ?? document.activeElement;
          // `document.body` is what "nothing was focused" looks like, not an
          // opener. Capturing it would make the close handler preventDefault
          // and focus an unfocusable element - the same place Radix ends up,
          // but by overriding a path rather than by leaving it alone.
          openerRef.current =
            active instanceof HTMLElement && active !== document.body
              ? active
              : null;
          props.onPresent?.();
          // A locked Cancel takes no focus; the dialog's own first stop does.
          if (props.initialFocus === "content" || closeLocked) return;
          event.preventDefault();
          cancelRef.current?.focus();
        }}
        onFocusReturnComplete={props.onFocusReturnComplete}
        onCloseAutoFocus={(event) => {
          const opener = openerRef.current;
          openerRef.current = null;
          props.onCloseAutoFocus?.(event);
          if (event.defaultPrevented) return;
          // `isConnected` is not defensiveness - it is what lets this compose
          // with the callers that already handle their own post-confirm focus.
          //
          // Radix runs this handler from a `setTimeout(0)`, so it fires AFTER
          // the commit in which the confirmed action re-rendered. A caller that
          // focuses something itself on that render (`repo-branch-prefix-section`
          // does) would have it stolen back
          // a tick later - except that the reason such a caller needs its own
          // mechanism at all is that its confirmed action REPLACED the subtree
          // holding the opener. So the opener is detached exactly when the
          // caller has a better answer, and this defers to it.
          //
          // Falling through rather than focusing a detached node also costs
          // nothing: `.focus()` on one is a silent no-op, so both paths reach
          // `document.body`. What is returned here is the DECISION, not the
          // outcome.
          if (opener === null || !opener.isConnected) return;
          // A caller that keeps this dialog dismissable while its action
          // runs disables the opener for that window. With no surface to
          // return to then, fall through to the default, which lands on the
          // body either way.
          const target = focusReturnTarget(opener);
          if (target === null) return;
          // Radix's own handler runs only while the default is not prevented,
          // so preventing it here is what stops the null-trigger focus from
          // undoing this.
          event.preventDefault();
          target.focus();
        }}
      >
        <div
          className={cn(
            "flex shrink-0 items-start gap-3 px-5 pt-5",
            titleOnly && "pb-5",
          )}
        >
          {danger ? (
            <div className="flex size-9 shrink-0 items-center justify-center rounded-full bg-destructive/10 text-destructive">
              <AlertTriangle className="size-4" aria-hidden />
            </div>
          ) : null}
          <DialogTitle className="min-w-0 wrap-anywhere">{title}</DialogTitle>
        </div>
        {titleOnly ? null : <ConfirmBody {...props} />}

        <div className="flex shrink-0 justify-end gap-2 border-t border-border/60 bg-foreground/3 px-5 py-3">
          <Button
            ref={cancelRef}
            type="button"
            variant="outline"
            size="sm"
            disabled={closeLocked}
            onClick={() => {
              onOpenChange(false);
            }}
            data-testid="confirm-cancel"
          >
            {/* Once dispatched there is nothing left to cancel: the action
                runs regardless and this button only closes the dialog. */}
            {acting && !closeLocked ? "Close" : "Cancel"}
          </Button>
          <Button
            type="button"
            variant={danger ? "destructive" : "default"}
            size="sm"
            disabled={blockedReason !== null}
            aria-disabled={acting || blockedReason !== null ? true : undefined}
            onClick={() => {
              // Still drawn, and still focused, while it fades out: an answer
              // already given is not followed by another.
              if (!open || acting || blockedReason !== null) return;
              onConfirm();
            }}
            data-testid="confirm-action"
          >
            {isPending ? (
              <AgentSpinningDots
                className={undefined}
                testId={undefined}
                variant={undefined}
              />
            ) : null}
            {actionLabel}
          </Button>
        </div>
      </DialogContent>
    </Dialog>
  );
}
