import {
  use,
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
  type RefObject,
} from "react";
import { Eye } from "lucide-react";
import {
  CourierViewEyeScopeContext,
  type ViewEyePress,
  type ViewEyeScope,
} from "@/components/courier/courier-view-eye-scope";
import {
  useViewEyeWordsFit,
  ViewEyeSlot,
} from "@/components/courier/view-eye-slot";
import { Button } from "@/components/ui/button";
import {
  Tooltip,
  TooltipContent,
  TooltipTrigger,
} from "@/components/ui/tooltip";
import { TooltipsSuppressedContext } from "@/components/ui/tooltip-wrapper";
import { usePaneActivationFocusIntent } from "@/components/epic-canvas/pane-activation";
import {
  useCourierViewEyeShown,
  useIsUnwrittenBot,
} from "@/components/courier/use-courier-chat";
import { useMotionEnabled } from "@/lib/animation/use-motion-enabled";
import { cn } from "@/lib/utils";
import {
  setCourierDetailedView,
  setNewBotsDetailedView,
  setUnwrittenBotDetailedView,
  useCourierDetailedView,
  useNewBotsDetailedView,
} from "@/stores/courier/courier-detailed-view-store";

/**
 * How long after a press an eye drawn in the pressed one's place still takes
 * its focus: a switch that left no eye hands nothing on to one drawn later.
 */
const VIEW_EYE_FOCUS_HANDOFF_MS = 2000;

/**
 * The chat whose view the eye under its composer switches. The eye sits at
 * the right end of the composer's footer row (`CourierRowEye`); where nothing
 * draws that row, the composer being replaced by a notice or a card, the
 * dock draws a row of its own holding only the eye (`CourierBareEyeRow`), so
 * no one is left in Detailed view with no way out.
 */
export function CourierViewEyeScope(props: {
  readonly chatId: string;
  readonly loaded: boolean;
  readonly hasMessages: boolean;
  readonly children: ReactNode;
}): ReactNode {
  const { chatId, loaded, hasMessages } = props;
  const [rowEyes, setRowEyes] = useState(0);
  const press = useRef<ViewEyePress>({ focusUntil: 0 });
  const scope = useMemo(
    () => ({ chatId, loaded, hasMessages, rowEyes, setRowEyes, press }),
    [chatId, loaded, hasMessages, rowEyes],
  );
  return (
    <CourierViewEyeScopeContext value={scope}>
      {props.children}
    </CourierViewEyeScopeContext>
  );
}

/**
 * No eye anywhere under it, in the footer row or its own: a subagent's
 * conversation is open in the chat's place, and it is not a chat of its own.
 */
export function CourierViewEyeSuppressed(props: {
  readonly when: boolean;
  readonly children: ReactNode;
}): ReactNode {
  // Always the provider, so opening the conversation remounts nothing under it.
  const scope = use(CourierViewEyeScopeContext);
  return (
    <CourierViewEyeScopeContext value={props.when ? null : scope}>
      {props.children}
    </CourierViewEyeScopeContext>
  );
}

/**
 * The eye in the composer's footer row, beside the context ring, where the
 * chat offers the switch (`useCourierViewEyeShown`). In a bot nothing has
 * been written in, the pick is also the view the bots made after it start in.
 */
export function CourierRowEye(): ReactNode {
  const scope = use(CourierViewEyeScopeContext);
  if (scope === null) return null;
  return <ChatViewEye scope={scope} inRow />;
}

/**
 * A row of its own holding only the eye, at the same right end, where the
 * chat offers the switch and no composer footer row draws one. `hidden` where
 * the footer row would be hidden too: a phone's one-row keyboard layout.
 */
export function CourierBareEyeRow(props: {
  readonly hidden: boolean;
  /** The frame the dock gives the row, the composer's own width and gutters. */
  readonly frame: (row: ReactNode) => ReactNode;
}): ReactNode {
  const scope = use(CourierViewEyeScopeContext);
  const shown = useCourierViewEyeShown(
    scope?.chatId ?? "",
    scope?.loaded ?? false,
    scope?.hasMessages ?? false,
  );
  if (scope === null || props.hidden || scope.rowEyes > 0 || !shown) {
    return null;
  }
  return props.frame(
    <div data-testid="courier-bare-eye-row" className="flex">
      <ViewEyeSlot>
        <ChatViewEye scope={scope} inRow={false} />
      </ViewEyeSlot>
    </div>,
  );
}

