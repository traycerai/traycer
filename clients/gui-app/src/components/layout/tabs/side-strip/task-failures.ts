/**
 * What a task's red ping draws: how many of its bots failed (`counted`), or
 * where only a flag says something failed, one, which says "Failed" rather
 * than a count. `null` stands for nothing failed.
 */
export interface TaskFailures {
  readonly count: number;
  readonly counted: boolean;
}

/** A failure known only as a flag: a task's indicator, or a reading not settled. */
export const FLAGGED_FAILURE: TaskFailures = { count: 1, counted: false };

/** What a failure only flagged says, where a count would say "2 failed". */
export const FAILED_WORDS = "Failed";
