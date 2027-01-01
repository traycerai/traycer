import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { Command } from "commander";
import type { AgentWorktreeCreatePolicy } from "@traycer/protocol/config/schema";
import { buildProgram } from "../../index";
import { extractRunnerFlags } from "../../runner/commander-flags";

// The user's Agent worktrees setting (`worktrees.agentCreate`), as the program
// builder reads it for an agent session. A mock rather than a real config file
// so no test here depends on, or reads, the real `~/.traycer/cli/config.json`;
// `read` is a `vi.fn` so a test can also prove it was never consulted for a
// person.
const worktreePolicy = vi.hoisted(() => {
  const state: { current: AgentWorktreeCreatePolicy } = { current: "allow" };
  return {
    state,
    read: vi.fn((): AgentWorktreeCreatePolicy => state.current),
  };
});

vi.mock("../../agent-worktree-create", async (importOriginal) => {
  const actual =
    await importOriginal<typeof import("../../agent-worktree-create")>();
  return {
    ...actual,
    readAgentWorktreeCreatePolicy: worktreePolicy.read,
  };
});

// This suite runs inside a live Traycer agent session, which already has
// `TRAYCER_AGENT_ID` set: every test below pins it to "" (a person) unless it
// stubs an agent id itself, so the public-surface inventory does not depend on
// the session - or the user's real Agent worktrees setting - running it.
beforeEach(() => {
  vi.stubEnv("TRAYCER_AGENT_ID", "");
  worktreePolicy.state.current = "allow";
  worktreePolicy.read.mockClear();
});

afterEach(() => {
  vi.unstubAllEnvs();
});

// Check public help against an independent inventory. A walk of the live
// command tree cannot detect a command or flag removed from registration.

interface TreeEntry {
  readonly path: readonly string[];
  readonly cmd: Command;
}

function walk(cmd: Command, path: readonly string[], acc: TreeEntry[]): void {
  acc.push({ path, cmd });
  for (const child of cmd.commands) {
    walk(child, [...path, child.name()], acc);
  }
}

function allCommands(root: Command): TreeEntry[] {
  const acc: TreeEntry[] = [];
  walk(root, [], acc);
  return acc;
}

function pathLabel(path: readonly string[]): string {
  return path.length === 0 ? "traycer" : `traycer ${path.join(" ")}`;
}

function splitPath(path: string): readonly string[] {
  return path === "" ? [] : path.split(" ");
}

function findByPath(root: Command, path: readonly string[]): Command {
  let cursor = root;
  for (const segment of path) {
    const next = cursor.commands.find((child) => child.name() === segment);
    if (next === undefined) {
      throw new Error(`command not found: ${pathLabel(path)}`);
    }
    cursor = next;
  }
  return cursor;
}

// Public Help API - `createHelp().visibleCommands(cmd)` is what commander's
// own help renderer calls to decide what to list, so it's the supported way
// to ask "is this subcommand hidden" rather than reading `Command`'s private
// `_hidden` field. `Option#hidden` (used below) is a public field already -
// no equivalent workaround needed for options.
function hiddenChildren(cmd: Command): Command[] {
  const visible = cmd.createHelp().visibleCommands(cmd);
  return cmd.commands.filter((child) => !visible.includes(child));
}

function visibleChildren(cmd: Command): Command[] {
  const visible = cmd.createHelp().visibleCommands(cmd);
  return cmd.commands.filter((child) => visible.includes(child));
}

function isHiddenCommand(root: Command, path: readonly string[]): boolean {
  if (path.length === 0) return false;
  const parent = findByPath(root, path.slice(0, -1));
  return hiddenChildren(parent).includes(findByPath(root, path));
}

function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

// Boundary-safe "is this command name listed" check. A bare `.includes()`
// would let `free-port` (hidden) false-match inside `free-port-and-restart`
// (visible).
function helpListsCommandName(help: string, name: string): boolean {
  return new RegExp(`(^|\\s)${escapeRegExp(name)}(\\s|\\[|$)`, "m").test(help);
}

// Real-render helper: `helpInformation()` renders only commander's built-in
// sections and omits `addHelpText` blocks entirely (e.g. `host update`'s
// public `--version <version>` spelling, which exists ONLY as addHelpText
// because the registered option would collide with root `--version`). Used
// for the root, every named parent, `host update`, and the full-render
// vocabulary sweep below; `helpInformation()` is used where no addHelpText
// content is in play.
function renderHelp(cmd: Command): string {
  const write = vi
    .spyOn(process.stdout, "write")
    .mockImplementation(() => true);
  try {
    cmd.outputHelp();
    return write.mock.calls.map(([chunk]) => String(chunk)).join("");
  } finally {
    write.mockRestore();
  }
}

function freshProgram(): Command {
  return buildProgram();
}

function expectRecordDefined(
  value: Record<string, unknown> | null,
  message: string,
): Record<string, unknown> {
  if (value === null) throw new Error(message);
  return value;
}

// Commander indents rows by two spaces and wraps descriptions more deeply.
// Match the leading term up to the column gap so a mention of `--branch`
// in another flag's description cannot stand in for its own row.
function parseSectionRows(
  help: string,
  heading: string,
  stopHeadings: readonly string[],
): string[] {
  const startIndex = help.indexOf(`${heading}:`);
  if (startIndex === -1) return [];
  let section = help.slice(startIndex + heading.length + 1);
  for (const stop of stopHeadings) {
    const stopIndex = section.indexOf(`\n${stop}:`);
    if (stopIndex !== -1) section = section.slice(0, stopIndex);
  }
  const rows: string[] = [];
  for (const line of section.split("\n")) {
    const match = /^ {2}(\S.*?)(?: {2,}|$)/.exec(line);
    if (match !== null) rows.push(match[1]);
  }
  return rows;
}

// Compare the full `option.flags` term so removing `-a` from `-a, --all`
// fails even if the long flag survives. Commander adds `-h, --help` itself.
function parseOptionRowFlagTerms(help: string): string[] {
  return parseSectionRows(help, "Options", ["Commands"]).filter(
    (term) => term !== "-h, --help",
  );
}

// `Arguments:` lists bare names without brackets or ellipses. Commander
// omits the section if no argument has a non-empty description.
function parseArgumentRowNames(help: string): string[] {
  return parseSectionRows(help, "Arguments", ["Options", "Commands"]);
}

interface ExpectedArgument {
  readonly name: string;
  readonly required: boolean;
  readonly variadic: boolean;
}

// Bare argument names hide arity. Check Commander's public fields so
// `comments list` keeps accepting both zero paths and multiple paths.
function actualArgumentSignature(cmd: Command): readonly ExpectedArgument[] {
  return cmd.registeredArguments.map((argument) => ({
    name: argument.name(),
    required: argument.required,
    variadic: argument.variadic,
  }));
}

const NAMED_PARENT_PATHS: ReadonlyArray<readonly string[]> = [
  ["host"],
  ["host", "service"],
  ["cli"],
  ["config"],
  ["config", "shell"],
  ["config", "env"],
  ["comments"],
  ["terminal"],
  ["profile"],
  ["workspace"],
  ["worktree"],
  ["sandbox"],
  ["task"],
  ["agent"],
];

interface ExpectedOption {
  readonly flags: string;
  readonly mandatory: boolean;
}

interface ExpectedSurfaceEntry {
  readonly path: string;
  readonly options: readonly ExpectedOption[];
  readonly args: readonly ExpectedArgument[];
}

