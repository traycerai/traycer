import type { ReactNode } from "react";
import type {
  SandboxSetupRefusal,
  SandboxSetupVersionIntent,
} from "@/hooks/sandbox-setup/use-sandbox-setup-actions";
import { SandboxSetupError, SandboxSetupRefused } from "./sandbox-setup-cards";
import type { setupErrorText } from "./sandbox-setup-error-text";

/** The last press on a version, wherever it was made. */
export interface SandboxSetupLastPress {
  readonly lastAction: SandboxSetupVersionIntent | undefined;
  readonly refusal: SandboxSetupRefusal | null;
  readonly isError: boolean;
}

/** Why the last press on a version changed nothing, or `null` if it did not fail. */
export function sandboxSetupActionFailure(
  { refusal, isError }: SandboxSetupLastPress,
  operation: keyof typeof setupErrorText,
): ReactNode {
  if (refusal !== null) return <SandboxSetupRefused {...refusal} />;
  return isError ? <SandboxSetupError operation={operation} /> : null;
}
