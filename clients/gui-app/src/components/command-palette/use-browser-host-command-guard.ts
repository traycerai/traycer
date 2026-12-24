import {
  useRef,
  type KeyboardEvent,
  type MouseEvent,
  type PointerEvent,
} from "react";
import { isPlainEnter } from "@/lib/keybindings/plain-enter";
import { paletteRowOnePageAway } from "./palette-cmdk-controller";

const HOST_ROW = "[data-browser-host-choice]";

function hostRow(target: EventTarget | null): HTMLElement | null {
  return target instanceof Element
    ? target.closest<HTMLElement>(HOST_ROW)
    : null;
}

function selectedOption(root: HTMLElement): HTMLElement | null {
  return root.querySelector<HTMLElement>('[cmdk-item][aria-selected="true"]');
}

function plainActivation(event: KeyboardEvent<HTMLDivElement>): boolean {
  return (
    isPlainEnter(event) &&
    !event.repeat &&
    !event.shiftKey &&
    !event.altKey &&
    !event.ctrlKey &&
    !event.metaKey
  );
}

// Guarded modal rows share one cmdk group. Its arrows stop at the
// boundary, while the inline opener wraps and supplies its own target.
function paletteTarget(
  event: KeyboardEvent<HTMLDivElement>,
): HTMLElement | null {
  const { key, currentTarget: root } = event;
  if (!root.querySelector(HOST_ROW)) return null;
  if (key === "PageUp" || key === "PageDown") {
    const list = root.querySelector<HTMLElement>("[cmdk-list]");
    return (
      list && paletteRowOnePageAway(list, key === "PageDown" ? "down" : "up")
    );
  }
  const down = ["ArrowDown", "j", "n"].includes(key);
  const options = Array.from(
    root.querySelectorAll<HTMLElement>(
      '[cmdk-item]:not([aria-disabled="true"])',
    ),
  );
  if (key === "Home") return options.at(0) ?? null;
  if (key === "End") return options.at(-1) ?? null;
  if (event.metaKey) return options.at(down ? -1 : 0) ?? null;
  const index = options.findIndex(
    (option) => option.getAttribute("aria-selected") === "true",
  );
  const next = index + (down ? 1 : -1);
  return next < 0
    ? selectedOption(root)
    : (options.at(next) ?? selectedOption(root));
}

function navigationKey(event: KeyboardEvent): boolean {
  return (
    ["ArrowDown", "ArrowUp", "Home", "End", "PageUp", "PageDown"].includes(
      event.key,
    ) ||
    (event.ctrlKey && ["n", "j", "p", "k"].includes(event.key))
  );
}

/**
 * cmdk can move its cursor on a search or refresh. Only an explicit move
 * arms a browser destination. Each row is keyed by the terms shown.
 */
export function useBrowserHostCommandGuard(surface: "palette" | "pane") {
  const armed = useRef<HTMLElement | null>(null);
  // The row the last Enter ran. One that asks again is answered by the next.
  const entered = useRef<HTMLElement | null>(null);
  const pressed = useRef<HTMLElement | null>(null);
  function resetKeyboard(): void {
    armed.current = null;
    entered.current = null;
  }
  function isDeliberate(row: HTMLElement): boolean {
    return (
      armed.current === row ||
      (entered.current === row && row.matches("[data-asks-again]"))
    );
  }
  function armKeyboard(row: HTMLElement | null): void {
    armed.current =
      row?.matches(HOST_ROW) && row.getAttribute("aria-disabled") !== "true"
        ? row
        : null;
  }
  const handlers = {
    onInputCapture: resetKeyboard,
    onKeyDownCapture: (event: KeyboardEvent<HTMLDivElement>) => {
      if (
        !(event.target instanceof Element) ||
        !event.currentTarget.contains(event.target) ||
        event.target.closest("button")
      )
        return;
      if (navigationKey(event)) {
        armKeyboard(
          surface === "pane" ||
            event.defaultPrevented ||
            event.nativeEvent.isComposing ||
            // eslint-disable-next-line @typescript-eslint/no-deprecated -- cmdk ignores Safari IME keys marked only by keyCode 229.
            event.keyCode === 229
            ? null
            : paletteTarget(event),
        );
        return;
      }
      if (event.key !== "Enter") return;
      const selected = selectedOption(event.currentTarget);
      if (!selected?.matches(HOST_ROW)) return;
      if (!plainActivation(event) || !isDeliberate(selected)) {
        if (isPlainEnter(event)) event.preventDefault();
        event.stopPropagation();
        return;
      }
      resetKeyboard();
      entered.current = selected;
    },
    onPointerDownCapture: (event: PointerEvent<HTMLDivElement>) => {
      resetKeyboard();
      pressed.current = hostRow(event.target);
    },
    onPointerCancelCapture: () => {
      pressed.current = null;
    },
    onClickCapture: (event: MouseEvent<HTMLDivElement>) => {
      const down = pressed.current;
      pressed.current = null;
      const row = hostRow(event.target);
      if (
        (down !== null || (row !== null && event.detail > 0)) &&
        down !== row
      ) {
        event.preventDefault();
        event.stopPropagation();
      }
    },
  };
  return { handlers, armKeyboard };
}
