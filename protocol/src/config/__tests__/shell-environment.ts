import { usePrivateHome } from "../../../../scripts/vitest-private-home";
import { afterEach, beforeEach, vi } from "vitest";

// Clear only the inputs to shell discovery. Deleting the home variables
// would make the config reader fall back to the account's profile.
export function useShellEnvironment(): void {
  usePrivateHome();
  beforeEach(() => {
    for (const name of [
      "SHELL",
      "PATH",
      "COMSPEC",
      "SystemRoot",
      "ProgramFiles",
      "ProgramFiles(x86)",
      "LOCALAPPDATA",
    ])
      vi.stubEnv(name, undefined);
  });
  afterEach(() => {
    vi.unstubAllEnvs();
  });
}
