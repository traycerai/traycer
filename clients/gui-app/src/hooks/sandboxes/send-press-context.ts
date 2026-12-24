import { createContext } from "react";

/**
 * Called as a composer's Send is pressed, before anything it waits for;
 * `null` where Send starts no sandbox.
 */
export const SendPressContext = createContext<(() => void) | null>(null);
