import { ArrowUp, Check, Square } from "lucide-react";
import {
  memo,
  use,
  useRef,
  useSyncExternalStore,
  type MouseEvent,
  type ReactNode,
} from "react";
import { Button } from "@/components/ui/button";
import { TooltipWrapper } from "@/components/ui/tooltip-wrapper";
import type { ChatActiveTurn } from "@traycer/protocol/host/agent/gui/subscribe";
import {
  ComposerQueueEditContext,
  type ComposerQueueEditAction,
} from "@/components/home/composer/composer-queue-edit-context";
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
  // One button in one place: a phone turns Stop into Send while the draft can
  // be sent, and back into Stop when it is cleared. Whenever nothing can be
  // sent - the turn is stopping, an approval is pending, an attachment is
  // still being prepared - Stop shows, as it does on desktop, so Stop is never
  // out of reach during a turn.
  const sendsMidTurn = phone && activeTurnStatus !== "stopping" && canSubmit;
  const readStopHeld = (): boolean => stopHoldTimers.has(chatId);
  const stopHeldNow = useSyncExternalStore(
    subscribeStopHold,
    readStopHeld,
    readStopHeld,
  );
  const touchSlop = phone && activeTurnStatus !== null;
  const queueEdit = use(ComposerQueueEditContext);

  const send = (
    <SendButton
      canSubmit={canSubmit}
      attachmentPending={attachmentPending}
      onPress={() => {
        onSubmit();
        if (phone) holdStopAfterSend(chatId);
      }}
      disabledHint={disabledHint}
      queueing={activeTurnStatus !== null}
      queueEdit={queueEdit}
      keyShortcuts={sendKeyShortcuts(queueEdit, phone)}
      touchSlop={touchSlop}
    />
  );
  if (activeTurnStatus === null) return send;
  const stop = (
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
  // An edit takes the row's own actions away, so the pointer saves it here,
  // beside Stop, which keeps its place.
  if (queueEdit !== null && !phone) {
    return (
      <span className="inline-flex gap-1">
        {send}
        {stop}
      </span>
    );
  }
  const button = sendsMidTurn ? send : stop;
  if (!touchSlop) return button;
  return <span className={TOUCH_SLOP_CLEARANCE_CLASS_NAME}>{button}</span>;
}

export const ComposerSendButton = memo(ComposerSendButtonImpl);

/**
 * A pointer click acts only if its pointer-down landed on THIS mounted button
 * while it was enabled. Send and Stop are separate buttons, so the button under
 * a finger can be swapped mid-press (a send empties the draft, a clear lands,
 * the model resolves), remounted (a queued-message edit starts or ends), or
 * enabled only after the press began (Stop's hold runs out); each such press
 * does nothing rather than the action it was not aimed at. A keyboard
 * activation (`detail` 0) has no press and acts on what is shown.
 */
function usePressGuard(
  enabled: boolean,
  onPress: () => void,
): {
  readonly onPointerDown: () => void;
  readonly onClick: (event: MouseEvent<HTMLButtonElement>) => void;
} {
  const pressedHere = useRef(false);
  return {
    onPointerDown: () => {
      pressedHere.current = enabled;
    },
    onClick: (event) => {
      const pressed = pressedHere.current;
      pressedHere.current = false;
      if (event.detail !== 0 && !pressed) return;
      onPress();
    },
  };
}

interface SendButtonProps {
  canSubmit: boolean;
  attachmentPending: boolean;
  onPress: () => void;
  disabledHint: string | null;
  /** True while a turn runs and a press queues rather than sends. */
  queueing: boolean;
  /** What a press does with the queued message being edited, if one is. */
  queueEdit: ComposerQueueEditAction | null;
  /** The keys that do what a press does, or `undefined` for none. */
  keyShortcuts: string | undefined;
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
    queueEdit,
    keyShortcuts,
    touchSlop,
  } = props;
  // Hint mode (e.g. no workspace) marks the button `aria-disabled` rather than
  // using the `disabled` attribute, so it stays focusable and the styled
  // TooltipWrapper's hint is reachable by hover and keyboard focus (a native
  // `title` is suppressed on a disabled <button>). Other disabled states keep
  // the real `disabled` attribute and the native title.
  const hintActive = disabledHint !== null;
  const label = sendButtonLabel(queueEdit, queueing);
  const press = usePressGuard(hintActive ? false : canSubmit, onPress);

  const button = (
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
          onClick={hintActive ? undefined : press.onClick}
          disabled={hintActive ? false : !canSubmit}
          aria-disabled={hintActive || undefined}
          aria-label={label}
          aria-keyshortcuts={keyShortcuts}
          className={cn(BUTTON_CLASS_NAME, touchSlop && TOUCH_SLOP_CLASS_NAME)}
        >
          {sendButtonIcon(attachmentPending, queueEdit)}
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
  /** None while nothing here can stop the turn: drawn as it is, and inert. */
  onPress: (() => void) | null;
  /** Widen the hit area to 44px - only where the row leaves room for it. */
  touchSlop: boolean;
}

function StopButton(props: StopButtonProps) {
  const { activeTurnStatus, disabled, onPress, touchSlop } = props;
  const label = activeTurnStatus === "stopping" ? "Stopping" : "Stop";
  const press = usePressGuard(!disabled && onPress !== null, () => {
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
          onPointerDown={press.onPointerDown}
          onClick={press.onClick}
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

/**
 * Mod+Enter sends, but on an edit it can also steer the message into the
 * running turn, so there the button names plain Enter, which saves as a press
 * does. On a phone Return is a new line, and no key saves.
 */
function sendKeyShortcuts(
  queueEdit: ComposerQueueEditAction | null,
  phone: boolean,
): string | undefined {
  if (queueEdit === null) return "Meta+Enter Control+Enter";
  return phone ? undefined : "Enter";
}

function sendButtonLabel(
  queueEdit: ComposerQueueEditAction | null,
  queueing: boolean,
): string {
  if (queueEdit === "save") return "Save to queue";
  if (queueEdit === "side-conversation") return "Start side conversation";
  return queueing ? "Queue" : "Send";
}

function sendButtonIcon(
  attachmentPending: boolean,
  queueEdit: ComposerQueueEditAction | null,
): ReactNode {
  if (attachmentPending) {
    return (
      <AgentSpinningDots
        className={undefined}
        testId="composer-attachment-pending"
        variant={undefined}
      />
    );
  }
  return queueEdit === "save" ? (
    <Check className="size-4" />
  ) : (
    <ArrowUp className="size-4" />
  );
}
