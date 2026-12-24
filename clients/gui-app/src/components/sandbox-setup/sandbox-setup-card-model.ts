import { plural } from "@/lib/task-move/task-move-dependencies";
import { listWords } from "@/lib/task-move/task-move-overview";
import {
  sandboxSetupRepositoryKey,
  type SandboxSetupOs,
  type SandboxSetupProposalRead,
  type SandboxSetupRepository,
  type SandboxSetupVersion,
} from "./sandbox-setup-account";

type SetupContent = SandboxSetupVersion["content"];
export type SandboxSetupCheck = SetupContent["card"]["checks"][number];

export interface SandboxSetupInstalledTool {
  readonly tool: string;
  readonly version: string;
  /** The names of the repositories that ask for it. */
  readonly repositories: readonly string[];
  /** The version it takes over from on the sandbox that proposed it. */
  readonly replaces: string | null;
  /** The saved setup is known not to have it. */
  readonly isNew: boolean;
  readonly unpinned: boolean;
  readonly versionFrom: string | null;
}

/** Short names, with the owner where another of these or of `among` has it. */
function repositoryNames(
  repositories: readonly SandboxSetupRepository[],
  among: readonly SandboxSetupRepository[],
): readonly string[] {
  const named = new Map(
    [...among, ...repositories].map((repository) => [
      sandboxSetupRepositoryKey(repository),
      repository.repo.toLowerCase(),
    ]),
  );
  const shared = (name: string) =>
    [...named.values()].filter((other) => other === name.toLowerCase()).length >
    1;
  return repositories.map(({ owner, repo }) =>
    shared(repo) ? `${owner}/${repo}` : repo,
  );
}

/** `among` is every repository of the setup, where they are known. */
export function sandboxSetupRepositoryWords(
  repositories: readonly SandboxSetupRepository[],
  among: readonly SandboxSetupRepository[],
): string {
  return listWords(repositoryNames(repositories, among));
}

function repositoryOf(fullName: string): SandboxSetupRepository {
  const slash = fullName.lastIndexOf("/");
  return { owner: fullName.slice(0, slash), repo: fullName.slice(slash + 1) };
}

/** `savedTools` is `null` where the saved setup's tools are not known. */
export function sandboxSetupInstalledTools(
  content: SetupContent,
  savedTools: ReadonlySet<string> | null,
): readonly SandboxSetupInstalledTool[] {
  const tools = content.card.installed.map((installed) => {
    const { tool, version } = installed;
    const repositories = new Map(
      (
        installed.repositories?.map(repositoryOf) ??
        content.repositoryVersions
          .filter((asked) => asked.tool === tool && asked.version === version)
          .map(({ repository }) => repository)
      ).map((repository) => [
        sandboxSetupRepositoryKey(repository),
        repository,
      ]),
    );
    return { installed, repositories: [...repositories.values()] };
  });
  const among = [
    ...content.repositories,
    ...tools.flatMap(({ repositories }) => repositories),
  ];
  return tools.map(({ installed, repositories }) => {
    const { tool, version, onSandbox } = installed;
    const replaces =
      onSandbox === undefined || onSandbox === version ? null : onSandbox;
    return {
      tool,
      version,
      repositories: repositoryNames(repositories, among),
      replaces,
      isNew: replaces === null && savedTools?.has(tool) === false,
      unpinned: installed.unpinned === true,
      versionFrom: installed.versionFrom ?? null,
    };
  });
}

/**
 * The version whose tools say which of this one's are new, or `null` for no
 * version to read: it is the first, or it was written before a proposal
 * recorded what its tools change.
 */
export function sandboxSetupComparedVersionId(
  version: SandboxSetupVersion,
): string | null {
  return recordsWhatChanges(version) ? version.baseVersionId : null;
}

function recordsWhatChanges(version: SandboxSetupVersion): boolean {
  return version.content.card.installed.some(
    ({ unpinned }) => unpinned !== undefined,
  );
}

/**
 * The tools of the setup `version` was written against, from the `base` read.
 * `null` where they are not known: no answer yet, a viewer who may not read
 * it, or no tools listed, which is also what a script edited in Settings saves.
 */
export function sandboxSetupSavedTools(
  version: SandboxSetupVersion,
  base: SandboxSetupProposalRead | null | undefined,
): ReadonlySet<string> | null {
  if (!recordsWhatChanges(version)) return null;
  if (version.baseVersionId === null) return new Set();
  if (base === undefined || base === null || !("content" in base.version))
    return null;
  const { installed } = base.version.content.card;
  return installed.length === 0
    ? null
    : new Set(installed.map(({ tool }) => tool));
}

