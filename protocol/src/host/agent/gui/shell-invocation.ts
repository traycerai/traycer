/**
 * How a shell command line splits into words, and the script a
 * `<shell> -c <script>` invocation runs. Shared by the host (the auto-approval
 * parser, the judge's redaction, the text an agent reads) and every client that
 * shows a call, so a command is unwrapped by one rule everywhere.
 */

const SHELL_EXECUTABLES = new Set(["bash", "sh", "zsh"]);

/** A short flag group with no flag that takes an argument (`-o`, `-O`). */
const PLAIN_SHELL_FLAG_GROUP = /^-[A-NP-Za-np-z]+$/;

/** Shells whose `-c` takes a script, as {@link shellScriptIndexOfInvocation} reads them. */
const SHELL_INVOCATION_EXECUTABLES = new Set([
  "bash",
  "dash",
  "ksh",
  "sh",
  "zsh",
]);

/** Long options that take the next token as their argument. */
const SHELL_LONG_OPTIONS_WITH_ARGUMENT = new Set(["--init-file", "--rcfile"]);

const UNSAFE_UNQUOTED_SHELL_CHARS = new Set([
  "\n",
  "\r",
  ";",
  "|",
  "&",
  "<",
  ">",
  // Command substitution and subshells must never survive tokenization: the
  // approved string is handed to a shell, so `$(...)`, backticks, and `(...)`
  // would execute regardless of which path operands we validated.
  "$",
  "`",
  "(",
  ")",
]);

const DOUBLE_QUOTE_ESCAPABLE = new Set(["$", "`", '"', "\\", "\n"]);

/** The last path segment, as POSIX `basename` reads it. */
function basename(token: string): string {
  // Not `/\/+$/`: it restarts at every slash of a run that does not end the
  // token, so its time grows with the square of the run's length.
  let end = token.length;
  while (token[end - 1] === "/") end -= 1;
  const trimmed = token.slice(0, end);
  return trimmed.slice(trimmed.lastIndexOf("/") + 1);
}

function isString(value: unknown): value is string {
  return typeof value === "string";
}

/** The words of `source`, or null when it holds unquoted shell syntax. */
export function tokenizeShellCommand(source: string): string[] | null {
  const tokens: string[] = [];
  let token = "";
  let quote: "'" | '"' | null = null;
  let escaped = false;

  for (const character of source) {
    if (escaped) {
      escaped = false;
      // Inside double quotes a backslash escapes only `$`, `` ` ``, `"`, `\`
      // and a newline (which it removes); before anything else it is literal.
      if (quote === '"' && !DOUBLE_QUOTE_ESCAPABLE.has(character)) {
        token += "\\";
      }
      if (quote === '"' && character === "\n") continue;
      token += character;
      continue;
    }
    if (character === "\\" && quote !== "'") {
      escaped = true;
      continue;
    }
    if (quote !== null) {
      if (character === quote) {
        quote = null;
      } else {
        token += character;
      }
      continue;
    }
    if (character === "'" || character === '"') {
      quote = character;
      continue;
    }
    if (UNSAFE_UNQUOTED_SHELL_CHARS.has(character)) return null;
    if (/\s/.test(character)) {
      if (token.length > 0) {
        tokens.push(token);
        token = "";
      }
      continue;
    }
    token += character;
  }

  if (escaped || quote !== null) return null;
  if (token.length > 0) tokens.push(token);
  return tokens;
}

/**
 * The command Codex's model typed, when Codex names a `command` call by the
 * shell it runs it under (`/usr/bin/zsh -lc "<cmd>"`): the agent knows only
 * `<cmd>`, and the person is shown the same. Text only; the call is still
 * keyed and approved as Codex names it.
 */
export function typedCommand(
  toolName: string | null,
  input: unknown,
): string | null {
  if (toolName !== "command" || typeof input !== "object" || input === null) {
    return null;
  }
  return shellWrappedScript(Reflect.get(input, "command"));
}

/**
 * `<cmd>` when `command` is exactly `<shell> -lc <cmd>` (or `-c`), as argv or
 * as that argv shell-quoted into one string, else null.
 */
function shellWrappedScript(command: unknown): string | null {
  const tokens =
    typeof command === "string"
      ? tokenizeShellCommand(command)
      : Array.isArray(command) && command.every(isString)
        ? command
        : null;
  if (tokens?.length !== 3 || (tokens[1] !== "-lc" && tokens[1] !== "-c")) {
    return null;
  }
  const script = shellScriptFromInvocation(tokens)?.trim() ?? "";
  return script.length > 0 ? script : null;
}

/**
 * The `-c` script this parser unwraps and checks, or null. Fail-closed: only
 * the forms it has always accepted - `bash`, `sh` or `zsh`, then short flag
 * groups of letters (none taking an argument), the last of them holding `c`,
 * then a non-empty script as the LAST token. Built on
 * {@link shellScriptIndexOfInvocation}, so it never disagrees with the judge's
 * redaction about which element the script is; it only accepts fewer.
 */
export function shellScriptFromInvocation(
  tokens: readonly string[],
): string | null {
  const scriptIndex = shellScriptIndexOfInvocation(tokens);
  if (scriptIndex === null || scriptIndex !== tokens.length - 1) return null;
  if (!SHELL_EXECUTABLES.has(basename(tokens[0] ?? "").toLowerCase())) {
    return null;
  }
  const flags = tokens.slice(1, scriptIndex);
  const lastFlag = flags.length - 1;
  const plain = flags.every(
    (flag, index) =>
      PLAIN_SHELL_FLAG_GROUP.test(flag) &&
      flag.includes("c") === (index === lastFlag),
  );
  const script = tokens[scriptIndex];
  return plain && script !== undefined && script.length > 0 ? script : null;
}

/**
 * Where a shell invocation's `-c` script sits in its argv, or null when the
 * tokens are not one. Classification only, read as the shell reads it: a
 * shell name (any path prefix), long options (`--norc`) before the first
 * short group, short groups led by `-` or `+` where `o` and `O` each take the
 * next token (`-o errexit`), a `--` or a lone `-` ending the options, and
 * once a group has held `c` the first operand is the script. Every token after
 * the script is a positional (`$0`, `$1`, ...). `bash script.sh`, a `-c` with no
 * operand after it, and a long option after a short group (which the shell
 * refuses) are not invocations.
 *
 * Exported so the judge's redaction reads exactly that element as shell text;
 * the auto-approval parser's {@link shellScriptFromInvocation} narrows it.
 */
export function shellScriptIndexOfInvocation(
  tokens: readonly string[],
): number | null {
  const commandName = basename(tokens[0] ?? "").toLowerCase();
  if (!SHELL_INVOCATION_EXECUTABLES.has(commandName)) return null;
  let script = false;
  let shortSeen = false;
  for (let index = 1; index < tokens.length; index += 1) {
    const token = tokens[index] ?? "";
    if (token === "--" || token === "-") {
      return script && index + 1 < tokens.length ? index + 1 : null;
    }
    if (token.startsWith("--")) {
      if (shortSeen) return null;
      if (SHELL_LONG_OPTIONS_WITH_ARGUMENT.has(token)) index += 1;
      continue;
    }
    if (token.length > 1 && (token.startsWith("-") || token.startsWith("+"))) {
      shortSeen = true;
      for (const flag of token.slice(1)) {
        if (flag === "c" && token.startsWith("-")) script = true;
        if (flag === "o" || flag === "O") index += 1;
      }
      continue;
    }
    return script ? index : null;
  }
  return null;
}
