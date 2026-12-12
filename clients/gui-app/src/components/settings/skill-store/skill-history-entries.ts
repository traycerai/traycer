import type {
  SkillHistory,
  SkillHistoryVersion,
} from "@/lib/skill-store/skill-store-answers";
import { authorName } from "@/lib/skill-store/skill-store-words";

/** One line of History: who made the version, why, and who approved it when an admin accepted an agent's change. */
export type HistoryEntry = {
  readonly version: string;
  readonly who: string;
  readonly reason: string;
  readonly at: number;
  readonly approvedBy: string | null;
};

/**
 * What History draws: the versions that were the shared copy, newest first,
 * leaving out a decline (it changed nothing), with this environment's own
 * version on top when that is the one in use here. An accepted change is one
 * line naming the agent that asked and the admin who approved.
 */
export function historyEntries(
  history: SkillHistory,
  inUseVersion: string,
): HistoryEntry[] {
  const shared = history.versions.filter(
    (version) => version.shared && version.settled?.took !== "nothing",
  );
  const ownInUse = shared.some((version) => version.version === inUseVersion)
    ? []
    : history.versions.filter((version) => version.version === inUseVersion);
  return [...ownInUse, ...shared.toReversed()].map(historyEntry);
}

function historyEntry(version: SkillHistoryVersion): HistoryEntry {
  if (version.settled?.took === "request") {
    return {
      version: version.version,
      who: authorName(version.settled.by),
      reason: version.settled.reason,
      at: version.at,
      approvedBy: authorName(version.by),
    };
  }
  return {
    version: version.version,
    who: authorName(version.by),
    reason: version.reason,
    at: version.at,
    approvedBy: null,
  };
}
