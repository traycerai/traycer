import * as React from "react";

import {
  readSafeAreaInsets,
  readSafeAreaInsetsServerSnapshot,
  subscribeToSafeAreaInsets,
  type SafeAreaInsets,
} from "@/lib/safe-area-insets";

/**
 * The device insets as Radix collision padding, on the terms `tooltip.tsx`
 * established (the sanctioned inset read - see `lib/safe-area-insets.ts`).
 *
 * Radix collides against the viewport, which includes the strips the app never
 * paints into, so a surface anchored near an edge finds "space" under the
 * status bar or the landscape sensor housing and renders into it instead of
 * flipping or shifting away from it. Padding the collision box by the insets
 * makes that space stop existing, which is what `#root`'s padding already does
 * for everything that is not portalled.
 *
 * Subscribed rather than read once, because Radix takes the padding as a plain
 * value: a menu opened in portrait would otherwise hold portrait geometry
 * across a rotation for as long as it stays mounted. The snapshot's identity is
 * stable, so a resize that leaves the insets alone re-renders nobody.
 *
 * The primitives pass a caller's own padding through
 * {@link callerCollisionPadding}, so a gutter never gives the insets back.
 */
export function useSafeAreaCollisionPadding(): SafeAreaInsets {
  return React.useSyncExternalStore(
    subscribeToSafeAreaInsets,
    readSafeAreaInsets,
    readSafeAreaInsetsServerSnapshot,
  );
}

/** Radix's own shapes for the two props, which every anchored content takes. */
type CollisionPadding = number | Partial<Record<keyof SafeAreaInsets, number>>;
type CollisionBoundary = Element | null | ReadonlyArray<Element | null>;

/**
 * The collision padding of an anchored surface: the device insets, and on each
 * side the caller's own padding where that is larger. A surface that collides
 * against a boundary of its caller's - the settings pickers, against their
 * dialog - is already inside the insets, and keeps the padding as given.
 */
export function callerCollisionPadding(
  insets: SafeAreaInsets,
  padding: CollisionPadding | undefined,
  boundary: CollisionBoundary | undefined,
): CollisionPadding {
  if (padding === undefined) return insets;
  if (boundary !== undefined) return padding;
  const side = (edge: keyof SafeAreaInsets): number =>
    Math.max(
      insets[edge],
      typeof padding === "number" ? padding : (padding[edge] ?? 0),
    );
  return {
    top: side("top"),
    right: side("right"),
    bottom: side("bottom"),
    left: side("left"),
  };
}
