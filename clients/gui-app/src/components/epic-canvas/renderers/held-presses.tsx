import {
  useEffect,
  useEffectEvent,
  useLayoutEffect,
  useRef,
  useState,
  type ComponentProps,
  type HTMLAttributes,
  type KeyboardEvent,
  type ReactNode,
  type SyntheticEvent,
} from "react";
import { createPortal } from "react-dom";
import { AsksAccessContext } from "@/components/chat/asks-access-context";
import {
  Tooltip,
  TooltipContent,
  TooltipTrigger,
} from "@/components/ui/tooltip";
import { CHECKING_ACCESS_COPY } from "@/stores/chats/chat-access-wait";

const CONTROL =
  'button, summary, [role="button"], [role="combobox"], [role="option"], [role="switch"], [role="tab"], [role^="menuitem"]';

/**
 * What works while the answer is awaited: writing, what a control marked so
 * does to the text that is here or on this device alone, and a Send that says
 * why it is off.
 */
const WORKS_BEFORE_ACCESS =
  "[data-composer-editor], [data-before-access], [data-send-off]";

/** On the control whose press is held. */
const HELD = "data-press-held";

/** A wait shorter than this is not spoken of. */
const SAYS_SO_AFTER_MS = 1_000;

type PressedBy =
  | { readonly kind: "pointer"; readonly pointerType: string }
  | { readonly kind: "key"; readonly key: string };

interface HeldPress {
  readonly control: HTMLElement;
  readonly by: PressedBy;
}

type CaptureHandlers = Pick<
  HTMLAttributes<HTMLDivElement>,
  | "onPointerDownCapture"
  | "onMouseDownCapture"
  | "onPointerUpCapture"
  | "onMouseUpCapture"
  | "onClickCapture"
  | "onDoubleClickCapture"
  | "onAuxClickCapture"
  | "onKeyDownCapture"
>;

/**
 * Around a chat that is drawn while its host still asks whether the reader may
 * open it (`asksAccess`). A press on a control in it, or in a menu it opened,
 * is held and carried out as the host says yes (`opened`). One press is held,
 * the last; it is dropped at a refusal, after which none is held (`isRefused`),
 * and when the person goes on writing. The control looks pressed meanwhile, and
 * says what it waits for once the wait is long.
 *
 * `onRefused` tells of the refusal as it comes in: what the host says after it
 * can come before this is drawn again.
 */
export function HeldPresses(
  props: ComponentProps<"div"> & {
    readonly asksAccess: boolean;
    readonly isRefused: boolean;
    readonly onRefused: (listener: () => void) => () => void;
    readonly opened: boolean;
  },
): ReactNode {
  const {
    asksAccess,
    isRefused,
    onRefused,
    opened,
    children,
    onPointerDownCapture,
    ...rest
  } = props;
  const held = useRef<HeldPress | null>(null);
  const [control, setControl] = useState<HTMLElement | null>(null);
  const holds = asksAccess && !isRefused;
  const [didHold, setDidHold] = useState(holds);
  if (didHold !== holds) {
    setDidHold(holds);
    setControl(null);
  }
  const hold = (press: HeldPress | null): void => {
    const kept = isRefused ? null : press;
    held.current = kept;
    setControl(kept?.control ?? null);
  };
  useLayoutEffect(
    () =>
      onRefused(() => {
        held.current = null;
        setControl(null);
      }),
    [onRefused],
  );
  useLayoutEffect(() => {
    if (control === null) return;
    control.setAttribute(HELD, "");
    markPageWithHeldPress();
    return () => {
      control.removeAttribute(HELD);
      markPageWithHeldPress();
    };
  }, [control]);

  const endWait = useEffectEvent((): void => {
    const press = held.current;
    held.current = null;
    if (press !== null && opened) carryOut(press);
  });
  useEffect(() => {
    if (!asksAccess) endWait();
  }, [asksAccess]);

  const pointerType = useRef("mouse");
  const handlers: CaptureHandlers = asksAccess
    ? {
        onPointerDownCapture: (event) => {
          onPointerDownCapture?.(event);
          pointerType.current = event.pointerType;
          if (heldControl(event) !== null) event.stopPropagation();
        },
        onMouseDownCapture: refuse,
        onPointerUpCapture: stopAtHeld,
        onMouseUpCapture: stopAtHeld,
        onDoubleClickCapture: refuse,
        onAuxClickCapture: refuse,
        onClickCapture: (event) => {
          const pressed = heldControl(event);
          if (pressed === null) return;
          refuse(event);
          hold({
            control: pressed,
            by: { kind: "pointer", pointerType: pointerType.current },
          });
        },
        onKeyDownCapture: (event) => {
          const pressed = heldControl(event);
          if (pressed === null || !presses(event, pressed)) {
            if (!isModifier(event.key)) hold(null);
            return;
          }
          refuse(event);
          hold({ control: pressed, by: { kind: "key", key: event.key } });
        },
      }
    : { onPointerDownCapture };
  return (
    <div {...rest} {...handlers}>
      <AsksAccessContext value={asksAccess}>{children}</AsksAccessContext>
      {asksAccess ? <LongWaitNotice control={control} /> : null}
    </div>
  );
}

