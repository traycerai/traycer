import { createContext } from "react";

export const ActivityTabContext = createContext<{
  readonly epicId: string;
  readonly chatId: string;
  readonly instanceId: string;
  readonly hostId: string | null;
} | null>(null);

export const ActivityTabContentContext = createContext(false);
