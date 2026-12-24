/** How much lower each pin of a stack sits: a pin (1.5rem) and a 0.25rem gap. */
export const PIN_STACK_STEP_REM = 1.75;

/** How far below its spot, in screen pixels, a pin with others over it hangs. */
export function pinStackDrop(pinsAbove: number): number {
  if (pinsAbove === 0) return 0;
  const rem = Number.parseFloat(
    getComputedStyle(document.documentElement).fontSize,
  );
  return pinsAbove * PIN_STACK_STEP_REM * rem;
}

/**
 * Comments on one thing share its pin's spot, so their pins would hide each
 * other. Each later pin there steps down, lowest number on top, so a new
 * comment leaves the earlier pins where they were.
 */
export function stackPinsOnOneSpot<
  Pin extends {
    readonly box: { readonly x: number; readonly y: number };
    readonly number: number;
  },
>(pins: readonly Pin[]): readonly (Pin & { readonly stacked: number })[] {
  const taken = new Map<string, number>();
  return [...pins]
    .sort((a, b) => a.number - b.number)
    .map((pin) => {
      const spot = `${Math.round(pin.box.x)}:${Math.round(pin.box.y)}`;
      const stacked = taken.get(spot) ?? 0;
      taken.set(spot, stacked + 1);
      return { ...pin, stacked };
    });
}
