import { bareToolName } from "@traycer/protocol/host/agent/gui/activity-step-label";
import { typedCommand } from "@traycer/protocol/host/agent/gui/shell-invocation";
import type { OpenContentBlock } from "@traycer/protocol/persistence/epic/open-harness-records";

/**
 * # Calls that opened a pull request
 *
 * The bots view places a pull request's card where the call that opened it
 * sits in the turn (`courier-thread-provider.tsx`), and the focused view is
 * sent a stand-in for that call naming only the repository. Both decide which
 * calls those are, and which repository they name, here, by one rule.
 *
 * It decides from the call's structure, fail-closed, never from a substring
 * of its text, so no text the bots view does not show becomes a repository:
 *
 * - a command line, after unwrapping a `<shell> -lc '<script>'` the way calls
 *   are shown (`typedCommand`), is read as simple commands joined by
 *   unquoted `&&` or `;` (`simpleCommands`); anything else (a pipe, a
 *   redirection, a here-document, a substitution, a subshell) is no call.
 *   The first command that runs `gh pr create` (after any `NAME=value`
 *   assignments, `gh` by any path) is the call, and a shell comment ends it;
 * - a tool opens one when its name, without its server prefix
 *   (`bareToolName`), is `create_pull_request` or `pull_request_create`;
 * - the repository is the call's `--repo` / `-R` value, read with every
 *   option's value consumed with its flag (so no other option's value is
 *   read as one), or the tool's `owner` / `repo` fields, in a complete GitHub
 *   form. An argument whose meaning is uncertain, or anything else, is no
 *   repository: the call keeps its card's place and names nothing.
 *
 * A tool's summary is not read: it is prose, not a command.
 */

const PULL_REQUEST_CREATE_TOOLS = new Set([
  "create_pull_request",
  "pull_request_create",
]);

/** A GitHub owner (user or organization) name. */
const OWNER = /^[A-Za-z0-9](?:[A-Za-z0-9-]{0,38})$/;
/** A GitHub repository name. */
const REPO = /^[A-Za-z0-9._-]{1,100}$/;
/** A shell variable assignment before a command's name. */
const ASSIGNMENT = /^[A-Za-z_][A-Za-z0-9_]*=/;

/** A call that opened a pull request, and its repository as `owner/repo` in lower case. */
export interface PullRequestCall {
  readonly repository: string | null;
}

type ToolInputDetail = Extract<
  OpenContentBlock,
  { readonly type: "tool_call" }
>["inputDetail"];

/**
 * A block that opened a pull request, or `null`: a `command` block, or a tool
 * call (see {@link pullRequestCallOfTool}).
 */
export function pullRequestCallOf(
  block: OpenContentBlock,
): PullRequestCall | null {
  if (block.type === "command") return pullRequestCallOfCommand(block.command);
  if (block.type !== "tool_call") return null;
  return pullRequestCallOfTool(block.toolName, block.inputDetail ?? null);
}

/**
 * A tool call that opened a pull request, or `null`: a create tool, or a
 * call whose command line runs `gh pr create`.
 */
export function pullRequestCallOfTool(
  toolName: string,
  inputDetail: ToolInputDetail,
): PullRequestCall | null {
  if (PULL_REQUEST_CREATE_TOOLS.has(bareToolName(toolName).toLowerCase())) {
    return {
      repository:
        inputDetail?.kind === "fields"
          ? fieldsRepository(inputDetail.entries)
          : null,
    };
  }
  return inputDetail?.kind === "command"
    ? pullRequestCallOfCommand(inputDetail.command)
    : null;
}

/** A command line that runs `gh pr create`, or `null`. */
export function pullRequestCallOfCommand(
  command: string,
): PullRequestCall | null {
  const script = typedCommand("command", { command }) ?? command;
  const commands = simpleCommands(script);
  if (commands === null) return null;
  for (const words of commands) {
    const start = words.findIndex((word) => !ASSIGNMENT.test(word));
    if (start === -1) continue;
    const [executable, subcommand, action] = words.slice(start);
    if (
      executable !== undefined &&
      executable.slice(executable.lastIndexOf("/") + 1) === "gh" &&
      subcommand === "pr" &&
      action === "create"
    ) {
      return { repository: createRepository(words.slice(start + 3)) };
    }
  }
  return null;
}

/** What a backslash escapes inside double quotes. */
const DOUBLE_QUOTE_ESCAPABLE = new Set(["$", "`", '"', "\\", "\n"]);

/** Unquoted characters that start syntax {@link simpleCommands} does not read. */
const UNREAD_SYNTAX = new Set(["|", "<", ">", "(", ")", "{", "}", "\r"]);

/**
 * The simple commands of a script joined by unquoted `&&` or `;`, each as
 * its words with quotes and line continuations removed (an empty quoted word
 * kept), a comment ending the script; `null` for any other syntax, which this does not read:
 * a pipe, `||`, a lone `&`, a redirection or here-document, a substitution
 * or expansion, a subshell, a line break before more text, an unclosed
 * quote or a trailing backslash.
 */
