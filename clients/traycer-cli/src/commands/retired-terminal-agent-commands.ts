/**
 * Commands kept only so a 1.5.x host's terminal agents stay quiet next to
 * this CLI.
 *
 * A 1.5.x host installs Claude Code, Codex and OpenCode plugins into its
 * terminal agents. Their hooks run `traycer agent <name>` below on every turn,
 * and the Claude Code plugin's `monitors.json` runs `traycer monitor` for every
 * session. This CLI can be installed beside such a host for a while: a
 * package-manager update, or the host not yet idle enough to update itself.
 * Were the commands gone, every one of those turns and sessions would show an
 * unknown-command error. The 2.0 host installs none of these plugins, so
 * nothing else calls them.
 *
 * They run in their own entry, ahead of the ordinary program: no Commander
 * parsing (so `--help` or `--version` among the plugin's arguments is just
 * another argument), no migration admission, no CLI log, no slot refresh and
 * no output on any path. Each exits 0. They report nothing to the host:
 * terminal agents are chats from 2.0.
 */
const RETIRED_HOOK_COMMANDS: ReadonlySet<string> = new Set([
  "activity-from-hook",
  "turn-ended-from-hook",
  "session-observed-from-hook",
  "title-from-hook",
]);

export type RetiredTerminalAgentCommand = "hook" | "monitor";

/**
 * The runner's global boolean flags (`addRunnerFlags`), the only options that
 * may come before a retired command. Any other leading option, `--version`
 * and `--help` included, leaves the argv to the ordinary program.
 */
const GLOBAL_RUNNER_FLAGS: ReadonlySet<string> = new Set([
  "--json",
  "--quiet",
  "--no-progress",
  "--no-bootstrap",
]);

/**
 * Which retired command a Node-style argv (offset 2) names, if any. Arguments
 * after the retired command are not read.
 */
export function selectsRetiredTerminalAgentCommand(
  argv: readonly string[],
): RetiredTerminalAgentCommand | null {
  const commandPath: string[] = [];
  for (const token of argv.slice(2)) {
    if (GLOBAL_RUNNER_FLAGS.has(token)) continue;
    if (token.startsWith("-")) return null;
    commandPath.push(token);
    if (commandPath[0] === "monitor") return "monitor";
    if (commandPath.length === 2) {
      return commandPath[0] === "agent" && RETIRED_HOOK_COMMANDS.has(token)
        ? "hook"
        : null;
    }
  }
  return null;
}

export async function runRetiredTerminalAgentCommand(
  command: RetiredTerminalAgentCommand,
): Promise<void> {
  if (command === "monitor") {
    await waitForSessionEnd(process.stdin, process.ppid);
  }
  process.exit(0);
}

/**
 * How often the retired `monitor` checks that the process that started it is
 * still running. The interval is also what keeps the process alive when
 * stdin is not a pipe: signal listeners do not hold the event loop open.
 */
const PARENT_CHECK_INTERVAL_MS = 5_000;

const SESSION_END_SIGNALS = ["SIGTERM", "SIGINT", "SIGHUP"] as const;

/**
 * Resolves when the session that started the retired `monitor` is over: a
 * terminating signal, stdin closing, or the parent process going away. The
 * plugin keeps the monitor for the whole session, so this must not end
 * earlier, and must never outlive it.
 */
function waitForSessionEnd(
  stdin: NodeJS.ReadableStream,
  parentPid: number,
): Promise<void> {
  return new Promise<void>((resolve) => {
    // Already re-parented to init before this ran: the launcher is gone, and
    // pid 1 would never go away.
    if (process.platform !== "win32" && parentPid === 1) {
      resolve();
      return;
    }
    let parentCheck: NodeJS.Timeout | null = null;
    const end = (): void => {
      for (const signal of SESSION_END_SIGNALS) process.off(signal, end);
      stdin.off("end", end);
      stdin.off("close", end);
      stdin.off("error", end);
      if (parentCheck !== null) clearInterval(parentCheck);
      resolve();
    };
    for (const signal of SESSION_END_SIGNALS) process.once(signal, end);
    stdin.once("end", end);
    stdin.once("close", end);
    stdin.once("error", end);
    // Nothing reads what arrives; flowing mode only lets `end` fire.
    stdin.resume();
    parentCheck = setInterval(() => {
      if (!isRunning(parentPid)) end();
    }, PARENT_CHECK_INTERVAL_MS);
  });
}

function isRunning(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return !(
      error instanceof Error &&
      "code" in error &&
      Reflect.get(error, "code") === "ESRCH"
    );
  }
}
