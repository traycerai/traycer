import type { ListeningLevel } from "@traycer/protocol/persistence/epic/outside-conversation";

type LevelLabels = Readonly<Record<ListeningLevel, string>>;

/** What one service calls the levels of its places and of its threads. */
export interface ServiceLevels {
  readonly placeLevels: LevelLabels;
  readonly threadLevels: LevelLabels;
}

const CHANNEL_NAMES: LevelLabels = {
  everything: "Everything",
  replies: "People’s replies",
  mentions: "Mentions",
};

export const CHANNEL_LEVELS: ServiceLevels = {
  placeLevels: CHANNEL_NAMES,
  threadLevels: CHANNEL_NAMES,
};

export const LINEAR_LEVELS: ServiceLevels = {
  placeLevels: {
    everything: "All comments",
    replies: "Every reply",
    mentions: "Mentions and replies",
  },
  threadLevels: {
    everything: "All comments",
    replies: "Every reply",
    mentions: "Mentions only",
  },
};

export function serviceLevels(provider: string): ServiceLevels {
  return provider === "linear" ? LINEAR_LEVELS : CHANNEL_LEVELS;
}

/** A place's or a thread's level, as its service says it. */
export function levelLabel(
  levels: ServiceLevels,
  at: { readonly thread: string | null },
  level: ListeningLevel,
): string {
  return (at.thread === null ? levels.placeLevels : levels.threadLevels)[level];
}

const LOUDEST_FIRST: readonly ListeningLevel[] = [
  "everything",
  "replies",
  "mentions",
];

/** What a row offers: the service's levels, and always the one it is on. */
export function levelChoices(
  offered: readonly ListeningLevel[],
  current: ListeningLevel,
): readonly ListeningLevel[] {
  return LOUDEST_FIRST.filter(
    (level) => level === current || offered.includes(level),
  );
}
