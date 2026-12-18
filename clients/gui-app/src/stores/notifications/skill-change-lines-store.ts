import { create } from "zustand";
import type { ConfigurationId } from "@/lib/settings-environment-pages";
import { signedInUserId, useAuthStore } from "@/stores/auth/auth-store";

/**
 * The bell's line for one environment where skills changed without anyone's
 * approval since the person last looked. It is read from the store's changes
 * and the person's seen moment, never kept as a notification, so looking on
 * one device clears it on every device.
 */
export interface SkillChangeLine {
  /** Personal, or the team's configuration. */
  readonly configurationId: ConfigurationId;
  /** The environment whose Activity tab the line opens. */
  readonly environmentId: string;
  /** "Personal", or the team's name. */
  readonly environmentName: string;
  /** One skill's change by name, or how many skills changed. */
  readonly text: string;
  /**
   * The newest change the line counts: where it sorts among Recent
   * activity's rows, and how far reading it moves the person's seen moment,
   * so a change that arrives after the line was drawn stays unread.
   */
  readonly at: number;
}

const NO_LINES: readonly SkillChangeLine[] = [];

/**
 * The lines as the window's one reader last derived them
 * (`useSkillReviewReader`), with the person they were read for, published as
 * the review requests are.
 */
export const useSkillChangeLinesStore = create<{
  readonly userId: string | null;
  readonly lines: readonly SkillChangeLine[];
}>(() => ({ userId: null, lines: NO_LINES }));

/** The signed-in person's lines; another account's are never theirs. */
export function useSkillChangeLines(): readonly SkillChangeLine[] {
  const userId = useAuthStore(signedInUserId);
  return useSkillChangeLinesStore((state) =>
    userId !== null && state.userId === userId ? state.lines : NO_LINES,
  );
}

/** The id the feed's Up and Down keys reach a line by. */
export function skillChangeFeedId(line: SkillChangeLine): string {
  return `skill-change:${line.environmentId}`;
}
