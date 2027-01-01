import { flushSync } from "react-dom";
import { whenIdle } from "@/lib/when-idle";

/** What waits to be drawn, in the order it asked. */
const waiting = new Set<() => void>();
let planned = false;

function drawNext(): void {
  planned = false;
  for (const draw of waiting) {
    waiting.delete(draw);
    draw();
    break;
  }
  plan();
}

function plan(): void {
  if (planned || waiting.size === 0) return;
  planned = true;
  whenIdle(drawNext);
}

/**
 * Tab goes to the next control in the page, so every control still waiting is
 * there before the browser looks for it.
 */
function drawAllForTab(event: KeyboardEvent): void {
  if (event.key !== "Tab" || waiting.size === 0) return;
  const draws = [...waiting];
  waiting.clear();
  flushSync(() => {
    for (const draw of draws) draw();
  });
}

/**
 * Runs `draw` once the page has nothing better to do, one of them at a time,
 * so many of them never hold up a frame; or all at once as Tab is pressed.
 * Returns what takes it back.
 */
export function drawInTurn(draw: () => void): () => void {
  window.addEventListener("keydown", drawAllForTab, { capture: true });
  waiting.add(draw);
  plan();
  return () => {
    waiting.delete(draw);
  };
}
