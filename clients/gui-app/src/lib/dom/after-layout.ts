/**
 * Work that measures the page, run once the page is laid out and before it is
 * painted, so a component that measures as it is drawn does not force a layout
 * of a page still being built.
 *
 * One `ResizeObserver` does it for all of them: its callback runs after layout
 * in the frame that paints the change. Every job due there reads before any
 * job writes, so one job's writes never make another's read lay the page out
 * again.
 */

/** Measures, and returns what writes the answer, or `null` for nothing. */
export type MeasureAfterLayout = () => (() => void) | null;

export interface AfterLayoutWatch {
  /**
   * Runs the job after the next layout, whether or not a size changed. Asked
   * for by a job's own write (a commit it forced), it does nothing: the job
   * has just answered.
   */
  readonly again: () => void;
  readonly stop: () => void;
}

interface Job {
  readonly measure: MeasureAfterLayout;
  stopped: boolean;
}

const jobsByElement = new Map<Element, Set<Job>>();
let observer: ResizeObserver | null = null;
let writing: Job | null = null;

function deliver(entries: ReadonlyArray<ResizeObserverEntry>): void {
  const due = new Set<Job>();
  for (const entry of entries) {
    for (const job of jobsByElement.get(entry.target) ?? []) due.add(job);
  }
  const writes: Array<{ readonly job: Job; readonly write: () => void }> = [];
  for (const job of due) {
    const write = job.measure();
    if (write !== null) writes.push({ job, write });
  }
  for (const { job, write } of writes) {
    // An earlier write can have unmounted what this one was for.
    if (job.stopped) continue;
    writing = job;
    try {
      write();
    } finally {
      writing = null;
    }
  }
}

/** Observes `element` as new, which is delivered whatever its size. */
function observeAfresh(element: Element): void {
  observer ??= new ResizeObserver(deliver);
  observer.unobserve(element);
  observer.observe(element);
}

/**
 * Runs `measure` after the next layout, then again as any of `elements`
 * changes size. A write must not resize a watched element.
 */
export function watchAfterLayout(
  elements: readonly [Element, ...Element[]],
  measure: MeasureAfterLayout,
): AfterLayoutWatch {
  const job: Job = { measure, stopped: false };
  for (const element of elements) {
    const jobs = jobsByElement.get(element);
    if (jobs === undefined) jobsByElement.set(element, new Set([job]));
    else jobs.add(job);
    observeAfresh(element);
  }
  return {
    again: () => {
      if (job.stopped || writing === job) return;
      observeAfresh(elements[0]);
    },
    stop: () => {
      if (job.stopped) return;
      job.stopped = true;
      for (const element of elements) {
        const jobs = jobsByElement.get(element);
        jobs?.delete(job);
        if (jobs?.size !== 0) continue;
        jobsByElement.delete(element);
        observer?.unobserve(element);
      }
      if (jobsByElement.size > 0) return;
      observer?.disconnect();
      observer = null;
    },
  };
}
