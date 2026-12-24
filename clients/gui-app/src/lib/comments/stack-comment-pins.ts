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
