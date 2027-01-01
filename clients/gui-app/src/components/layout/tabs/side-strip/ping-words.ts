import { FAILED_WORDS, type TaskFailures } from "./task-failures";
import type { NeedsYouReading } from "./task-needs-you-counts";

export function needsYouWords(count: number): string {
  return `${String(count)} ${count === 1 ? "needs" : "need"} you`;
}

export function needsYouReadingWords(needsYou: NeedsYouReading): string {
  return needsYou.counted ? needsYouWords(needsYou.count) : "Needs you";
}

export function failedWords(failed: TaskFailures): string {
  return failed.counted ? `${String(failed.count)} failed` : FAILED_WORDS;
}
