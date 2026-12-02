import { CLI_ERROR_CODES, cliError } from "../runner/errors";
import type { CommandFn, CommandResult } from "../runner/runner";
import { setEnvOverride } from "../store/config-store";
import {
  putEnvironmentVariable,
  saveConfig,
} from "../internal/config-env-direct";
import { writeConfigViaRunningHost } from "../internal/config-host-write";

// Runner-aware `traycer config env set --key KEY --value VAL`. Sets a
// host-process env override (harness-scoped env now lives per-provider in
// the host's provider-overrides, set over the `providers.*` RPC). JSON mode
// emits exactly one terminal `result` event. Human mode prints `KEY=VAL` on
// stdout. Validation regex failures throw `CONFIG_INVALID_VALUE` so scripts
// can branch on a stable code instead of parsing the human "invalid key"
// message.
export interface ConfigEnvSetArgs {
  readonly key: string;
  readonly value: string;
  /** `--replace`: overwrite a value a secret holds at this name on this computer. */
  readonly replace: boolean;
}

const VALID_KEY = /^[A-Za-z_][A-Za-z0-9_]*$/;

export function buildConfigEnvSetCommand(args: ConfigEnvSetArgs): CommandFn {
  return async (ctx): Promise<CommandResult> => {
    if (!VALID_KEY.test(args.key)) {
      throw cliError({
        code: CLI_ERROR_CODES.CONFIG_INVALID_VALUE,
        message: `config env set: invalid key '${args.key}'. Keys must match /^[A-Za-z_][A-Za-z0-9_]*$/`,
        details: { key: args.key },
        exitCode: 1,
      });
    }
    await saveConfig<unknown>({
      inEnvironment: (target) =>
        putEnvironmentVariable(target, args.key, args.value),
      viaHost: (signIn) =>
        writeConfigViaRunningHost(
          "config.env.set",
          {
            key: args.key,
            value: args.value,
            executableWriteGrant: null,
            replace: args.replace,
          },
          signIn,
        ),
      toFile: () => setEnvOverride(args.key, args.value),
    });
    return {
      data: { key: args.key, value: args.value },
      human: ctx.runtime.json ? null : `${args.key}=${args.value}`,
      exitCode: 0,
    };
  };
}
