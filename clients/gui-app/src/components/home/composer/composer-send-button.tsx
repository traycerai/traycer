import { ArrowUp, Square } from "lucide-react";
import {
  memo,
  useRef,
  useSyncExternalStore,
  type MouseEvent,
  type ReactNode,
} from "react";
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

type ComposerButtonAction = "send" | "stop";

const BUTTON_CLASS_NAME =
  "size-8 rounded-full disabled:bg-foreground/8 disabled:text-muted-foreground aria-disabled:cursor-not-allowed aria-disabled:bg-foreground/8 aria-disabled:text-muted-foreground aria-disabled:hover:bg-foreground/8";

/**
 * Invisible hit slop taking the 32px control to the 44px touch-target
 * guideline. Visual size and layout are untouched - `Button` renders no
 * `::after` of its own, so nothing merges with it. 7px, not 6: the inset is
 * measured from inside `Button`'s 1px border.
 *
 * Applied ONLY to the phone's button while a turn runs, inside
 * {@link TOUCH_SLOP_CLEARANCE_CLASS_NAME}. A 44px box is wider than the
 * control, so on a toolbar of flush 4px-apart neighbours it would swallow
 * their taps - which is why `home-touch-targets.css` keeps its slop
 * vertical-only.
 */
const TOUCH_SLOP_CLASS_NAME =
  "relative after:absolute after:-inset-1.75 after:content-['']";

/**
 * Widens the toolbar's gap-1 to the mic on the left to 12px, so the slop's
 * 6px past the border never reaches it. The right needs nothing: the button is last, inside
 * the row's padding.
 */
const TOUCH_SLOP_CLEARANCE_CLASS_NAME = "ml-2 inline-flex";

/**
 * How long Stop stays disabled after a tap on Send on a phone. The send
 * empties the draft, so the button under the finger becomes Stop at once; the
 * second tap of a double tap must not end the turn the first tap fed.
 *
 * Module state, not component state: ending a queued-message edit remounts
 * the composer, and the hold must outlive that. A phone shows one composer at
 * a time, so one hold serves every chat.
 */
const STOP_HOLD_AFTER_SEND_MS = 500;
let stopHeld = false;
let stopHoldTimer: number | null = null;
const stopHoldListeners = new Set<() => void>();

function notifyStopHold(): void {
  for (const listener of stopHoldListeners) listener();
}

/** Starts the hold, or restarts it from now on a second send. */
function holdStopAfterSend(): void {
  if (stopHoldTimer !== null) window.clearTimeout(stopHoldTimer);
  stopHoldTimer = window.setTimeout(() => {
    stopHoldTimer = null;
    stopHeld = false;
    notifyStopHold();
  }, STOP_HOLD_AFTER_SEND_MS);
  if (stopHeld) return;
  stopHeld = true;
  notifyStopHold();
}

function subscribeStopHold(listener: () => void): () => void {
  stopHoldListeners.add(listener);
  return () => {
    stopHoldListeners.delete(listener);
  };
}

function readStopHold(): boolean {
  return stopHeld;
}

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
  // One button in one place: a phone turns Stop into Send while the draft can
  // be sent, and back into Stop when it is cleared. Whenever nothing can be
  // sent - the turn is stopping, an approval is pending, an attachment is
  // still being prepared - Stop shows, as it does on desktop, so Stop is never
  // out of reach during a turn.
  const action: ComposerButtonAction =
    activeTurnStatus === null ||
    (phone && activeTurnStatus !== "stopping" && canSubmit)
      ? "send"
      : "stop";
  const stopHeldNow = useSyncExternalStore(
    subscribeStopHold,
    readStopHold,
    readStopHold,
  );
  // The action a pointer press went down on. The button can change under the
  // finger - a send empties the draft, the model resolves, a clear lands - and
  // the press must then do nothing rather than the other action. A keyboard
  // activation (`detail` 0), or a click no press went down for, does what is
  // shown.
  const pressStartedOn = useRef<ComposerButtonAction | null>(null);
  const pressMatches = (
    event: MouseEvent<HTMLButtonElement>,
    pressed: ComposerButtonAction,
  ): boolean => {
    const started = pressStartedOn.current;
    pressStartedOn.current = null;
    return event.detail === 0 || started === null || started === pressed;
  };
  const touchSlop = phone && activeTurnStatus !== null;

  const button =
    action === "stop" && activeTurnStatus !== null ? (
      <StopButton
        activeTurnStatus={activeTurnStatus}
        disabled={(phone && stopHeldNow) || stopDisabled || onStopTurn === null}
        onPressStart={() => {
          pressStartedOn.current = "stop";
        }}
        onPress={(event) => {
          if (!pressMatches(event, "stop")) return;
          onStopTurn?.();
        }}
        touchSlop={touchSlop}
      />
    ) : (
      <SendButton
        canSubmit={canSubmit}
        attachmentPending={attachmentPending}
        onPressStart={() => {
          pressStartedOn.current = "send";
        }}
        onPress={(event) => {
          if (!pressMatches(event, "send")) return;
          onSubmit();
          if (phone) holdStopAfterSend();
        }}
        disabledHint={disabledHint}
        queueing={activeTurnStatus !== null}
        touchSlop={touchSlop}
      />
    );
  if (!touchSlop) return button;
  return <span className={TOUCH_SLOP_CLEARANCE_CLASS_NAME}>{button}</span>;
}

export const ComposerSendButton = memo(ComposerSendButtonImpl);

interface SendButtonProps {
  canSubmit: boolean;
  attachmentPending: boolean;
  onPressStart: () => void;
  onPress: (event: MouseEvent<HTMLButtonElement>) => void;
  disabledHint: string | null;
  /** True while a turn runs and a press queues rather than sends. */
  queueing: boolean;
  /** Widen the hit area to 44px - only where the row leaves room for it. */
  touchSlop: boolean;
}

function SendButton(props: SendButtonProps) {
  const {
    canSubmit,
    attachmentPending,
    onPressStart,
    onPress,
    disabledHint,
    queueing,
    touchSlop,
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
          onPointerDown={onPressStart}
          onClick={hintActive ? undefined : onPress}
          disabled={hintActive ? false : !canSubmit}
          aria-disabled={hintActive || undefined}
          aria-label={label}
          aria-keyshortcuts="Meta+Enter Control+Enter"
          className={cn(BUTTON_CLASS_NAME, touchSlop && TOUCH_SLOP_CLASS_NAME)}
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
  onPressStart: () => void;
  onPress: (event: MouseEvent<HTMLButtonElement>) => void;
  /** Widen the hit area to 44px - only where the row leaves room for it. */
  touchSlop: boolean;
}

function StopButton(props: StopButtonProps) {
  const { activeTurnStatus, disabled, onPressStart, onPress, touchSlop } =
    props;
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
          onPointerDown={onPressStart}
          onClick={onPress}
          disabled={disabled}
          aria-label={label}
          data-testid="chat-stop-button"
          className={cn(
            BUTTON_CLASS_NAME,
            "bg-foreground/8 text-foreground hover:bg-foreground/10",
            touchSlop && TOUCH_SLOP_CLASS_NAME,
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
