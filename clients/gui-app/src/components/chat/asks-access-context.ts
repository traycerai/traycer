import { createContext } from "react";

/** Whether the chat around is drawn while its host still asks whether the reader may open it. */
export const AsksAccessContext = createContext(false);
