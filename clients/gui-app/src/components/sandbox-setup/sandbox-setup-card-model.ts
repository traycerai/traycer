import { plural } from "@/lib/task-move/task-move-dependencies";
import { listWords } from "@/lib/task-move/task-move-overview";
import {
  sandboxSetupRepositoryKey,
  type SandboxSetupOs,
  type SandboxSetupProposalRead,
  type SandboxSetupRepository,
  type SandboxSetupSettings,
  type SandboxSetupVersion,
  type SandboxSetupVersionStatus,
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

/** `version` is the setup they are of, or `null` where it is not known. */
export function sandboxSetupRepositoryWords(
  repositories: readonly SandboxSetupRepository[],
  version: SandboxSetupVersion | null,
): string {
  return listWords(
    repositoryNames(repositories, version?.content.repositories ?? []),
  );
}

/** "v4", or `null` for a proposal written before versions were counted. */
export function sandboxSetupVersionName(
  versionNumber: number | undefined,
): string | null {
  return versionNumber === undefined ? null : `v${versionNumber}`;
}

/** What a version adds to the one before it, or else what it holds. */
export function sandboxSetupAbout(version: SandboxSetupVersion): string {
  const { changeSummary, summary } = version.content.card;
  const previous = sandboxSetupVersionName(
    version.previousVersion?.versionNumber,
  );
  return changeSummary === undefined || previous === null
    ? summary
    : `Since ${previous}: ${changeSummary}`;
}

/** "Setup v4 ·", for a line to go on from. */
function lineStart(version: SandboxSetupVersionStatus): string {
  const name = sandboxSetupVersionName(version.versionNumber);
  return name === null ? "Setup" : `Setup ${name} ·`;
}

/** " by Alex Kim", or nothing for a person whose name is not known. */
function by(who: SandboxSetupVersionStatus["sender"], mine: boolean): string {
  if (mine) return " by you";
  const name = who?.displayName ?? null;
  return name === null ? "" : ` by ${name}`;
}

/** What follows a line's verdict, less what is not known. */
function lineParts(...parts: readonly (string | null | undefined)[]): string {
  return parts.flatMap((part) => (part ? [`· ${part}`] : [])).join(" ");
}

/** The repositories a line is about, set off from a verdict that is numbered. */
export function sandboxSetupLineRepositories(
  version: SandboxSetupVersionStatus,
  repositories: string,
): string {
  return version.versionNumber === undefined && version.replacedBy === undefined
    ? repositories
    : lineParts(repositories);
}

/** Who saved a version, as the start of its line. */
export function sandboxSetupSavedVerdict(
  version: SandboxSetupVersionStatus,
  /** Whether the viewer is who saved it. */
  mine: boolean,
): string {
  return `${lineStart(version)} saved${by(version.approver, mine)}`;
}

/** Who a proposal goes to, or `null` for nobody to name. */
export function sandboxSetupSaverWords(
  savers: SandboxSetupSettings["savers"],
): string | null {
  const names = (savers ?? []).flatMap(({ displayName }) =>
    displayName === null ? [] : [displayName],
  );
  if (savers === undefined || names.length === 0) return null;
  const shown = savers.length > 3 ? names.slice(0, 2) : names;
  const more = savers.length - shown.length;
  return listWords(
    more === 0 ? shown : [...shown, plural(more, "other", "others")],
  );
}

/** Who sent a proposal on and what they said, for the card's second line. */
export function sandboxSetupSentWords(input: {
  readonly version: SandboxSetupVersion;
  /** Whether the viewer is who sent it. */
  readonly mine: boolean;
  readonly when: string | null;
  /** The chat it was sent from, where the viewer can open it. */
  readonly chat: string | null;
}): string {
  const { version, mine, when, chat } = input;
  const at = when === null ? "" : ` ${when}`;
  const from = chat === null ? "" : `, from ${chat}`;
  const sent = `Sent${by(version.sender, mine)}${at}${from}`;
  return version.note === undefined ? sent : `${sent}: ${version.note}`;
}

/** The line of a version that waits for somebody who can save it. */
export function sandboxSetupSentLine(input: {
  readonly version: SandboxSetupVersionStatus;
  readonly mine: boolean;
  readonly when: string | null;
  /** Who it went to; `null` where that is not known. */
  readonly to: string | null;
}): { readonly verdict: string; readonly subject: string } {
  const { version, mine, when, to } = input;
  return {
    verdict: `${lineStart(version)} sent for saving${mine ? "" : by(version.sender, false)}`,
    subject: lineParts(to === null ? null : `to ${to}`, when),
  };
}

interface PastSandboxSetupWords {
  /** `closed` where the account service does not say what became of it. */
  readonly look: "closed" | "declined" | "discarded" | "replaced";
  readonly verdict: string;
  readonly subject: string;
  readonly badge: string;
  readonly note: string | null;
}

interface PastSandboxSetup {
  readonly version: SandboxSetupVersionStatus;
  /** `null` where the viewer cannot read what it holds. */
  readonly evidence: SandboxSetupVersion | null;
  /** The repositories it is for, said where nothing more is known of it. */
  readonly repositories: string;
  /** Whether the viewer is who saved, discarded or declined it. */
  readonly mine: boolean;
  /** When it was saved or discarded; `null` where that is not known. */
  readonly when: string | null;
}

/** What the line, and the card it opens to, say of a version past deciding. */
export function sandboxSetupPastWords(
  input: PastSandboxSetup,
): PastSandboxSetupWords {
  const { version, mine, when } = input;
  const setup = lineStart(version);
  // Before the newer version that may have come since: a decline is final, and
  // its reason stays with the version it was given for.
  if (version.declined === true)
    return {
      look: "declined",
      verdict: `${setup} declined${by(version.discarder, mine)}`,
      subject: lineParts(when, input.evidence?.declineReason),
      badge: "Declined",
      note: null,
    };
  if (version.replaced || version.replacedBy !== undefined)
    return replacedWords(input);
  if (when === null)
    return {
      look: "closed",
      verdict: `${setup} discarded`,
      subject: sandboxSetupLineRepositories(version, input.repositories),
      badge: "Discarded",
      note: null,
    };
  return {
    look: "discarded",
    verdict: `${setup} discarded${mine ? " by you" : ""}`,
    subject: lineParts(mine ? null : version.discarder?.displayName, when),
    badge: "Discarded",
    note: null,
  };
}

function replacedWords({
  version,
  evidence,
  repositories,
  mine,
  when,
}: PastSandboxSetup): PastSandboxSetupWords {
  const setup = lineStart(version);
  const about = sandboxSetupLineRepositories(version, repositories);
  const newer = sandboxSetupVersionName(version.replacedBy?.versionNumber);
  const replaced = newer === null ? "replaced" : `replaced by ${newer}`;
  const badge = newer === null ? "Replaced" : `Replaced by ${newer}`;
  if (version.state === "approved")
    return {
      look: "replaced",
      verdict: `${setup} saved${mine ? " by you" : ""}, then ${replaced}`,
      subject:
        when === null
          ? about
          : lineParts(mine ? null : version.approver?.displayName, when),
      badge,
      note: null,
    };
  const known = when !== null || version.replacedBy !== undefined;
  const card = known ? evidence?.content.card : undefined;
  return {
    look: known ? "replaced" : "closed",
    verdict: `${setup} ${replaced}`,
    subject:
      card === undefined ? about : `· ${card.changeSummary ?? card.summary}`,
    badge,
    note: `${newer ?? "A newer version"} took its place, so it can no longer be saved.`,
  };
}

/** Why a proposal is stale, where the setup saved meanwhile is known. */
export function sandboxSetupStaleNote(input: {
  readonly name: string;
  readonly savedBy: string;
  readonly when: string;
  /** Whether it was written against a saved setup, which its rows show. */
  readonly compares: boolean;
}): string {
  const { name, savedBy, when, compares } = input;
  return [
    `${savedBy} saved a different setup ${when}.`,
    `${name} was written before that, so it cannot be saved as it is.`,
    ...(compares ? ["The rows still compare with the older setup."] : []),
  ].join(" ");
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

/** The script editor's language for a system's script. */
export const sandboxSetupScriptLanguages = {
  linux: "shell",
  windows: "powershell",
  macos: "shell",
} as const;

/** Names the script's language to the diff; no such file is read. */
export function sandboxSetupScriptFile(os: SandboxSetupOs): string {
  return os === "windows" ? "setup.ps1" : "setup.sh";
}