/** Both versions down to the first part that differs: "26 → 24". */
function shortVersionChange(from: string, to: string): string {
  const before = from.split(".");
  const after = to.split(".");
  const differs = before.findIndex((part, index) => part !== after[index]);
  const shown = (differs === -1 ? before.length : differs) + 1;
  return `${before.slice(0, shown).join(".")} → ${after.slice(0, shown).join(".")}`;
}

/** What the tools change, in a few words each: "6 new", "node 26 → 24". */
export function sandboxSetupToolChanges(
  tools: readonly SandboxSetupInstalledTool[],
): readonly string[] {
  const added = tools.filter(({ isNew }) => isNew).length;
  const unpinned = tools.filter((tool) => tool.unpinned).length;
  const changed = tools.flatMap(({ tool, version, replaces }) =>
    replaces === null
      ? []
      : [`${tool} ${shortVersionChange(replaces, version)}`],
  );
  return [
    ...(added === 0 ? [] : [`${added} new`]),
    // Two versions of one tool can shorten to the same words.
    ...new Set(changed),
    ...(unpinned === 0 ? [] : [`${unpinned} unpinned`]),
  ];
}

export function sandboxSetupFailingChecks(
  content: SetupContent,
): readonly SandboxSetupCheck[] {
  return content.card.checks.filter(({ outcome }) => outcome === "failed");
}

export function sandboxSetupFailingLabel(count: number): string {
  return `${plural(count, "check", "checks")} failing`;
}

/** A card written before checks said who ran them keeps its own wording. */
export function isSandboxSetupCheckNotRun({
  outcome,
  ranBy,
}: SandboxSetupCheck): boolean {
  return outcome === "skipped" && ranBy !== undefined;
}

export function sandboxSetupChecksNotRun(
  content: SetupContent,
): readonly SandboxSetupCheck[] {
  return content.card.checks.filter(isSandboxSetupCheckNotRun);
}

export function sandboxSetupNotRunLabel(count: number): string {
  return `${plural(count, "check", "checks")} not run`;
}

/** How many checks each ran, or `null` unless every check says who ran it. */
export function sandboxSetupCheckRunners(
  checks: readonly SandboxSetupCheck[],
): { readonly bot: number; readonly host: number } | null {
  const bot = checks.filter(({ ranBy }) => ranBy === "agent").length;
  const host = checks.filter(({ ranBy }) => ranBy === "host").length;
  return bot + host === checks.length ? { bot, host } : null;
}

/** Passed with nothing to add, so its name says it all. */
export function isPlainSandboxSetupCheck(check: SandboxSetupCheck): boolean {
  return (
    check.outcome === "passed" &&
    check.ranBy !== undefined &&
    !check.detail &&
    !check.earlierFailure
  );
}

/** How many checks ended each way: passed, then failed, then the rest. */
export function sandboxSetupCheckCounts(
  checks: readonly SandboxSetupCheck[],
): readonly { readonly outcome: string; readonly count: number }[] {
  const counts = new Map([
    ["passed", 0],
    ["failed", 0],
  ]);
  for (const { outcome } of checks)
    counts.set(outcome, (counts.get(outcome) ?? 0) + 1);
  return [...counts]
    .filter(([, count]) => count > 0)
    .map(([outcome, count]) => ({ outcome, count }));
}

export const setupUpdatePrompt = "The setup changed. Update this proposal.";

/**
 * A check's name is the bot's text: its first line in quotes, without the
 * quote marks that would close them early.
 */
function quotedCheckName({ name }: SandboxSetupCheck): string {
  const [line] = name.trim().split(/[\n\r\u2028\u2029]/, 1);
  const words = line.replace(/[“”"]/g, "").trim();
  return words === "" ? "a check" : `“${words}”`;
}

/** Goes out as the person's own message. */
export function setupFixPrompt(failing: readonly SandboxSetupCheck[]): string {
  const names = listWords(failing.map(quotedCheckName));
  return failing.length === 1
    ? `This check is failing: ${names}. Fix it and propose the setup again.`
    : `These checks are failing: ${names}. Fix them and propose the setup again.`;
}

/** Names the script's language to the diff; no such file is read. */
export function sandboxSetupScriptFile(os: SandboxSetupOs): string {
  return os === "windows" ? "setup.ps1" : "setup.sh";
}
