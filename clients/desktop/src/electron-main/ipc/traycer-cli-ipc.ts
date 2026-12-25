import { constants as fsConstants } from "node:fs";
import { access, stat } from "node:fs/promises";
import { showOpenDialog } from "../app/open-dialog";
import { isShellExecutablePathSupported } from "@traycer/protocol/config/shell-executable";
import { scrubSupportText } from "@traycer/protocol/utils/text/support-scrub";
import { RunnerHostInvoke } from "../../ipc-contracts/ipc-channels";
import type { TraycerShellProbeResult } from "../../ipc-contracts/traycer-cli-types";
import { runTraycerCli, runTraycerCliJson } from "../cli/traycer-cli";
import type { RunnerIpcBridge } from "./runner-ipc-bridge";

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function requireString(raw: unknown, key: string, channel: string): string {
  if (!isPlainObject(raw) || typeof raw[key] !== "string") {
    throw new Error(`${channel}: missing or non-string '${key}'`);
  }
  return raw[key];
}

function requireStringOrNull(
  raw: unknown,
  key: string,
  channel: string,
): string | null {
  if (!isPlainObject(raw)) {
    throw new Error(`${channel}: missing object payload`);
  }
  const value = raw[key];
  if (typeof value === "string" || value === null) return value;
  throw new Error(`${channel}: '${key}' must be a string or null`);
}

function optionalString(raw: unknown, key: string): string | null {
  if (!isPlainObject(raw)) return null;
  const value = raw[key];
  return typeof value === "string" ? value : null;
}

/**
 * Reads a `readonly string[] | null` field off the IPC payload. Returns
 * `null` only when the field is explicitly absent or set to `null`; an empty
 * array is preserved (it's the explicit-empty-args case). Throws on a
 * malformed shape - the renderer types are strict, so anything else is a
 * bug worth surfacing instead of papering over.
 */
function optionalStringArray(
  raw: unknown,
  key: string,
  channel: string,
): readonly string[] | null {
  if (!isPlainObject(raw)) return null;
  const value = raw[key];
  if (value === null || value === undefined) return null;
  if (
    Array.isArray(value) &&
    value.every((entry): entry is string => typeof entry === "string")
  ) {
    return value;
  }
  throw new Error(
    `${channel}: '${key}' must be a string[] or null (got ${JSON.stringify(value)})`,
  );
}

const CONFIG_INVALID_VALUE = "E_CONFIG_INVALID_VALUE";
const CONFIG_MISSING_KEY = "E_CONFIG_MISSING_KEY";
const CONFIG_TEAM_HOST = "E_CONFIG_TEAM_HOST";
const AUTH_NO_CREDENTIALS = "E_AUTH_NO_CREDENTIALS";

/** Refusals any save can end in, told by code: the command's line can name a team. */
const SAVE_REFUSALS = [
  {
    code: CONFIG_TEAM_HOST,
    displayMessage:
      "This computer belongs to a team. Change this in Settings \u25B8 your team.",
  },
  { code: AUTH_NO_CREDENTIALS, displayMessage: "Sign in to change this." },
] as const;

interface ConfigCliFailure {
  readonly code: typeof CONFIG_INVALID_VALUE | typeof CONFIG_MISSING_KEY;
  readonly message: string;
  readonly displayMessage: string;
}

/** Known CLI copy whose dynamic values have been prepared for display. */
export class ConfigCliDisplayError extends Error {
  constructor(
    readonly code:
      | ConfigCliFailure["code"]
      | (typeof SAVE_REFUSALS)[number]["code"],
    message: string,
  ) {
    super(message);
    this.name = "ConfigCliDisplayError";
  }
}

function shellPathFailure(
  path: string,
  describe: (path: string) => string,
): ConfigCliFailure {
  return {
    code: CONFIG_INVALID_VALUE,
    message: describe(path),
    displayMessage: describe("the local path"),
  };
}

function invalidShellPath(command: string, path: string): ConfigCliFailure {
  return shellPathFailure(
    path,
    (value) =>
      `config shell ${command}: --path must be an absolute path (got '${value}')`,
  );
}

async function runConfigMutation(
  args: readonly string[],
  knownFailures: readonly ConfigCliFailure[],
): Promise<void> {
  try {
    await runTraycerCli({ args, maxBuffer: 64 * 1024, timeoutMs: 10_000 });
  } catch (error) {
    if (
      error instanceof Error &&
      "stderr" in error &&
      typeof error.stderr === "string"
    ) {
      // A piped CLI emits its terminal domain error with a code suffix.
      // Only an exact known line, or a save refusal's code, can select a
      // display message.
      const terminalLine = error.stderr.trimEnd().split(/\r?\n/).at(-1);
      const known =
        knownFailures.find(
          ({ code, message }) =>
            terminalLine === `error: ${message} [code=${code}]`,
        ) ??
        SAVE_REFUSALS.find(({ code }) =>
          terminalLine?.endsWith(` [code=${code}]`),
        );
      if (known !== undefined)
        throw new ConfigCliDisplayError(known.code, known.displayMessage);
    }
    throw error;
  }
}

