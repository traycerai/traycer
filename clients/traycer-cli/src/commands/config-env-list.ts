import type { CommandFn, CommandResult } from "../runner/runner";
import { listEnvOverrides } from "../store/config-store";
import {
  listEnvironmentVariables,
  readConfig,
} from "../internal/config-env-direct";
import { listEnvViaRunningHost } from "../internal/config-host-write";

async function fileEntries(): Promise<ReadonlyMap<string, string | null>> {
  return new Map(Object.entries(await listEnvOverrides()));
}

/**
 * The host-process variables in force (`readConfig`): the running host's,
 * which are what its children get at spawn; with no host, an environment's,
 * with this computer's own file entries for names it does not hold, where the
 * placement is one; else the file's. `null` is an explicit unset.
 */
export async function readEnvEntries(): Promise<
  ReadonlyMap<string, string | null>
> {
  return readConfig<ReadonlyMap<string, string | null>>({
    // A name the environment holds takes the environment's value, as at
    // spawn: the file's entry, a mask included, applies only to other names.
    inEnvironment: async (target) =>
      new Map([
        ...(await fileEntries()),
        ...(await listEnvironmentVariables(target)),
      ]),
    viaHost: async (signIn) => {
      const answer = await listEnvViaRunningHost(signIn);
      return answer === null
        ? null
        : new Map(answer.entries.map((entry) => [entry.key, entry.value]));
    },
    fromFile: fileEntries,
  });
}

// Runner-aware `traycer config env list` (host-process scope). JSON mode
// emits a single terminal `result` NDJSON event whose `data` is an array of
// `{ key, value }` entries. `value: null` means the variable is explicitly
// unset at launch/spawn time. Harness-scoped env now lives per-provider in the
// host's provider-overrides (Settings → Providers), not here.
export function buildConfigEnvListCommand(): CommandFn {
  return async (ctx): Promise<CommandResult> => {
    const merged = await readEnvEntries();
    const entries = [...merged.entries()]
      .sort(([a], [b]) => a.localeCompare(b))
      .map(([key, value]) => ({ key, value }));
    if (ctx.runtime.json) {
      return { data: entries, human: null, exitCode: 0 };
    }
    if (entries.length === 0) {
      return { data: entries, human: "(no env overrides)", exitCode: 0 };
    }
    return {
      data: entries,
      human: entries
        .map((entry) =>
          entry.value === null
            ? `${entry.key}=<unset>`
            : `${entry.key}=${entry.value}`,
        )
        .join("\n"),
      exitCode: 0,
    };
  };
}

export const configEnvListCommand: CommandFn = buildConfigEnvListCommand();
