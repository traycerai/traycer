import { CLI_ERROR_CODES, cliError } from "../runner/errors";
import type {
  CommandContext,
  CommandFn,
  CommandResult,
} from "../runner/runner";
import { deleteEnvOverride, getEnvOverride } from "../store/config-store";
import {
  deleteEnvironmentVariable,
  directConfigEnv,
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
    const existing = await getEnvOverride(args.key);
    // A key the file does not have is not sent to a running host. The host
    // probe below runs only when no host took this delete.
    if (existing !== undefined) {
      const response = await writeConfigViaRunningHost("config.env.delete", {
        key: args.key,
      });
      if (response !== null) {
        if (!response.deleted) missingKey(args.key);
        return deletedResult(ctx, args.key);
      }
    }
    const target = await directConfigEnv();
    if (target.kind === "file") {
      if (existing === undefined || !(await deleteEnvOverride(args.key))) {
        missingKey(args.key);
      }
      return deletedResult(ctx, args.key);
    }
    if (!(await deleteEnvironmentVariable(target, args.key)))
      missingKey(args.key);
    return deletedResult(ctx, args.key);
  };
}
