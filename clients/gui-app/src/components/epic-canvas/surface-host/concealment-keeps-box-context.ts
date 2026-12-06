import { createContext } from "react";

/**
 * Whether concealing what renders below leaves its box laid out at its last
 * size. `StableTileSurfaceHost` provides `true` for every hosted body: a
 * record hides with `visibility:hidden` and keeps its last usable rect, so a
 * concealed transcript keeps measuring and its scroll position survives. A
 * surface hidden any other way (a `display:none` ancestor) may collapse, which
 * is the default.
 */
export const ConcealmentKeepsBoxContext = createContext(false);
