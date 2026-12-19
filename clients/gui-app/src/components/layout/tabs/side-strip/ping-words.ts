import { FAILED_WORDS, type TaskFailures } from "./task-failures";

/** A Needs you ping's words: "1 needs you", "3 need you". */
export function needsYouWords(count: number): string {
  return `${String(count)} ${count === 1 ? "needs" : "need"} you`;
}

/** A Failed ping's words: "2 failed" where counted, else "Failed". */
export function failedWords(failed: TaskFailures): string {
  return failed.counted ? `${String(failed.count)} failed` : FAILED_WORDS;
}
