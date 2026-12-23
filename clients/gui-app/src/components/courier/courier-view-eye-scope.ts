import { createContext } from "react";

/** The chat whose view the eye floating over its conversation switches. */
export interface ViewEyeScope {
  readonly chatId: string;
  readonly loaded: boolean;
  readonly hasMessages: boolean;
}

export const CourierViewEyeScopeContext = createContext<ViewEyeScope | null>(
  null,
);
