import { createContext } from "react";

export const ChatComposerBannerPortalContext =
  createContext<HTMLDivElement | null>(null);
