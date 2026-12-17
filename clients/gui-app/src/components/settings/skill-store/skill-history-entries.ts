import type {
  Author,
  SavedByAgent,
  SkillHistory,
  SkillHistoryVersion,
} from "@/lib/skill-store/skill-store-answers";
import { authorIsAgent, authorName } from "@/lib/skill-store/skill-store-words";

/**
 * One line of History: who made the version, why, and who approved it when an
 * admin accepted an agent's change. `chat` is the agent's chat at its save,
 * when the person may open it.
 */
export type HistoryEntry = {
  readonly version: string;
  readonly beforeVersion: string | null;
  readonly who: string;
  readonly byAgent: boolean;
  readonly chat: SavedByAgent | null;
  readonly reason: string;
  readonly at: number;
  readonly approvedBy: string | null;
};

/**
 * What History draws, newest first: the versions that were the shared copy,
 * leaving out a decline (it changed nothing), and on top the copy in use here
 * when this environment uses one that is not shared. After a decline the copy
 * in use is the decline itself, which is shared, so it is never drawn. An
 * accepted change is one line naming the agent that asked and the admin who
 * approved. Current is resolved before adding the settled Traycer marker.
 * `createdVersion` is the oldest version drawn, whatever its place on top.
 */
export function historyEntries(
  history: SkillHistory,
  inUseVersion: string,
  markerVersion: string | null,
): {
  readonly entries: HistoryEntry[];
  readonly currentVersion: string | null;
  readonly createdVersion: string | null;
} {
  const versions = history.versions;
  const inUseIndex = versions.findIndex(
    (version) => version.version === inUseVersion,
  );
  const inUse = inUseIndex < 0 ? undefined : versions.at(inUseIndex);
  const previousSharedIndex = versions.findLastIndex(
    (version, index) =>
      (inUse === undefined || index < inUseIndex) && isSharedContent(version),
  );
  const previousShared =
    previousSharedIndex < 0 ? undefined : versions[previousSharedIndex];
  const current =
    inUse?.settled?.took === "nothing" || inUse === undefined
      ? previousShared
      : inUse;
  const entries: HistoryEntry[] = [];
  let currentEntry: HistoryEntry | null = null;
  let beforeVersion: string | null = null;
  for (const version of versions) {
    const shared = isSharedContent(version);
    if (version === current)
      currentEntry = historyEntry(version, beforeVersion);
    else if (shared || version.version === markerVersion)
      entries.push(historyEntry(version, beforeVersion));
    if (shared) beforeVersion = version.version;
  }
  entries.reverse();
  if (currentEntry !== null) entries.unshift(currentEntry);
  return {
    entries,
    currentVersion: current?.version ?? null,
    createdVersion: oldestDrawn(versions, current, markerVersion),
  };
}

/** The oldest version History draws: the copy in use, a shared one or Traycer's settled marker. */
function oldestDrawn(
  versions: readonly SkillHistoryVersion[],
  current: SkillHistoryVersion | undefined,
  markerVersion: string | null,
): string | null {
  const oldest = versions.find(
    (version) =>
      version === current ||
      isSharedContent(version) ||
      version.version === markerVersion,
  );
  return oldest?.version ?? null;
}

function isSharedContent(version: SkillHistoryVersion): boolean {
  return version.shared && version.settled?.took !== "nothing";
}

function historyEntry(
  version: SkillHistoryVersion,
  beforeVersion: string | null,
): HistoryEntry {
  const base = { version: version.version, at: version.at, beforeVersion };
  if (version.settled?.took === "request") {
    return {
      ...base,
      ...madeBy(version.settled.by),
      reason: version.settled.reason,
      // The admin who decided, even when their agent carried the decision.
      approvedBy: version.by.person ?? "Someone",
    };
  }
  return {
    ...base,
    ...madeBy(version.by),
    reason: version.reason,
    approvedBy: null,
  };
}

/**
 * An agent's chat is offered only with its name: the name does not arrive
 * when the person may not open that chat.
 */
function madeBy(
  author: Author,
): Pick<HistoryEntry, "who" | "byAgent" | "chat"> {
  const agent = author.agent;
  return {
    who: authorName(author),
    byAgent: authorIsAgent(author),
    chat: agent === null || agent.name === null ? null : agent,
  };
}
