import { createContext } from "react";

/**
 * The row under a phone's tile for what the tile's content raises, such as a
 * new comment's box, instead of floating over the content. The content gives
 * up the height it takes, so whatever it is about can always scroll clear of
 * it, and the keyboard shortens the tile, so it stands on the keyboard.
 * `null` where such things float.
 */
export const TileDockContext = createContext<HTMLElement | null>(null);
