import type { CommandFn, CommandResult } from "../runner/runner";
import { resetShell } from "../store/config-store";
import {
  saveConfig,
  saveEnvironmentShell,
} from "../internal/config-env-direct";
import { writeConfigViaRunningHost } from "../internal/config-host-write";

// Runner-aware `traycer config shell reset`. Clears ONLY the current selection
// (returns to the system default / login shell); remembered shells and their
// per-shell flags are kept, so the login shell's own flags are inherited on the
// next read. JSON mode emits a single terminal `result` event; human mode prints
// a one-line confirmation. Resetting an already-default config is a no-op.
export const configShellResetCommand: CommandFn = async (
  ctx,
): Promise<CommandResult> => {
  const selection = await saveConfig<{ readonly path: string | null }>({
    refuseWhenPlacementUnread: false,
    inEnvironment: (target) => saveEnvironmentShell(target, { op: "reset" }),
    viaHost: async (signIn) => {
      const answer = await writeConfigViaRunningHost(
        "config.shell.reset",
        { executableWriteGrant: null },
        signIn,
      );
      return answer === null ? null : { path: null };
    },
    toFile: async () => {
      await resetShell();
      return { path: null };
    },
  });
  return {
    data: { reset: true },
    human: ctx.runtime.json
      ? null
      : selection.path === null
        ? "shell selection reset to the system default; remembered shells kept"
        : `shell selection reset; now using ${selection.path}; remembered shells kept`,
    exitCode: 0,
  };
};
