import { createContext, useContext } from "react";

/** What opens `NewBotWindow` over the Connectors page. */
export interface NewBotRequest {
  readonly environmentId: string;
  /** The first message written for the person, or empty. */
  readonly message: string;
  /** What closing gives focus back to. */
  readonly opener: HTMLElement | null;
}

export const OpenNewBotContext = createContext<
  ((request: NewBotRequest) => void) | null
>(null);

/** Opens `NewBotWindow` on the enclosing Connectors page, if one hosts it. */
export function useOpenNewBot(): ((request: NewBotRequest) => void) | null {
  return useContext(OpenNewBotContext);
}
