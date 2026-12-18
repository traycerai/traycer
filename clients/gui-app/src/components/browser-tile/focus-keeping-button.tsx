import {
  useEffect,
  useRef,
  type ComponentProps,
  type MouseEvent,
  type RefCallback,
} from "react";
import { Button } from "@/components/ui/button";

type FocusKeepingButtonProps = Omit<
  ComponentProps<typeof Button>,
  "asChild" | "type" | "onMouseDown" | "ref"
> & {
  readonly ref: RefCallback<HTMLButtonElement> | undefined;
};

/**
 * A browser tile control that a person presses while typing into the page:
 * Paste, Responsive viewport and the size controls. The press must leave
 * focus in the typing input. Otherwise a phone's keyboard closes, and Paste
 * is gone before its click.
 *
 * Each way a press arrives keeps that focus:
 *
 * - A finger: the touch's start is cancelled, so neither Blink nor WebKit
 *   turns the tap into a mouse-down (which moves focus) or a click. The press
 *   runs from the lift instead, once, when that one finger lifts on the
 *   control with no other finger down.
 * - VoiceOver and other iOS accessibility presses: WebKit sends a simulated
 *   touch to a control under a touch listener, and sends no click and no
 *   focus when that touch is cancelled. So these take the finger's route.
 * - A mouse: the mouse-down is cancelled, which skips the focus move.
 * - The phone app's tap-to-dismiss (`useDragToDismissKeyboard`) blurs the
 *   input after a tap anywhere else. `data-text-entry-popup` exempts this
 *   control, as it exempts the composer's menu.
 *
 * A start the engine does not let it cancel is left to the engine's own tap
 * and click. A key press and a click from other assistive tech arrive as a
 * plain click. Like any button, this one then takes focus.
 */
export function FocusKeepingButton({
  ref,
  children,
  ...props
}: FocusKeepingButtonProps) {
  const own = useRef<HTMLButtonElement | null>(null);
  useEffect(() => {
    const button = own.current;
    if (button === null) return;
    // The one touch whose start this button cancelled, and so whose click
    // falls to it. A second finger starting on this button, a cancel, or any
    // finger still down at the lift gives the press up.
    let pressing: number | null = null;
    // Non-passive and native: React's root touch listeners are passive.
    const start = (event: TouchEvent): void => {
      event.preventDefault();
      const touch = event.changedTouches.item(0);
      pressing =
        event.defaultPrevented && event.touches.length === 1 && touch !== null
          ? touch.identifier
          : null;
    };
    const release = (event: TouchEvent): void => {
      const touch = touchWithId(event.changedTouches, pressing);
      if (touch === null) return;
      pressing = null;
      const box = button.getBoundingClientRect();
      if (
        event.touches.length > 0 ||
        touch.clientX < box.left ||
        touch.clientX > box.right ||
        touch.clientY < box.top ||
        touch.clientY > box.bottom
      )
        return;
      button.click();
    };
    const giveUp = (): void => {
      pressing = null;
    };
    button.addEventListener("touchstart", start, { passive: false });
    button.addEventListener("touchend", release);
    button.addEventListener("touchcancel", giveUp);
    return () => {
      button.removeEventListener("touchstart", start);
      button.removeEventListener("touchend", release);
      button.removeEventListener("touchcancel", giveUp);
    };
  }, []);
  return (
    <Button
      {...props}
      ref={(node) => {
        own.current = node;
        ref?.(node);
      }}
      type="button"
      data-text-entry-popup=""
      onMouseDown={keepFocus}
    >
      {children}
    </Button>
  );
}

function keepFocus(event: MouseEvent<HTMLButtonElement>): void {
  event.preventDefault();
}

function touchWithId(touches: TouchList, id: number | null): Touch | null {
  for (let index = 0; index < touches.length; index += 1) {
    const touch = touches.item(index);
    if (touch !== null && touch.identifier === id) return touch;
  }
  return null;
}
