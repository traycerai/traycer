import { createContext } from "react";

/**
 * For a body whose concealment keeps its box laid out, whether that box has an
 * area now; `null` where concealing may collapse the box (a `display:none`
 * ancestor), which is the default. `StableTileSurfaceHost` provides it for
 * every hosted body: a hidden record keeps the last usable rect it applied and
 * is laid out in it after every change, so a concealed transcript keeps
 * measuring and its scroll position survives - unless the record was already
 * shown at 0x0.
 */
export const ConcealmentKeepsBoxContext = createContext<(() => boolean) | null>(
  null,
);
