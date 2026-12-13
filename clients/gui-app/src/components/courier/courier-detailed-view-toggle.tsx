import {
  createContext,
  use,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type Dispatch,
  type ReactNode,
  type RefObject,
  type SetStateAction,
} from "react";
import { Eye } from "lucide-react";
import { Button } from "@/components/ui/button";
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

/** How long the eye keeps its words after a press that switched the view. */
export const VIEW_EYE_WORDS_AFTER_SWITCH_MS = 2000;

/**
 * What a press leaves for the eye that follows it. A switch can move the eye
 * between the footer row and its own row (Detailed view draws the full
 * question card in the composer's place), and the eye drawn there is a new
 * button: it keeps the words up to the same moment and takes the focus.
 */
interface ViewEyePress {
  /** Until when the words stay after the last press that switched. */
  wordsUntil: number;
  /** Whether the press had the focus, which the next eye drawn takes. */
  focusPending: boolean;
}

interface ViewEyeScope {
  readonly chatId: string;
  readonly loaded: boolean;
  readonly hasMessages: boolean;
  /** How many eyes the composer's footer row draws now: 0 or 1. */
  readonly rowEyes: number;
  readonly setRowEyes: Dispatch<SetStateAction<number>>;
  readonly press: RefObject<ViewEyePress>;
}

const ViewEyeScopeContext = createContext<ViewEyeScope | null>(null);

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
  const press = useRef<ViewEyePress>({ wordsUntil: 0, focusPending: false });
  const scope = useMemo(
    () => ({ chatId, loaded, hasMessages, rowEyes, setRowEyes, press }),
    [chatId, loaded, hasMessages, rowEyes],
  );
  return (
    <ViewEyeScopeContext value={scope}>{props.children}</ViewEyeScopeContext>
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
  const scope = use(ViewEyeScopeContext);
  return (
    <ViewEyeScopeContext value={props.when ? null : scope}>
      {props.children}
    </ViewEyeScopeContext>
  );
}

/**
 * The eye in the composer's footer row, beside the context ring, where the
 * chat offers the switch (`useCourierViewEyeShown`). In a bot nothing has
 * been written in, the pick is also the view the bots made after it start in.
 */
export function CourierRowEye(): ReactNode {
  const scope = use(ViewEyeScopeContext);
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
  const scope = use(ViewEyeScopeContext);
  const shown = useCourierViewEyeShown(
    scope?.chatId ?? "",
    scope?.loaded ?? false,
    scope?.hasMessages ?? false,
  );
  if (scope === null || props.hidden || scope.rowEyes > 0 || !shown) {
    return null;
  }
  return props.frame(
    <div data-testid="courier-bare-eye-row" className="flex justify-end">
      <ChatViewEye scope={scope} inRow={false} />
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
      press={press}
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
  const press = useRef<ViewEyePress>({ wordsUntil: 0, focusPending: false });
  return (
    <ViewEye
      detailed={detailed}
      press={press}
      onSwitch={setNewBotsDetailedView}
    />
  );
}

/**
 * The switch between a chat's conversation (the focused view) and Detailed
 * view. At rest an eye only: plain in the focused view, pressed in Detailed
 * view. It opens to the left to the words naming the view the person is in
 * while the pointer is over it or it has keyboard focus, and for two seconds
 * after a press that switched the view, so the words confirm where the press
 * landed. Its name says what a press does. It is one button in both views,
 * so the focus stays on it across a switch.
 */
function ViewEye(props: {
  readonly detailed: boolean;
  readonly press: RefObject<ViewEyePress>;
  readonly onSwitch: (detailed: boolean) => void;
}): ReactNode {
  const { detailed, press, onSwitch } = props;
  const motion = useMotionEnabled();
  const focusIntent = usePaneActivationFocusIntent();
  const [hovered, setHovered] = useState(false);
  const [focusVisible, setFocusVisible] = useState(false);
  // An eye drawn in another's place right after a press keeps its words up to
  // the same moment. Each press that switches restarts the two seconds.
  const [justSwitched, setJustSwitched] = useState(
    () => press.current.wordsUntil > Date.now(),
  );
  const [switches, setSwitches] = useState(0);
  useEffect(() => {
    const left = press.current.wordsUntil - Date.now();
    if (left <= 0) return;
    const timer = setTimeout(() => {
      setJustSwitched(false);
    }, left);
    return () => {
      clearTimeout(timer);
    };
  }, [press, switches]);
  // The focus stays on the eye across a switch, whether it is this button or
  // one drawn in its place, and the card that takes the composer's place does
  // not take it on its next frame: the pane is told the person's focus is on
  // a control.
  const button = useRef<HTMLButtonElement>(null);
  useLayoutEffect(() => {
    if (!press.current.focusPending) return;
    press.current.focusPending = false;
    // Only right after the press: a switch that left no eye hands nothing on
    // to an eye drawn later.
    if (press.current.wordsUntil <= Date.now()) return;
    const node = button.current;
    if (node === null) return;
    node.focus({ preventScroll: true });
    focusIntent.mark(node, node.closest('[data-testid="chat-tile"]') ?? node);
  }, [detailed, focusIntent, press]);
  const open = hovered || focusVisible || justSwitched;
  return (
    // Finger-sized on touch: the row gives a 24px button no slop of its own.
    <span data-mobile-shell-touch-scope="" className="contents">
      <Button
        ref={button}
        type="button"
        variant="outline"
        aria-label={detailed ? "Leave detailed view" : "Detailed view"}
        aria-pressed={detailed}
        data-testid="courier-detailed-view-toggle"
        data-open={open ? "true" : "false"}
        // A finger's touch is no hover: on a phone the eye opens only after a
        // tap that switched the view.
        onPointerEnter={(event) => {
          if (event.pointerType !== "touch") setHovered(true);
        }}
        onPointerLeave={() => {
          setHovered(false);
        }}
        onFocus={(event) => {
          setFocusVisible(focusIsVisible(event.currentTarget));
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
          press.current.focusPending =
            from.ownerDocument.activeElement === from;
          press.current.wordsUntil =
            Date.now() + VIEW_EYE_WORDS_AFTER_SWITCH_MS;
          onSwitch(!detailed);
          setJustSwitched(true);
          setSwitches((n) => n + 1);
        }}
        className="h-6 shrink-0 gap-0 rounded-full px-1.25"
      >
        <Eye className="size-3.5" aria-hidden />
        <span
          aria-hidden
          data-testid="courier-detailed-view-words"
          className={cn(
            "grid overflow-hidden whitespace-nowrap",
            motion &&
              "transition-[grid-template-columns,margin] duration-150 ease-out",
            open ? "ml-1 grid-cols-[1fr]" : "ml-0 grid-cols-[0fr]",
          )}
        >
          <span className="min-w-0">
            {detailed ? "Detailed view" : "Focused view"}
          </span>
        </span>
      </Button>
    </span>
  );
}

function focusIsVisible(element: HTMLElement): boolean {
  try {
    return element.matches(":focus-visible");
  } catch {
    return true;
  }
}