// Update this literal by hand for intentional public changes, including
// parents, aliases, mandatory flags and argument arity. The root is `""`.
// Keep it independent of `buildProgram()` so deletions remain detectable.
const EXPECTED_PUBLIC_SURFACE: readonly ExpectedSurfaceEntry[] = [
  {
    path: "",
    options: [
      { flags: "--json", mandatory: false },
      { flags: "--no-progress", mandatory: false },
      { flags: "--quiet", mandatory: false },
      { flags: "-V, --version", mandatory: false },
    ],
    args: [],
  },
  {
    path: "login",
    options: [
      { flags: "--json", mandatory: false },
      { flags: "--no-progress", mandatory: false },
      { flags: "--quiet", mandatory: false },
    ],
    args: [],
  },
  {
    path: "logout",
    options: [
      { flags: "--json", mandatory: false },
      { flags: "--no-progress", mandatory: false },
      { flags: "--quiet", mandatory: false },
    ],
    args: [],
  },
  {
    path: "whoami",
    options: [
      { flags: "--json", mandatory: false },
      // By default, `whoami` validates and may rewrite
      // the stored credentials, so `--local` is the read that touches nothing.
      { flags: "--local", mandatory: false },
      { flags: "--no-progress", mandatory: false },
      { flags: "--quiet", mandatory: false },
    ],
    args: [],
  },
  {
    path: "link-phone",
    options: [
      { flags: "--json", mandatory: false },
      { flags: "--no-progress", mandatory: false },
      { flags: "--no-qr", mandatory: false },
      { flags: "--quiet", mandatory: false },
    ],
    args: [],
  },
  { path: "host", options: [], args: [] },
  {
    path: "host claim",
    options: [
      { flags: "--json", mandatory: false },
      { flags: "--no-progress", mandatory: false },
      { flags: "--quiet", mandatory: false },
      { flags: "--to <destination>", mandatory: false },
      { flags: "--yes", mandatory: false },
    ],
    args: [],
  },
  {
    path: "host start",
    options: [
      { flags: "--cwd <path>", mandatory: false },
      { flags: "--json", mandatory: false },
      { flags: "--no-progress", mandatory: false },
      { flags: "--quiet", mandatory: false },
    ],
    args: [],
  },
  {
    path: "host capabilities",
    options: [
      { flags: "--has <capability>", mandatory: false },
      { flags: "--json", mandatory: false },
    ],
    args: [],
  },
  {
    path: "host pin",
    options: [],
    args: [],
  },
  {
    path: "host status",
    options: [
      { flags: "--json", mandatory: false },
      { flags: "--no-progress", mandatory: false },
      { flags: "--quiet", mandatory: false },
    ],
    args: [],
  },
  {
    path: "host doctor",
    options: [
      { flags: "--json", mandatory: false },
      { flags: "--no-progress", mandatory: false },
      { flags: "--quiet", mandatory: false },
    ],
    args: [],
  },
  { path: "host lifecycle", options: [], args: [] },
  {
    path: "host lifecycle get",
    options: [
      { flags: "--json", mandatory: false },
      { flags: "--no-progress", mandatory: false },
      { flags: "--quiet", mandatory: false },
    ],
    args: [],
  },
  {
    path: "host lifecycle set",
    options: [
      { flags: "--json", mandatory: false },
      { flags: "--no-progress", mandatory: false },
      { flags: "--quiet", mandatory: false },
    ],
    args: [{ name: "mode", required: true, variadic: false }],
  },
  {
    path: "host restart",
    options: [
      { flags: "--force", mandatory: false },
      { flags: "--json", mandatory: false },
      { flags: "--no-progress", mandatory: false },
      { flags: "--quiet", mandatory: false },
    ],
    args: [],
  },
  {
    path: "host stop",
    options: [
      { flags: "--force", mandatory: false },
      { flags: "--json", mandatory: false },
      { flags: "--no-progress", mandatory: false },
      { flags: "--quiet", mandatory: false },
    ],
    args: [],
  },
  { path: "host service", options: [], args: [] },
  {
    path: "host service install",
    options: [
      { flags: "--allow-self-invocation", mandatory: false },
      { flags: "--json", mandatory: false },
      { flags: "--no-linger", mandatory: false },
      { flags: "--no-progress", mandatory: false },
      { flags: "--quiet", mandatory: false },
      { flags: "--run-as-administrator", mandatory: false },
      { flags: "--start-at-boot", mandatory: false },
      { flags: "--takeover", mandatory: false },
    ],
    args: [],
  },
  {
    path: "host service start",
    options: [
      { flags: "--json", mandatory: false },
      { flags: "--no-progress", mandatory: false },
      { flags: "--quiet", mandatory: false },
    ],
    args: [],
  },
  {
    path: "host service status",
    options: [
      { flags: "--json", mandatory: false },
      { flags: "--no-progress", mandatory: false },
      { flags: "--quiet", mandatory: false },
    ],
    args: [],
  },
  // Public on purpose: the doctor, `host lifecycle set` and the service
  // platforms all name it as the repair a person runs
  // (SERVICE_REFRESH_COMMAND).
  {
    path: "host service refresh",
    options: [
      { flags: "--json", mandatory: false },
      { flags: "--no-progress", mandatory: false },
      { flags: "--quiet", mandatory: false },
    ],
    args: [],
  },
  {
    path: "host service uninstall",
    options: [
      { flags: "--json", mandatory: false },
      { flags: "--no-progress", mandatory: false },
      { flags: "--quiet", mandatory: false },
    ],
    args: [],
  },
  {
    path: "host install",
    options: [
      { flags: "--accept-store-format-loss", mandatory: false },
      { flags: "--allow-self-invocation", mandatory: false },
      { flags: "--bundled <path>", mandatory: false },
      { flags: "--force", mandatory: false },
      { flags: "--from <path>", mandatory: false },
      { flags: "--json", mandatory: false },
      { flags: "--no-linger", mandatory: false },
      { flags: "--no-progress", mandatory: false },
      { flags: "--no-service-register", mandatory: false },
      { flags: "--quiet", mandatory: false },
      { flags: "--release <version>", mandatory: false },
      { flags: "--team <slug>", mandatory: false },
    ],
    args: [],
  },
  {
    path: "host ensure",
    options: [
      { flags: "--accept-store-format-loss", mandatory: false },
      { flags: "--allow-self-invocation", mandatory: false },
      { flags: "--bundled <path>", mandatory: false },
      { flags: "--force", mandatory: false },
      { flags: "--from <path>", mandatory: false },
      { flags: "--json", mandatory: false },
      // Desktop requests liveness in the background. Keep an installed,
      // non-yanked host instead of reinstalling this build's pin.
      { flags: "--keep-installed", mandatory: false },
      { flags: "--no-linger", mandatory: false },
      { flags: "--no-progress", mandatory: false },
      { flags: "--no-service-register", mandatory: false },
      { flags: "--quiet", mandatory: false },
      { flags: "--release <version>", mandatory: false },
      { flags: "--team <slug>", mandatory: false },
    ],
    args: [],
  },
  {
    path: "host remove-previous",
    options: [
      { flags: "--json", mandatory: false },
      { flags: "--no-progress", mandatory: false },
      { flags: "--quiet", mandatory: false },
    ],
    args: [],
  },
  {
    path: "host use",
    options: [
      { flags: "--json", mandatory: false },
      { flags: "--no-progress", mandatory: false },
      { flags: "--quiet", mandatory: false },
    ],
    args: [{ name: "slug", required: true, variadic: false }],
  },
  {
    path: "host apply",
    options: [
      { flags: "--accept-store-format-loss", mandatory: false },
      { flags: "--force", mandatory: false },
      { flags: "--json", mandatory: false },
      { flags: "--no-progress", mandatory: false },
      { flags: "--quiet", mandatory: false },
    ],
    args: [],
  },
  {
    path: "host update",
    options: [
      { flags: "--release <version>", mandatory: false },
      { flags: "--allow-downgrade", mandatory: false },
      { flags: "--force", mandatory: false },
      { flags: "--accept-store-format-loss", mandatory: false },
      { flags: "--json", mandatory: false },
      { flags: "--no-progress", mandatory: false },
      { flags: "--quiet", mandatory: false },
    ],
    args: [],
  },
  {
    path: "host download",
    options: [
      { flags: "--json", mandatory: false },
      { flags: "--no-progress", mandatory: false },
      { flags: "--quiet", mandatory: false },
    ],
    args: [{ name: "version", required: false, variadic: false }],
  },
  {
    path: "host uninstall",
    options: [
      { flags: "--all", mandatory: false },
      { flags: "--force", mandatory: false },
      { flags: "--json", mandatory: false },
      { flags: "--no-progress", mandatory: false },
      { flags: "--quiet", mandatory: false },
    ],
    args: [],
  },
  {
    path: "host available",
    options: [
      { flags: "--include-pre-releases", mandatory: false },
      { flags: "--json", mandatory: false },
      { flags: "--no-include-pre-releases", mandatory: false },
      { flags: "--no-progress", mandatory: false },
      { flags: "--quiet", mandatory: false },
    ],
    args: [],
  },
  {
    path: "host logs",
    options: [
      { flags: "--follow", mandatory: false },
      { flags: "--json", mandatory: false },
      { flags: "--no-progress", mandatory: false },
      { flags: "--quiet", mandatory: false },
      { flags: "--tail <lines>", mandatory: false },
    ],
    args: [],
  },
  {
    path: "host free-port-and-restart",
    options: [
      { flags: "--json", mandatory: false },
      { flags: "--no-progress", mandatory: false },
      { flags: "--pid <pid>", mandatory: false },
      { flags: "--port <port>", mandatory: false },
      { flags: "--quiet", mandatory: false },
    ],
    args: [],
  },
  { path: "cli", options: [], args: [] },
  {
    path: "cli upgrade",
    options: [
      // Same spelling as `host update`'s, deliberately: it is the consent
      // for a backwards move on both updaters.
      { flags: "--allow-downgrade", mandatory: false },
      { flags: "--dry-run", mandatory: false },
      { flags: "--json", mandatory: false },
      { flags: "--no-progress", mandatory: false },
      { flags: "--quiet", mandatory: false },
      { flags: "--target <version>", mandatory: false },
    ],
    args: [],
  },
  {
    path: "cli re-anchor",
    options: [
      { flags: "--binary-path <path>", mandatory: true },
      { flags: "--installed-version <version>", mandatory: true },
      { flags: "--json", mandatory: false },
      { flags: "--no-progress", mandatory: false },
      { flags: "--quiet", mandatory: false },
    ],
    args: [],
  },
  { path: "config", options: [], args: [] },
  { path: "config shell", options: [], args: [] },
  {
    path: "config shell get",
    options: [
      { flags: "--json", mandatory: false },
      { flags: "--no-progress", mandatory: false },
      { flags: "--quiet", mandatory: false },
    ],
    args: [],
  },
  {
    path: "config shell list",
    options: [
      { flags: "--json", mandatory: false },
      { flags: "--no-progress", mandatory: false },
      { flags: "--quiet", mandatory: false },
    ],
    args: [],
  },
  {
    path: "config shell set",
    options: [
      { flags: "--clear-args", mandatory: false },
      { flags: "--json", mandatory: false },
      { flags: "--no-progress", mandatory: false },
      { flags: "--path <path>", mandatory: false },
      { flags: "--quiet", mandatory: false },
    ],
    args: [{ name: "shellArgs", required: false, variadic: true }],
  },
  {
    path: "config shell add",
    options: [
      { flags: "--json", mandatory: false },
      { flags: "--no-progress", mandatory: false },
      { flags: "--path <path>", mandatory: true },
      { flags: "--quiet", mandatory: false },
    ],
    args: [],
  },
  {
    path: "config shell remove",
    options: [
      { flags: "--json", mandatory: false },
      { flags: "--no-progress", mandatory: false },
      { flags: "--path <path>", mandatory: true },
      { flags: "--quiet", mandatory: false },
    ],
    args: [],
  },
  {
    path: "config shell revert-args",
    options: [
      { flags: "--json", mandatory: false },
      { flags: "--no-progress", mandatory: false },
      { flags: "--path <path>", mandatory: true },
      { flags: "--quiet", mandatory: false },
    ],
    args: [],
  },
  {
    path: "config shell reset",
    options: [
      { flags: "--json", mandatory: false },
      { flags: "--no-progress", mandatory: false },
      { flags: "--quiet", mandatory: false },
    ],
    args: [],
  },
  { path: "config env", options: [], args: [] },
  {
    path: "config env list",
    options: [
      { flags: "--json", mandatory: false },
      { flags: "--no-progress", mandatory: false },
      { flags: "--quiet", mandatory: false },
    ],
    args: [],
  },
  {
    path: "config env get",
    options: [
      { flags: "--json", mandatory: false },
      { flags: "--key <key>", mandatory: true },
      { flags: "--no-progress", mandatory: false },
      { flags: "--quiet", mandatory: false },
    ],
    args: [],
  },
  {
    path: "config env set",
    options: [
      { flags: "--json", mandatory: false },
      { flags: "--key <key>", mandatory: true },
      { flags: "--no-progress", mandatory: false },
      { flags: "--quiet", mandatory: false },
      { flags: "--value <value>", mandatory: true },
    ],
    args: [],
  },
  {
    path: "config env unset",
    options: [
      { flags: "--json", mandatory: false },
      { flags: "--key <key>", mandatory: true },
      { flags: "--no-progress", mandatory: false },
      { flags: "--quiet", mandatory: false },
    ],
    args: [],
  },
  {
    path: "config env delete",
    options: [
      { flags: "--json", mandatory: false },
      { flags: "--key <key>", mandatory: true },
      { flags: "--no-progress", mandatory: false },
      { flags: "--quiet", mandatory: false },
    ],
    args: [],
  },
  { path: "comments", options: [], args: [] },
  {
    path: "comments list",
    options: [
      { flags: "--json", mandatory: false },
      { flags: "--no-progress", mandatory: false },
      { flags: "--quiet", mandatory: false },
      { flags: "--status <status>", mandatory: false },
    ],
    args: [{ name: "artifactPaths", required: false, variadic: true }],
  },
  {
    path: "comments set-status",
    options: [
      { flags: "--artifact <path>", mandatory: true },
      { flags: "--json", mandatory: false },
      { flags: "--no-progress", mandatory: false },
      { flags: "--quiet", mandatory: false },
      { flags: "--status <status>", mandatory: true },
    ],
    args: [{ name: "threadIds", required: true, variadic: true }],
  },
  { path: "terminal", options: [], args: [] },
  {
    path: "terminal list",
    options: [
      { flags: "--json", mandatory: false },
      { flags: "--no-progress", mandatory: false },
      { flags: "--quiet", mandatory: false },
    ],
    args: [],
  },
  {
    path: "terminal output",
    options: [
      { flags: "--json", mandatory: false },
      { flags: "--no-progress", mandatory: false },
      { flags: "--quiet", mandatory: false },
    ],
    args: [{ name: "terminal-id", required: true, variadic: false }],
  },
  { path: "profile", options: [], args: [] },
  {
    path: "profile list",
    options: [
      { flags: "--json", mandatory: false },
      { flags: "--no-progress", mandatory: false },
      { flags: "--quiet", mandatory: false },
    ],
    args: [{ name: "provider", required: false, variadic: false }],
  },
  {
    path: "profile add",
    options: [
      { flags: "--json", mandatory: false },
      { flags: "--label <name>", mandatory: false },
      { flags: "--no-progress", mandatory: false },
      { flags: "--quiet", mandatory: false },
    ],
    args: [{ name: "provider", required: true, variadic: false }],
  },
  {
    path: "profile login",
    options: [
      { flags: "--json", mandatory: false },
      { flags: "--no-progress", mandatory: false },
      { flags: "--quiet", mandatory: false },
      { flags: "--switch-account", mandatory: false },
    ],
    args: [
      { name: "provider", required: true, variadic: false },
      { name: "profile", required: true, variadic: false },
    ],
  },
  {
    path: "profile rename",
    options: [
      { flags: "--json", mandatory: false },
      { flags: "--no-progress", mandatory: false },
      { flags: "--quiet", mandatory: false },
    ],
    args: [
      { name: "provider", required: true, variadic: false },
      { name: "profile", required: true, variadic: false },
      { name: "label", required: true, variadic: false },
    ],
  },
  {
    path: "profile enable",
    options: [
      { flags: "--json", mandatory: false },
      { flags: "--no-progress", mandatory: false },
      { flags: "--quiet", mandatory: false },
    ],
    args: [
      { name: "provider", required: true, variadic: false },
      { name: "profile", required: true, variadic: false },
    ],
  },
  {
    path: "profile disable",
    options: [
      { flags: "--json", mandatory: false },
      { flags: "--no-progress", mandatory: false },
      { flags: "--quiet", mandatory: false },
    ],
    args: [
      { name: "provider", required: true, variadic: false },
      { name: "profile", required: true, variadic: false },
    ],
  },
  {
    path: "profile remove",
    options: [
      { flags: "--json", mandatory: false },
      { flags: "--no-progress", mandatory: false },
      { flags: "--quiet", mandatory: false },
      { flags: "--yes", mandatory: false },
    ],
    args: [
      { name: "provider", required: true, variadic: false },
      { name: "profile", required: true, variadic: false },
    ],
  },
  { path: "workspace", options: [], args: [] },
  {
    path: "workspace list",
    options: [
      { flags: "--json", mandatory: false },
      { flags: "--no-progress", mandatory: false },
      { flags: "--quiet", mandatory: false },
    ],
    args: [],
  },
  { path: "worktree", options: [], args: [] },
  {
    path: "worktree list",
    options: [
      { flags: "--cursor <worktreePath>", mandatory: false },
      { flags: "--include-activity", mandatory: false },
      { flags: "--json", mandatory: false },
      { flags: "--limit <n>", mandatory: false },
      { flags: "--no-progress", mandatory: false },
      { flags: "--quiet", mandatory: false },
    ],
    args: [],
  },
  {
    path: "worktree delete",
    options: [
      { flags: "--json", mandatory: false },
      { flags: "--no-progress", mandatory: false },
      { flags: "--path <path>", mandatory: true },
      { flags: "--quiet", mandatory: false },
    ],
    args: [],
  },
  {
    path: "worktree create",
    options: [
      { flags: "--branch <branch>", mandatory: false },
      { flags: "--carry-uncommitted", mandatory: false },
      { flags: "--existing <branch>", mandatory: false },
      { flags: "--json", mandatory: false },
      { flags: "--no-progress", mandatory: false },
      { flags: "--quiet", mandatory: false },
      { flags: "--source-branch <branch>", mandatory: false },
      { flags: "--workspace <path>", mandatory: true },
    ],
    args: [],
  },
  { path: "sandbox", options: [], args: [] },
  {
    path: "sandbox cancel-wake",
    options: [
      { flags: "--json", mandatory: false },
      { flags: "--no-progress", mandatory: false },
      { flags: "--quiet", mandatory: false },
    ],
    args: [
      { name: "sandbox-id", required: true, variadic: false },
      { name: "operation-id", required: true, variadic: false },
    ],
  },
  {
    path: "sandbox waits",
    options: [
      { flags: "--json", mandatory: false },
      { flags: "--no-progress", mandatory: false },
      { flags: "--quiet", mandatory: false },
    ],
    args: [],
  },
  { path: "task", options: [], args: [] },
  {
    path: "task create",
    options: [
      { flags: "--harness <id>", mandatory: true },
      { flags: "--host <name-or-id>", mandatory: false },
      { flags: "--idempotency-key <key>", mandatory: false },
      { flags: "--json", mandatory: false },
      { flags: "--message <text>", mandatory: true },
      { flags: "--model <id>", mandatory: false },
      { flags: "--no-progress", mandatory: false },
      { flags: "--permission-mode <mode>", mandatory: false },
      { flags: "--profile <ambient|id>", mandatory: false },
      { flags: "--quiet", mandatory: false },
      { flags: "--reasoning-effort <effort>", mandatory: false },
      { flags: "--repo <owner/repo>", mandatory: false },
      { flags: "--sandbox", mandatory: false },
      { flags: "--team <slug>", mandatory: false },
      { flags: "--title <title>", mandatory: false },
      { flags: "--workspace <path>", mandatory: false },
    ],
    args: [],
  },
  { path: "metrics", options: [], args: [] },
  {
    path: "metrics publish",
    options: [
      { flags: "--denominator <number>", mandatory: false },
      { flags: "--json", mandatory: false },
      { flags: "--key <key>", mandatory: false },
      { flags: "--label <key=value>", mandatory: false },
      { flags: "--metric <name>", mandatory: false },
      { flags: "--metric-version <number>", mandatory: false },
      { flags: "--no-progress", mandatory: false },
      { flags: "--occurred-at <time>", mandatory: false },
      { flags: "--quiet", mandatory: false },
      { flags: "--stdin", mandatory: false },
      { flags: "--value <number>", mandatory: false },
    ],
    args: [],
  },
  { path: "agent", options: [], args: [] },
  {
    path: "agent list",
    options: [
      { flags: "--compact", mandatory: false },
      { flags: "--include-archived", mandatory: false },
      { flags: "--json", mandatory: false },
      { flags: "--no-progress", mandatory: false },
      { flags: "--quiet", mandatory: false },
      { flags: "-a, --all", mandatory: false },
    ],
    args: [],
  },
  {
    path: "agent create",
    options: [
      { flags: "--cwd <path>", mandatory: false },
      { flags: "--fast", mandatory: false },
      { flags: "--harness <id>", mandatory: false },
      { flags: "--json", mandatory: false },
      { flags: "--model <id>", mandatory: false },
      { flags: "--name <name>", mandatory: false },
      { flags: "--no-progress", mandatory: false },
      { flags: "--permission-mode <mode>", mandatory: false },
      { flags: "--profile <ambient|id>", mandatory: false },
      { flags: "--quiet", mandatory: false },
      { flags: "--reasoning-effort <effort>", mandatory: false },
      { flags: "--service-tier <id>", mandatory: false },
      { flags: "--host <name-or-id>", mandatory: false },
      { flags: "--workspace-entry <workspace=path>", mandatory: false },
      { flags: "--workspace-path <path>", mandatory: false },
    ],
    args: [],
  },
  {
    path: "agent fork",
    options: [
      { flags: "--agent-id <id>", mandatory: true },
      { flags: "--cwd <path>", mandatory: false },
      { flags: "--fast", mandatory: false },
      { flags: "--json", mandatory: false },
      { flags: "--name <name>", mandatory: false },
      { flags: "--no-fast", mandatory: false },
      { flags: "--no-progress", mandatory: false },
      { flags: "--permission-mode <mode>", mandatory: false },
      { flags: "--profile <ambient|id>", mandatory: false },
      { flags: "--quiet", mandatory: false },
      { flags: "--service-tier <id>", mandatory: false },
      { flags: "--workspace-entry <workspace=path>", mandatory: false },
      { flags: "--workspace-path <path>", mandatory: false },
    ],
    args: [],
  },
  {
    path: "agent selection-guide",
    options: [
      { flags: "--json", mandatory: false },
      { flags: "--no-progress", mandatory: false },
      { flags: "--quiet", mandatory: false },
    ],
    args: [],
  },
  {
    path: "agent list-harnesses",
    options: [
      { flags: "--json", mandatory: false },
      { flags: "--no-progress", mandatory: false },
      { flags: "--quiet", mandatory: false },
    ],
    args: [],
  },
  {
    path: "agent list-harness-models",
    options: [
      { flags: "--host <name-or-id>", mandatory: false },
      { flags: "--json", mandatory: false },
      { flags: "--no-progress", mandatory: false },
      { flags: "--profile <ambient|id>", mandatory: false },
      { flags: "--quiet", mandatory: false },
    ],
    args: [{ name: "harness", required: true, variadic: false }],
  },
  {
    path: "agent list-profiles",
    options: [
      { flags: "--json", mandatory: false },
      { flags: "--no-progress", mandatory: false },
      { flags: "--quiet", mandatory: false },
    ],
    args: [{ name: "harness", required: true, variadic: false }],
  },
  {
    path: "agent profile-rate-limits",
    options: [
      { flags: "--json", mandatory: false },
      { flags: "--no-progress", mandatory: false },
      { flags: "--profile <ambient|id>", mandatory: true },
      { flags: "--quiet", mandatory: false },
    ],
    args: [{ name: "harness", required: true, variadic: false }],
  },
  {
    path: "agent configure",
    options: [
      { flags: "--agent-id <id>", mandatory: true },
      { flags: "--fast", mandatory: false },
      { flags: "--harness <id>", mandatory: true },
      { flags: "--json", mandatory: false },
      { flags: "--model <id>", mandatory: true },
      { flags: "--no-progress", mandatory: false },
      { flags: "--permission-mode <mode>", mandatory: false },
      { flags: "--profile <ambient|id>", mandatory: true },
      { flags: "--quiet", mandatory: false },
      { flags: "--reasoning-effort <effort>", mandatory: false },
      { flags: "--service-tier <id>", mandatory: false },
    ],
    args: [],
  },
  {
    path: "agent stop",
    options: [
      { flags: "--agent-id <id>", mandatory: true },
      { flags: "--cascade", mandatory: false },
      { flags: "--json", mandatory: false },
      { flags: "--no-progress", mandatory: false },
      { flags: "--quiet", mandatory: false },
    ],
    args: [],
  },
  {
    path: "agent archive",
    options: [
      { flags: "--agent-id <id>", mandatory: true },
      { flags: "--json", mandatory: false },
      { flags: "--no-progress", mandatory: false },
      { flags: "--quiet", mandatory: false },
      { flags: "--unarchive", mandatory: false },
    ],
    args: [],
  },
  {
    path: "agent rename",
    options: [
      { flags: "--json", mandatory: false },
      { flags: "--no-progress", mandatory: false },
      { flags: "--quiet", mandatory: false },
    ],
    args: [
      { name: "id", required: true, variadic: false },
      { name: "name", required: true, variadic: false },
    ],
  },
  {
    path: "agent send",
    options: [
      { flags: "--expect-reply", mandatory: false },
      { flags: "--json", mandatory: false },
      { flags: "--message <text>", mandatory: true },
      { flags: "--no-progress", mandatory: false },
      { flags: "--quiet", mandatory: false },
      { flags: "--response-id <id>", mandatory: false },
      { flags: "--to <agentId>", mandatory: true },
      { flags: "--workspace <path>", mandatory: false },
    ],
    args: [],
  },
  {
    path: "agent transcript",
    options: [
      { flags: "--agent-id <id>", mandatory: true },
      { flags: "--json", mandatory: false },
      { flags: "--no-progress", mandatory: false },
      { flags: "--quiet", mandatory: false },
    ],
    args: [],
  },
];

