import { createContext } from "react";

/**
 * Brings the reader back to the tile a video plays in, once the video left
 * its floating picture-in-picture window and plays on. `null` outside a
 * canvas tile, and off the desktop app.
 */
export const ReturnToVideoTileContext = createContext<(() => void) | null>(
  null,
);
