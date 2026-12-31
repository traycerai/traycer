import type { CDPSession } from "@playwright/test";
import { z } from "zod";

/** The trace event fields read here; the rest of an event is ignored. */
const traceEventSchema = z.object({
  name: z.string(),
  ph: z.string().optional(),
  ts: z.number(),
  dur: z.number().optional(),
  tdur: z.number().optional(),
  pid: z.number(),
  tid: z.number(),
  args: z
    .object({
      data: z.object({ type: z.string().optional() }).optional(),
      beginData: z
        .object({
          stackTrace: z
            .array(
              z.object({
                functionName: z.string().optional(),
                url: z.string().optional(),
                lineNumber: z.number().optional(),
              }),
            )
            .optional(),
        })
        .optional(),
    })
    .optional(),
});

type TraceEvent = z.infer<typeof traceEventSchema>;

interface ForcedWork {
  readonly count: number;
  /** Time on the main thread's own CPU, so a busy machine does not raise it. */
  readonly ms: number;
}

/** What the main thread did from a key press until the page had settled. */
export interface MainThreadWork {
  /** The longest single task. */
  readonly longestTaskMs: number;
  /** Every task over 50 ms, added up: the time the window could not answer. */
  readonly blockedMs: number;
  /** Layouts and style recalcs that a script's read forced. */
  readonly forced: ForcedWork;
  /** The same by the app code that read, the costliest first. */
  readonly forcedBy: ReadonlyArray<ForcedWork & { readonly site: string }>;
}

const LONG_TASK_MS = 50;

/**
 * Traces the main thread while `act` runs, which must press a key first and
 * resolve once the page has settled.
 *
 * A `Layout` or `UpdateLayoutTree` event that carries a JavaScript stack was
 * forced by a script's read; one without is the frame's own.
 */
export async function traceMainThread(
  cdp: CDPSession,
  act: () => Promise<void>,
): Promise<MainThreadWork> {
  const events: TraceEvent[] = [];
  const collect = (message: { readonly value: readonly unknown[] }): void => {
    for (const raw of message.value) {
      const parsed = traceEventSchema.safeParse(raw);
      if (parsed.success) events.push(parsed.data);
    }
  };
  cdp.on("Tracing.dataCollected", collect);
  const done = new Promise<void>((resolve) => {
    cdp.once("Tracing.tracingComplete", () => resolve());
  });
  await cdp.send("Tracing.start", {
    traceConfig: {
      includedCategories: [
        "toplevel",
        "devtools.timeline",
        "disabled-by-default-devtools.timeline",
        "disabled-by-default-devtools.timeline.stack",
      ],
    },
    transferMode: "ReportEvents",
  });
  await act();
  await cdp.send("Tracing.end");
  await done;
  cdp.off("Tracing.dataCollected", collect);
  return summarize(events);
}

function cpuMs(event: TraceEvent): number {
  return (event.tdur ?? event.dur ?? 0) / 1000;
}

function forcedStack(event: TraceEvent) {
  return event.args?.beginData?.stackTrace ?? [];
}

/** The first frame of the app's own code, as `file:function`. */
function siteOf(event: TraceEvent): string {
  const stack = forcedStack(event);
  const own =
    stack.find((frame) => frame.url?.includes("/src/") === true) ?? stack[0];
  const file = (own.url ?? "").split("?")[0].split("/").pop() ?? "";
  return `${file}:${own.functionName === "" ? "(anonymous)" : (own.functionName ?? "?")}`;
}

function summarize(events: readonly TraceEvent[]): MainThreadWork {
  const key = events
    .filter(
      (event) =>
        event.name === "EventDispatch" && event.args?.data?.type === "keydown",
    )
    .sort((a, b) => a.ts - b.ts)
    .at(0);
  if (key === undefined) throw new Error("the trace holds no key press");
  const onMain = events.filter(
    (event) => event.pid === key.pid && event.tid === key.tid,
  );
  const tasks = onMain.filter(
    (event) =>
      event.name === "RunTask" &&
      event.ph === "X" &&
      event.ts + (event.dur ?? 0) >= key.ts,
  );
  const forced = onMain.filter(
    (event) =>
      (event.name === "Layout" || event.name === "UpdateLayoutTree") &&
      event.ph !== "E" &&
      event.ts >= key.ts &&
      forcedStack(event).length > 0,
  );
  const bySite = new Map<string, TraceEvent[]>();
  for (const event of forced) {
    const site = siteOf(event);
    bySite.set(site, [...(bySite.get(site) ?? []), event]);
  }
  const taskMs = tasks.map(cpuMs);
  return {
    longestTaskMs: Math.max(0, ...taskMs),
    blockedMs: sum(taskMs.filter((ms) => ms > LONG_TASK_MS)),
    forced: workOf(forced),
    forcedBy: Array.from(bySite, ([site, own]) => ({
      site,
      ...workOf(own),
    })).sort((a, b) => b.ms - a.ms),
  };
}

function workOf(events: readonly TraceEvent[]): ForcedWork {
  return { count: events.length, ms: sum(events.map(cpuMs)) };
}

function sum(values: readonly number[]): number {
  return values.reduce((total, value) => total + value, 0);
}
