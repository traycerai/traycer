import { createContext, useContext, type ReactNode } from "react";
interface MacSetupRowState {
  readonly detail: string | null;
  readonly status: string | null;
  readonly failed: boolean;
  readonly actions: ReactNode;
}
export const SetupContext = createContext<MacSetupRowState | null>(null);

export function useMacRowSetup() {
  return useContext(SetupContext);
}