// The Agent worktrees setting hides `worktree create` (and the pointers to it)
// from an agent session's help only under `never`; a person, and an agent under
// allow/ask, still see it. `ask` stays visible because the tool that asks is
// offered, and the command's own refusal says so.
describe("Agent worktrees setting: help for `worktree create` and its pointers", () => {
  // Commander word-wraps long option descriptions, so a phrase can be split
  // by a newline in the rendered text - collapse whitespace before matching.
  function normalizedHelp(cmd: Command): string {
    return renderHelp(cmd).replace(/\s+/g, " ");
  }

  function programFor(
    agentId: string,
    policy: AgentWorktreeCreatePolicy,
  ): Command {
    vi.stubEnv("TRAYCER_AGENT_ID", agentId);
    worktreePolicy.state.current = policy;
    return freshProgram();
  }

  const OFFERED_SCENARIOS: ReadonlyArray<
    readonly [string, string, AgentWorktreeCreatePolicy]
  > = [
    ["a person under never", "", "never"],
    ["an agent session under allow", "agent-fixture", "allow"],
    ["an agent session under ask", "agent-fixture", "ask"],
  ];

  it.each(OFFERED_SCENARIOS)(
    "lists `worktree create` and points `agent create`/`agent fork --cwd` at it for %s",
    (_label, agentId, policy) => {
      const program = programFor(agentId, policy);
      const worktree = findByPath(program, ["worktree"]);

      expect(visibleChildren(worktree).map((c) => c.name())).toContain(
        "create",
      );
      expect(isHiddenCommand(program, ["worktree", "create"])).toBe(false);
      expect(helpListsCommandName(renderHelp(worktree), "create")).toBe(true);

      const create = normalizedHelp(findByPath(program, ["agent", "create"]));
      expect(create).toContain(
        "Primary working directory for the child agent. Use this with a path returned by 'traycer worktree create'.",
      );
      const fork = normalizedHelp(findByPath(program, ["agent", "fork"]));
      expect(fork).toContain(
        "Primary working directory for the forked agent. Use this with a path returned by 'traycer worktree create'. Omit --cwd/--workspace-path/--workspace-entry entirely to inherit the source agent's workspace binding.",
      );
    },
  );

  it("never consults the policy for a person", () => {
    programFor("", "never");
    expect(worktreePolicy.read).not.toHaveBeenCalled();
  });

  it("hides `worktree create` and drops the pointers to it for an agent session under never", () => {
    const program = programFor("agent-fixture", "never");
    const worktree = findByPath(program, ["worktree"]);

    // Hidden, not removed: an agent that types it anyway reaches the refusal in
    // `withRunner` rather than an unknown-command error.
    expect(isHiddenCommand(program, ["worktree", "create"])).toBe(true);
    const visibleNames = visibleChildren(worktree).map((c) => c.name());
    expect(visibleNames).not.toContain("create");
    expect(visibleNames).toContain("list");
    expect(helpListsCommandName(renderHelp(worktree), "create")).toBe(false);

    const create = normalizedHelp(findByPath(program, ["agent", "create"]));
    expect(create).not.toContain("traycer worktree create");
    expect(create).toContain("Primary working directory for the child agent.");
    expect(create).not.toContain("Use this with a path returned by");

    const fork = normalizedHelp(findByPath(program, ["agent", "fork"]));
    expect(fork).not.toContain("traycer worktree create");
    expect(fork).toContain(
      "Primary working directory for the forked agent. Omit --cwd/--workspace-path/--workspace-entry entirely to inherit the source agent's workspace binding.",
    );
  });

  it("keeps the `worktree create` flags registered under never, so a typed command still parses", () => {
    const program = programFor("agent-fixture", "never");
    const create = findByPath(program, ["worktree", "create"]);
    expect(create.options.map((option) => option.long)).toEqual(
      expect.arrayContaining([
        "--workspace",
        "--branch",
        "--existing",
        "--source-branch",
        "--carry-uncommitted",
      ]),
    );
  });
});

