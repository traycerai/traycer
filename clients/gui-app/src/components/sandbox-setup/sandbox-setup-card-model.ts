import { plural } from "@/lib/task-move/task-move-dependencies";
import { listWords } from "@/lib/task-move/task-move-overview";
import {
  sandboxSetupRepositoryKey,
  type SandboxSetupOs,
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
}

/** Short names, with the owner where two of `among` share one. */
function repositoryNames(
  repositories: readonly SandboxSetupRepository[],
  among: readonly SandboxSetupRepository[],
): readonly string[] {
  const shared = (name: string) =>
    among.filter(({ repo }) => repo.toLowerCase() === name.toLowerCase())
      .length > 1;
  return repositories.map(({ owner, repo }) =>
    shared(repo) ? `${owner}/${repo}` : repo,
  );
}

export function sandboxSetupRepositoryWords(
  repositories: readonly SandboxSetupRepository[],
): string {
  return listWords(repositoryNames(repositories, repositories));
}

export function sandboxSetupInstalledTools(
  content: SetupContent,
): readonly SandboxSetupInstalledTool[] {
  return content.card.installed.map(({ tool, version }) => {
    const repositories = new Map(
      content.repositoryVersions
        .filter((asked) => asked.tool === tool && asked.version === version)
        .map(({ repository }) => [
          sandboxSetupRepositoryKey(repository),
          repository,
        ]),
    );
    return {
      tool,
      version,
      repositories: repositoryNames(
        [...repositories.values()],
        content.repositories,
      ),
    };
  });
}

export function sandboxSetupFailingChecks(
  content: SetupContent,
): readonly SandboxSetupCheck[] {
  return content.card.checks.filter(({ outcome }) => outcome === "failed");
}

export function sandboxSetupFailingLabel(count: number): string {
  return `${plural(count, "check", "checks")} failing`;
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