/**
 * For the styles. A `body:has(…)` rule in its place restyles two whole tasks
 * at each switch between them. Another chat may still hold a press when this
 * one's ends.
 */
function markPageWithHeldPress(): void {
  document.body.toggleAttribute(
    "data-holds-press",
    document.querySelector(`[${HELD}]`) !== null,
  );
}

/** The control `event` is aimed at, where a press on it is held. */
function heldControl(event: SyntheticEvent): HTMLElement | null {
  if (!(event.target instanceof Element)) return null;
  const control = event.target.closest<HTMLElement>(CONTROL);
  if (control === null || control.closest(WORKS_BEFORE_ACCESS) !== null)
    return null;
  // It says itself that it does nothing.
  if (control.getAttribute("aria-disabled") === "true") return null;
  // It folds or unfolds what is here; one with a popup opens another surface.
  if (
    control.hasAttribute("aria-expanded") &&
    !control.hasAttribute("aria-haspopup") &&
    !isTextField(control)
  )
    return null;
  return control;
}

function isTextField(control: Element): boolean {
  return control instanceof HTMLInputElement;
}

/** Whether the key `event` is of presses `control`, rather than moves or types in it. */
function presses(event: KeyboardEvent, control: Element): boolean {
  if (event.key === "Enter") return true;
  if (isTextField(control)) return false;
  if (event.key === " ") return true;
  return (
    control.hasAttribute("aria-haspopup") &&
    (event.key === "ArrowDown" || event.key === "ArrowUp")
  );
}

function isModifier(key: string): boolean {
  return ["Shift", "Control", "Alt", "Meta"].includes(key);
}

function stopAtHeld(event: SyntheticEvent): void {
  if (heldControl(event) !== null) event.stopPropagation();
}

/** Keeps the focus where it is as well: the press has not happened yet. */
function refuse(event: SyntheticEvent): void {
  if (heldControl(event) === null) return;
  event.stopPropagation();
  event.preventDefault();
}

/** Presses the control as the person did. */
function carryOut({ control, by }: HeldPress): void {
  if (!control.isConnected) return;
  const common = { bubbles: true, cancelable: true, composed: true };
  if (by.kind === "key") {
    const { key } = by;
    control.focus({ preventScroll: true });
    if (
      control.dispatchEvent(
        new window.KeyboardEvent("keydown", { ...common, key }),
      )
    )
      control.click();
    return;
  }
  const { left, top, width, height } = control.getBoundingClientRect();
  const at = {
    ...common,
    button: 0,
    detail: 1,
    clientX: left + width / 2,
    clientY: top + height / 2,
  };
  const pointer = { ...at, pointerType: by.pointerType, isPrimary: true };
  control.dispatchEvent(
    new window.PointerEvent("pointerdown", { ...pointer, buttons: 1 }),
  );
  if (control.dispatchEvent(new MouseEvent("mousedown", { ...at, buttons: 1 })))
    control.focus({ preventScroll: true });
  control.dispatchEvent(new window.PointerEvent("pointerup", pointer));
  control.dispatchEvent(new MouseEvent("mouseup", at));
  control.click();
}

/** Says on the pressed control what it waits for, once the wait is long. */
function LongWaitNotice(props: {
  readonly control: HTMLElement | null;
}): ReactNode {
  const [isLong, setIsLong] = useState(false);
  useEffect(() => {
    const timer = window.setTimeout(() => setIsLong(true), SAYS_SO_AFTER_MS);
    return () => window.clearTimeout(timer);
  }, []);
  const { control } = props;
  return isLong && control !== null
    ? createPortal(<NoticeOver control={control} />, document.body)
    : null;
}

function NoticeOver(props: { readonly control: HTMLElement }): ReactNode {
  const { control } = props;
  const [box, setBox] = useState(() => control.getBoundingClientRect());
  useLayoutEffect(() => {
    const follow = (): void => setBox(control.getBoundingClientRect());
    follow();
    const moves = { capture: true, passive: true };
    window.addEventListener("scroll", follow, moves);
    window.addEventListener("resize", follow, moves);
    return () => {
      window.removeEventListener("scroll", follow, moves);
      window.removeEventListener("resize", follow, moves);
    };
  }, [control]);
  const { left, top, width, height } = box;
  return (
    <Tooltip open>
      <TooltipTrigger asChild>
        <span
          role="status"
          className="pointer-events-none fixed"
          style={{ left, top, width, height }}
        >
          <span className="sr-only">{CHECKING_ACCESS_COPY}</span>
        </span>
      </TooltipTrigger>
      <TooltipContent side="top" data-press-notice="">
        {CHECKING_ACCESS_COPY}
      </TooltipContent>
    </Tooltip>
  );
}
