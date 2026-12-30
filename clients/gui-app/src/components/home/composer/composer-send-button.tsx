import { ArrowUp, Square } from "lucide-react";
import {
  memo,
  use,
  useEffect,
  useId,
  useImperativeHandle,
  useLayoutEffect,
  useRef,
  useState,
  useSyncExternalStore,
  type KeyboardEvent,
  type MouseEvent,
  type ReactNode,
  type RefObject,
} from "react";
import { OpeningBotBoxContext } from "@/components/layout/voice/composer-call-context";
import { Button } from "@/components/ui/button";
import { TooltipWrapper } from "@/components/ui/tooltip-wrapper";
import type { ChatActiveTurn } from "@traycer/protocol/host/agent/gui/subscribe";
import {
  CancelAccountWaitContext,
  ComposerSendNoticeContext,
  type ComposerSendNotice,
} from "@/components/home/composer/composer-send-notice-context";
import { useComposerTileId } from "@/components/home/composer/composer-tile-hooks";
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

export const BUTTON_CLASS_NAME =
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
 * 6px past the border never reaches it. The right needs nothing: the button
 * is last, inside the row's padding.
 */
const TOUCH_SLOP_CLEARANCE_CLASS_NAME = "ml-2 inline-flex";

/**
 * How long Stop stays disabled after a tap on Send on a phone. The send
 * empties the draft, so the button under the finger becomes Stop at once; the
 * second tap of a double tap must not end the turn the first tap fed.
 *
 * Module state, not component state: ending a queued-message edit remounts
 * the composer, and the hold must outlive that. Keyed by the composer's chat
 * (`useComposerTileId`), so a send in one chat never holds another chat's
 * Stop, and opening another chat does not inherit the hold.
 */
const STOP_HOLD_AFTER_SEND_MS = 500;
/** Chat id → the timer that ends its hold. */
const stopHoldTimers = new Map<string, number>();
const stopHoldListeners = new Set<() => void>();

function notifyStopHold(): void {
  for (const listener of stopHoldListeners) listener();
}

/** Starts this chat's hold, or restarts it from now on a second send. */
function holdStopAfterSend(chatId: string): void {
  const running = stopHoldTimers.get(chatId);
  if (running !== undefined) window.clearTimeout(running);
  stopHoldTimers.set(
    chatId,
    window.setTimeout(() => {
      stopHoldTimers.delete(chatId);
      notifyStopHold();
    }, STOP_HOLD_AFTER_SEND_MS),
  );
  if (running === undefined) notifyStopHold();
}

function subscribeStopHold(listener: () => void): () => void {
  stopHoldListeners.add(listener);
  return () => {
    stopHoldListeners.delete(listener);
  };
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
  const chatId = useComposerTileId();
  // Once Stop is underway the draft can be submitted for the next turn
  // on either screen. With no draft, keep showing the disabled Stop.
  const sendsMidTurn = (phone || activeTurnStatus === "stopping") && canSubmit;
  const readStopHeld = (): boolean => stopHoldTimers.has(chatId);
  const stopHeldNow = useSyncExternalStore(
    subscribeStopHold,
    readStopHeld,
    readStopHeld,
  );
  const touchSlop = phone && activeTurnStatus !== null;

  const cancelWait = use(CancelAccountWaitContext);
  const submit = () => {
    onSubmit();
    if (phone) holdStopAfterSend(chatId);
  };
  const action = cancelWait
    ? { canSubmit: true, onPress: cancelWait, disabledHint: null }
    : { canSubmit, onPress: submit, disabledHint };
  const button =
    activeTurnStatus === null || sendsMidTurn ? (
      <SendButton
        waiting={cancelWait !== null}
        {...action}
        attachmentPending={attachmentPending}
        queueing={activeTurnStatus !== null && activeTurnStatus !== "stopping"}
        touchSlop={touchSlop}
      />
    ) : (
      <StopButton
        activeTurnStatus={activeTurnStatus}
        disabled={
          (phone && stopHeldNow) ||
          stopDisabled ||
          activeTurnStatus === "stopping"
        }
        onPress={onStopTurn}
        touchSlop={touchSlop}
      />
    );
  // A new bot's first Send already leaves the space Stop will need. Its
  // actual hit area only grows once the turn starts.
  const opening = use(OpeningBotBoxContext);
  if (!touchSlop && !(phone && opening === "draft")) return button;
  return <span className={TOUCH_SLOP_CLEARANCE_CLASS_NAME}>{button}</span>;
}

