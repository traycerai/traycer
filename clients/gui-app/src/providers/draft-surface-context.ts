import { createContext } from "react";

export const DraftSurfaceContext = createContext<string | null>(null);

export const DraftSurfaceIncarnationContext = createContext(0);
