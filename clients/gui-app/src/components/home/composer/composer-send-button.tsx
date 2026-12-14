import { ArrowUp, Square } from "lucide-react";
import { memo, useEffect, useState, type ReactNode } from "react";
import { Button } from "@/components/ui/button";
import { TooltipWrapper } from "@/components/ui/tooltip-wrapper";
import type { ChatActiveTurn } from "@traycer/protocol/host/agent/gui/subscribe";
import { useIsMobileViewport } from "@/hooks/ui/use-mobile-viewport";
import { cn } from "@/lib/utils";
import { AgentSpinningDots } from "@/components/ui/agent-spinning-dots";

interface ComposerSendButtonProps {
  canSubmit: boolean;
  attachmentPending: boolean;
  onSubmit: () => void;
  activeTurnStatus: ChatActiveTurn["status"] | null;
  stopDisabled: boolean;
  onStopTurn: (() => void) | null;
  /**
   * When non-null (send mode only), the button is disabled and shows this
   * string as its tooltip - e.g. "Link at least one folder to start." `null`
   * leaves the normal "Send" affordance.
   */
  disabledHint: string | null;
}

const BUTTON_CLASS_NAME =
  "size-8 rounded-full disabled:bg-foreground/8 disabled:text-muted-foreground aria-disabled:cursor-not-allowed aria-disabled:bg-foreground/8 aria-disabled:text-muted-foreground aria-disabled:hover:bg-foreground/8";

function ComposerSendButtonImpl(props: ComposerSendButtonProps) {
  const {
    canSubmit,
    attachmentPending,
    onSubmit,
    activeTurnStatus,
    stopDisabled,
    onStopTurn,
    disabledHint,
  } = props;
  // On a phone-width viewport Return inserts a newline (`chat-list-keymap`),
  // so this button is the only way to queue a message mid-turn. Same VIEWPORT
  // signal as the keymap, so the two can never disagree.
  const phone = useIsMobileViewport();
  // One button in one place: a phone turns Stop into Send while the draft
  // holds something sendable, and back into Stop when it is cleared. A draft
  // the composer refuses to send (the turn is stopping, an approval is
  // pending) keeps Stop, so Stop is never hidden behind a dead Send. An
  // attachment still being prepared keeps Send, whose spinner says so.
  const showsSend =
    activeTurnStatus === null ||
    (phone &&
      activeTurnStatus !== "stopping" &&
      (canSubmit || attachmentPending));
  const stopHeld = useStopHeldAfterSend(phone && showsSend);

  if (showsSend) {
    return (
      <SendButton
        canSubmit={canSubmit}
        attachmentPending={attachmentPending}
        onSubmit={onSubmit}
        disabledHint={disabledHint}
        queueing={activeTurnStatus !== null}
      />
    );
  }

  return (
    <StopButton
      activeTurnStatus={activeTurnStatus}
      disabled={stopHeld || stopDisabled || onStopTurn === null}
      onStopTurn={onStopTurn}
    />
  );
}

/**
 * How long Stop stays disabled after it takes Send's place on a phone. A send
 * empties the draft, so the button under the finger becomes Stop at once; a
 * second tap of a double tap must not end the turn the first tap fed.
 */
const STOP_HOLD_AFTER_SEND_MS = 500;

/** True for {@link STOP_HOLD_AFTER_SEND_MS} after `phoneSend` turns false. */
function useStopHeldAfterSend(phoneSend: boolean): boolean {
  const [wasPhoneSend, setWasPhoneSend] = useState(phoneSend);
  const [held, setHeld] = useState(false);
  if (wasPhoneSend !== phoneSend) {
    setWasPhoneSend(phoneSend);
    setHeld(wasPhoneSend);
  }
  useEffect(() => {
    if (!held) return undefined;
    const timer = window.setTimeout(() => {
      setHeld(false);
    }, STOP_HOLD_AFTER_SEND_MS);
    return () => {
      window.clearTimeout(timer);
    };
  }, [held]);
  return held;
}

export const ComposerSendButton = memo(ComposerSendButtonImpl);

interface SendButtonProps {
  canSubmit: boolean;
  attachmentPending: boolean;
  onSubmit: () => void;
  disabledHint: string | null;
  /** True while a turn runs and a press queues rather than sends. */
  queueing: boolean;
}

function SendButton(props: SendButtonProps) {
  const {
    canSubmit,
    attachmentPending,
    onSubmit,
    disabledHint,
    queueing,
  } = props;
  // Hint mode (e.g. no workspace) marks the button `aria-disabled` rather than
  // using the `disabled` attribute, so it stays focusable and the styled
  // TooltipWrapper's hint is reachable by hover and keyboard focus (a native
  // `title` is suppressed on a disabled <button>). Other disabled states keep
  // the real `disabled` attribute and the native title.
  const hintActive = disabledHint !== null;
  const label = queueing ? "Queue" : "Send";

  const button = (
    <TooltipWrapper
      label={hintActive ? undefined : label}
      side="top"
      sideOffset={undefined}
      align={undefined}
    >
      {/* The send/stop control is non-editable chrome and dims while a
          layout session is live (4.2). */}
      <span data-layout-passive className="inline-flex">
        <Button
          type="button"
          size="icon"
          data-open-send=""
          onClick={hintActive ? undefined : onSubmit}
          disabled={hintActive ? false : !canSubmit}
          aria-disabled={hintActive || undefined}
          aria-label={label}
          aria-keyshortcuts="Meta+Enter Control+Enter"
          className={BUTTON_CLASS_NAME}
        >
          {sendButtonIcon(attachmentPending)}
        </Button>
      </span>
    </TooltipWrapper>
  );

  if (!hintActive) return button;

  return (
    <TooltipWrapper
      label={disabledHint}
      side="top"
      sideOffset={undefined}
      align={undefined}
    >
      <span className="inline-flex">{button}</span>
    </TooltipWrapper>
  );
}

interface StopButtonProps {
  activeTurnStatus: ChatActiveTurn["status"];
  disabled: boolean;
  onStopTurn: (() => void) | null;
}

function StopButton(props: StopButtonProps) {
  const { activeTurnStatus, disabled, onStopTurn } = props;
  const label = activeTurnStatus === "stopping" ? "Stopping" : "Stop";
  return (
    <TooltipWrapper
      label="Stop assistant turn"
      side="top"
      sideOffset={undefined}
      align={undefined}
    >
      <span data-layout-passive className="inline-flex">
        <Button
          type="button"
          size="icon"
          onClick={onStopTurn ?? undefined}
          disabled={disabled}
          aria-label={label}
          data-testid="chat-stop-button"
          className={cn(
            BUTTON_CLASS_NAME,
            "bg-foreground/8 text-foreground hover:bg-foreground/10",
          )}
        >
          <Square className="size-3.5 fill-current" />
        </Button>
      </span>
    </TooltipWrapper>
  );
}

function sendButtonIcon(attachmentPending: boolean): ReactNode {
  if (attachmentPending) {
    return (
      <AgentSpinningDots
        className={undefined}
        testId="composer-attachment-pending"
        variant={undefined}
      />
    );
  }
  return <ArrowUp className="size-4" />;
}