function simpleCommands(script: string): string[][] | null {
  const commands: string[][] = [[]];
  let word = "";
  let inWord = false;
  let quote: "'" | '"' | null = null;
  const endWord = (): void => {
    if (inWord) commands[commands.length - 1].push(word);
    word = "";
    inWord = false;
  };
  const restIsBlank = (from: number): boolean =>
    script.slice(from).trim() === "";
  for (let index = 0; index < script.length; index += 1) {
    const char = script[index];
    if (quote === "'") {
      if (char === "'") quote = null;
      else word += char;
      continue;
    }
    if (char === "$" || char === "`") return null;
    if (quote === '"') {
      if (char === '"') quote = null;
      else if (char === "\\") {
        if (index + 1 >= script.length) return null;
        const next = script[index + 1];
        // In double quotes a backslash escapes only these; before anything
        // else it is a literal backslash. A line continuation is removed.
        if (DOUBLE_QUOTE_ESCAPABLE.has(next)) {
          index += 1;
          if (next !== "\n") word += next;
        } else word += char;
      } else word += char;
      continue;
    }
    if (char === "'" || char === '"') {
      quote = char;
      inWord = true;
      continue;
    }
    if (char === "\\") {
      if (index + 1 >= script.length) return null;
      index += 1;
      // A line continuation is removed: it neither starts nor ends a word.
      if (script[index] === "\n") continue;
      word += script[index];
      inWord = true;
      continue;
    }
    if (char === "#" && !inWord) {
      const lineEnd = script.indexOf("\n", index);
      if (lineEnd !== -1 && !restIsBlank(lineEnd)) return null;
      break;
    }
    if (char === ";") {
      endWord();
      commands.push([]);
      continue;
    }
    if (char === "&") {
      if (script[index + 1] !== "&") return null;
      index += 1;
      endWord();
      commands.push([]);
      continue;
    }
    if (char === "\n") {
      if (!restIsBlank(index)) return null;
      break;
    }
    if (UNREAD_SYNTAX.has(char)) return null;
    if (/\s/.test(char)) {
      endWord();
      continue;
    }
    word += char;
    inWord = true;
  }
  if (quote !== null) return null;
  endWord();
  return commands.filter((words) => words.length > 0);
}

/**
 * `gh pr create`'s options that take a value, long name to short (`""` for
 * none); every other option it has is a switch, listed after.
 */
const VALUE_OPTIONS = new Map<string, string>([
  ["--assignee", "a"],
  ["--base", "B"],
  ["--body", "b"],
  ["--body-file", "F"],
  ["--head", "H"],
  ["--label", "l"],
  ["--milestone", "m"],
  ["--project", "p"],
  ["--recover", ""],
  ["--reviewer", "r"],
  ["--repo", "R"],
  ["--template", "T"],
  ["--title", "t"],
]);
const SWITCH_OPTIONS = new Map<string, string>([
  ["--draft", "d"],
  ["--dry-run", ""],
  ["--editor", "e"],
  ["--fill", "f"],
  ["--fill-first", ""],
  ["--fill-verbose", ""],
  ["--no-maintainer-edit", ""],
  ["--web", "w"],
]);
const VALUE_SHORT = new Set(
  [...VALUE_OPTIONS.values()].filter((short) => short !== ""),
);
const SWITCH_SHORT = new Set(
  [...SWITCH_OPTIONS.values()].filter((short) => short !== ""),
);

/**
 * The repository `gh pr create`'s arguments name: the last `--repo` / `-R`
 * value, read with every option's value consumed with its flag, validated.
 * `null` when none names one, or when an argument's meaning is uncertain (an
 * option it does not know, a positional word, `--`, a missing value).
 */
function createRepository(args: readonly string[]): string | null {
  let repository: string | null = null;
  for (let index = 0; index < args.length; index += 1) {
    const arg = args[index];
    let repo: boolean;
    let value: string | null = null;
    if (arg.startsWith("--") && arg.length > 2) {
      const equals = arg.indexOf("=");
      const name = equals === -1 ? arg : arg.slice(0, equals);
      if (equals !== -1) value = arg.slice(equals + 1);
      if (SWITCH_OPTIONS.has(name) && value === null) continue;
      if (!VALUE_OPTIONS.has(name)) return null;
      repo = name === "--repo";
    } else if (arg.startsWith("-") && arg.length > 1 && arg !== "--") {
      // A short group: switches, then at most one option that takes the rest
      // as its value (`-R=x`, `-Rx`) or the next argument.
      let at = 1;
      while (at < arg.length && SWITCH_SHORT.has(arg[at])) at += 1;
      if (at === arg.length) continue;
      const short = arg[at];
      if (!VALUE_SHORT.has(short)) return null;
      repo = short === "R";
      const rest = arg.slice(at + 1);
      if (rest !== "") value = rest.startsWith("=") ? rest.slice(1) : rest;
    } else {
      return null;
    }
    if (value === null) {
      const next = args[index + 1];
      if (next === undefined) return null;
      value = next;
      index += 1;
    }
    if (repo) repository = repositoryOf(value);
  }
  return repository;
}

/** A create tool's `owner` and `repo` (or `repository`) fields, validated. */
function fieldsRepository(
  entries: readonly { readonly key: string; readonly value: string }[],
): string | null {
  const field = (key: string): string | null =>
    entries.find((entry) => entry.key.toLowerCase() === key)?.value ?? null;
  const owner = field("owner");
  const repo = field("repo") ?? field("repository");
  if (repo === null) return null;
  return repositoryOf(owner === null ? repo : `${owner}/${repo}`);
}

/**
 * `owner/repo` in lower case from `OWNER/REPO`, `github.com/OWNER/REPO` or a
 * `https://github.com/OWNER/REPO` URL (an optional `.git`), or `null` for
 * anything else.
 */
function repositoryOf(value: string): string | null {
  let rest = value;
  const url = /^https?:\/\/(?:www\.)?github\.com\//i.exec(rest);
  if (url !== null) rest = rest.slice(url[0].length);
  else if (/^github\.com\//i.test(rest)) {
    rest = rest.slice("github.com/".length);
  }
  rest = rest.replace(/\/$/, "").replace(/\.git$/, "");
  const parts = rest.split("/");
  if (parts.length !== 2) return null;
  const [owner, repo] = parts;
  if (!OWNER.test(owner) || !REPO.test(repo)) return null;
  return `${owner}/${repo}`.toLowerCase();
}
