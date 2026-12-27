import type { ReactNode } from "react";

/** What a sandbox adds to its host's header: a button, and menu items. */
export interface SandboxHeaderControls {
  readonly primary: ReactNode;
  readonly verbs: ReactNode;
  readonly copyDiagnostics: ReactNode;
  readonly destroy: ReactNode;
}

export const NO_SANDBOX_CONTROLS: SandboxHeaderControls = {
  primary: null,
  verbs: null,
  copyDiagnostics: null,
  destroy: null,
};
