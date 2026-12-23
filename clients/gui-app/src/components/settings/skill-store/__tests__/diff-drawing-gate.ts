const waitingToDraw = new Set<() => void>();
let drawingHeld = false;

/**
 * Holds back the moment the diff stand-in tells `onDrawn` that its diff is on
 * screen, as the real renderer does until its workers have painted. Returns
 * the call that lets every held diff draw.
 */
export function holdDrawing(): () => void {
  drawingHeld = true;
  return () => {
    drawingHeld = false;
    for (const draw of waitingToDraw) draw();
    waitingToDraw.clear();
  };
}

/** Gives the next test a stand-in that draws at once. */
export function stopHoldingDrawing(): void {
  drawingHeld = false;
  waitingToDraw.clear();
}

/** Tells `draw` now, or once the hold is released; returns what cancels it. */
export function drawWhenAllowed(draw: () => void): () => void {
  if (!drawingHeld) {
    draw();
    return () => undefined;
  }
  waitingToDraw.add(draw);
  return () => {
    waitingToDraw.delete(draw);
  };
}
