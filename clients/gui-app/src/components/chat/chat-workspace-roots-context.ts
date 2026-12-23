import { createContext } from "react";

const NO_ROOTS: ReadonlyArray<string> = [];

/**
 * The folders the chat works in, for a row that shows a path under one of them
 * without the part every row repeats. Empty where no chat provides them, and a
 * path is then shown whole.
 */
export const ChatWorkspaceRootsContext =
  createContext<ReadonlyArray<string>>(NO_ROOTS);
