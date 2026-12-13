import { bareToolName } from "@traycer/protocol/host/agent/gui/activity-step-label";
import {
  tokenizeShellCommand,
  typedCommand,
} from "@traycer/protocol/host/agent/gui/shell-invocation";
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
 * - a command line is read only when it is one plain invocation (the shell
 *   tokenizer refuses separators, redirections, here-documents and
 *   substitutions), after unwrapping a `<shell> -lc '<script>'` the way calls
 *   are shown (`typedCommand`); it opens a pull request when it runs
 *   `gh pr create` (after any `NAME=value` assignments, `gh` by any path),
 *   and a shell comment ends its arguments;
 * - a tool opens one when its name, without its server prefix
 *   (`bareToolName`), is `create_pull_request` or `pull_request_create`;
 * - the repository is the invocation's `--repo` / `-R` value, or the tool's
 *   `owner` / `repo` fields, in a complete GitHub form. Anything else is no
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
  const words = tokenizeShellCommand(script);
  if (words === null) return null;
  const start = words.findIndex((word) => !ASSIGNMENT.test(word));
  if (start === -1) return null;
  const [executable, subcommand, action] = words.slice(start);
  if (
    executable === undefined ||
    executable.slice(executable.lastIndexOf("/") + 1) !== "gh" ||
    subcommand !== "pr" ||
    action !== "create"
  ) {
    return null;
  }
  const args = words.slice(start + 3);
  const comment = args.findIndex((word) => word.startsWith("#"));
  return {
    repository: flagRepository(comment === -1 ? args : args.slice(0, comment)),
  };
}

/** The value of `--repo` / `-R` among an invocation's arguments, validated. */
function flagRepository(args: readonly string[]): string | null {
  for (let index = 0; index < args.length; index += 1) {
    const arg = args[index];
    if (arg === "--repo" || arg === "-R") {
      const value = args[index + 1];
      return value === undefined ? null : repositoryOf(value);
    }
    if (arg.startsWith("--repo=")) {
      return repositoryOf(arg.slice("--repo=".length));
    }
    if (arg.startsWith("-R=")) return repositoryOf(arg.slice("-R=".length));
  }
  return null;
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