function ChatViewEye(props: {
  readonly scope: ViewEyeScope;
  readonly inRow: boolean;
}): ReactNode {
  const { chatId, loaded, hasMessages, setRowEyes, press } = props.scope;
  const shown = useCourierViewEyeShown(chatId, loaded, hasMessages);
  const detailed = useCourierDetailedView(chatId);
  const unwrittenBot = useIsUnwrittenBot(chatId, loaded, hasMessages);
  const counted = shown && props.inRow;
  useLayoutEffect(() => {
    if (!counted) return;
    setRowEyes((n) => n + 1);
    return () => {
      setRowEyes((n) => n - 1);
    };
  }, [counted, setRowEyes]);
  if (!shown) return null;
  return (
    <ViewEye
      detailed={detailed}
      pressRef={press}
      onSwitch={(next) => {
        if (unwrittenBot) setUnwrittenBotDetailedView(chatId, next);
        else setCourierDetailedView(chatId, next);
      }}
    />
  );
}

/**
 * The same eye in the New task composer's footer row, before any bot exists:
 * it picks the view the task's first bot, and every bot made after it, starts
 * in on this device. A chat that already exists keeps its own view.
 */
export function NewBotsDetailedViewToggle(): ReactNode {
  const detailed = useNewBotsDetailedView();
  const press = useRef<ViewEyePress>({ focusUntil: 0 });
  return (
    <ViewEye
      detailed={detailed}
      pressRef={press}
      onSwitch={setNewBotsDetailedView}
    />
  );
}

/**
 * The switch between a chat's conversation (the focused view) and Detailed
 * view. At rest an eye only: plain in the focused view, pressed in Detailed
 * view. While the pointer is over it or it has keyboard focus it names the
 * view the person is in: it opens to the left to those words where its slot
 * has room for them (`ViewEyeSlot`), and shows them in a tooltip where it does
 * not, which Escape puts away until the pointer or the focus comes back. A
 * press follows the same rule. Its name says what a press does. It is one
 * button in both views, so the focus stays on it across a switch.
 */