function displayOverrideName(key: string): string {
  return scrubSupportText(key).replace(/<path-\d+>/g, "the local path");
}

/**
 * IPC handlers that subprocess-invoke the `traycer` CLI. The renderer
 * (via TanStack Query in the future Shell&Environment settings page,
 * and the host-failure card) reaches the on-disk SQLite + bootstrap.log
 * through these. Host-independent - works whether the host is up,
 * starting, or stuck.
 *
 * Each handler maps to a single CLI subcommand. Inputs are validated
 * here at the IPC boundary; the CLI itself re-validates (commander's
 * required-option enforcement, env-key regex, shell-args array shape).
 */
export function registerTraycerCliIpc(bridge: RunnerIpcBridge): void {
  // `host status` is a runner-aware command (Native Packaging cutover): it
  // emits the shared NDJSON envelope.
  //
  // `--no-bootstrap` is KEPT, and the reason is version skew rather than the
  // CLI's current behavior. host-status from Desktop is informational only
  // (the renderer's boot card reads it for its `Show details` bootstrap.log
  // tail), with the launch reconciler (`HostController`) and Settings → Host
  // driving the install pipeline explicitly; it must never implicitly install
  // the host.
  //
  // The CLI in THIS repo no longer needs the flag - `host status` is now
  // observational by construction (audit finding CLI-001) and the token
  // survives only as a hidden deprecated no-op. But `runTraycerCliJson`
  // resolves the binary through `discoverCli()` (manifest → PATH → bundled),
  // which is explicitly NOT version-matched with this app -
  // `runBundledTraycerCliJson` is the version-matched one. So a Desktop build
  // carrying this commit can still drive a CLI from BEFORE it, and that CLI
  // will happily download the host, register its service and start it in
  // response to a status read unless the flag is passed.
  //
  // Dropping the flag is therefore safe in exactly one skew direction and
  // unsafe in the other. Keeping it is safe in both: a new CLI ignores it, an
  // old CLI obeys it.
  bridge.handleInvoke(RunnerHostInvoke.traycerHostStatus, async () => {
    return runTraycerCliJson(["host", "status", "--no-bootstrap"]);
  });

  bridge.handleInvoke(RunnerHostInvoke.traycerConfigShellGet, async () => {
    // `config shell get` is now a runner-aware command (Native Packaging
    // legacy-JSON migration). The shared NDJSON envelope means we use
    // `runTraycerCliJson` here so the helper unwraps `result.data` for
    // the renderer - no more plain-JSON compatibility path on this
    // surface.
    return runTraycerCliJson(["config", "shell", "get"]);
  });

  bridge.handleInvoke(
    RunnerHostInvoke.traycerConfigShellSet,
    async (_event, raw: unknown) => {
      const path = optionalString(raw, "path");
      const args = optionalStringArray(raw, "args", "traycerConfigShellSet");
      const cliArgs = ["config", "shell", "set"];
      if (path !== null) cliArgs.push("--path", path);
      if (args !== null) {
        if (args.length === 0) {
          cliArgs.push("--clear-args");
        } else {
          // Pass shell flags as separate argv entries after `--` so any
          // leading-dash flags (e.g. "-i", "-l") aren't interpreted as
          // commander options. No shell quoting required - we're spawning
          // the CLI directly, not through a shell.
          cliArgs.push("--", ...args);
        }
      }
      const missingOptions =
        "config shell set: pass --path, args after `--`, or --clear-args";
      await runConfigMutation(
        cliArgs,
        path === null
          ? [
              {
                code: CONFIG_INVALID_VALUE,
                message: missingOptions,
                displayMessage: missingOptions,
              },
            ]
          : [invalidShellPath("set", path)],
      );
    },
  );

  bridge.handleInvoke(RunnerHostInvoke.traycerConfigShellReset, async () => {
    await runConfigMutation(["config", "shell", "reset"], []);
  });

  bridge.handleInvoke(RunnerHostInvoke.traycerConfigShellList, async () => {
    // Best-effort shell enumeration for the Settings shell picker; the shared
    // NDJSON envelope means `runTraycerCliJson` unwraps `result.data` (the
    // DetectedShell[] array) for the renderer.
    return runTraycerCliJson(["config", "shell", "list"]);
  });

  bridge.handleInvoke(
    RunnerHostInvoke.traycerConfigShellAdd,
    async (_event, raw: unknown) => {
      const path = requireString(raw, "path", "traycerConfigShellAdd");
      await runConfigMutation(
        ["config", "shell", "add", "--path", path],
        [
          invalidShellPath("add", path),
          shellPathFailure(
            path,
            (value) =>
              `config shell add: '${value}' exists but is not executable`,
          ),
          shellPathFailure(
            path,
            (value) =>
              `config shell add: '${value}' does not exist on this machine`,
          ),
        ],
      );
    },
  );

  bridge.handleInvoke(
    RunnerHostInvoke.traycerConfigShellRemove,
    async (_event, raw: unknown) => {
      const path = requireString(raw, "path", "traycerConfigShellRemove");
      await runConfigMutation(
        ["config", "shell", "remove", "--path", path],
        [invalidShellPath("remove", path)],
      );
    },
  );

  bridge.handleInvoke(
    RunnerHostInvoke.traycerConfigShellRevertArgs,
    async (_event, raw: unknown) => {
      const path = requireString(raw, "path", "traycerConfigShellRevertArgs");
      await runConfigMutation(
        ["config", "shell", "revert-args", "--path", path],
        [invalidShellPath("revert-args", path)],
      );
    },
  );

  // Native existence/executability probe for the "Add a shell" live validation.
  // Runs directly in main (fs access) so it can be debounced per keystroke
  // without paying a CLI subprocess spawn each time; mirrors the protocol's
  // `X_OK` detection check.
  bridge.handleInvoke(
    RunnerHostInvoke.traycerConfigShellProbe,
    async (_event, raw: unknown): Promise<TraycerShellProbeResult> => {
      const path = requireString(raw, "path", "traycerConfigShellProbe");
      const fileStat = await stat(path).then(
        (value) => value,
        () => null,
      );
      if (fileStat === null) {
        return { exists: false, executable: false };
      }
      if (
        !fileStat.isFile() ||
        !isShellExecutablePathSupported(path, process.platform)
      ) {
        return { exists: true, executable: false };
      }
      const executable = await access(path, fsConstants.X_OK).then(
        () => true,
        () => false,
      );
      return {
        exists: true,
        executable,
      };
    },
  );

  // Native "choose a program file" dialog for the picker's Browse affordance.
  // Returns the chosen absolute path, or null on cancel.
  bridge.handleInvoke(
    RunnerHostInvoke.traycerConfigShellPickProgramFile,
    async (): Promise<string | null> => {
      const result = await showOpenDialog("program", undefined, {
        properties: ["openFile"],
      });
      return result.canceled || result.filePaths.length === 0
        ? null
        : result.filePaths[0];
    },
  );

  bridge.handleInvoke(RunnerHostInvoke.traycerConfigEnvList, async () => {
    // `config env list` is now a runner-aware command (Native Packaging
    // legacy-JSON migration). See traycerConfigShellGet above for the
    // rationale - same migration, same call shape.
    return runTraycerCliJson(["config", "env", "list"]);
  });

  bridge.handleInvoke(
    RunnerHostInvoke.traycerConfigEnvSet,
    async (_event, raw: unknown) => {
      const key = requireString(raw, "key", "traycerConfigEnvSet");
      const value = requireStringOrNull(raw, "value", "traycerConfigEnvSet");
      const args =
        value === null
          ? ["config", "env", "unset", "--key", key]
          : ["config", "env", "set", "--key", key, "--value", value];
      const describeInvalidKey = (name: string): string =>
        `config env ${value === null ? "unset" : "set"}: invalid key '${name}'. Keys must match /^[A-Za-z_][A-Za-z0-9_]*$/`;
      const displayKey =
        value !== null && value.length > 0 && key.includes(value)
          ? "the override name"
          : displayOverrideName(key);
      await runConfigMutation(args, [
        {
          code: CONFIG_INVALID_VALUE,
          message: describeInvalidKey(key),
          displayMessage: describeInvalidKey(displayKey),
        },
      ]);
    },
  );

  bridge.handleInvoke(
    RunnerHostInvoke.traycerConfigEnvDelete,
    async (_event, raw: unknown) => {
      const key = requireString(raw, "key", "traycerConfigEnvDelete");
      const missingOverride = `(no override for ${key})`;
      await runConfigMutation(
        ["config", "env", "delete", "--key", key],
        [
          {
            code: CONFIG_MISSING_KEY,
            message: missingOverride,
            displayMessage: `(no override for ${displayOverrideName(key)})`,
          },
        ],
      );
    },
  );
}
