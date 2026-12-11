import { CLI_ERROR_CODES, cliError } from "../runner/errors";
import type { CommandFn, CommandResult } from "../runner/runner";
import { setEnvOverride } from "../store/config-store";
import {
  listEnvironmentVariables,
  saveConfig,
  settingsPageOf,
} from "../internal/config-env-direct";
import { writeConfigViaRunningHost } from "../internal/config-host-write";

// Runner-aware `traycer config env unset --key KEY`. Records an explicit
// removal of a host-process env var, distinct from `delete` which removes
// the config row entirely.
export interface ConfigEnvUnsetArgs {
  readonly key: string;
}

const VALID_KEY = /^[A-Za-z_][A-Za-z0-9_]*$/;

export function buildConfigEnvUnsetCommand(
  args: ConfigEnvUnsetArgs,
): CommandFn {
  return async (ctx): Promise<CommandResult> => {
    if (!VALID_KEY.test(args.key)) {
      throw cliError({
        code: CLI_ERROR_CODES.CONFIG_INVALID_VALUE,
        message: `config env unset: invalid key '${args.key}'. Keys must match /^[A-Za-z_][A-Za-z0-9_]*$/`,
        details: { key: args.key },
        exitCode: 1,
      });
    }
    await saveConfig<boolean>({
      refuseWhenPlacementUnread: true,
      inEnvironment: async (target) => {
        const variables = await listEnvironmentVariables(target);
        if (variables.has(args.key)) {
          throw cliError({
            code: CLI_ERROR_CODES.INVALID_ARGUMENT,
            message: `Change this in ${await settingsPageOf(target)}, or use config env delete --key ${args.key}.`,
            details: { key: args.key },
            exitCode: 1,
          });
        }
        await setEnvOverride(args.key, null);
        return true;
      },
      viaHost: async (signIn) => {
        const response = await writeConfigViaRunningHost(
          "config.env.set",
          { key: args.key, value: null, executableWriteGrant: null },
          signIn,
        );
        return response === null ? null : true;
      },
      toFile: async () => {
        await setEnvOverride(args.key, null);
        return true;
      },
    });
    return {
      data: { key: args.key, value: null },
      human: ctx.runtime.json ? null : `unset ${args.key}`,
      exitCode: 0,
    };
  };
}