function ViewEye(props: {
  readonly detailed: boolean;
  readonly pressRef: RefObject<ViewEyePress>;
  readonly onSwitch: (detailed: boolean) => void;
}): ReactNode {
  const { detailed, pressRef, onSwitch } = props;
  const motion = useMotionEnabled();
  const focusIntent = usePaneActivationFocusIntent();
  const tooltipsSuppressed = use(TooltipsSuppressedContext);
  const [hovered, setHovered] = useState(false);
  const [focusVisible, setFocusVisible] = useState(false);
  const [tooltipDismissed, setTooltipDismissed] = useState(false);
  const wordsText = detailed ? "Detailed view" : "Focused view";
  const button = useRef<HTMLButtonElement>(null);
  const opening = useRef<HTMLSpanElement>(null);
  const words = useRef<HTMLSpanElement>(null);
  const wordsFit = useViewEyeWordsFit(button, opening, words);
  // The focus stays on the eye across a switch, whether it is this button or
  // one drawn in its place, and the card that takes the composer's place does
  // not take it on its next frame: the pane is told the person's focus is on
  // a control.
  useLayoutEffect(() => {
    const until = pressRef.current.focusUntil;
    if (until === 0) return;
    pressRef.current.focusUntil = 0;
    if (until <= Date.now()) return;
    const node = button.current;
    if (node === null) return;
    node.focus({ preventScroll: true });
    focusIntent.mark(node, node.closest('[data-testid="chat-tile"]') ?? node);
  }, [detailed, focusIntent, pressRef]);
  const naming = viewEyeNaming({
    named: hovered || focusVisible,
    wordsFit,
    tooltipDismissed,
  });
  // What is on screen, either one opening or closing, holds the other back:
  // the words open once no tooltip is left, fading out included, and the
  // tooltip once the words have closed. A row resized under a named eye
  // swaps one for the other and never paints both.
  const wordsShowing = useHasWidth(opening);
  const [tooltipShowing, setTooltipShowing] = useState(false);
  const open = naming === "words" && !tooltipShowing;
  const tooltipOpen =
    naming === "tooltip" && !wordsShowing && !tooltipsSuppressed;
  const tooltipContent = useCallback((node: HTMLDivElement | null) => {
    setTooltipShowing(node !== null);
  }, []);
  // Escape puts the tooltip away, as it does any tooltip, without moving the
  // focus. The keydown is the document's: a hovered eye has no focus.
  useEffect(() => {
    const node = button.current;
    if (!tooltipOpen || node === null) return;
    const dismiss = (event: KeyboardEvent): void => {
      if (event.key === "Escape") setTooltipDismissed(true);
    };
    const doc = node.ownerDocument;
    doc.addEventListener("keydown", dismiss, true);
    return () => {
      doc.removeEventListener("keydown", dismiss, true);
    };
  }, [tooltipOpen]);
  const eye = (
    <Button
      ref={button}
      type="button"
      variant="outline"
      size="icon-pill"
      aria-label={detailed ? "Leave detailed view" : "Detailed view"}
      aria-pressed={detailed}
      data-testid="courier-detailed-view-toggle"
      data-open={open ? "true" : "false"}
      // A finger's touch is no hover: on a phone the eye stays an eye.
      onPointerEnter={(event) => {
        if (event.pointerType === "touch") return;
        setHovered(true);
        setTooltipDismissed(false);
      }}
      onPointerLeave={() => {
        setHovered(false);
      }}
      onFocus={(event) => {
        setFocusVisible(focusIsVisible(event.currentTarget));
        setTooltipDismissed(false);
      }}
      // A key pressed on the eye is keyboard focus, which the browser now
      // shows, even when the focus came by a mouse press with no new focus.
      onKeyDown={() => {
        setFocusVisible(true);
      }}
      onBlur={() => {
        setFocusVisible(false);
      }}
      onClick={(event) => {
        const from = event.currentTarget;
        pressRef.current.focusUntil =
          from.ownerDocument.activeElement === from
            ? Date.now() + VIEW_EYE_FOCUS_HANDOFF_MS
            : 0;
        onSwitch(!detailed);
      }}
    >
      <Eye className="size-3.5" aria-hidden />
      <span
        ref={opening}
        aria-hidden
        data-testid="courier-detailed-view-words"
        className={cn(
          "grid overflow-hidden whitespace-nowrap",
          motion && "transition-[grid-template-columns] duration-150 ease-out",
          open ? "grid-cols-[1fr]" : "grid-cols-[0fr]",
        )}
      >
        <span className="min-w-0">
          {/* Its own box, at full width however much of it is open: the room
              rule measures it and watches it change size. */}
          <span ref={words} className="inline-block ps-1">
            {wordsText}
          </span>
        </span>
      </span>
    </Button>
  );
  return (
    // Finger-sized on touch: the row gives a 24px button no slop of its own.
    <span data-mobile-shell-touch-scope="" className="contents">
      {tooltipsSuppressed ? (
        eye
      ) : (
        <Tooltip open={tooltipOpen}>
          <TooltipTrigger asChild>{eye}</TooltipTrigger>
          <TooltipContent ref={tooltipContent} side="top">
            {wordsText}
          </TooltipContent>
        </Tooltip>
      )}
    </span>
  );
}

/**
 * Whether `element` has any width now, followed through every frame of a
 * transition, so it turns false only once the element has closed.
 */
function useHasWidth(element: RefObject<HTMLElement | null>): boolean {
  const [hasWidth, setHasWidth] = useState(false);
  useLayoutEffect(() => {
    const node = element.current;
    if (node === null) return;
    const observer = new ResizeObserver(() => {
      setHasWidth(node.offsetWidth > 0);
    });
    observer.observe(node);
    return () => {
      observer.disconnect();
    };
  }, [element]);
  return hasWidth;
}

/**
 * How a named eye names its view: in its words where they fit, else in a
 * tooltip, unless Escape put the tooltip away.
 */
function viewEyeNaming(input: {
  readonly named: boolean;
  readonly wordsFit: boolean;
  readonly tooltipDismissed: boolean;
}): "none" | "words" | "tooltip" {
  if (!input.named) return "none";
  if (input.wordsFit) return "words";
  return input.tooltipDismissed ? "none" : "tooltip";
}

function focusIsVisible(element: HTMLElement): boolean {
  try {
    return element.matches(":focus-visible");
  } catch {
    return true;
  }
}
