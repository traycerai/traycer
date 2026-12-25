import type { Terminal } from "@xterm/xterm";
import {
  terminalBufferCellAtPoint,
  terminalSelectionSpan,
  type TerminalBufferCell,
  type TerminalClientPoint,
} from "@/components/epic-canvas/renderers/terminal-touch/terminal-touch-selection";

const SELECT_HOLD_MS = 200;
const LONG_PRESS_MS = 450;
const SLOP_PX = 6;

interface Touch {
  id: number;
  start: TerminalClientPoint;
  phase: "pending" | "armed" | "selecting" | "scrolling" | "pressed";
  anchor: TerminalBufferCell | null;
  timers: ReturnType<typeof setTimeout>[];
}

/**
 * A tap focuses, a short hold then a drag selects, and a long press asks for
 * the edit menu when the finger lifts. A finger that moves first is a scroll,
 * which xterm handles.
 */
export function trackTouches(
  mount: HTMLElement,
  term: Terminal,
  on: {
    onStart: () => void;
    onTap: () => void;
    onMenu: (point: TerminalClientPoint) => void;
  },
) {
  let touch: Touch | null = null;
  function drop() {
    touch?.timers.forEach(clearTimeout);
    touch = null;
  }
  function extend(anchor: TerminalBufferCell | null, to: TerminalClientPoint) {
    const head = anchor && terminalBufferCellAtPoint(term, to);
    if (!anchor || !head) return;
    const span = terminalSelectionSpan(anchor, head, term.cols);
    term.select(span.column, span.row, span.length);
  }

  mount.addEventListener("pointerdown", (event) => {
    if (event.pointerType !== "touch" || !event.isPrimary) return;
    drop();
    on.onStart();
    const start = { x: event.clientX, y: event.clientY };
    const next: Touch = {
      id: event.pointerId,
      start,
      phase: "pending",
      anchor: null,
      timers: [],
    };
    next.timers = [
      setTimeout(() => {
        next.anchor = terminalBufferCellAtPoint(term, start);
        next.phase = "armed";
      }, SELECT_HOLD_MS),
      setTimeout(() => (next.phase = "pressed"), LONG_PRESS_MS),
    ];
    touch = next;
  });
  mount.addEventListener("pointermove", (event) => {
    if (touch?.id !== event.pointerId) return;
    const point = { x: event.clientX, y: event.clientY };
    if (touch.phase === "selecting") return extend(touch.anchor, point);
    if (touch.phase !== "pending" && touch.phase !== "armed") return;
    if (Math.hypot(point.x - touch.start.x, point.y - touch.start.y) <= SLOP_PX)
      return;
    touch.timers.forEach(clearTimeout);
    if (touch.phase === "pending") {
      touch.phase = "scrolling";
      return;
    }
    touch.phase = "selecting";
    mount.setPointerCapture(event.pointerId);
    extend(touch.anchor, point);
  });
  mount.addEventListener("pointerup", (event) => {
    if (touch?.id !== event.pointerId) return;
    const { phase, start } = touch;
    drop();
    if (phase === "pending" || phase === "armed") on.onTap();
    else if (phase === "pressed") on.onMenu(start);
    else if (phase === "selecting" && term.hasSelection())
      on.onMenu({ x: event.clientX, y: event.clientY });
  });
  mount.addEventListener("pointercancel", (event) => {
    if (touch?.id === event.pointerId) drop();
  });
  // xterm scrolls from touchmove on the document. A selection drag must not.
  mount.addEventListener(
    "touchmove",
    (event) => {
      if (touch?.phase !== "selecting") return;
      event.preventDefault();
      event.stopPropagation();
    },
    { passive: false },
  );
}
