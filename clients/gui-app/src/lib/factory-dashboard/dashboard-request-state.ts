import type {
  FactoryDashboardRequest,
  FactoryDashboardRequestAbout,
  FactoryDashboardTab,
  FactoryWidgetV2,
} from "@traycer/protocol/host/factory-dashboard";
import { factoryWidgetTitle } from "@/lib/factory-dashboard/factory-dashboard-model";

/**
 * Where a request stands for the person who made it.
 *
 * - `unsent`: in the draft of the agent's chat, also one the person took back
 *   there from the queue.
 * - `queued`: sent, and the agent is still busy with what it began before.
 * - `waiting`: in the agent's queue while the agent does nothing, as when the
 *   queue is paused.
 * - `working`: the agent is on it.
 * - `noPreview`: the agent does nothing, and there is no preview or refusal.
 *   It may have answered in the chat or never started: the app cannot tell.
 * - `failed`: the agent said why it cannot be done.
 */
export type RequestPhase =
  | "unsent"
  | "queued"
  | "waiting"
  | "working"
  | "noPreview"
  | "failed";

/**
 * A sent message can be on record a moment before its agent's run is, and
 * the dashboard is read again only every so often. An agent idle for less
 * than this may still be about to begin, or to have its preview read.
 */
export const REQUEST_ANSWER_GRACE_MS = 15_000;

/**
 * A run that a request began is on record a moment before the request is
 * marked sent. Only one older than this is work the agent had already.
 */
export const EARLIER_RUN_MS = 30_000;

/**
 * Without an open chat or an activity frame covering the agent's computer,
 * keep showing that it works for this long after sending.
 */
export const REQUEST_UNKNOWN_RUN_MS = 120_000;

interface RequestStanding {
  readonly inDraft: boolean;
  /** A message in a queue carries it. */
  readonly inQueue: boolean;
  /** `null` when neither an open chat nor the activity plane can say. */
  readonly working: boolean | null;
  /** When the agent's run now began; `null` when its host does not say. */
  readonly runStartedAt: number | null;
  /** When the agent was last seen working; `null` when not since. */
  readonly idleSince: number | null;
  readonly now: number;
}

/** `null` for a request with nothing to say to this person. */
export function requestPhase(
  request: FactoryDashboardRequest,
  standing: RequestStanding,
): RequestPhase | null {
  switch (request.state) {
    case "draft":
      return standing.inDraft ? "unsent" : null;
    case "sent":
      return sentPhase(request.updatedAt, standing);
    case "failed":
      return "failed";
    case "preview":
    case "kept":
    case "discarded":
    case "cancelled":
      return null;
  }
}

function sentPhase(sentAt: number, standing: RequestStanding): RequestPhase {
  const { idleSince, inDraft, inQueue, now, runStartedAt, working } = standing;
  if (inDraft) return "unsent";
  if (inQueue) return working === true ? "queued" : "waiting";
  if (working === true)
    return runStartedAt !== null && sentAt - runStartedAt > EARLIER_RUN_MS
      ? "queued"
      : "working";
  const quietSince = Math.max(sentAt, idleSince ?? 0);
  if (now - quietSince < REQUEST_ANSWER_GRACE_MS) return "working";
  return working === null && now - sentAt < REQUEST_UNKNOWN_RUN_MS
    ? "working"
    : "noPreview";
}

/** The tab a request's bar is on; `null` for a new tab, which has none yet. */
export function requestTabId(
  about: FactoryDashboardRequestAbout,
): string | null {
  return about.kind === "newTab" ? null : about.tabId;
}

/** What a request is about, as its chip in the chat reads. */
export function requestLabel(
  about: FactoryDashboardRequestAbout,
  tabs: readonly FactoryDashboardTab[],
): string {
  if (about.kind === "newTab") return "New dashboard tab";
  const title =
    tabs.find((entry) => entry.tabId === about.tabId)?.title ?? "Task";
  const chart = requestedChart(about, tabs);
  return chart === null
    ? `${title} dashboard`
    : `${title}: ${factoryWidgetTitle(chart, "all")}`;
}

function requestedChart(
  about: FactoryDashboardRequestAbout,
  tabs: readonly FactoryDashboardTab[],
): FactoryWidgetV2 | null {
  if (about.kind !== "widget") return null;
  return (
    tabs
      .find((tab) => tab.tabId === about.tabId)
      ?.effective.find((widget) => widget.widgetId === about.widgetId) ?? null
  );
}

/** The chart a request is about, by a name that also fits one that is gone. */
export function requestedChartTitle(
  request: FactoryDashboardRequest,
  tabs: readonly FactoryDashboardTab[],
): string {
  const chart = requestedChart(request.about, tabs);
  return chart === null ? "A chart" : factoryWidgetTitle(chart, "all");
}

/** Nothing records what the person asked to see, which an agent can start. */
export function asksForMissingMetric(reason: string): boolean {
  return /(?:\b(?:not?|never|nobody|nothing)|n['’]t)\b[^.]*\b(?:record|report|measur|track|collect)/iu.test(
    reason,
  );
}