export const ComposerSendButton = memo(ComposerSendButtonImpl);

/**
 * Send and cancel share focus, but a press cannot cross actions. The browser
 * clicks on Enter down or Space up. Guard those events before the click so
 * assistive clicks with no preceding key or pointer still work.
 */
function usePressGuard(
  action: "Send" | "Queue" | "cancel" | "stop",
  enabled: boolean,
  onPress: () => void,
): {
  readonly onPointerDown: () => void;
  readonly onKeyDown: (event: KeyboardEvent<HTMLButtonElement>) => void;
  readonly onKeyUp: (event: KeyboardEvent<HTMLButtonElement>) => void;
  readonly onBlur: () => void;
  readonly onClick: (event: MouseEvent<HTMLButtonElement>) => void;
} {
  const pressedHere = useRef(false);
  const spaceDown = useRef(false);
  useLayoutEffect(() => {
    pressedHere.current = false;
    spaceDown.current = false;
  }, [action, enabled]);
  return {
    onPointerDown: () => {
      pressedHere.current = enabled;
    },
    onKeyDown: (event) => {
      if (event.key === "Enter" && event.repeat) event.preventDefault();
      if (event.key === " " && !event.repeat) spaceDown.current = enabled;
    },
    onKeyUp: (event) => {
      if (event.key !== " ") return;
      if (!spaceDown.current) event.preventDefault();
      spaceDown.current = false;
    },
    onBlur: () => {
      spaceDown.current = false;
    },
    onClick: (event) => {
      const pressed = pressedHere.current;
      pressedHere.current = false;
      if (event.detail !== 0 && !pressed) return;
      onPress();
    },
  };
}

/** How long a tooltip that was asked for stays, as long as a toast does. */
const ASKED_NOTICE_MS = 4_000;

/** What Send does and says while its tooltip holds the reason it is off. */
interface SendOffControl {
  readonly onPress: (event: MouseEvent<HTMLButtonElement>) => void;
  /** The element that holds the reason for a screen reader. */
  readonly reasonId: string;
}

/** `ask` counts the asks in a row, so each one is spoken and timed anew. */
type SendOffShown = "closed" | "pointed" | { readonly ask: number };

/**
 * The tooltip of a Send that is off, where the box says the reason there
 * (`ComposerSendNoticeContext`). Opened by hover or focus, or asked for by a
 * refused Enter or a press on Send. One that was asked for may have no pointer
 * or focus whose leaving would close it, so it ends by itself, unless the
 * pointer or the focus is on Send by then.
 *
 * Mounted only while there is a reason, so an open tooltip ends with it.
 */
function SendOffTooltip(props: {
  readonly joined: RefObject<ComposerSendNotice | null>;
  readonly reason: string;
  readonly children: (off: SendOffControl) => ReactNode;
}): ReactNode {
  const { joined, reason, children } = props;
  const reasonId = useId();
  const [shown, setShown] = useState<SendOffShown>("closed");
  const asked = typeof shown === "object" ? shown : null;
  // Kept here: a tooltip that is open already does not report either.
  const onSendRef = useRef({ pointer: false, focus: false });
  const ask = (): void => {
    setShown((now) => ({ ask: typeof now === "object" ? now.ask + 1 : 1 }));
  };
  useImperativeHandle(joined, () => ({ open: ask }), []);
  useEffect(() => {
    if (asked === null) return;
    const timer = window.setTimeout(() => {
      const { pointer, focus } = onSendRef.current;
      setShown(pointer || focus ? "pointed" : "closed");
    }, ASKED_NOTICE_MS);
    return () => window.clearTimeout(timer);
  }, [asked]);
  return (
    <TooltipWrapper
      label={reason}
      side="top"
      sideOffset={undefined}
      align={undefined}
      open={shown !== "closed"}
      onOpenChange={(open) => setShown(open ? "pointed" : "closed")}
    >
      <span
        data-send-off=""
        className="inline-flex"
        onPointerEnter={() => {
          onSendRef.current.pointer = true;
        }}
        onPointerLeave={() => {
          onSendRef.current.pointer = false;
        }}
        onFocus={(event) => {
          // The focus a press leaves behind does not hold a tooltip open.
          onSendRef.current.focus = event.target.matches(":focus-visible");
        }}
        onBlur={() => {
          onSendRef.current.focus = false;
        }}
      >
        {children({
          onPress: (event) => {
            // The tooltip closes on a click of its trigger unless it is
            // prevented.
            event.preventDefault();
            ask();
          },
          reasonId,
        })}
        <span id={reasonId} hidden>
          {reason}
        </span>
        {/* An Enter that asks leaves the focus in the box, so this is spoken. */}
        <span role="status" className="sr-only">
          {asked === null ? null : <span key={asked.ask}>{reason}</span>}
        </span>
      </span>
    </TooltipWrapper>
  );
}

