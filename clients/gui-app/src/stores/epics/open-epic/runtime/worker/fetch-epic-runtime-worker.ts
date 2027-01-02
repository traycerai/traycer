import workerUrl from "./epic-runtime-worker-entry.ts?worker&url";

/**
 * Brings the task worker's file into the browser's store ahead of the first
 * task, which cannot ask its computer for anything until its worker runs.
 */
export async function fetchEpicRuntimeWorker(): Promise<void> {
  const response = await fetch(workerUrl, { priority: "low" });
  // Only a file read to its end is kept.
  await response.arrayBuffer();
}
