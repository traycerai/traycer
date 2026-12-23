import { CLI_ERROR_CODES, CliError, cliError } from "../runner/errors";
import type {
  CommandContext,
  CommandFn,
  CommandResult,
} from "../runner/runner";
import { deleteEnvOverride } from "../store/config-store";
import {
  deleteEnvironmentVariable,
  saveConfig,
} from "../internal/config-env-direct";
import { writeConfigViaRunningHost } from "../internal/config-host-write";

// Runner-aware `traycer config env delete --key KEY` (host-process scope).
// JSON mode emits a single terminal `result` event; human mode prints
// `deleted KEY` on success. Deleting an absent key is a `CONFIG_MISSING_KEY`
// error so callers can disambiguate it from a successful delete.
export interface ConfigEnvDeleteArgs {
  readonly key: string;
}

function missingKey(key: string): never {
  throw cliError({
    code: CLI_ERROR_CODES.CONFIG_MISSING_KEY,
    message: `(no override for ${key})`,
    details: { key },
    exitCode: 1,
  });
}

function deletedResult(ctx: CommandContext, key: string): CommandResult {
  return {
    data: { key, deleted: true },
    human: ctx.runtime.json ? null : `deleted ${key}`,
    exitCode: 0,
  };
}

export function buildConfigEnvDeleteCommand(
  args: ConfigEnvDeleteArgs,
): CommandFn {
  return async (ctx): Promise<CommandResult> => {
    const removed = await saveConfig({
      refuseWhenPlacementUnread: false,
      inEnvironment: async (target) => {
        const deleted = await deleteEnvironmentVariable(target, args.key);
        return deleted || (await deleteEnvOverride(args.key));
      },
      viaHost: async (signIn) => {
        try {
          const answer = await writeConfigViaRunningHost(
            "config.env.delete",
            { key: args.key },
            signIn,
          );
          return answer?.deleted ?? null;
        } catch (error) {
          if (
            error instanceof CliError &&
            error.code === CLI_ERROR_CODES.INVALID_ARGUMENT &&
            error.message ===
              `traycer: config env delete: no override for '${args.key}'`
          )
            return false;
          throw error;
        }
      },
      toFile: () => deleteEnvOverride(args.key),
    });
    if (!removed) missingKey(args.key);
    return deletedResult(ctx, args.key);
  };
}
