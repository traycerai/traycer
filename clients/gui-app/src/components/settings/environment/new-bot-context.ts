import { createContext, useContext } from "react";

/** What opens `NewBotWindow` over the Connectors page. */
export interface NewBotRequest {
  readonly environmentId: string;
  readonly service?: string;
  /** The first message written for the person, or empty. */
  readonly message: string;
  /** What closing gives focus back to. */
  readonly opener: HTMLElement | null;
}

interface NewBotWindowControl {
  readonly open: (request: NewBotRequest) => void;
  readonly opened: boolean;
}

export const NewBotWindowContext = createContext<NewBotWindowControl | null>(
  null,
);

/** The `NewBotWindow` of the enclosing Connectors page, if one hosts it. */
export function useNewBotWindow(): NewBotWindowControl | null {
  return useContext(NewBotWindowContext);
}
