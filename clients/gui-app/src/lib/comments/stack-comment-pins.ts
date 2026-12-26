/** How much lower each pin of a stack sits: a pin (1.5rem) and a 0.25rem gap. */
export const PIN_STACK_STEP_REM = 1.75;

/** A pin at its spot, with how many others are stacked over it there. */
export interface StackedPin {
  readonly box: { readonly x: number; readonly y: number };
  readonly stacked: number;
}

/** How far below its spot, in screen pixels, a stacked pin hangs. */
export function pinStackDrop({ stacked }: StackedPin): number {
  if (stacked === 0) return 0;
  const rem = Number.parseFloat(
    getComputedStyle(document.documentElement).fontSize,
  );
  return stacked * PIN_STACK_STEP_REM * rem;
}

/**
 * Comments on one thing share its pin's spot, so their pins would hide each
 * other. Each later pin there steps down, lowest number on top, so a new
 * comment leaves the earlier pins where they were.
 */
export function stackPinsOnOneSpot<
  Pin extends Pick<StackedPin, "box"> & { readonly number: number },
>(pins: readonly Pin[]): readonly (Pin & StackedPin)[] {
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
