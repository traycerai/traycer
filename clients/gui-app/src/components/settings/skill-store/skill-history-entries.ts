import type {
  Author,
  SavedByAgent,
  SkillHistory,
  SkillHistoryVersion,
} from "@/lib/skill-store/skill-store-answers";
import { authorIsAgent, authorName } from "@/lib/skill-store/skill-store-words";
import { HISTORY_EVENTS } from "./skill-dialog-words";

/** A removal, or the restore that brought the skill back after one. */
type HistoryEvent = keyof typeof HISTORY_EVENTS;

/**
 * One line of History: who made the version, why, and who approved it when an
 * admin accepted an agent's change. `chat` is the agent's chat at its save,
 * when the person may open it. `request` is the waiting change an accepted
 * entry took, which that change's chat card names. A removal or a restore is
 * an `event`, whose line says which in place of the reason.
 */
export type HistoryEntry = {
  readonly version: string;
  readonly beforeVersion: string | null;
  readonly request: string | null;
  readonly event: HistoryEvent | null;
  readonly who: string;
  readonly byAgent: boolean;
  readonly chat: SavedByAgent | null;
  readonly reason: string;
  readonly at: number;
  readonly approvedBy: string | null;
  readonly customized: boolean | undefined;
};

/**
 * What History draws, newest first: the versions that were the shared copy,
 * leaving out a decline (it changed nothing), and on top the copy in use here
 * when this environment uses one that is not shared. After a decline the copy
 * in use is the decline itself, which is shared, so it is never drawn. An
 * accepted change is one line naming the agent that asked and the admin who
 * approved. Current is resolved before adding the settled Traycer marker, and
 * a removal is never Current: a removed skill has nothing in use.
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
  let before: SkillHistoryVersion | null = null;
  for (const version of versions) {
    const shared = isSharedContent(version);
    if (version === current) currentEntry = historyEntry(version, before);
    else if (shared || version.version === markerVersion)
      entries.push(historyEntry(version, before));
    if (shared) before = version;
  }
  entries.reverse();
  if (currentEntry !== null) entries.unshift(currentEntry);
  return {
    entries,
    currentVersion:
      current === undefined || current.gone ? null : current.version,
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

/** `before`: the shared version this one follows, null for the first. */
function historyEntry(
  version: SkillHistoryVersion,
  before: SkillHistoryVersion | null,
): HistoryEntry {
  const event = eventOf(version, before);
  const accepted = version.settled?.took === "request" ? version.settled : null;
  return {
    version: version.version,
    beforeVersion: before?.version ?? null,
    request: accepted?.request ?? null,
    event,
    ...madeBy(accepted?.by ?? version.by),
    reason:
      event === null
        ? (accepted?.reason ?? version.reason)
        : HISTORY_EVENTS[event].reason,
    at: version.at,
    // The admin who decided, even when their agent carried the decision.
    approvedBy: accepted === null ? null : (version.by.person ?? "Someone"),
    customized: version.customized,
  };
}

function eventOf(
  version: SkillHistoryVersion,
  before: SkillHistoryVersion | null,
): HistoryEvent | null {
  if (version.gone) return "removed";
  return before?.gone === true ? "restored" : null;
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
