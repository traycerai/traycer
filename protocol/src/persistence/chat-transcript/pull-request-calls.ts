import type { OpenContentBlock } from "@traycer/protocol/persistence/epic/open-harness-records";

/**
 * # Calls that opened a pull request
 *
 * The bots view draws a pull request's card where the call that opened it
 * sits in the turn (`courier-thread-provider.tsx`). The call itself is the
 * agent's private work, so the focused view is sent a stand-in in its place
 * that names only the repository, and this decides which calls those are and
 * which repository they name.
 *
 * It decides from the call's structure, never from a substring of its text:
 * `gh pr create` must be the command words of one invocation in the command
 * line, and the repository must be that invocation's `--repo` / `-R` value or
 * a create tool's `owner` / `repo` fields, in a complete GitHub form. A value
 * that is not one is no repository: the card still has its place, and the
 * stand-in carries nothing else. Prose that merely mentions the command is
 * not a call.
 */

const PULL_REQUEST_CREATE_TOOLS =
  /^(?:.*__)?(?:create_pull_request|pull_request_create)$/i;

/** A GitHub owner (user or organization) name. */
const OWNER = /^[A-Za-z0-9](?:[A-Za-z0-9-]{0,38})$/;
/** A GitHub repository name. */
const REPO = /^[A-Za-z0-9._-]{1,100}$/;

/** A pull request call and its repository as `owner/repo` in lower case, or `null`. */
export interface PullRequestCall {
  readonly repository: string | null;
}

/**
 * A call that opened a pull request, or `null` for any other block: a
 * `command` block, or a tool call's command line, that runs `gh pr create`;
 * or a pull request create tool.
 */
export function pullRequestCallOf(
  block: OpenContentBlock,
): PullRequestCall | null {
  if (block.type === "command") return commandCall(block.command);
  if (block.type !== "tool_call") return null;
  if (PULL_REQUEST_CREATE_TOOLS.test(block.toolName)) {
    const detail = block.inputDetail ?? null;
    return {
      repository:
        detail?.kind === "fields" ? fieldsRepository(detail.entries) : null,
    };
  }
  const detail = block.inputDetail ?? null;
  return detail?.kind === "command" ? commandCall(detail.command) : null;
}

/**
 * `gh pr create` as one invocation of `command`, with the repository its
 * `--repo` / `-R` names; `null` when no invocation is one.
 */
function commandCall(command: string): PullRequestCall | null {
  const words = shellWords(command);
  if (words === null) return null;
  for (const invocation of invocations(words)) {
    if (
      invocation[0] !== "gh" ||
      invocation[1] !== "pr" ||
      invocation[2] !== "create"
    ) {
      continue;
    }
    return { repository: flagRepository(invocation.slice(3)) };
  }
  return null;
}

/** The value of `--repo` / `-R` among an invocation's arguments, validated. */
function flagRepository(args: readonly string[]): string | null {
  for (let index = 0; index < args.length; index += 1) {
    const arg = args[index];
    if (arg === "--repo" || arg === "-R") {
      const value = args[index + 1];
      return value === undefined ? null : repositoryOf(value);
    }
    if (arg.startsWith("--repo=")) return repositoryOf(arg.slice(7));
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
export function repositoryOf(value: string): string | null {
  let rest = value;
  const url = /^https?:\/\/(?:www\.)?github\.com\//i.exec(rest);
  if (url !== null) rest = rest.slice(url[0].length);
  else if (/^github\.com\//i.test(rest))
    rest = rest.slice("github.com/".length);
  rest = rest.replace(/\/$/, "").replace(/\.git$/, "");
  const parts = rest.split("/");
  if (parts.length !== 2) return null;
  const [owner, repo] = parts;
  if (!OWNER.test(owner) || !REPO.test(repo)) return null;
  return `${owner}/${repo}`.toLowerCase();
}

/**
 * A command line's words, shell-quoted strings joined, or `null` when the
 * line's quoting is unbalanced (nothing in it is read as a call).
 * Separators (`;`, `&&`, `||`, `|`, newline) are their own words.
 */
function shellWords(command: string): string[] | null {
  const words: string[] = [];
  let word = "";
  let inWord = false;
  let quote: "'" | '"' | null = null;
  const flush = (): void => {
    if (inWord) words.push(word);
    word = "";
    inWord = false;
  };
  for (let index = 0; index < command.length; index += 1) {
    const char = command[index];
    if (quote !== null) {
      if (char === quote) quote = null;
      else if (char === "\\" && quote === '"' && index + 1 < command.length) {
        index += 1;
        word += command[index];
      } else word += char;
      continue;
    }
    if (char === "'" || char === '"') {
      quote = char;
      inWord = true;
      continue;
    }
    if (char === "\\" && index + 1 < command.length) {
      index += 1;
      word += command[index];
      inWord = true;
      continue;
    }
    if (char === ";" || char === "|" || char === "&" || char === "\n") {
      flush();
      const next = command[index + 1];
      if ((char === "|" || char === "&") && next === char) index += 1;
      words.push(";");
      continue;
    }
    if (/\s/.test(char)) {
      flush();
      continue;
    }
    word += char;
    inWord = true;
  }
  if (quote !== null) return null;
  flush();
  return words;
}

/** The invocations of a command line: its words between separators. */
function invocations(words: readonly string[]): readonly (readonly string[])[] {
  const out: string[][] = [[]];
  for (const word of words) {
    if (word === ";") out.push([]);
    else out[out.length - 1].push(word);
  }
  return out.filter((invocation) => invocation.length > 0);
}