interface SendButtonProps {
  readonly waiting: boolean;
  canSubmit: boolean;
  attachmentPending: boolean;
  onPress: () => void;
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
  const { waiting } = props;
  const action = queueing ? "Queue" : "Send";
  const label = waiting ? "Waiting for accounts" : action;
  const press = usePressGuard(
    waiting ? "cancel" : action,
    hintActive ? false : canSubmit,
    onPress,
  );
  const joined = use(ComposerSendNoticeContext);

  const button = (off: SendOffControl | null): ReactNode => (
    <TooltipWrapper
      label={hintActive ? undefined : label}
      side="top"
      sideOffset={undefined}
      align={undefined}
    >
      {/* The send/stop control is non-editable chrome and dims while a
          layout session is live (4.2). */}
      <span
        data-layout-passive
        data-queues-follow-up={queueing ? "" : undefined}
        className="inline-flex"
      >
        <Button
          type="button"
          size="icon"
          onPointerDown={press.onPointerDown}
          onClick={hintActive ? off?.onPress : press.onClick}
          onKeyDown={press.onKeyDown}
          onKeyUp={hintActive ? undefined : press.onKeyUp}
          onBlur={press.onBlur}
          disabled={hintActive ? false : !canSubmit}
          aria-busy={waiting || attachmentPending || undefined}
          aria-disabled={hintActive || undefined}
          aria-describedby={off?.reasonId}
          aria-label={waiting ? label + ". Press to cancel" : label}
          aria-keyshortcuts={waiting ? undefined : "Meta+Enter Control+Enter"}
          className={cn(BUTTON_CLASS_NAME, touchSlop && TOUCH_SLOP_CLASS_NAME)}
        >
          {sendButtonIcon(attachmentPending, waiting)}
        </Button>
      </span>
    </TooltipWrapper>
  );

  if (!hintActive) return button(null);
  if (joined !== null)
    return (
      <SendOffTooltip joined={joined} reason={disabledHint}>
        {button}
      </SendOffTooltip>
    );
  return (
    <TooltipWrapper
      label={disabledHint}
      side="top"
      sideOffset={undefined}
      align={undefined}
    >
      <span className="inline-flex">{button(null)}</span>
    </TooltipWrapper>
  );
}

interface StopButtonProps {
  activeTurnStatus: ChatActiveTurn["status"];
  disabled: boolean;
  /** None while nothing here can stop the turn: drawn as it is, and inert. */
  onPress: (() => void) | null;
  /** Widen the hit area to 44px - only where the row leaves room for it. */
  touchSlop: boolean;
}

function StopButton(props: StopButtonProps) {
  const { activeTurnStatus, disabled, onPress, touchSlop } = props;
  const label = activeTurnStatus === "stopping" ? "Stopping" : "Stop";
  const press = usePressGuard("stop", !disabled && onPress !== null, () => {
    onPress?.();
  });
  return (
    <TooltipWrapper
      label="Stop assistant turn"
      side="top"
      sideOffset={undefined}
      align={undefined}
    >
      <span
        data-layout-passive
        className="inline-flex"
        inert={onPress === null}
      >
        <Button
          type="button"
          size="icon"
          {...press}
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

function sendButtonIcon(
  attachmentPending: boolean,
  waiting: boolean,
): ReactNode {
  if (attachmentPending || waiting) {
    return (
      <AgentSpinningDots
        className={undefined}
        testId={
          waiting ? "composer-account-pending" : "composer-attachment-pending"
        }
        variant={undefined}
      />
    );
  }
  return <ArrowUp className="size-4" />;
}
