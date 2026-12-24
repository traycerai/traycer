import { useRef, useState, type ReactNode } from "react";
import { AgentSpinningDots } from "@/components/ui/agent-spinning-dots";
import { Button } from "@/components/ui/button";
import { ConfirmDestructiveDialog } from "@/components/ui/confirm-destructive-dialog";

import { HostRestartSessions } from "@/components/host/host-restart-sessions";

/** What came of asking the host to restart, when it did not. */
export type RestartHostAnswer =
  | {
      readonly kind: "busy";
      readonly message: string;
      /** `null` where nothing here can restart the host over its refusal. */
      readonly force: {
        readonly isForcing: boolean;
        readonly onForce: () => void;
      } | null;
    }
  | {
      readonly kind: "unanswered";
      readonly message: string;
      /** Back to the question, for a restart that does not ask the host. */
      readonly onDontAsk: () => void;
    };

interface RestartHostConfirmDialogProps {
  readonly hostId: string | null;
  readonly open: boolean;
  /** `null` until the host was asked and did not restart. */
  readonly answer: RestartHostAnswer | null;
  /** The ask itself is running, whether first or again. */
  readonly isPending: boolean;
  readonly onOpenChange: (open: boolean) => void;
  /** Asks the host to restart; asks again over an `answer`. */
  readonly onConfirm: () => void;
}

/**
 * The one window a host restart is asked for in. A host that does not restart
 * keeps it open, and what came of asking is said in it.
 *
 * Force restart ends running work, so nothing leads to it: it is drawn only
 * once the host said it is busy, in a row of its own at the other side from
 * the button just pressed, which stays where it was and only asks again. The
 * focus stays there too, or starts on Cancel.
 */
export function RestartHostConfirmDialog(props: RestartHostConfirmDialogProps) {
  // What was asked stays on screen while the window closes.
  const [shownAnswer, setShownAnswer] = useState(props.answer);
  if (props.open && shownAnswer !== props.answer) setShownAnswer(props.answer);
  const answer = props.open ? props.answer : shownAnswer;
  const navigationCloseRef = useRef(false);
  const cancelRef = useRef<HTMLButtonElement | null>(null);
  const isForcing = answer?.kind === "busy" && answer.force?.isForcing === true;
  const acting = props.isPending || isForcing;
  const words = restartWords(answer);
  return (
    <ConfirmDestructiveDialog
      blockedReason={null}
      open={props.open}
      onOpenChange={props.onOpenChange}
      onCloseAutoFocus={(event) => {
        if (!navigationCloseRef.current) return;
        navigationCloseRef.current = false;
        event.preventDefault();
      }}
      cancelRef={cancelRef}
      title={words.title}
      description={<span aria-live="polite">{words.description}</span>}
      cascadeSummary={null}
      actionLabel={answer === null ? "Restart host" : "Try again"}
      tone={answer === null ? "danger" : "neutral"}
      isPending={props.isPending}
      childActionPending={isForcing}
      onConfirm={props.onConfirm}
    >
      {props.open && props.hostId !== null ? (
        <HostRestartSessions
          hostId={props.hostId}
          disabled={acting}
          onNavigate={() => {
            navigationCloseRef.current = true;
            props.onOpenChange(false);
          }}
        />
      ) : null}
      <AnswerAction
        answer={answer}
        live={props.open}
        disabled={acting}
        focusCancel={() => cancelRef.current?.focus()}
      />
    </ConfirmDestructiveDialog>
  );
}

function restartWords(answer: RestartHostAnswer | null): {
  readonly title: string;
  readonly description: string;
} {
  if (answer === null)
    return {
      title: "Restart host?",
      description:
        "Restarting will stop in-progress agents, end any running terminal sessions, and cancel in-flight requests against this host.",
    };
  return {
    title: answer.kind === "busy" ? "Host is busy" : "Host didn't answer",
    description: answer.message,
  };
}

/** What an answer leaves besides asking again, in a row of its own. */
function AnswerAction(props: {
  readonly answer: RestartHostAnswer | null;
  /** False once the window was answered: it is still drawn for a moment. */
  readonly live: boolean;
  readonly disabled: boolean;
  readonly focusCancel: () => void;
}): ReactNode {
  const { answer, live } = props;
  if (answer === null || (answer.kind === "busy" && answer.force === null))
    return null;
  return (
    <div className="flex border-t border-border/60 px-5 py-3">
      {answer.kind === "busy" && answer.force !== null ? (
        <ForceRestartButton
          disabled={props.disabled}
          isForcing={answer.force.isForcing}
          onForce={live ? answer.force.onForce : null}
        />
      ) : null}
      {answer.kind === "unanswered" ? (
        <Button
          type="button"
          variant="outline"
          size="sm"
          disabled={props.disabled}
          onClick={() => {
            if (!live) return;
            answer.onDontAsk();
            // This button goes with the answer it belongs to.
            props.focusCancel();
          }}
          data-testid="host-restart-dont-ask"
        >
          Restart without asking…
        </Button>
      ) : null}
    </div>
  );
}

/**
 * One pointer press forces. Enter, which answers a window without a look at
 * it, does nothing here. Space arms it, and it says so; the next Space forces,
 * so the button can still be used without a pointer. Leaving it disarms it.
 */
function ForceRestartButton(props: {
  readonly disabled: boolean;
  readonly isForcing: boolean;
  /** `null` once the window was answered. */
  readonly onForce: (() => void) | null;
}): ReactNode {
  const { onForce } = props;
  const [armed, setArmed] = useState(false);
  return (
    <Button
      type="button"
      variant="destructive"
      size="sm"
      disabled={props.disabled}
      aria-live="polite"
      onBlur={() => setArmed(false)}
      onKeyDown={(event) => {
        // A key still held from the press before is no answer to this.
        if (event.key === "Enter" || event.repeat) event.preventDefault();
      }}
      onClick={(event) => {
        if (onForce === null) return;
        // A click made by a key, or by a screen reader, has no pointer count.
        if (event.detail === 0 && !armed) {
          setArmed(true);
          return;
        }
        setArmed(false);
        onForce();
      }}
      data-testid="host-busy-force"
    >
      {props.isForcing ? (
        <AgentSpinningDots
          className={undefined}
          testId={undefined}
          variant={undefined}
        />
      ) : null}
      {armed ? "Press again to force restart" : "Force restart"}
    </Button>
  );
}