describe("rendered root/parent/leaf --help (CLI command audit regression suite)", () => {
  it("cross-checks the hidden-command helper against a known-hidden and a known-visible command", () => {
    const program = freshProgram();
    const host = findByPath(program, ["host"]);
    expect(hiddenChildren(host).map((c) => c.name())).toContain("purge-stage");
    expect(visibleChildren(host).map((c) => c.name())).toContain("status");
    expect(hiddenChildren(host).map((c) => c.name())).not.toContain("status");
    expect(visibleChildren(host).map((c) => c.name())).not.toContain(
      "purge-stage",
    );
  });

  // Report removals separately from additions that may need hiding.
  it("matches the fixed public-surface inventory exactly - nothing removed, nothing undocumented added", () => {
    const program = freshProgram();

    const actualPaths = new Set(
      allCommands(program)
        .filter(({ path }) => !isHiddenCommand(program, path))
        .map(({ path }) => path.join(" ")),
    );
    const expectedPaths = new Set(EXPECTED_PUBLIC_SURFACE.map((e) => e.path));

    const missingPaths = [...expectedPaths].filter((p) => !actualPaths.has(p));
    const unexpectedPaths = [...actualPaths].filter(
      (p) => !expectedPaths.has(p),
    );
    expect(
      missingPaths,
      `command path(s) removed or newly hidden from the public surface: ${missingPaths.join(", ")}`,
    ).toEqual([]);
    expect(
      unexpectedPaths,
      `undocumented new public command path(s) - add to EXPECTED_PUBLIC_SURFACE if intentional: ${unexpectedPaths.join(", ")}`,
    ).toEqual([]);

    for (const entry of EXPECTED_PUBLIC_SURFACE) {
      if (!actualPaths.has(entry.path)) continue; // already reported above
      const cmd = findByPath(program, splitPath(entry.path));
      const label = pathLabel(splitPath(entry.path));
      const help = cmd.helpInformation();

      if (entry.path === "host service install") {
        const rows = renderHelp(cmd).matchAll(
          /^ {2}(--start-at-boot|--run-as-administrator) {2,}(\S[^\n]*(?:\n {3,}\S[^\n]*)*)/gm,
        );
        expect(
          Object.fromEntries(
            [...rows].map((row) => [
              row[1],
              row[2]?.replace(/\s+/g, " ").trim(),
            ]),
          ),
        ).toEqual({
          "--start-at-boot":
            "Start the host when Windows starts, with no one logged on to Windows. Run this from an administrator terminal.",
          "--run-as-administrator":
            "Run the host with administrator rights. Needs --start-at-boot.",
        });
      }

      const renderedOptionTerms = new Set(parseOptionRowFlagTerms(help));
      const expectedFlagTerms = new Set(entry.options.map((o) => o.flags));
      const missingOptions = [...expectedFlagTerms].filter(
        (f) => !renderedOptionTerms.has(f),
      );
      const unexpectedOptions = [...renderedOptionTerms].filter(
        (f) => !expectedFlagTerms.has(f),
      );
      expect(
        missingOptions,
        `${label}: option row(s) removed or newly hidden from rendered help: ${missingOptions.join(", ")}`,
      ).toEqual([]);
      expect(
        unexpectedOptions,
        `${label}: undocumented new rendered option(s) - add to EXPECTED_PUBLIC_SURFACE if intentional: ${unexpectedOptions.join(", ")}`,
      ).toEqual([]);

      // `.requiredOption()` and `.option()` render identical rows. Check
      // `.mandatory` so omitting `--artifact` cannot trigger the empty
      // string fallback in `index.ts`.
      const mandatoryMismatches = entry.options
        .map((expectedOption) => {
          const actualOption = cmd.options.find(
            (option) => option.flags === expectedOption.flags,
          );
          return actualOption === undefined ||
            actualOption.mandatory === expectedOption.mandatory
            ? null
            : `${expectedOption.flags} (expected mandatory=${expectedOption.mandatory}, actual=${actualOption.mandatory})`;
        })
        .filter((entryLabel): entryLabel is string => entryLabel !== null);
      expect(
        mandatoryMismatches,
        `${label}: option mandatory-ness changed: ${mandatoryMismatches.join(", ")}`,
      ).toEqual([]);

      // Include arity in the key so diagnostics identify the changed signature.
      const argumentKey = (arg: ExpectedArgument): string =>
        `${arg.name} (required=${arg.required}, variadic=${arg.variadic})`;
      const actualArgs = new Set(actualArgumentSignature(cmd).map(argumentKey));
      const expectedArgs = new Set(entry.args.map(argumentKey));
      const missingArgs = [...expectedArgs].filter((a) => !actualArgs.has(a));
      const unexpectedArgs = [...actualArgs].filter(
        (a) => !expectedArgs.has(a),
      );
      expect(
        missingArgs,
        `${label}: argument signature(s) removed or changed from rendered help: ${missingArgs.join(", ")}`,
      ).toEqual([]);
      expect(
        unexpectedArgs,
        `${label}: undocumented new/changed rendered argument signature(s) - add to EXPECTED_PUBLIC_SURFACE if intentional: ${unexpectedArgs.join(", ")}`,
      ).toEqual([]);
    }
  });

  // Walk the live tree too, including commands outside the inventory.
  // `Usage:` can still name an argument whose `Arguments:` row is missing.
  it("renders every non-hidden option and every registered argument as an actual row - not merely present somewhere in the text", () => {
    const program = freshProgram();
    for (const { path, cmd } of allCommands(program)) {
      const help = cmd.helpInformation();
      const renderedOptionTerms = parseSectionRows(help, "Options", [
        "Commands",
      ]);
      for (const option of cmd.options) {
        if (option.hidden) continue;
        expect(
          renderedOptionTerms.includes(option.flags),
          `${pathLabel(path)}: no OPTION ROW for '${option.flags}' (a substring match elsewhere in the help text does not count)`,
        ).toBe(true);
      }
      const renderedArgumentNames = parseArgumentRowNames(help);
      for (const argument of cmd.registeredArguments) {
        expect(
          renderedArgumentNames.includes(argument.name()),
          `${pathLabel(path)}: no ARGUMENT ROW for '${argument.name()}' (its presence in 'Usage:' does not count)`,
        ).toBe(true);
      }
    }
  });

  it("lists every visible subcommand and none of the hidden ones, per named parent", () => {
    const program = freshProgram();
    for (const path of NAMED_PARENT_PATHS) {
      const parent = findByPath(program, path);
      const help = parent.helpInformation();
      for (const child of visibleChildren(parent)) {
        expect(
          helpListsCommandName(help, child.name()),
          `${pathLabel(path)}: rendered help is missing visible subcommand '${child.name()}'`,
        ).toBe(true);
      }
      for (const child of hiddenChildren(parent)) {
        expect(
          helpListsCommandName(help, child.name()),
          `${pathLabel(path)}: rendered help leaks hidden subcommand '${child.name()}'`,
        ).toBe(false);
      }
    }
  });

  it("real --help render for the root and every named parent agrees with the subcommand listing", () => {
    const program = freshProgram();
    for (const path of [[], ...NAMED_PARENT_PATHS] as ReadonlyArray<
      readonly string[]
    >) {
      const cmd = findByPath(program, path);
      const real = renderHelp(cmd);
      for (const child of visibleChildren(cmd)) {
        expect(
          helpListsCommandName(real, child.name()),
          `${pathLabel(path)}: real --help render is missing visible subcommand '${child.name()}'`,
        ).toBe(true);
      }
      for (const child of hiddenChildren(cmd)) {
        expect(
          helpListsCommandName(real, child.name()),
          `${pathLabel(path)}: real --help render leaks hidden subcommand '${child.name()}'`,
        ).toBe(false);
      }
    }
  });

  it("host update --help (real render) shows the public '--version <version>' spelling and never the internal '--host-update-version' spelling", () => {
    const program = freshProgram();
    const hostUpdate = findByPath(program, ["host", "update"]);
    const help = renderHelp(hostUpdate);
    expect(help).toContain("--version <version>");
    // Host spawners use the compatibility spelling `--version`, which
    // the argv rewrite maps to the registered `--release` option.
    expect(help).toContain("Compatibility alias for --release");
    expect(help).toContain("--release <version>");
    expect(help).not.toContain("--host-update-version");
  });

  it("host update --help (real render) advertises the downgrade capability contract", () => {
    const program = freshProgram();
    const hostUpdate = findByPath(program, ["host", "update"]);
    // Host maintenance probes this literal before dispatching an explicit
    // lower target. Keep the flag visible so that probe is a real capability
    // contract rather than an implementation detail hidden from users.
    expect(renderHelp(hostUpdate)).toContain("--allow-downgrade");
  });

  // Encodes the standing user policy: every supported user-facing/invocable
  // command and flag must appear in rendered help. Hidden visibility must
  // not paper over confusing public behavior - genuinely machine-only
  // callbacks and service-manager entrypoints may stay hidden ONLY when
  // they are explicitly unsupported for direct users and are
  // tested and documented as machine contracts. Update the allowlist
  // when the hidden surface intentionally changes.
  it("hides exactly the allowlisted commands - nothing more, nothing less", () => {
    const program = freshProgram();
    const hiddenCommandPaths = allCommands(program)
      .filter(({ path }) => isHiddenCommand(program, path))
      .map(({ path }) => path.join(" "))
      .sort();

    expect(hiddenCommandPaths).toEqual(
      [
        "host purge-stage",
        "host stamp-runtime",
        "host free-port",
        // Host Update Layer machine contracts: the desktop reads the
        // executor-segment adoption nonce, drives the root-maintenance
        // lease handshake, and asks for a staged-bytes verification verdict
        // over NDJSON. None of them has a human-usable outcome on its own,
        // and each is exercised as a machine contract by its own suite.
        "host adoption-nonce",
        "host maintenance-lease",
        "host update-verify",
        // Desktop hands an exact installed generation to the idle updater
        // or withdraws the same parked activation from Home.
        "host activation-handoff",
        "host activation-defer",
        // Diagnostic dump for support/debugging, not a user workflow step -
        // see commands/host-store-formats.ts.
        "host store-formats",
        "cli mark-source",
        "cli identity",
        "cli publish-desktop-slot",
        "cli finalize-upgrade",
      ].sort(),
    );
  });

  it("hides exactly the allowlisted options on visible commands (--no-bootstrap aside)", () => {
    const program = freshProgram();
    const hiddenOptionEntries = allCommands(program)
      .flatMap(({ path, cmd }) =>
        cmd.options
          .filter((option) => option.hidden && option.long !== "--no-bootstrap")
          .map((option) => `${pathLabel(path)} ${option.long}`),
      )
      .sort();

    expect(hiddenOptionEntries).toEqual(
      [
        "traycer agent list --live",
        "traycer login --token",
        "traycer host start --service-label",
        "traycer host start --transition-id",
        "traycer host start --probe-nonce",
        // Executor-segment adoption handoff (Host Update Layer): a parent
        // that already holds the attempt lock hands its child a one-shot
        // proof instead of contending. Machine-minted, single-use,
        // clock-bounded - never something a person types.
        "traycer host start --adoption-nonce",
        "traycer host start --find-adoption-nonce",
        "traycer host start --launcher-retry",
        "traycer host apply --attempt-adoption",
        "traycer host ensure --attempt-adoption",
        "traycer host install --attempt-adoption",
        "traycer host service install --attempt-adoption",
        "traycer host stamp-runtime --attempt-adoption",
        // Parked-activation refusal contract shared by the desktop's
        // restart paths: refuse a generic restart when parked bytes make
        // it unsafe, rather than activating them as a side effect.
        "traycer host restart --defer-if-parked",
        "traycer host free-port-and-restart --defer-if-parked",
        // Update ACK correlation nonce - the host echoes it back so the
        // dispatcher can tell THIS update's ack from an unrelated one.
        "traycer host update --ack-nonce",
        // The bound intent and the attempt it is bound to. Machine
        // contracts of the same family: a reconciler resuming a parked
        // attempt names both, and a person running `host update` names
        // neither. They are argv rather than env precisely so a CLI too old
        // to honour them refuses instead of running a plain install, which is
        // a broader authorization than the caller asked for.
        "traycer host update --intent",
        "traycer host update --expect-attempt",
        // The other two thirds of that identity. Same family,
        // same reason for being argv: an attempt that re-parks keeps its id,
        // so an id alone cannot say which park was authorized.
        "traycer host update --expect-generation",
        "traycer host update --expect-sequence",
        // Host identity for an automatic child launched by a guarded host.
        "traycer host update --expect-origin-pid",
        "traycer host update --expect-origin-start-identity",
        // The host and Desktop poll send this on an unattended bound restart.
        // A CLI that lacks the cooperative stop contract must refuse the argv.
        "traycer host update --require-cooperative-stop",
        // Sent when the host requires ML-DSA-verified updates. A CLI that
        // cannot verify them must refuse the argv rather than update.
        "traycer host update --require-mldsa-host-update",
        "traycer host activation-handoff --require-cooperative-stop",
        "traycer host restart --if-idle",
        "traycer host install --if-idle",
        "traycer host service install --desktop-register-over-park",
        // Host lifecycle modes: the desktop's automatic quit-time stop in
        // Linked and Stop-if-idle modes. A person stops a host with plain
        // `host stop`.
        "traycer host stop --if-idle",
        "traycer host apply --expected-stage-fingerprint",
        "traycer host apply --desktop-staged-target",
        "traycer host apply --no-service",
        "traycer host apply --resume-manual-attempt",
        "traycer host activation-defer --automatic-apply",
        // Implicit-apply hold check (version-hold design): the desktop's
        // launch-time apply passes this so a terminal downgrade that lands
        // during the stage's download/eligibility window is not reverted.
        // An explicit "Update now" apply never sets it.
        "traycer host apply --respect-hold",
        "traycer host download --automatic",
        "traycer host download --desktop-check-replacement",
        "traycer host ensure --desktop-preserve-installed",
        "traycer host ensure --desktop-retry-repair",
        // Host lifecycle modes: who is asking for a host start, written
        // into the adoption proof the supervisor consumes. The desktop passes
        // `desktop`, update/repair legs pass `maintenance`, and a person who
        // omits it is `terminal`. Informational only - a grant runs whatever
        // its origin - and on `restart`, `stop` and `free-port-and-restart`
        // it is accepted and inert, so the desktop can pass it uniformly.
        "traycer host apply --lifecycle-origin",
        "traycer host ensure --lifecycle-origin",
        "traycer host install --lifecycle-origin",
        "traycer host service install --lifecycle-origin",
        "traycer host service start --lifecycle-origin",
        "traycer host restart --lifecycle-origin",
        "traycer host stop --lifecycle-origin",
        // `host uninstall` starts nothing but refuses a desktop request over
        // a host a person started in a terminal, so it carries the flag too.
        "traycer host uninstall --lifecycle-origin",
        // The in-app removal's own steps: the check its dialog reads, the stop
        // before a packaged Mac removes the login item, and the uninstall that
        // must not stop a host that appeared since.
        "traycer host status --removal-check",
        "traycer host uninstall --prepare-removal",
        "traycer host uninstall --require-stopped",
        "traycer host free-port-and-restart --lifecycle-origin",
        // The host process a Desktop force restart was confirmed for: the
        // restart, and the takeover its re-register fallback reaches, refuse
        // when pid.json names another one. Desktop passes them from its own
        // check; a person never does.
        "traycer host restart --expect-host-pid",
        "traycer host restart --expect-host-start-identity",
        "traycer host service install --expect-host-pid",
        "traycer host service install --expect-host-start-identity",
        "traycer host service install --expect-install-generation",
        "traycer host service install --only-if-host-down",
        "traycer host service install --enable-disabled-fallback",
      ].sort(),
    );
  });

  it("hides --no-bootstrap on the root and on every runner-backed leaf, and nowhere else", () => {
    const program = freshProgram();
    const allEntries = allCommands(program);

    // "Runner-backed" is derived programmatically as "carries the shared
    // --json flag", with `host capabilities` carved out: its --json is a
    // distinct raw machine-contract flag registered directly (not via
    // `addRunnerFlags`), so it never gets --no-bootstrap either.
    const runnerBackedPaths = allEntries
      .filter(
        ({ path, cmd }) =>
          cmd.options.some((option) => option.long === "--json") &&
          pathLabel(path) !== "traycer host capabilities",
      )
      .map(({ path }) => pathLabel(path))
      .sort();

    const noBootstrapPaths = allEntries
      .filter(({ cmd }) =>
        cmd.options.some(
          (option) => option.long === "--no-bootstrap" && option.hidden,
        ),
      )
      .map(({ path }) => pathLabel(path))
      .sort();

    expect(noBootstrapPaths).toEqual(runnerBackedPaths);
    expect(
      findByPath(program, ["host", "capabilities"]).options.some(
        (option) => option.long === "--no-bootstrap",
      ),
    ).toBe(false);
  });

  // Render the full help because scanning descriptions misses `addHelpText`
  // blocks and Commander-generated text.
  it("keeps internal vocabulary out of every visible command's FULL rendered --help", () => {
    const program = freshProgram();
    // Allow "bootstrap" and the format name "NDJSON".
    const banned: ReadonlyArray<readonly [RegExp, string]> = [
      [/Internal:/, "Internal:"],
      [/config surface/i, "config surface"],
      [/host supervisor/i, "host supervisor"],
      [/calling agent/i, "calling agent"],
      [/\bepics?\b/i, "epic(s)"],
    ];

    for (const { path, cmd } of allCommands(program)) {
      if (isHiddenCommand(program, path)) continue;
      const rendered = renderHelp(cmd);
      for (const [pattern, label] of banned) {
        expect(
          pattern.test(rendered),
          `${pathLabel(path)}: rendered --help leaks '${label}'`,
        ).toBe(false);
      }
    }
  });

  describe("public-surface spot checks", () => {
    it("root --help never advertises --no-bootstrap", () => {
      const program = freshProgram();
      const help = renderHelp(program);
      expect(help).not.toContain("--no-bootstrap");
    });

    it("--no-bootstrap still parses even though it is hidden (Desktop's discoverCli() slot depends on this)", async () => {
      const program = freshProgram();
      program.exitOverride();
      // Override the real action so this stays a parse-layer assertion -
      // it must not dial a host in this test process. If --no-bootstrap
      // were an unknown option, commander would throw before this action
      // ever runs.
      const hostStatus = findByPath(program, ["host", "status"]);
      let actionRan = false;
      hostStatus.action(() => {
        actionRan = true;
      });
      await program.parseAsync(["host", "status", "--no-bootstrap"], {
        from: "user",
      });
      expect(actionRan).toBe(true);
    });

    // The compatibility vector `--no-bootstrap`'s own comment describes:
    // Desktop's `discoverCli()` may place the flag BEFORE the subcommand
    // (`traycer --no-bootstrap host status`), binding to the root's global
    // copy. Check the runner sees the flag even in that position.
    it("--no-bootstrap placed BEFORE the subcommand binds through the root's global copy", async () => {
      const program = freshProgram();
      program.exitOverride();
      const hostStatus = findByPath(program, ["host", "status"]);
      let observedOpts: Record<string, unknown> | null = null;
      hostStatus.action((...actionArgs: unknown[]) => {
        const command = actionArgs[actionArgs.length - 1] as Command;
        observedOpts = command.optsWithGlobals() as Record<string, unknown>;
      });
      await program.parseAsync(["--no-bootstrap", "host", "status"], {
        from: "user",
      });
      const opts = expectRecordDefined(
        observedOpts,
        "expected 'host status' action to run and capture opts",
      );
      expect(opts.bootstrap).toBe(false);
      expect(extractRunnerFlags(opts).noBootstrap).toBe(true);
    });

    it("login --help omits --token while the option itself is still registered (the Desktop contract survives)", () => {
      const program = freshProgram();
      const login = findByPath(program, ["login"]);
      expect(login.helpInformation()).not.toContain("--token");
      expect(login.options.some((option) => option.long === "--token")).toBe(
        true,
      );
    });

    it("profile login --help names the switch-account option", () => {
      const program = freshProgram();
      const login = findByPath(program, ["profile", "login"]);
      const help = renderHelp(login);

      expect(help).toContain("--switch-account");
      expect(help).toContain("Switch account");
    });

    it("agent send --help explains response-id direction", () => {
      const program = freshProgram();
      const help = renderHelp(findByPath(program, ["agent", "send"])).replace(
        /\s+/g,
        " ",
      );
      expect(help).toContain(
        "--response-id <id> Answer a request received from this recipient; omit on your own follow-ups",
      );
      expect(help).not.toContain("Close an open thread");
    });

    it("agent send --help documents --workspace", () => {
      const program = freshProgram();
      const help = renderHelp(findByPath(program, ["agent", "send"])).replace(
        /\s+/g,
        " ",
      );
      expect(help).toContain(
        "--workspace <path> Absolute folder on the receiving agent's host for it to run in, when it has none yet.",
      );
    });

    it("host --help lists 'free-port-and-restart' and not the bare 'free-port' (false-match guard)", () => {
      const program = freshProgram();
      const help = renderHelp(findByPath(program, ["host"]));
      expect(help).toContain("free-port-and-restart");
      expect(help).not.toContain("free-port ");
    });

    it("the root and named-parent descriptions use the new user-language wording", () => {
      const program = freshProgram();
      expect(program.description()).toContain(
        "sign in, run the Traycer host on this machine",
      );
      expect(findByPath(program, ["host"]).description()).toContain(
        "Install, run, update, and troubleshoot the Traycer host",
      );
      expect(findByPath(program, ["host", "service"]).description()).toContain(
        "background registration that keeps the host running",
      );
      expect(findByPath(program, ["cli"]).description()).toBe(
        "Update the 'traycer' command itself, or point it at a binary you installed by hand. " +
          "Installs from Homebrew, npm, winget, Scoop, apt or rpm are updated with that package manager instead.",
      );
      expect(findByPath(program, ["config"]).description()).toContain(
        "Read or change the Traycer settings stored on this machine",
      );
      expect(findByPath(program, ["config", "shell"]).description()).toContain(
        "Choose the shell Traycer uses",
      );
      expect(findByPath(program, ["config", "env"]).description()).toContain(
        "Environment variables Traycer adds",
      );
      expect(findByPath(program, ["workspace"]).description()).toContain(
        "Show the folders an agent in this Task can work in",
      );
      expect(findByPath(program, ["agent"]).description()).toContain(
        "List, inspect, message, and manage the other agents in this Task",
      );
    });

    it("comments list/set-status --help say relative artifact paths are resolved against the current directory", () => {
      const program = freshProgram();
      // Commander word-wraps long option/argument descriptions across
      // lines, so the sentence can be split by a newline in the rendered
      // text even though it reads as one line in source - collapse
      // whitespace before matching rather than asserting on a raw
      // multi-line substring.
      const normalize = (text: string): string => text.replace(/\s+/g, " ");
      const list = normalize(
        renderHelp(findByPath(program, ["comments", "list"])),
      );
      const setStatus = normalize(
        renderHelp(findByPath(program, ["comments", "set-status"])),
      );
      const expectedWording =
        "relative to the current directory (resolved before the request)";
      expect(list).toContain(expectedWording);
      expect(setStatus).toContain(expectedWording);
    });

    // The vocabulary sweep cannot enforce the replacement wording.
    it("comments list's [artifactPaths...] argument says 'this Task', never 'epic' (CLI-005 regression)", () => {
      const program = freshProgram();
      const list = findByPath(program, ["comments", "list"]);
      const argument = list.registeredArguments.find(
        (candidate) => candidate.name() === "artifactPaths",
      );
      expect(
        argument,
        "expected 'comments list' to register an 'artifactPaths' argument",
      ).toBeDefined();
      const description = argument?.description ?? "";
      expect(description).toContain("this Task");
      expect(description).not.toMatch(/\bepics?\b/i);
    });
  });
});
