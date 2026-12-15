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
 * What History draws, newest first: the versions that were the shared copy,
 * leaving out a decline (it changed nothing), and on top the copy in use here
 * when this environment uses one that is not shared. After a decline the copy
 * in use is the decline itself, which is shared, so it is never drawn. An
 * accepted change is one line naming the agent that asked and the admin who
 * approved. Current is resolved before adding the settled Traycer marker.
 */
export function historyEntries(
  history: SkillHistory,
  inUseVersion: string,
  markerVersion: string | null,
): {
  readonly entries: HistoryEntry[];
  readonly currentVersion: string | null;
} {
  const versions = history.versions;
  const inUseIndex = versions.findIndex(
    (version) => version.version === inUseVersion,
  );
  const inUse = inUseIndex < 0 ? undefined : versions.at(inUseIndex);
  const shared = versions.filter(
    (version) => version.shared && version.settled?.took !== "nothing",
  );
  const current =
    inUse?.settled?.took === "nothing"
      ? versions
          .slice(0, inUseIndex)
          .findLast(
            (version) => version.shared && version.settled?.took !== "nothing",
          )
      : (inUse ?? shared.at(-1));
  const relevant = versions.filter(
    (version) =>
      (version.shared && version.settled?.took !== "nothing") ||
      version.version === markerVersion ||
      version === current,
  );
  const others = relevant.filter((version) => version !== current).toReversed();
  return {
    entries: (current === undefined ? others : [current, ...others]).map(
      historyEntry,
    ),
    currentVersion: current?.version ?? null,
  };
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
